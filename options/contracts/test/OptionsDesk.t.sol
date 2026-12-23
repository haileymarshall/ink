// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {OptionsDesk} from "../src/OptionsDesk.sol";
import {Payouts} from "../src/Payouts.sol";
import {IPriceFeed, PriceRounds} from "../src/PriceRounds.sol";

contract TestDollar is ERC20("Test Dollar", "USD") {
    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract TestFeed is IPriceFeed {
    struct Round {
        int256 answer;
        uint256 updatedAt;
    }

    uint8 public decimals = 8;
    uint80 public last;
    mapping(uint80 => Round) public rounds;

    function setDecimals(uint8 d) external {
        decimals = d;
    }

    function push(int256 answer, uint256 at) external {
        rounds[++last] = Round(answer, at);
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return getRoundData(last);
    }

    function getRoundData(uint80 id) public view returns (uint80, int256, uint256, uint256, uint80) {
        Round memory r = rounds[id];
        return (id, r.answer, r.updatedAt, r.updatedAt, id);
    }
}

function one(uint80 round) pure returns (uint80[] memory rounds) {
    rounds = new uint80[](1);
    rounds[0] = round;
}

abstract contract Fixture is Test {
    uint256 constant QUOTER_KEY = 0xA11CE;
    int256 constant SPOT = 50_000e8;

    TestDollar usd;
    TestFeed feed;
    OptionsDesk desk;
    address owner = makeAddr("owner");
    address buyer = makeAddr("buyer");
    uint256 nonce;

    function setUp() public virtual {
        vm.warp(1_800_000_000);
        usd = new TestDollar();
        feed = new TestFeed();
        feed.push(SPOT, block.timestamp);
        desk =
            new OptionsDesk(IERC20(address(usd)), owner, vm.addr(QUOTER_KEY), IPriceFeed(address(0)), defaultLimits());
        vm.prank(owner);
        desk.addMarket(feed, 2 hours, 2 hours, false);
        usd.mint(address(desk), 10_000e6);
        usd.mint(buyer, 1_000_000e6);
        vm.prank(buyer);
        usd.approve(address(desk), type(uint256).max);
    }

    function defaultLimits() internal pure returns (OptionsDesk.Limits memory) {
        return OptionsDesk.Limits({
            minDuration: 1 hours,
            maxDuration: 8 days,
            strikeToleranceBps: 200,
            maxPayoutMultiple: 10,
            maxPayoutPerOption: 5_000e6,
            maxLockedPerMarket: 8_000e6,
            maxDailyRisk: 20_000e6,
            maxDailyBuyBackLoss: 1_000e6
        });
    }

    /// $100 premium, 0.07 BTC, pays at most $500.
    function quote(bool isCall) internal returns (OptionsDesk.Quote memory) {
        return OptionsDesk.Quote({
            buyer: buyer,
            marketId: 0,
            isCall: isCall,
            strike: uint256(SPOT),
            size: 0.07e18,
            expiry: block.timestamp + 7 days,
            premium: 100e6,
            maxPayout: 500e6,
            deadline: block.timestamp + 45,
            nonce: nonce++
        });
    }

    function sign(OptionsDesk.Quote memory q, uint256 key) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, desk.quoteDigest(q));
        return abi.encodePacked(r, s, v);
    }

    function buy(OptionsDesk.Quote memory q) internal returns (uint256) {
        bytes memory sig = sign(q, QUOTER_KEY);
        vm.prank(q.buyer);
        return desk.buy(q, sig);
    }

    function signOffer(OptionsDesk.BuyBack memory b, uint256 key) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, desk.buyBackDigest(b));
        return abi.encodePacked(r, s, v);
    }

    function offer(uint256 id, uint256 amount) internal view returns (OptionsDesk.BuyBack memory) {
        return OptionsDesk.BuyBack(id, amount, block.timestamp + 30);
    }

    function cashOut(uint256 id, uint256 amount) internal {
        OptionsDesk.BuyBack memory b = offer(id, amount);
        bytes memory sig = signOffer(b, QUOTER_KEY);
        vm.prank(desk.getOption(id).buyer);
        desk.cashOut(b, sig);
    }

    function expectCashOutRevert(OptionsDesk.BuyBack memory b, bytes4 err) internal {
        bytes memory sig = signOffer(b, QUOTER_KEY);
        vm.expectRevert(err);
        vm.prank(buyer);
        desk.cashOut(b, sig);
    }

    function expectBuyRevert(OptionsDesk.Quote memory q, bytes4 err) internal {
        bytes memory sig = sign(q, QUOTER_KEY);
        vm.expectRevert(err);
        vm.prank(q.buyer);
        desk.buy(q, sig);
    }

    /// Publishes `price` as the last round before expiry, then a later round, and settles.
    function settleAt(uint256 id, int256 price) internal returns (uint256) {
        uint256 expiry = desk.getOption(id).expiry;
        feed.push(price, expiry - 1);
        uint80 round = feed.last();
        feed.push(price * 2, expiry + 1);
        vm.warp(expiry + 2);
        return desk.settle(id, one(round));
    }
}

contract OptionsDeskTest is Fixture {
    function test_winningCallPaysTheMove() public {
        uint256 id = buy(quote(true));
        assertEq(desk.locked(), 500e6);
        uint256 before = usd.balanceOf(buyer);
        assertEq(settleAt(id, 53_000e8), 210e6); // 0.07 * $3,000
        assertEq(usd.balanceOf(buyer) - before, 210e6);
        assertEq(desk.settlementPrice(id), 53_000e8);
        assertEq(desk.locked(), 0);
        assertEq(desk.lockedIn(0), 0);
    }

    function test_winningPutPaysTheMove() public {
        assertEq(settleAt(buy(quote(false)), 47_000e8), 210e6);
    }

    function test_losingOptionPaysNothing() public {
        assertEq(settleAt(buy(quote(true)), 49_000e8), 0);
        assertEq(desk.freeReserve(), 10_100e6);
    }

    function test_payoutIsCapped() public {
        assertEq(settleAt(buy(quote(true)), 90_000e8), 500e6);
    }

    function test_cannotSettleTwice() public {
        uint256 id = buy(quote(true));
        settleAt(id, 53_000e8);
        vm.expectRevert(OptionsDesk.AlreadyClosed.selector);
        desk.settle(id, one(2));
    }

    function test_cannotSettleEarly() public {
        OptionsDesk.Quote memory q = quote(true);
        uint256 id = buy(q);
        vm.warp(q.expiry);
        vm.expectRevert(OptionsDesk.NotExpired.selector);
        desk.settle(id, one(1));
    }

    function test_quoteChecks() public {
        OptionsDesk.Quote memory q = quote(true);
        bytes memory bad = sign(q, 0xBAD);
        vm.prank(buyer);
        vm.expectRevert(OptionsDesk.BadSignature.selector);
        desk.buy(q, bad);

        bytes memory good = sign(q, QUOTER_KEY);
        vm.expectRevert(OptionsDesk.NotBuyer.selector);
        desk.buy(q, good);

        q.premium = 1e6; // tampered after signing
        q.maxPayout = 5e6;
        vm.prank(buyer);
        vm.expectRevert(OptionsDesk.BadSignature.selector);
        desk.buy(q, good);

        q = quote(true);
        buy(q);
        expectBuyRevert(q, OptionsDesk.QuoteAlreadyUsed.selector);

        q = quote(true);
        vm.warp(q.deadline + 1);
        expectBuyRevert(q, OptionsDesk.QuoteExpired.selector);
    }

    /// What someone holding a stolen quoter key would try.
    function test_limitsHoldEvenForSignedQuotes() public {
        OptionsDesk.Quote memory q = quote(true);
        q.strike = 48_000e8;
        expectBuyRevert(q, OptionsDesk.BadTerms.selector);
        q = quote(false);
        q.strike = 52_000e8;
        expectBuyRevert(q, OptionsDesk.BadTerms.selector);
        q = quote(true);
        q.premium = 49e6;
        expectBuyRevert(q, OptionsDesk.OverLimit.selector);
        q = quote(true);
        q.premium = 1_000e6;
        q.maxPayout = 5_001e6;
        expectBuyRevert(q, OptionsDesk.OverLimit.selector);
        q = quote(true);
        q.expiry = block.timestamp + 30 minutes;
        expectBuyRevert(q, OptionsDesk.BadTerms.selector);
        q = quote(true);
        q.expiry = block.timestamp + 9 days;
        expectBuyRevert(q, OptionsDesk.BadTerms.selector);
        q = quote(true);
        q.marketId = 1;
        expectBuyRevert(q, OptionsDesk.MarketClosed.selector);

        for (uint256 i; i < 16; i++) {
            buy(quote(true));
        }
        expectBuyRevert(quote(true), OptionsDesk.OverLimit.selector);
    }

    function test_cannotSellMoreThanTheReserveCovers() public {
        uint256 free = desk.freeReserve();
        vm.prank(owner);
        desk.withdraw(owner, free - 300e6);
        expectBuyRevert(quote(true), OptionsDesk.ReserveTooLow.selector); // 300 + 100 < 500
        usd.mint(address(desk), 100e6);
        buy(quote(true));
    }

    function test_cashOutPaysAndFreesTheReserve() public {
        OptionsDesk.Quote memory q = quote(true);
        uint256 id = buy(q);
        uint256 before = usd.balanceOf(buyer);
        cashOut(id, 180e6);
        assertEq(usd.balanceOf(buyer) - before, 180e6);
        assertEq(desk.cashedOut(id), 180e6);
        assertEq(desk.locked(), 0);
        assertEq(desk.lockedIn(0), 0);
        expectCashOutRevert(offer(id, 180e6), OptionsDesk.AlreadyClosed.selector);
        vm.warp(q.expiry + 1);
        vm.expectRevert(OptionsDesk.AlreadyClosed.selector);
        desk.settle(id, one(1));
    }

    function test_cashOutChecks() public {
        OptionsDesk.Quote memory q = quote(true);
        uint256 id = buy(q);
        OptionsDesk.BuyBack memory b = offer(id, 90e6);
        bytes memory bad = signOffer(b, 0xBAD);
        vm.prank(buyer);
        vm.expectRevert(OptionsDesk.BadSignature.selector);
        desk.cashOut(b, bad);
        bytes memory good = signOffer(b, QUOTER_KEY);
        vm.expectRevert(OptionsDesk.NotBuyer.selector);
        desk.cashOut(b, good);
        b.amount = 91e6; // tampered after signing
        vm.prank(buyer);
        vm.expectRevert(OptionsDesk.BadSignature.selector);
        desk.cashOut(b, good);

        expectCashOutRevert(offer(id, 0), OptionsDesk.BadTerms.selector);
        expectCashOutRevert(offer(id, 500e6 + 1), OptionsDesk.BadTerms.selector);
        b = offer(id, 90e6);
        vm.warp(b.deadline + 1);
        expectCashOutRevert(b, OptionsDesk.QuoteExpired.selector);
        vm.prank(owner);
        desk.setPaused(true);
        expectCashOutRevert(offer(id, 90e6), OptionsDesk.BuyingPaused.selector);
        vm.prank(owner);
        desk.setPaused(false);
        vm.warp(q.expiry);
        expectCashOutRevert(offer(id, 90e6), OptionsDesk.AlreadyExpired.selector);
    }

    /// Someone holding a stolen quoter key cannot loop buy and cash out until the reserve is gone.
    function test_cashOutLossesAreCappedPerDay() public {
        cashOut(buy(quote(true)), 500e6); // 400 above cost
        cashOut(buy(quote(true)), 500e6); // 800
        uint256 id = buy(quote(true));
        expectCashOutRevert(offer(id, 301e6), OptionsDesk.OverLimit.selector);
        cashOut(id, 300e6); // exactly 1,000
        id = buy(quote(true));
        expectCashOutRevert(offer(id, 101e6), OptionsDesk.OverLimit.selector);
        cashOut(id, 99e6); // closing at a loss to the buyer is always allowed
        id = buy(quote(true));
        // The limit comes back evenly over a day, not all at once at midnight.
        vm.warp(block.timestamp + 6 hours);
        expectCashOutRevert(offer(id, 351e6), OptionsDesk.OverLimit.selector);
        cashOut(id, 350e6);
    }

    function test_stalePriceBlocksBuying() public {
        vm.warp(block.timestamp + 2 hours + 1);
        expectBuyRevert(quote(true), PriceRounds.StalePrice.selector);
    }

    function test_onlyTheRoundInForceAtExpiryCounts() public {
        OptionsDesk.Quote memory q = quote(true);
        uint256 id = buy(q);
        feed.push(51_000e8, q.expiry - 100); // round 2
        feed.push(52_000e8, q.expiry); // round 3, exactly at expiry
        vm.warp(q.expiry + 10);
        uint256 snap = vm.snapshotState();
        assertEq(desk.settle(id, one(3)), 140e6); // no later round is needed, none can change the past
        vm.revertToState(snap);
        feed.push(60_000e8, q.expiry + 5); // round 4
        vm.expectRevert(PriceRounds.WrongRound.selector); // too old
        desk.settle(id, one(2));
        vm.expectRevert(PriceRounds.WrongRound.selector); // after expiry
        desk.settle(id, one(4));
        vm.expectRevert(PriceRounds.WrongRound.selector);
        desk.settle(id, new uint80[](0));
        assertEq(desk.settle(id, one(3)), 140e6);
    }

    function test_refundWhenTheFeedDies() public {
        OptionsDesk.Quote memory q = quote(true);
        uint256 id = buy(q);
        vm.expectRevert(OptionsDesk.RefundNotReady.selector);
        desk.refund(id, one(1));
        feed.push(60_000e8, q.expiry + 1);
        vm.warp(q.expiry + 2);
        vm.expectRevert(PriceRounds.StalePrice.selector);
        desk.settle(id, one(1));
        vm.warp(q.expiry + 1 days); // a contract that replaces the feed may still turn out to have the price
        vm.expectRevert(OptionsDesk.RefundNotReady.selector);
        desk.refund(id, one(1));
        vm.warp(q.expiry + 1 days + 1);
        uint256 before = usd.balanceOf(buyer);
        desk.refund(id, one(1));
        assertEq(usd.balanceOf(buyer) - before, 100e6);
        assertEq(desk.locked(), 0);
        vm.expectRevert(OptionsDesk.AlreadyClosed.selector);
        desk.refund(id, one(1));
    }

    /// A stranger could once turn a forgotten $500 win into a $100 refund after a week.
    function test_noRefundWhileAPriceExists() public {
        OptionsDesk.Quote memory q = quote(true);
        uint256 id = buy(q);
        feed.push(90_000e8, q.expiry - 1); // round 2
        feed.push(90_000e8, q.expiry + 1);
        vm.warp(q.expiry + 30 days);
        vm.expectRevert(OptionsDesk.RefundNotReady.selector);
        desk.refund(id, one(2));
        vm.expectRevert(PriceRounds.WrongRound.selector);
        desk.refund(id, one(1));
        assertEq(desk.settle(id, one(2)), 500e6);
    }

    function test_lastResortNeedsNoFeed() public {
        OptionsDesk.Quote memory q = quote(true);
        uint256 id = buy(q);
        vm.mockCallRevert(address(feed), bytes(""), bytes("gone"));
        vm.warp(q.expiry + 30 days);
        vm.expectRevert(bytes("gone"));
        desk.refund(id, one(0));
        vm.warp(q.expiry + 30 days + 1);
        desk.refund(id, one(0));
        assertEq(desk.locked(), 0);
    }

    /// Sending too little gas must not make a working feed look dead.
    function test_aWorkingFeedCannotBeMadeToLookDead() public {
        OptionsDesk.Quote memory q = quote(true);
        uint256 id = buy(q);
        feed.push(90_000e8, q.expiry - 1);
        vm.warp(q.expiry + 31 days);
        for (uint256 gasSent = 5_000; gasSent < 250_000; gasSent += 500) {
            (bool ok,) = address(desk).call{gas: gasSent}(abi.encodeCall(desk.refund, (id, one(0))));
            assertFalse(ok);
            (ok,) = address(desk).call{gas: gasSent}(abi.encodeCall(desk.refund, (id, one(1))));
            assertFalse(ok);
            // Nor may it pass off an older price as the last one.
            (ok,) = address(desk).call{gas: gasSent}(abi.encodeCall(desk.settle, (id, one(1))));
            assertFalse(ok);
        }
        assertEq(desk.settle(id, one(2)), 500e6);
    }

    function test_limitsThatWouldOverflowAreRefused() public {
        (uint32 a, uint32 b, uint16 c, uint16 d, uint256 e, uint256 f,,) = desk.limits();
        vm.startPrank(owner);
        vm.expectRevert(Payouts.BadConfig.selector);
        desk.setLimits(OptionsDesk.Limits(a, b, c, d, e, f, type(uint256).max, 1));
        vm.expectRevert(Payouts.BadConfig.selector);
        desk.setLimits(OptionsDesk.Limits(a, b, c, d, e, f, 1, type(uint256).max));
        desk.setLimits(OptionsDesk.Limits(a, b, c, d, e, f, type(uint128).max, type(uint128).max));
        vm.stopPrank();
        buy(quote(true));
        desk.dailyUse();
    }

    function test_ownerCannotTouchLockedMoneyOrBlockPayouts() public {
        uint256 id = buy(quote(true));
        uint256 free = desk.freeReserve();
        vm.startPrank(owner);
        vm.expectRevert(OptionsDesk.ReserveTooLow.selector);
        desk.withdraw(owner, free + 1);
        desk.withdraw(owner, free);
        desk.setPaused(true);
        desk.setMarketOpen(0, false);
        vm.stopPrank();
        expectBuyRevert(quote(true), OptionsDesk.BuyingPaused.selector);
        assertEq(settleAt(id, 90_000e8), 500e6);
    }

    function test_onlyOwnerManages() public {
        OptionsDesk.Limits memory l = defaultLimits();
        bytes memory err = abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(this));
        vm.expectRevert(err);
        desk.withdraw(address(this), 1);
        vm.expectRevert(err);
        desk.addMarket(feed, 1, 1, false);
        vm.expectRevert(err);
        desk.setMarketOpen(0, false);
        vm.expectRevert(err);
        desk.setQuoter(address(this));
        vm.expectRevert(err);
        desk.setPaused(true);
        vm.expectRevert(err);
        desk.setLimits(l);
        vm.expectRevert(err);
        desk.renounceOwnership();
        vm.prank(owner);
        vm.expectRevert(Payouts.BadConfig.selector);
        desk.renounceOwnership();
        feed.setDecimals(18);
        vm.prank(owner);
        vm.expectRevert(Payouts.BadConfig.selector);
        desk.addMarket(feed, 1, 1, false);
    }

    function testFuzz_payoutNeverExceedsCap(bool isCall, uint96 strike, uint128 size, uint96 price) public {
        vm.assume(strike > 0 && size > 0 && price > 0);
        feed.push(int256(uint256(strike)), block.timestamp);
        OptionsDesk.Quote memory q = quote(isCall);
        q.strike = strike;
        q.size = size;
        uint256 id = buy(q);
        uint256 move = isCall ? (price > strike ? price - strike : 0) : (strike > price ? strike - price : 0);
        uint256 raw = (uint256(size) * move) / 1e20;
        assertEq(settleAt(id, int256(uint256(price))), raw < 500e6 ? raw : 500e6);
    }
}

/// Random buyers, prices, settlements, refunds and owner withdrawals.
contract Handler is Fixture {
    uint256[] public open;

    function buyOne(bool isCall, uint256 premium, uint256 multiple, uint256 hoursOut) external {
        OptionsDesk.Quote memory q = quote(isCall);
        (, int256 spot,,,) = feed.latestRoundData();
        q.strike = uint256(spot);
        q.premium = bound(premium, 1e6, 500e6);
        q.maxPayout = q.premium * bound(multiple, 1, 10);
        q.expiry = block.timestamp + bound(hoursOut, 1, 192) * 1 hours;
        feed.push(spot, block.timestamp);
        (,,,, uint256 cap, uint256 marketCap, uint256 daily,) = desk.limits();
        (uint256 risk,) = desk.dailyUse();
        if (risk + q.maxPayout - q.premium > daily) return;
        if (q.maxPayout > cap || desk.lockedIn(0) + q.maxPayout > marketCap) return;
        if (desk.freeReserve() + q.premium < q.maxPayout) return;
        open.push(buy(q));
    }

    function settleOne(uint256 pick, uint256 price) external {
        if (open.length == 0) return;
        pick = bound(pick, 0, open.length - 1);
        uint256 id = open[pick];
        uint256 expiry = desk.getOption(id).expiry;
        if (expiry <= block.timestamp) {
            if (block.timestamp <= expiry + 30 days) return;
            vm.mockCallRevert(address(feed), bytes(""), bytes("gone"));
            desk.refund(id, one(0));
            vm.clearMockedCalls();
        } else {
            settleAt(id, int256(bound(price, 1e8, 200_000e8)));
        }
        _drop(pick);
    }

    function cashOutOne(uint256 pick, uint256 amount) external {
        if (open.length == 0) return;
        pick = bound(pick, 0, open.length - 1);
        OptionsDesk.Option memory o = desk.getOption(open[pick]);
        if (block.timestamp >= o.expiry) return;
        (,,,,,,, uint256 cap) = desk.limits();
        (, uint256 loss) = desk.dailyUse();
        uint256 most = o.premium + cap - loss;
        cashOut(open[pick], bound(amount, 1, most < o.maxPayout ? most : o.maxPayout));
        _drop(pick);
    }

    function wait_(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 20 days));
    }

    function withdraw(uint256 amount) external {
        amount = bound(amount, 0, desk.freeReserve());
        vm.prank(owner);
        desk.withdraw(owner, amount);
    }

    function deposit(uint256 amount) external {
        usd.mint(address(desk), bound(amount, 0, 5_000e6));
    }

    function _drop(uint256 pick) private {
        open[pick] = open[open.length - 1];
        open.pop();
    }

    function sums() external view returns (uint256 owed, uint256 locked, uint256 balance) {
        for (uint256 i; i < open.length; i++) {
            owed += desk.getOption(open[i]).maxPayout;
        }
        return (owed, desk.locked(), usd.balanceOf(address(desk)));
    }
}

contract OptionsDeskInvariants is Test {
    Handler handler;

    function setUp() public {
        handler = new Handler();
        handler.setUp();
        bytes4[] memory s = new bytes4[](6);
        s[0] = Handler.buyOne.selector;
        s[1] = Handler.settleOne.selector;
        s[2] = Handler.wait_.selector;
        s[3] = Handler.withdraw.selector;
        s[4] = Handler.deposit.selector;
        s[5] = Handler.cashOutOne.selector;
        targetSelector(FuzzSelector(address(handler), s));
        targetContract(address(handler));
    }

    function invariant_everyOpenOptionIsFullyBacked() public view {
        (uint256 owed, uint256 locked, uint256 balance) = handler.sums();
        assertEq(owed, locked);
        assertGe(balance, locked);
    }
}
