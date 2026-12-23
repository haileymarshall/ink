// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IPriceFeed} from "./OptionsDesk.sol";

/// @title Up-or-down bets between two people. Both put in the same amount and the winner takes it all.
/// @notice The contract only holds the two stakes. Nobody else's money is ever at risk.
/// The starting price is the first one published after the bet is accepted, so neither side can
/// know it in advance. The final price is the last one published at or before the end.
/// Prices use 8 decimals and dollars 6.
contract Challenges is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Status {
        Open,
        Accepted,
        Live,
        Won,
        Refunded
    }

    struct Market {
        IPriceFeed feed;
        /// Oldest price accepted as the final one, in seconds.
        uint32 maxPriceAge;
        bool open;
    }

    struct Challenge {
        address maker;
        uint32 marketId;
        uint32 duration;
        bool makerUp;
        Status status;
        uint16 feeBps;
        address taker;
        uint40 joinBy;
        uint40 acceptedAt;
        /// Only this address may accept. Zero means anyone.
        address opponent;
        uint96 stake;
        uint128 startPrice;
        uint128 endPrice;
        address winner;
    }

    uint256 public constant MIN_DURATION = 5 minutes;
    uint256 public constant MAX_DURATION = 8 days;
    uint256 public constant MAX_JOIN_WINDOW = 7 days;
    /// A starting price published later than this after accepting does not count.
    uint256 public constant START_WINDOW = 10 minutes;
    /// If the needed price is still missing this long after the end, both sides get their money back.
    uint256 public constant REFUND_DELAY = 1 days;
    uint256 public constant MAX_FEE_BPS = 500;
    uint256 private constant BPS = 10_000;

    IERC20 public immutable usd;
    bool public paused;
    /// Share of the pot kept from the winner. Fixed for a bet when it is created.
    uint16 public feeBps;
    uint96 public minStake;
    uint96 public maxStake;
    uint256 public fees;

    Market[] public markets;
    Challenge[] private _challenges;

    event MarketAdded(uint256 indexed marketId, address feed, uint32 maxPriceAge);
    event MarketOpenSet(uint256 indexed marketId, bool open);
    event PausedSet(bool paused);
    event TermsSet(uint96 minStake, uint96 maxStake, uint16 feeBps);
    event FeesWithdrawn(address indexed to, uint256 amount);
    event Created(uint256 indexed id, address indexed maker, uint256 indexed marketId, uint256 stake);
    event Accepted(uint256 indexed id, address indexed taker);
    event Started(uint256 indexed id, uint256 startPrice);
    event Finished(uint256 indexed id, address indexed winner, uint256 endPrice, uint256 payout);
    event Refunded(uint256 indexed id);

    error NewBetsPaused();
    error MarketClosed();
    error BadTerms();
    error WrongStatus();
    error JoinClosed();
    error NotInvited();
    error NotMaker();
    error NotExpired();
    error WrongRound();
    error StalePrice();
    error RefundNotReady();
    error BadConfig();

    constructor(IERC20 usd_, address owner_, uint96 minStake_, uint96 maxStake_, uint16 feeBps_) Ownable(owner_) {
        usd = usd_;
        _setTerms(minStake_, maxStake_, feeBps_);
    }

    // ---------------------------------------------------------------- joining

    /// @notice Puts up `stake` on a direction and waits for someone to take the other side.
    function create(uint32 marketId, bool up, uint96 stake, uint32 duration, uint32 joinWindow, address opponent)
        external
        nonReentrant
        returns (uint256 id)
    {
        if (paused) revert NewBetsPaused();
        if (marketId >= markets.length || !markets[marketId].open) revert MarketClosed();
        if (stake < minStake || stake > maxStake || opponent == msg.sender) revert BadTerms();
        if (duration < MIN_DURATION || duration > MAX_DURATION) revert BadTerms();
        if (joinWindow == 0 || joinWindow > MAX_JOIN_WINDOW) revert BadTerms();
        id = _challenges.length;
        Challenge storage c = _challenges.push();
        c.maker = msg.sender;
        c.marketId = marketId;
        c.duration = duration;
        c.makerUp = up;
        c.feeBps = feeBps;
        c.joinBy = uint40(block.timestamp + joinWindow);
        c.opponent = opponent;
        c.stake = stake;
        emit Created(id, msg.sender, marketId, stake);
        usd.safeTransferFrom(msg.sender, address(this), stake);
    }

    /// @notice Takes the other side for the same stake.
    function accept(uint256 id) external nonReentrant {
        if (paused) revert NewBetsPaused();
        Challenge storage c = _challenges[id];
        if (c.status != Status.Open) revert WrongStatus();
        if (block.timestamp > c.joinBy) revert JoinClosed();
        if (!markets[c.marketId].open) revert MarketClosed();
        if (msg.sender == c.maker || (c.opponent != address(0) && c.opponent != msg.sender)) revert NotInvited();
        c.taker = msg.sender;
        c.acceptedAt = uint40(block.timestamp);
        c.status = Status.Accepted;
        emit Accepted(id, msg.sender);
        usd.safeTransferFrom(msg.sender, address(this), c.stake);
    }

    /// @notice Returns the maker's stake if nobody has joined. After the join window anyone can call this.
    function cancel(uint256 id) external nonReentrant {
        Challenge storage c = _challenges[id];
        if (c.status != Status.Open) revert WrongStatus();
        if (msg.sender != c.maker && block.timestamp <= c.joinBy) revert NotMaker();
        c.status = Status.Refunded;
        emit Refunded(id);
        usd.safeTransfer(c.maker, c.stake);
    }

    // --------------------------------------------------------------- outcome

    /// @notice Records the starting price. Anyone can call this, and only one round is ever valid.
    /// @param roundId The first feed round published after the bet was accepted.
    function start(uint256 id, uint80 roundId) external {
        Challenge storage c = _challenges[id];
        if (c.status != Status.Accepted) revert WrongStatus();
        IPriceFeed feed = markets[c.marketId].feed;
        (, int256 answer,, uint256 at,) = feed.getRoundData(roundId);
        (,,, uint256 previousAt,) = feed.getRoundData(roundId - 1);
        if (previousAt == 0 || previousAt > c.acceptedAt || at <= c.acceptedAt) revert WrongRound();
        if (answer <= 0 || at > c.acceptedAt + START_WINDOW || at >= endsAt(id)) revert StalePrice();
        c.startPrice = uint128(uint256(answer));
        c.status = Status.Live;
        emit Started(id, uint256(answer));
    }

    /// @notice Pays the winner, or returns both stakes if the price did not move. Anyone can call this.
    /// @param roundId The feed round in force at the end. The round after it must exist and be later.
    function finish(uint256 id, uint80 roundId) external nonReentrant {
        Challenge storage c = _challenges[id];
        if (c.status != Status.Live) revert WrongStatus();
        uint256 end = endsAt(id);
        if (block.timestamp <= end) revert NotExpired();
        Market memory m = markets[c.marketId];
        (, int256 answer,, uint256 at,) = m.feed.getRoundData(roundId);
        (,,, uint256 nextAt,) = m.feed.getRoundData(roundId + 1);
        if (at == 0 || at > end || nextAt <= end) revert WrongRound();
        if (answer <= 0 || at + m.maxPriceAge < end) revert StalePrice();

        uint256 price = uint256(answer);
        c.endPrice = uint128(price);
        if (price == c.startPrice) return _refundBoth(id, c);
        address winner = (price > c.startPrice) == c.makerUp ? c.maker : c.taker;
        uint256 pot = uint256(c.stake) * 2;
        uint256 fee = (pot * c.feeBps) / BPS;
        c.winner = winner;
        c.status = Status.Won;
        fees += fee;
        emit Finished(id, winner, price, pot - fee);
        usd.safeTransfer(winner, pot - fee);
    }

    /// @notice Returns both stakes when the feed never gave a usable price.
    function refund(uint256 id) external nonReentrant {
        Challenge storage c = _challenges[id];
        if (c.status != Status.Accepted && c.status != Status.Live) revert WrongStatus();
        if (block.timestamp <= endsAt(id) + REFUND_DELAY) revert RefundNotReady();
        _refundBoth(id, c);
    }

    function _refundBoth(uint256 id, Challenge storage c) private {
        c.status = Status.Refunded;
        emit Refunded(id);
        usd.safeTransfer(c.maker, c.stake);
        usd.safeTransfer(c.taker, c.stake);
    }

    // ----------------------------------------------------------------- views

    /// @notice When an accepted bet ends.
    function endsAt(uint256 id) public view returns (uint256) {
        Challenge storage c = _challenges[id];
        return uint256(c.acceptedAt) + c.duration;
    }

    function getChallenge(uint256 id) external view returns (Challenge memory) {
        return _challenges[id];
    }

    function challengeCount() external view returns (uint256) {
        return _challenges.length;
    }

    function marketCount() external view returns (uint256) {
        return markets.length;
    }

    // ----------------------------------------------------------------- owner

    /// @dev A market's feed can never be changed, so running bets cannot be repriced by the owner.
    function addMarket(IPriceFeed feed, uint32 maxPriceAge) external onlyOwner returns (uint256 marketId) {
        if (feed.decimals() != 8 || maxPriceAge == 0) revert BadConfig();
        marketId = markets.length;
        markets.push(Market(feed, maxPriceAge, true));
        emit MarketAdded(marketId, address(feed), maxPriceAge);
    }

    function setMarketOpen(uint256 marketId, bool open) external onlyOwner {
        markets[marketId].open = open;
        emit MarketOpenSet(marketId, open);
    }

    /// @notice Stops new bets. Payouts, cancels and refunds keep working.
    function setPaused(bool paused_) external onlyOwner {
        paused = paused_;
        emit PausedSet(paused_);
    }

    function setTerms(uint96 minStake_, uint96 maxStake_, uint16 feeBps_) external onlyOwner {
        _setTerms(minStake_, maxStake_, feeBps_);
    }

    function withdrawFees(address to) external onlyOwner nonReentrant {
        uint256 amount = fees;
        fees = 0;
        emit FeesWithdrawn(to, amount);
        usd.safeTransfer(to, amount);
    }

    function _setTerms(uint96 minStake_, uint96 maxStake_, uint16 feeBps_) private {
        if (minStake_ == 0 || maxStake_ < minStake_ || feeBps_ > MAX_FEE_BPS) revert BadConfig();
        (minStake, maxStake, feeBps) = (minStake_, maxStake_, feeBps_);
        emit TermsSet(minStake_, maxStake_, feeBps_);
    }
}
