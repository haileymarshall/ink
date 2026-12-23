// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {Payouts} from "./Payouts.sol";
import {IPriceFeed, PriceRounds} from "./PriceRounds.sol";

/// @title Sells cash-settled options with a capped payout, backed in full by its own reserve.
/// @notice Prices are signed off-chain by `quoter`. The contract holds every quote to the limits
/// below. Whoever holds a leaked quoter key can take at most `maxDailyRisk` at once, and as much again
/// for each day until the key is replaced or sales are paused, plus `maxDailyBuyBackLoss` in the same way
/// from options sold before, plus what buyers working with the thief once paid for options still open:
/// buying back at or below the premium is not counted. The owner must be a separate key from the quoter,
/// because the owner can raise the limits and withdraw the free reserve. The contract does not check this.
/// Prices use 8 decimals, option size 18 and dollars 6.
contract OptionsDesk is EIP712, Payouts {
    using SafeERC20 for IERC20;
    using PriceRounds for IPriceFeed;

    struct Market {
        IPriceFeed feed;
        /// Oldest feed price an option may be settled at, in seconds. Fixed when the market is added.
        uint32 maxPriceAge;
        /// Oldest feed price at which options may be sold. Keep it just above how often the feed updates.
        uint32 maxSaleAge;
        /// For stocks: options may only end on a weekday, in hours when New York trades. Holidays and early
        /// closes are not known here, so the quoter has to leave them out.
        bool marketHours;
        bool open;
    }

    struct Quote {
        address buyer;
        uint256 marketId;
        bool isCall;
        uint256 strike;
        uint256 size;
        uint256 expiry;
        uint256 premium;
        uint256 maxPayout;
        uint256 deadline;
        uint256 nonce;
    }

    /// An offer to close an option early for cash.
    struct BuyBack {
        uint256 id;
        uint256 amount;
        uint256 deadline;
    }

    struct Option {
        address buyer;
        uint16 marketId;
        uint40 expiry;
        bool isCall;
        bool closed;
        /// Feed phase when the option was sold. See PriceRounds.
        uint16 phase;
        uint256 strike;
        uint256 size;
        uint256 premium;
        uint256 maxPayout;
    }

    struct Limits {
        uint32 minDuration;
        uint32 maxDuration;
        /// How far in the money a strike may be, in basis points of the feed price.
        uint16 strikeToleranceBps;
        /// Largest payout allowed per dollar of premium.
        uint16 maxPayoutMultiple;
        uint256 maxPayoutPerOption;
        uint256 maxLockedPerMarket;
        /// Most that options may pay out above what they cost, sold at once. Room comes back evenly over a
        /// day, so up to twice this can be sold within the first 24 hours.
        uint256 maxDailyRisk;
        /// Most that early closes may pay out above what those options cost, by the same rule.
        uint256 maxDailyBuyBackLoss;
    }

    /// An amount used up against a daily limit. It drains evenly, so there is no reset to wait for.
    struct Meter {
        uint208 used;
        uint48 at;
    }

    bytes32 public constant QUOTE_TYPEHASH = keccak256(
        "Quote(address buyer,uint256 marketId,bool isCall,uint256 strike,uint256 size,uint256 expiry,uint256 premium,uint256 maxPayout,uint256 deadline,uint256 nonce)"
    );
    bytes32 public constant BUY_BACK_TYPEHASH = keccak256("BuyBack(uint256 id,uint256 amount,uint256 deadline)");
    /// If the feed itself can no longer be read this long after expiry, premiums go back without any proof.
    uint256 public constant LAST_RESORT = 30 days;
    uint256 private constant BPS = 10_000;
    /// strike decimals (8) + size decimals (18) - dollar decimals (6)
    uint256 private constant PAYOUT_SCALE = 1e20;

    /// Chainlink feed that says whether the network itself is up. Zero where there is none.
    IPriceFeed public immutable sequencer;
    address public quoter;
    bool public paused;
    Limits public limits;
    /// Dollars set aside for open options. Never withdrawable by the owner.
    uint256 public locked;

    Market[] public markets;
    Option[] private _options;
    mapping(uint256 marketId => uint256) public lockedIn;
    /// Final price of an option that ran to the end.
    mapping(uint256 id => uint256) public settlementPrice;
    mapping(bytes32 digest => bool) public quoteUsed;
    /// What the buyer was paid for closing early. Zero for options that ran to the end.
    mapping(uint256 id => uint256) public cashedOut;
    Meter private _risk;
    Meter private _buyBackLoss;

    event MarketAdded(uint256 indexed marketId, address feed, uint32 maxPriceAge, uint32 maxSaleAge, bool marketHours);
    event MarketOpenSet(uint256 indexed marketId, bool open);
    event QuoterSet(address quoter);
    event PausedSet(bool paused);
    event LimitsSet(Limits limits);
    event Withdrawn(address indexed to, uint256 amount);
    event Bought(uint256 indexed id, address indexed buyer, uint256 indexed marketId, uint256 premium);
    event Settled(uint256 indexed id, address indexed buyer, uint256 price, uint256 payout);
    event CashedOut(uint256 indexed id, address indexed buyer, uint256 amount);
    event Refunded(uint256 indexed id, address indexed buyer, uint256 premium);

    error BuyingPaused();
    error MarketClosed();
    error NotBuyer();
    error QuoteExpired();
    error QuoteAlreadyUsed();
    error BadSignature();
    error BadTerms();
    error OverLimit();
    error ReserveTooLow();
    error FeedChanged();
    error AlreadyExpired();
    error NotExpired();
    error AlreadyClosed();
    error RefundNotReady();

    constructor(IERC20 usd_, address owner_, address quoter_, IPriceFeed sequencer_, Limits memory limits_)
        EIP712("InkOptionsDesk", "1")
        Payouts(usd_, owner_)
    {
        sequencer = sequencer_;
        _setQuoter(quoter_);
        _setLimits(limits_);
    }

    // ---------------------------------------------------------------- buying

    /// @notice Buys the option described by a signed quote. Works for the quoted buyer only.
    function buy(Quote calldata q, bytes calldata signature) external nonReentrant returns (uint256 id) {
        if (paused) revert BuyingPaused();
        if (msg.sender != q.buyer) revert NotBuyer();
        if (block.timestamp > q.deadline) revert QuoteExpired();
        bytes32 digest = quoteDigest(q);
        if (quoteUsed[digest]) revert QuoteAlreadyUsed();
        if (!SignatureChecker.isValidSignatureNow(quoter, digest, signature)) revert BadSignature();
        _checkTerms(q);

        quoteUsed[digest] = true;
        _use(_risk, q.maxPayout - q.premium, limits.maxDailyRisk);
        locked += q.maxPayout;
        lockedIn[q.marketId] += q.maxPayout;
        if (lockedIn[q.marketId] > limits.maxLockedPerMarket) revert OverLimit();

        id = _options.length;
        _options.push(
            Option({
                buyer: q.buyer,
                marketId: uint16(q.marketId),
                expiry: uint40(q.expiry),
                isCall: q.isCall,
                closed: false,
                phase: markets[q.marketId].feed.currentPhase(),
                strike: q.strike,
                size: q.size,
                premium: q.premium,
                maxPayout: q.maxPayout
            })
        );
        emit Bought(id, q.buyer, q.marketId, q.premium);

        usd.safeTransferFrom(q.buyer, address(this), q.premium);
        if (usd.balanceOf(address(this)) < locked + owedTotal) revert ReserveTooLow();
    }

    function _checkTerms(Quote calldata q) private view {
        if (q.marketId >= markets.length || !markets[q.marketId].open) revert MarketClosed();
        Limits memory l = limits;
        if (q.expiry < block.timestamp + l.minDuration || q.expiry > block.timestamp + l.maxDuration) {
            revert BadTerms();
        }
        if (q.premium == 0 || q.size == 0 || q.strike == 0 || q.maxPayout < q.premium) revert BadTerms();
        if (q.size > type(uint128).max || q.strike > type(uint96).max) revert BadTerms();
        if (q.maxPayout > l.maxPayoutPerOption || q.maxPayout > q.premium * l.maxPayoutMultiple) revert OverLimit();

        Market memory m = markets[q.marketId];
        if (m.marketHours && !inMarketHours(q.expiry)) revert BadTerms();
        sequencer.requireSequencerUp();
        uint256 spot = _latestPrice(m);
        if (q.isCall) {
            if (q.strike * BPS < spot * (BPS - l.strikeToleranceBps)) revert BadTerms();
        } else {
            if (q.strike * BPS > spot * (BPS + l.strikeToleranceBps)) revert BadTerms();
        }
    }

    function _latestPrice(Market memory m) private view returns (uint256) {
        (, int256 answer,, uint256 updatedAt,) = m.feed.latestRoundData();
        if (answer <= 0 || updatedAt + m.maxSaleAge < block.timestamp) revert PriceRounds.StalePrice();
        return uint256(answer);
    }

    // --------------------------------------------------------------- cash out

    /// @notice Closes an option before it ends, for the amount in a signed offer.
    /// @dev Always covered: the amount is at most the payout already set aside for this option.
    function cashOut(BuyBack calldata b, bytes calldata signature) external nonReentrant {
        if (paused) revert BuyingPaused();
        Option storage o = _options[b.id];
        if (msg.sender != o.buyer) revert NotBuyer();
        if (o.closed) revert AlreadyClosed();
        if (block.timestamp > b.deadline) revert QuoteExpired();
        if (block.timestamp >= o.expiry) revert AlreadyExpired();
        if (b.amount == 0 || b.amount > o.maxPayout) revert BadTerms();
        if (!SignatureChecker.isValidSignatureNow(quoter, buyBackDigest(b), signature)) revert BadSignature();
        sequencer.requireSequencerUp();
        // After a phase change the option may still settle at the old phase's price, not at the live one.
        if (markets[o.marketId].feed.currentPhase() != o.phase) revert FeedChanged();

        if (b.amount > o.premium) _use(_buyBackLoss, b.amount - o.premium, limits.maxDailyBuyBackLoss);
        cashedOut[b.id] = b.amount;
        _close(o);
        emit CashedOut(b.id, o.buyer, b.amount);
        usd.safeTransfer(o.buyer, b.amount);
    }

    /// @dev Adds to a meter that drains by `limit` a day, and refuses to go over `limit`.
    function _use(Meter storage m, uint256 amount, uint256 limit) private {
        uint256 used = _used(m, limit) + amount;
        if (used > limit) revert OverLimit();
        (m.used, m.at) = (uint208(used), uint48(block.timestamp));
    }

    function _used(Meter storage m, uint256 limit) private view returns (uint256) {
        uint256 drained = (limit * (block.timestamp - m.at)) / 1 days;
        return m.used > drained ? m.used - drained : 0;
    }

    // ------------------------------------------------------------ settlement

    /// @notice Pays an expired option to its buyer. Anyone can call this, and it cannot be paused.
    /// The price is the last one the feed published at or before expiry.
    /// @param rounds The feed round in force at expiry. More than one only after a phase change.
    function settle(uint256 id, uint80[] calldata rounds) external nonReentrant returns (uint256 payout) {
        Option storage o = _options[id];
        if (o.closed) revert AlreadyClosed();
        if (block.timestamp <= o.expiry) revert NotExpired();
        Market memory m = markets[o.marketId];
        uint256 price = m.feed.priceAt(o.phase, o.expiry, m.maxPriceAge, rounds);
        if (price == 0) revert PriceRounds.StalePrice();
        settlementPrice[id] = price;
        payout = payoutAt(id, price);
        _close(o);
        emit Settled(id, o.buyer, price, payout);
        _pay(o.buyer, payout);
    }

    /// @notice Returns the premium when the feed never gave a usable settlement price. An option that has
    /// one can only be settled, however long nobody does so.
    /// @param rounds Proof: the round in force at expiry for every phase from the option's own on. Not
    /// needed once the feed itself has been unreadable until the last resort.
    function refund(uint256 id, uint80[] calldata rounds) external nonReentrant {
        Option storage o = _options[id];
        if (o.closed) revert AlreadyClosed();
        if (block.timestamp <= o.expiry + PriceRounds.REFUND_WAIT) revert RefundNotReady();
        Market memory m = markets[o.marketId];
        if (block.timestamp <= o.expiry + LAST_RESORT || !m.feed.unreadable(o.phase)) {
            if (!m.feed.noPriceAt(o.phase, o.expiry, m.maxPriceAge, rounds)) revert RefundNotReady();
        }
        _close(o);
        emit Refunded(id, o.buyer, o.premium);
        _pay(o.buyer, o.premium);
    }

    function _close(Option storage o) private {
        o.closed = true;
        locked -= o.maxPayout;
        lockedIn[o.marketId] -= o.maxPayout;
    }

    // ----------------------------------------------------------------- views

    function payoutAt(uint256 id, uint256 price) public view returns (uint256) {
        Option storage o = _options[id];
        uint256 move = o.isCall ? (price > o.strike ? price - o.strike : 0) : (price < o.strike ? o.strike - price : 0);
        uint256 raw = (o.size * move) / PAYOUT_SCALE;
        return raw < o.maxPayout ? raw : o.maxPayout;
    }

    function getOption(uint256 id) external view returns (Option memory) {
        return _options[id];
    }

    function optionCount() external view returns (uint256) {
        return _options.length;
    }

    function marketCount() external view returns (uint256) {
        return markets.length;
    }

    /// @notice Dollars not promised to any open option or waiting for anyone.
    function freeReserve() public view returns (uint256) {
        uint256 balance = usd.balanceOf(address(this));
        uint256 promised = locked + owedTotal;
        return balance > promised ? balance - promised : 0;
    }

    /// @notice How much of each daily limit is in use right now.
    function dailyUse() external view returns (uint256 risk, uint256 buyBackLoss) {
        return (_used(_risk, limits.maxDailyRisk), _used(_buyBackLoss, limits.maxDailyBuyBackLoss));
    }

    /// @notice Monday to Friday, 15:00 to 20:00 UTC: inside normal New York hours in summer and winter.
    /// Says nothing about holidays and early closes.
    function inMarketHours(uint256 time) public pure returns (bool) {
        uint256 day = (time / 1 days + 3) % 7; // 0 is Monday
        uint256 second = time % 1 days;
        return day < 5 && second >= 15 hours && second <= 20 hours;
    }

    function quoteDigest(Quote calldata q) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(QUOTE_TYPEHASH, q)));
    }

    function buyBackDigest(BuyBack calldata b) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(BUY_BACK_TYPEHASH, b)));
    }

    // ----------------------------------------------------------------- owner

    function withdraw(address to, uint256 amount) external onlyOwner nonReentrant {
        if (amount > freeReserve()) revert ReserveTooLow();
        emit Withdrawn(to, amount);
        usd.safeTransfer(to, amount);
    }

    /// @param feed A standard Chainlink proxy, never an SVR one. See PriceRounds.
    /// @dev A market's feed can never be changed, so open options cannot be repriced by the owner.
    function addMarket(IPriceFeed feed, uint32 maxPriceAge, uint32 maxSaleAge, bool marketHours)
        external
        onlyOwner
        returns (uint256 marketId)
    {
        marketId = markets.length;
        if (feed.decimals() != 8 || maxPriceAge == 0 || maxSaleAge == 0 || marketId > type(uint16).max) {
            revert BadConfig();
        }
        markets.push(Market(feed, maxPriceAge, maxSaleAge, marketHours, true));
        emit MarketAdded(marketId, address(feed), maxPriceAge, maxSaleAge, marketHours);
    }

    function setMarketOpen(uint256 marketId, bool open) external onlyOwner {
        markets[marketId].open = open;
        emit MarketOpenSet(marketId, open);
    }

    function setQuoter(address quoter_) external onlyOwner {
        _setQuoter(quoter_);
    }

    /// @notice Stops new sales and early closes, for when the quoter key is stolen. Settlement and refunds
    /// keep working.
    function setPaused(bool paused_) external onlyOwner {
        paused = paused_;
        emit PausedSet(paused_);
    }

    function setLimits(Limits calldata limits_) external onlyOwner {
        _setLimits(limits_);
    }

    function _setQuoter(address quoter_) private {
        if (quoter_ == address(0)) revert BadConfig();
        quoter = quoter_;
        emit QuoterSet(quoter_);
    }

    function _setLimits(Limits memory l) private {
        if (
            l.minDuration == 0 || l.maxDuration < l.minDuration || l.strikeToleranceBps >= BPS
                || l.maxPayoutMultiple == 0 || l.maxDailyRisk > type(uint128).max
                || l.maxDailyBuyBackLoss > type(uint128).max
        ) {
            revert BadConfig();
        }
        limits = l;
        emit LimitsSet(l);
    }
}
