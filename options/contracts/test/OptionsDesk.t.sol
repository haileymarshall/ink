// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {OptionsDesk, IPriceFeed} from "../src/OptionsDesk.sol";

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
        desk = new OptionsDesk(IERC20(address(usd)), owner, vm.addr(QUOTER_KEY), defaultLimits());
        vm.prank(owner);
        desk.addMarket(feed, 2 hours);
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
            maxLockedPerMarket: 8_000e6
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

    function expectBuyRevert(OptionsDesk.Quote memory q, bytes4 err) internal {
        bytes memory sig = sign(q, QUOTER_KEY);
        vm.expectRevert(err);
        vm.prank(q.buyer);
        desk.buy(q, sig);
    }

    /// Publishes `price` as the last round before expiry, then a later round.
    function expireAt(uint256 expiry, int256 price) internal {
        feed.push(price, expiry - 1);
        uint80 round = feed.last();
        feed.push(price * 2, expiry + 1);
        vm.warp(expiry + 2);
        desk.recordPrice(0, expiry, round);
    }
}

contract OptionsDeskTest is Fixture {
    function test_winningCallPaysTheMove() public {
        OptionsDesk.Quote memory q = quote(true);
        uint256 id = buy(q);
        assertEq(desk.locked(), 500e6);
        expireAt(q.expiry, 53_000e8);
        uint256 before = usd.balanceOf(buyer);
        assertEq(desk.settle(id), 210e6); // 0.07 * $3,000
        assertEq(usd.balanceOf(buyer) - before, 210e6);
        assertEq(desk.locked(), 0);
        assertEq(desk.lockedIn(0), 0);
    }

    function test_winningPutPaysTheMove() public {
        OptionsDesk.Quote memory q = quote(false);
        uint256 id = buy(q);
        expireAt(q.expiry, 47_000e8);
        assertEq(desk.settle(id), 210e6);
    }

    function test_losingOptionPaysNothing() public {
        OptionsDesk.Quote memory q = quote(true);
        uint256 id = buy(q);
        expireAt(q.expiry, 49_000e8);
        assertEq(desk.settle(id), 0);
        assertEq(desk.freeReserve(), 10_100e6);
    }

    function test_payoutIsCapped() public {
        OptionsDesk.Quote memory q = quote(true);
        uint256 id = buy(q);
        expireAt(q.expiry, 90_000e8);
        assertEq(desk.settle(id), 500e6);
    }

    function test_cannotSettleTwice() public {
        OptionsDesk.Quote memory q = quote(true);
        uint256 id = buy(q);
        expireAt(q.expiry, 53_000e8);
        desk.settle(id);
        vm.expectRevert(OptionsDesk.AlreadyClosed.selector);
        desk.settle(id);
    }

    function test_cannotSettleEarly() public {
        uint256 id = buy(quote(true));
        vm.expectRevert(OptionsDesk.PriceNotRecorded.selector);
        desk.settle(id);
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

        for (uint256 i; i < 16; i++) buy(quote(true));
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

    function test_stalePriceBlocksBuying() public {
        vm.warp(block.timestamp + 2 hours + 1);
        expectBuyRevert(quote(true), OptionsDesk.StalePrice.selector);
    }

    function test_onlyTheRoundInForceAtExpiryCounts() public {
        OptionsDesk.Quote memory q = quote(true);
        buy(q);
        feed.push(51_000e8, q.expiry - 100); // round 2
        feed.push(52_000e8, q.expiry); // round 3, exactly at expiry
        vm.expectRevert(OptionsDesk.NotExpired.selector);
        desk.recordPrice(0, q.expiry, 3);
        vm.warp(q.expiry + 10);
        vm.expectRevert(OptionsDesk.WrongRound.selector); // no later round yet
        desk.recordPrice(0, q.expiry, 3);
        feed.push(60_000e8, q.expiry + 5); // round 4
        vm.expectRevert(OptionsDesk.WrongRound.selector); // too old
        desk.recordPrice(0, q.expiry, 2);
        vm.expectRevert(OptionsDesk.WrongRound.selector); // after expiry
        desk.recordPrice(0, q.expiry, 4);
        desk.recordPrice(0, q.expiry, 3);
        assertEq(desk.settlementPrice(0, q.expiry), 52_000e8);
        vm.expectRevert(OptionsDesk.PriceAlreadyRecorded.selector);
        desk.recordPrice(0, q.expiry, 3);
    }

    function test_refundWhenTheFeedDies() public {
        OptionsDesk.Quote memory q = quote(true);
        uint256 id = buy(q);
        feed.push(60_000e8, q.expiry + 1);
        vm.warp(q.expiry + 7 days);
        vm.expectRevert(OptionsDesk.StalePrice.selector);
        desk.recordPrice(0, q.expiry, 1);
        vm.expectRevert(OptionsDesk.RefundNotReady.selector);
        desk.refund(id);
        vm.warp(q.expiry + 7 days + 1);
        uint256 before = usd.balanceOf(buyer);
        desk.refund(id);
        assertEq(usd.balanceOf(buyer) - before, 100e6);
        assertEq(desk.locked(), 0);
        vm.expectRevert(OptionsDesk.AlreadyClosed.selector);
        desk.refund(id);
    }

    function test_noRefundOnceAPriceExists() public {
        OptionsDesk.Quote memory q = quote(true);
        uint256 id = buy(q);
        expireAt(q.expiry, 40_000e8);
        vm.warp(q.expiry + 30 days);
        vm.expectRevert(OptionsDesk.RefundNotReady.selector);
        desk.refund(id);
    }

    function test_ownerCannotTouchLockedMoneyOrBlockPayouts() public {
        OptionsDesk.Quote memory q = quote(true);
        uint256 id = buy(q);
        uint256 free = desk.freeReserve();
        vm.startPrank(owner);
        vm.expectRevert(OptionsDesk.ReserveTooLow.selector);
        desk.withdraw(owner, free + 1);
        desk.withdraw(owner, free);
        desk.setPaused(true);
        desk.setMarketOpen(0, false);
        vm.stopPrank();
        expectBuyRevert(quote(true), OptionsDesk.BuyingPaused.selector);
        expireAt(q.expiry, 90_000e8);
        assertEq(desk.settle(id), 500e6);
    }

    function test_onlyOwnerManages() public {
        OptionsDesk.Limits memory l = defaultLimits();
        bytes memory err = abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(this));
        vm.expectRevert(err);
        desk.withdraw(address(this), 1);
        vm.expectRevert(err);
        desk.addMarket(feed, 1);
        vm.expectRevert(err);
        desk.setMarketOpen(0, false);
        vm.expectRevert(err);
        desk.setQuoter(address(this));
        vm.expectRevert(err);
        desk.setPaused(true);
        vm.expectRevert(err);
        desk.setLimits(l);
        feed.setDecimals(18);
        vm.prank(owner);
        vm.expectRevert(OptionsDesk.BadConfig.selector);
        desk.addMarket(feed, 1);
    }

    function testFuzz_payoutNeverExceedsCap(bool isCall, uint96 strike, uint128 size, uint96 price) public {
        vm.assume(strike > 0 && size > 0 && price > 0);
        feed.push(int256(uint256(strike)), block.timestamp);
        OptionsDesk.Quote memory q = quote(isCall);
        q.strike = strike;
        q.size = size;
        uint256 id = buy(q);
        expireAt(q.expiry, int256(uint256(price)));
        uint256 move = isCall ? (price > strike ? price - strike : 0) : (strike > price ? strike - price : 0);
        uint256 raw = (uint256(size) * move) / 1e20;
        assertEq(desk.settle(id), raw < 500e6 ? raw : 500e6);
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
        (,,,, uint256 cap, uint256 marketCap) = desk.limits();
        if (q.maxPayout > cap || desk.lockedIn(0) + q.maxPayout > marketCap) return;
        if (desk.freeReserve() + q.premium < q.maxPayout) return;
        open.push(buy(q));
    }

    function settleOne(uint256 pick, uint256 price) external {
        if (open.length == 0) return;
        pick = bound(pick, 0, open.length - 1);
        uint256 id = open[pick];
        uint256 expiry = desk.getOption(id).expiry;
        if (desk.settlementPrice(0, expiry) == 0) {
            if (expiry <= block.timestamp) {
                if (block.timestamp <= expiry + 7 days) return;
                desk.refund(id);
                _drop(pick);
                return;
            }
            expireAt(expiry, int256(bound(price, 1e8, 200_000e8)));
        }
        desk.settle(id);
        _drop(pick);
    }

    function wait_(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 10 days));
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
        for (uint256 i; i < open.length; i++) owed += desk.getOption(open[i]).maxPayout;
        return (owed, desk.locked(), usd.balanceOf(address(desk)));
    }
}

contract OptionsDeskInvariants is Test {
    Handler handler;

    function setUp() public {
        handler = new Handler();
        handler.setUp();
        bytes4[] memory s = new bytes4[](5);
        s[0] = Handler.buyOne.selector;
        s[1] = Handler.settleOne.selector;
        s[2] = Handler.wait_.selector;
        s[3] = Handler.withdraw.selector;
        s[4] = Handler.deposit.selector;
        targetSelector(FuzzSelector(address(handler), s));
        targetContract(address(handler));
    }

    function invariant_everyOpenOptionIsFullyBacked() public view {
        (uint256 owed, uint256 locked, uint256 balance) = handler.sums();
        assertEq(owed, locked);
        assertGe(balance, locked);
    }
}
