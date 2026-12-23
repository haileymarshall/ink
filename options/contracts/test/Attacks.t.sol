// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Challenges} from "../src/Challenges.sol";
import {OptionsDesk} from "../src/OptionsDesk.sol";
import {IPriceFeed, PriceRounds} from "../src/PriceRounds.sol";
import {Fixture, TestDollar, one} from "./OptionsDesk.t.sol";

/// Same rule as Circle's and Tether's tokens: no transfer from or to a listed address.
contract BlacklistDollar is TestDollar {
    mapping(address => bool) public listed;

    function list(address who, bool on) external {
        listed[who] = on;
    }

    function _update(address from, address to, uint256 v) internal override {
        require(!listed[from] && !listed[to], "Blacklistable: account is blacklisted");
        super._update(from, to, v);
    }
}

/// A Chainlink proxy: round id = phase << 64 | number. Missing rounds are all zeros, as on Ink.
contract PhaseFeed is IPriceFeed {
    struct R {
        int256 answer;
        uint256 observedAt;
        uint256 at;
    }

    uint8 public constant decimals = 8;
    uint80 public phase = 1;
    mapping(uint80 => R[]) private _rounds;

    function setPhase(uint80 p) external {
        phase = p;
    }

    function push(uint80 p, int256 answer, uint256 at) external returns (uint80) {
        return pushObserved(p, answer, at, at);
    }

    function pushObserved(uint80 p, int256 answer, uint256 observedAt, uint256 at) public returns (uint80) {
        _rounds[p].push(R(answer, observedAt, at));
        return (p << 64) | uint80(_rounds[p].length);
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return getRoundData((phase << 64) | uint80(_rounds[phase].length));
    }

    function getRoundData(uint80 id) public view returns (uint80, int256, uint256, uint256, uint80) {
        uint80 p = id >> 64;
        uint256 n = uint64(id);
        require(p != 0 && p <= phase, "no such phase");
        if (n == 0 || n > _rounds[p].length) return (p << 64, 0, 0, 0, p << 64);
        R memory r = _rounds[p][n - 1];
        return (id, r.answer, r.observedAt, r.at, id);
    }
}

/// Chainlink's network status feed: 0 is up, 1 is down.
contract SequencerFeed is IPriceFeed {
    uint8 public constant decimals = 0;
    int256 public down;
    uint256 public since = 1;

    function set(int256 down_, uint256 since_) external {
        (down, since) = (down_, since_);
    }

    function latestRoundData() public view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, down, since, since, 1);
    }

    function getRoundData(uint80) external view returns (uint80, int256, uint256, uint256, uint80) {
        return latestRoundData();
    }
}

contract ChallengeAttacks is Test {
    BlacklistDollar usd;
    PhaseFeed feed;
    SequencerFeed sequencer;
    Challenges bets;
    address ann = makeAddr("ann");
    address ben = makeAddr("ben");
    uint256 constant T0 = 1_800_000_000;
    uint80 constant P2 = 2 << 64;

    function setUp() public {
        vm.warp(T0);
        usd = new BlacklistDollar();
        feed = new PhaseFeed();
        sequencer = new SequencerFeed();
        feed.push(1, 100e8, T0 - 60);
        bets = new Challenges(IERC20(address(usd)), address(this), sequencer, 1e6, 500e6, 0);
        bets.addMarket(feed, 25 hours);
        for (uint256 i; i < 2; i++) {
            address who = i == 0 ? ann : ben;
            usd.mint(who, 1_000e6);
            vm.prank(who);
            usd.approve(address(bets), type(uint256).max);
        }
    }

    function _bet(uint32 duration) private returns (uint256 id) {
        vm.prank(ann);
        id = bets.create(0, true, 500e6, duration, 1 days, address(0));
        vm.prank(ben);
        bets.accept(id);
    }

    function _two(uint80 a, uint80 b) private pure returns (uint80[] memory rounds) {
        rounds = new uint80[](2);
        (rounds[0], rounds[1]) = (a, b);
    }

    function test_aBlacklistedPlayerCannotFreezeTheOtherStake() public {
        uint256 id = _bet(1 hours);
        usd.list(ben, true);
        vm.warp(T0 + 75 minutes + 1);
        bets.refund(id, one((1 << 64) + 1));
        assertEq(usd.balanceOf(ann), 1_000e6);
        assertEq(bets.owed(ben), 500e6);
        vm.expectRevert("Blacklistable: account is blacklisted");
        bets.claim(ben);
        // He can have it sent elsewhere, and nobody else can.
        uint256 snap = vm.snapshotState();
        address other = makeAddr("other");
        bets.claimTo(other);
        assertEq(usd.balanceOf(other), 0);
        vm.prank(ben);
        bets.claimTo(other);
        assertEq(usd.balanceOf(other), 500e6);
        assertEq(bets.owedTotal(), 0);
        vm.revertToState(snap);
        usd.list(ben, false);
        bets.claim(ben);
        assertEq(usd.balanceOf(ben), 1_000e6);
        bets.claim(ben); // nothing left
        assertEq(usd.balanceOf(ben), 1_000e6);
        assertEq(bets.owedTotal(), 0);
    }

    /// While an old and a new Chainlink contract both publish, only the bet's own phase counts.
    function test_nobodyPicksThePriceDuringAPhaseChange() public {
        uint256 id = _bet(1 hours);
        bets.start(id, feed.push(1, 100e8, T0 + 40));
        uint256 end = bets.endsAt(id);
        feed.push(2, 100e8, T0 + 50);
        feed.setPhase(2);
        uint80 oldRound = feed.push(1, 10_005e6, end - 40); // up
        feed.push(1, 10_010e6, end + 60);
        uint80 newRound = feed.push(2, 9_995e6, end - 20); // down
        feed.push(2, 9_990e6, end + 50);
        vm.warp(end + 61);
        vm.expectRevert(PriceRounds.WrongRound.selector);
        bets.finish(id, one(newRound));
        vm.expectRevert(Challenges.RefundNotReady.selector);
        bets.refund(id, one(oldRound));
        // Offering both changes nothing: the first usable one is the answer.
        bets.finish(id, _two(oldRound, newRound));
        assertEq(bets.getChallenge(id).winner, ann);
    }

    function test_theNextPhaseCountsOnlyOnceTheOldOneIsTooOld() public {
        uint256 id = _bet(3 days);
        uint80 last = feed.push(1, 100e8, T0 + 40);
        bets.start(id, last);
        uint256 end = bets.endsAt(id);
        feed.push(2, 100e8, T0 + 1 days);
        feed.setPhase(2);
        uint80 next = feed.push(2, 90e8, end - 5);
        vm.warp(end + 1);
        vm.expectRevert(PriceRounds.StalePrice.selector);
        bets.finish(id, one(last));
        vm.expectRevert(Challenges.RefundNotReady.selector); // the second phase was left out of the proof
        bets.refund(id, one(last));
        vm.expectRevert(PriceRounds.WrongRound.selector);
        bets.finish(id, one(next));
        bets.finish(id, _two(last, next));
        assertEq(bets.getChallenge(id).winner, ben);
    }

    function test_refundNeedsEveryPhaseToBeUnusable() public {
        uint256 id = _bet(3 days);
        uint80 last = feed.push(1, 100e8, T0 + 40);
        bets.start(id, last);
        uint256 end = bets.endsAt(id);
        feed.setPhase(2);
        feed.push(2, 90e8, end + 5); // the new contract published nothing before the end
        vm.warp(end + 1 days + 1);
        vm.expectRevert(PriceRounds.WrongRound.selector);
        bets.refund(id, _two(last, P2 + 1));
        bets.refund(id, _two(last, P2));
        assertEq(usd.balanceOf(ann), 1_000e6);
        assertEq(usd.balanceOf(ben), 1_000e6);
    }

    /// The feed stalls and its replacement has the price, but Chainlink confirms it only hours later.
    function test_aRefundWaitsForTheReplacementFeed() public {
        uint256 id = _bet(3 days);
        uint80 last = feed.push(1, 100e8, T0 + 40);
        bets.start(id, last);
        uint256 end = bets.endsAt(id);
        uint80 next = feed.push(2, 110e8, end - 60);
        vm.warp(end + 6);
        vm.prank(ben);
        vm.expectRevert(Challenges.RefundNotReady.selector);
        bets.refund(id, one(last));
        feed.setPhase(2);
        bets.finish(id, _two(last, next));
        assertEq(bets.getChallenge(id).winner, ann);
    }

    function test_aPhaseChangeBeforeTheStartRefunds() public {
        uint256 id = _bet(1 hours);
        feed.setPhase(2);
        uint80 round = feed.push(2, 100e8, T0 + 60);
        vm.warp(T0 + 61);
        vm.expectRevert(PriceRounds.WrongRound.selector);
        bets.start(id, round);
        vm.warp(T0 + 75 minutes + 1);
        bets.refund(id, one((1 << 64) + 1));
        assertEq(usd.balanceOf(ann), 1_000e6);
    }

    /// Chainlink prices reach the network seconds after they were measured.
    function test_aPriceMeasuredBeforeAcceptingNeverStartsABet() public {
        uint256 id = _bet(15 minutes);
        uint80 early = feed.pushObserved(1, 100e8, T0 - 11, T0 + 2);
        uint80 delayed = feed.pushObserved(1, 101e8, T0 - 1, T0 + 40);
        vm.warp(T0 + 41);
        vm.expectRevert(PriceRounds.WrongRound.selector);
        bets.start(id, early);
        vm.expectRevert(PriceRounds.StalePrice.selector);
        bets.start(id, delayed);
        feed.push(1, 102e8, T0 + 50);
        vm.expectRevert(PriceRounds.WrongRound.selector); // no second chance with a later one
        bets.start(id, delayed + 1);
        vm.warp(T0 + 75 minutes + 1);
        bets.refund(id, one(early));
    }

    function test_nobodyJoinsAroundANetworkOutage() public {
        vm.prank(ann);
        uint256 id = bets.create(0, true, 500e6, 1 hours, 1 days, address(0));
        sequencer.set(1, T0 - 10);
        vm.prank(ben);
        vm.expectRevert(PriceRounds.SequencerDown.selector);
        bets.accept(id);
        sequencer.set(0, T0 - 1 hours + 1);
        vm.prank(ben);
        vm.expectRevert(PriceRounds.SequencerDown.selector);
        bets.accept(id);
        vm.warp(T0 + 1);
        vm.prank(ben);
        bets.accept(id);
    }
}

contract DeskAttacks is Fixture {
    /// $100 at risk per sale, always won by the thief: the most a stolen quoter key can do.
    function test_aStolenQuoterKeyIsLimitedPerDay() public {
        usd.mint(address(desk), 490_000e6);
        uint256 before = usd.balanceOf(buyer);
        uint256 until = block.timestamp + 1 days;
        while (block.timestamp < until) {
            OptionsDesk.Quote memory q = quote(true);
            q.strike = uint256(SPOT) * 98 / 100;
            q.size = 1_000e18;
            q.premium = 500e6;
            q.maxPayout = 5_000e6;
            q.expiry = block.timestamp + 1 hours;
            (uint256 risk,) = desk.dailyUse();
            if (risk + 4_500e6 > 20_000e6) {
                expectBuyRevert(q, OptionsDesk.OverLimit.selector);
                vm.warp(block.timestamp + 1 hours);
                feed.push(SPOT, block.timestamp);
                continue;
            }
            settleAt(buy(q), SPOT);
            feed.push(SPOT, block.timestamp);
        }
        uint256 taken = usd.balanceOf(buyer) - before;
        assertGt(taken, 20_000e6);
        assertLe(taken, 40_000e6); // the limit at once, plus what comes back in a day
    }

    /// The buyer used to be able to read the settlement price before buying.
    function test_stockOptionsCannotEndWhileTheMarketIsClosed() public {
        vm.prank(owner);
        uint256 stock = desk.addMarket(feed, 1 hours, 1 hours, true);
        uint256 monday = 1_800_273_600; // 18 January 2027, 12:00 UTC
        vm.warp(monday);
        feed.push(SPOT, monday);
        OptionsDesk.Quote memory q = quote(false);
        q.marketId = stock;
        uint256[6] memory closed = [
            monday + 5 days + 4 hours, // Saturday
            monday + 6 days + 4 hours, // Sunday
            monday + 1 days + 3 hours - 1,
            monday + 1 days + 8 hours + 1,
            monday + 4 days + 9 hours, // Friday 21:00
            monday + 1 days
        ];
        for (uint256 i; i < closed.length; i++) {
            q.expiry = closed[i];
            expectBuyRevert(q, OptionsDesk.BadTerms.selector);
        }
        uint256[3] memory open = [monday + 1 days + 3 hours, monday + 4 days + 8 hours, monday + 7 days + 5 hours];
        for (uint256 i; i < open.length; i++) {
            q.expiry = open[i];
            q.nonce++;
            buy(q);
        }
        vm.warp(monday + 1 hours + 1); // the feed has gone quiet
        q.nonce++;
        q.deadline = block.timestamp;
        expectBuyRevert(q, PriceRounds.StalePrice.selector);
    }

    function test_noSalesOrCashOutsAroundANetworkOutage() public {
        SequencerFeed sequencer = new SequencerFeed();
        desk = new OptionsDesk(IERC20(address(usd)), owner, vm.addr(QUOTER_KEY), sequencer, defaultLimits());
        vm.prank(owner);
        desk.addMarket(feed, 2 hours, 2 hours, false);
        usd.mint(address(desk), 10_000e6);
        vm.prank(buyer);
        usd.approve(address(desk), type(uint256).max);
        uint256 id = buy(quote(true));
        sequencer.set(1, block.timestamp);
        expectBuyRevert(quote(true), PriceRounds.SequencerDown.selector);
        expectCashOutRevert(offer(id, 90e6), PriceRounds.SequencerDown.selector);
        sequencer.set(0, block.timestamp);
        expectBuyRevert(quote(true), PriceRounds.SequencerDown.selector);
        assertEq(settleAt(id, 90_000e8), 500e6); // payouts never wait for it
    }

    function _phaseMarket() private returns (PhaseFeed f, uint256 id, uint256 expiry) {
        f = new PhaseFeed();
        f.push(1, SPOT, block.timestamp);
        vm.prank(owner);
        uint256 m = desk.addMarket(f, 2 hours, 2 hours, false);
        OptionsDesk.Quote memory q = quote(true);
        q.marketId = m;
        return (f, buy(q), q.expiry);
    }

    function test_nobodyPicksThePriceDuringAPhaseChange() public {
        (PhaseFeed f, uint256 id, uint256 expiry) = _phaseMarket();
        f.setPhase(2);
        uint80 a = f.push(1, 53_000e8, expiry - 5);
        f.push(1, 53_000e8, expiry + 5);
        uint80 b = f.push(2, 49_990e8, expiry - 9);
        f.push(2, 49_990e8, expiry + 9);
        vm.warp(expiry + 10);
        vm.expectRevert(PriceRounds.WrongRound.selector);
        desk.settle(id, one(b));
        assertEq(desk.settle(id, one(a)), 210e6);
    }

    /// The option may settle at the old contract's last price, so nobody gets to choose the live one instead.
    function test_noEarlyCloseAfterAPhaseChange() public {
        (PhaseFeed f, uint256 id, uint256 expiry) = _phaseMarket();
        uint80 last = f.push(1, 52_000e8, expiry - 1 hours);
        f.setPhase(2);
        f.push(2, 40_000e8, block.timestamp);
        expectCashOutRevert(offer(id, 90e6), OptionsDesk.FeedChanged.selector);
        vm.warp(expiry + 1);
        desk.settle(id, one(last));
    }

    /// The old contract stops just before expiry and the new one starts just after. The win used to be lost.
    function test_aWinSurvivesACleanPhaseChange() public {
        (PhaseFeed f, uint256 id, uint256 expiry) = _phaseMarket();
        uint80 last = f.push(1, 90_000e8, expiry - 60);
        f.setPhase(2);
        f.push(2, 90_000e8, expiry + 60);
        vm.warp(expiry + 61);
        vm.expectRevert(OptionsDesk.RefundNotReady.selector);
        desk.refund(id, one(last));
        assertEq(desk.settle(id, one(last)), 500e6);
    }

    function test_aBlacklistedBuyerDoesNotHoldTheReserve() public {
        BlacklistDollar dollar = new BlacklistDollar();
        usd = dollar;
        desk =
            new OptionsDesk(IERC20(address(usd)), owner, vm.addr(QUOTER_KEY), IPriceFeed(address(0)), defaultLimits());
        vm.prank(owner);
        desk.addMarket(feed, 2 hours, 2 hours, false);
        usd.mint(address(desk), 400e6);
        usd.mint(buyer, 100e6);
        vm.prank(buyer);
        usd.approve(address(desk), type(uint256).max);
        uint256 id = buy(quote(true));
        dollar.list(buyer, true);
        assertEq(settleAt(id, 53_000e8), 210e6);
        assertEq(desk.locked(), 0);
        assertEq(desk.owed(buyer), 210e6);
        assertEq(desk.freeReserve(), 290e6); // everything except what the buyer is owed
        vm.prank(owner);
        vm.expectRevert(OptionsDesk.ReserveTooLow.selector);
        desk.withdraw(owner, 290e6 + 1);
        dollar.list(buyer, false);
        desk.claim(buyer);
        assertEq(usd.balanceOf(buyer), 210e6);
        assertEq(desk.freeReserve(), 290e6);
    }
}
