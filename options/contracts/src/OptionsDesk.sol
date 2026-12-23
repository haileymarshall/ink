// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

interface IPriceFeed {
    function decimals() external view returns (uint8);
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
    function getRoundData(uint80 roundId) external view returns (uint80, int256, uint256, uint256, uint80);
}

/// @title Sells cash-settled options with a capped payout, backed in full by its own reserve.
/// @notice Prices are signed off-chain by `quoter`. The contract holds every quote to the limits
/// below, so a leaked quoter key can lose at most `maxLockedPerMarket` in each market, plus
/// `maxDailyBuyBackLoss` for each day until it is replaced or sales are paused.
/// Prices use 8 decimals, option size 18 and dollars 6.
contract OptionsDesk is EIP712, Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Market {
        IPriceFeed feed;
        /// Oldest feed price accepted, in seconds. Fixed when the market is added.
        uint32 maxPriceAge;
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
        uint32 marketId;
        uint40 expiry;
        bool isCall;
        bool closed;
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
        /// Most that early closes may pay out above what those options cost, per UTC day.
        uint256 maxDailyBuyBackLoss;
    }

    bytes32 public constant QUOTE_TYPEHASH = keccak256(
        "Quote(address buyer,uint256 marketId,bool isCall,uint256 strike,uint256 size,uint256 expiry,uint256 premium,uint256 maxPayout,uint256 deadline,uint256 nonce)"
    );
    bytes32 public constant BUY_BACK_TYPEHASH = keccak256("BuyBack(uint256 id,uint256 amount,uint256 deadline)");
    /// If no settlement price can be recorded for this long after expiry, premiums are refundable.
    uint256 public constant REFUND_DELAY = 7 days;
    uint256 private constant BPS = 10_000;
    /// strike decimals (8) + size decimals (18) - dollar decimals (6)
    uint256 private constant PAYOUT_SCALE = 1e20;

    IERC20 public immutable usd;
    address public quoter;
    bool public paused;
    Limits public limits;
    /// Dollars set aside for open options. Never withdrawable by the owner.
    uint256 public locked;

    Market[] public markets;
    Option[] private _options;
    mapping(uint256 marketId => uint256) public lockedIn;
    mapping(uint256 marketId => mapping(uint256 expiry => uint256)) public settlementPrice;
    mapping(bytes32 digest => bool) public quoteUsed;
    /// What the buyer was paid for closing early. Zero for options that ran to the end.
    mapping(uint256 id => uint256) public cashedOut;
    mapping(uint256 day => uint256) public buyBackLoss;

    event MarketAdded(uint256 indexed marketId, address feed, uint32 maxPriceAge);
    event MarketOpenSet(uint256 indexed marketId, bool open);
    event QuoterSet(address quoter);
    event PausedSet(bool paused);
    event LimitsSet(Limits limits);
    event Withdrawn(address indexed to, uint256 amount);
    event Bought(uint256 indexed id, address indexed buyer, uint256 indexed marketId, uint256 premium);
    event PriceRecorded(uint256 indexed marketId, uint256 indexed expiry, uint256 price, uint80 roundId);
    event Settled(uint256 indexed id, address indexed buyer, uint256 payout);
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
    error StalePrice();
    error AlreadyExpired();
    error NotExpired();
    error WrongRound();
    error PriceNotRecorded();
    error PriceAlreadyRecorded();
    error AlreadyClosed();
    error RefundNotReady();
    error BadConfig();

    constructor(IERC20 usd_, address owner_, address quoter_, Limits memory limits_)
        EIP712("InkOptionsDesk", "1")
        Ownable(owner_)
    {
        usd = usd_;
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
        locked += q.maxPayout;
        lockedIn[q.marketId] += q.maxPayout;
        if (lockedIn[q.marketId] > limits.maxLockedPerMarket) revert OverLimit();

        id = _options.length;
        _options.push(
            Option({
                buyer: q.buyer,
                marketId: uint32(q.marketId),
                expiry: uint40(q.expiry),
                isCall: q.isCall,
                closed: false,
                strike: q.strike,
                size: q.size,
                premium: q.premium,
                maxPayout: q.maxPayout
            })
        );
        emit Bought(id, q.buyer, q.marketId, q.premium);

        usd.safeTransferFrom(q.buyer, address(this), q.premium);
        if (usd.balanceOf(address(this)) < locked) revert ReserveTooLow();
    }

    function _checkTerms(Quote calldata q) private view {
        if (q.marketId >= markets.length || !markets[q.marketId].open) revert MarketClosed();
        Limits memory l = limits;
        if (q.expiry < block.timestamp + l.minDuration || q.expiry > block.timestamp + l.maxDuration) revert BadTerms();
        if (q.premium == 0 || q.size == 0 || q.strike == 0 || q.maxPayout < q.premium) revert BadTerms();
        if (q.size > type(uint128).max || q.strike > type(uint96).max) revert BadTerms();
        if (q.maxPayout > l.maxPayoutPerOption || q.maxPayout > q.premium * l.maxPayoutMultiple) revert OverLimit();

        uint256 spot = _latestPrice(markets[q.marketId]);
        if (q.isCall) {
            if (q.strike * BPS < spot * (BPS - l.strikeToleranceBps)) revert BadTerms();
        } else {
            if (q.strike * BPS > spot * (BPS + l.strikeToleranceBps)) revert BadTerms();
        }
    }

    function _latestPrice(Market memory m) private view returns (uint256) {
        (, int256 answer,, uint256 updatedAt,) = m.feed.latestRoundData();
        if (answer <= 0 || updatedAt + m.maxPriceAge < block.timestamp) revert StalePrice();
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

        if (b.amount > o.premium) {
            uint256 day = block.timestamp / 1 days;
            buyBackLoss[day] += b.amount - o.premium;
            if (buyBackLoss[day] > limits.maxDailyBuyBackLoss) revert OverLimit();
        }
        cashedOut[b.id] = b.amount;
        _close(o);
        emit CashedOut(b.id, o.buyer, b.amount);
        usd.safeTransfer(o.buyer, b.amount);
    }

    // ------------------------------------------------------------ settlement

    /// @notice Records the last feed price published at or before `expiry`. Anyone can call this.
    /// @param roundId The feed round in force at expiry. The round after it must exist and be later.
    function recordPrice(uint256 marketId, uint256 expiry, uint80 roundId) external {
        if (block.timestamp <= expiry) revert NotExpired();
        if (settlementPrice[marketId][expiry] != 0) revert PriceAlreadyRecorded();
        Market memory m = markets[marketId];
        (, int256 answer,, uint256 updatedAt,) = m.feed.getRoundData(roundId);
        (,,, uint256 nextUpdatedAt,) = m.feed.getRoundData(roundId + 1);
        if (updatedAt == 0 || updatedAt > expiry || nextUpdatedAt <= expiry) revert WrongRound();
        if (answer <= 0 || updatedAt + m.maxPriceAge < expiry) revert StalePrice();
        settlementPrice[marketId][expiry] = uint256(answer);
        emit PriceRecorded(marketId, expiry, uint256(answer), roundId);
    }

    /// @notice Pays an expired option to its buyer. Anyone can call this, and it cannot be paused.
    function settle(uint256 id) external nonReentrant returns (uint256 payout) {
        Option storage o = _options[id];
        if (o.closed) revert AlreadyClosed();
        uint256 price = settlementPrice[o.marketId][o.expiry];
        if (price == 0) revert PriceNotRecorded();
        payout = payoutAt(id, price);
        _close(o);
        emit Settled(id, o.buyer, payout);
        if (payout != 0) usd.safeTransfer(o.buyer, payout);
    }

    /// @notice Returns the premium when the feed never gave a usable settlement price.
    function refund(uint256 id) external nonReentrant {
        Option storage o = _options[id];
        if (o.closed) revert AlreadyClosed();
        if (block.timestamp <= o.expiry + REFUND_DELAY || settlementPrice[o.marketId][o.expiry] != 0) {
            revert RefundNotReady();
        }
        _close(o);
        emit Refunded(id, o.buyer, o.premium);
        usd.safeTransfer(o.buyer, o.premium);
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

    /// @notice Dollars not promised to any open option.
    function freeReserve() public view returns (uint256) {
        uint256 balance = usd.balanceOf(address(this));
        return balance > locked ? balance - locked : 0;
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

    /// @dev A market's feed can never be changed, so open options cannot be repriced by the owner.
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

    function setQuoter(address quoter_) external onlyOwner {
        _setQuoter(quoter_);
    }

    /// @notice Stops new sales. Settlement and refunds keep working.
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
        if (l.minDuration == 0 || l.maxDuration < l.minDuration || l.strikeToleranceBps >= BPS || l.maxPayoutMultiple == 0) {
            revert BadConfig();
        }
        limits = l;
        emit LimitsSet(l);
    }
}
