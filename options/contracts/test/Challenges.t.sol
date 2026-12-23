// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Challenges} from "../src/Challenges.sol";
import {Payouts} from "../src/Payouts.sol";
import {IPriceFeed, PriceRounds} from "../src/PriceRounds.sol";
import {TestDollar, TestFeed, one} from "./OptionsDesk.t.sol";

abstract contract ChallengeFixture is Test {
    TestDollar usd;
    TestFeed feed;
    Challenges bets;
    address owner = makeAddr("owner");
    address ann = makeAddr("ann");
    address ben = makeAddr("ben");

    function setUp() public virtual {
        vm.warp(1_800_000_000);
        usd = new TestDollar();
        feed = new TestFeed();
        feed.push(100e8, block.timestamp - 60);
        bets = new Challenges(IERC20(address(usd)), owner, IPriceFeed(address(0)), 1e6, 500e6, 0);
        vm.prank(owner);
        bets.addMarket(feed, 1 hours);
        for (uint256 i; i < 2; i++) {
            address who = i == 0 ? ann : ben;
            usd.mint(who, 1_000_000e6);
            vm.prank(who);
            usd.approve(address(bets), type(uint256).max);
        }
    }

    function create(bool up) internal returns (uint256) {
        vm.prank(ann);
        return bets.create(0, up, 20e6, 1 hours, 1 days, address(0));
    }

    function join(uint256 id) internal {
        vm.prank(ben);
        bets.accept(id);
    }

    /// Accepts at the current time and locks in `price` as soon as that is allowed.
    function startAt(uint256 id, int256 price) internal {
        join(id);
        feed.push(price, block.timestamp + 31);
        vm.warp(block.timestamp + 32);
        bets.start(id, feed.last());
    }

    function endAt(uint256 id, int256 price) internal {
        uint256 end = bets.endsAt(id);
        feed.push(price, end - 10);
        uint80 round = feed.last();
        feed.push(price * 3, end + 1);
        vm.warp(end + 2);
        bets.finish(id, one(round));
    }

    function status(uint256 id) internal view returns (uint8) {
        return uint8(bets.getChallenge(id).status);
    }
}

contract ChallengesTest is ChallengeFixture {
    function test_winnerTakesBothStakes() public {
        for (uint256 i; i < 4; i++) {
            bool makerUp = i % 2 == 0;
            bool rises = i < 2;
            uint256 a = usd.balanceOf(ann);
            uint256 b = usd.balanceOf(ben);
            uint256 id = create(makerUp);
            startAt(id, 100e8);
            endAt(id, rises ? int256(101e8) : int256(99e8));
            bool makerWins = makerUp == rises;
            assertEq(usd.balanceOf(ann), makerWins ? a + 20e6 : a - 20e6);
            assertEq(usd.balanceOf(ben), makerWins ? b - 20e6 : b + 20e6);
            assertEq(bets.getChallenge(id).winner, makerWins ? ann : ben);
            assertEq(usd.balanceOf(address(bets)), 0);
        }
    }

    function test_tieReturnsBothStakes() public {
        uint256 id = create(true);
        startAt(id, 100e8);
        endAt(id, 100e8);
        assertEq(status(id), uint8(Challenges.Status.Refunded));
        assertEq(usd.balanceOf(ann), 1_000_000e6);
        assertEq(usd.balanceOf(ben), 1_000_000e6);
    }

    function test_feeIsFixedWhenTheBetIsCreated() public {
        vm.prank(owner);
        bets.setTerms(1e6, 500e6, 200);
        uint256 id = create(true);
        vm.prank(owner);
        bets.setTerms(1e6, 500e6, 500);
        startAt(id, 100e8);
        endAt(id, 200e8);
        assertEq(usd.balanceOf(ann), 1_000_000e6 - 20e6 + 39.2e6);
        assertEq(bets.fees(), 0.8e6);
        vm.prank(owner);
        bets.withdrawFees(owner);
        assertEq(usd.balanceOf(owner), 0.8e6);
        vm.prank(owner);
        vm.expectRevert(Payouts.BadConfig.selector);
        bets.setTerms(1e6, 500e6, 501);
    }

    function test_onlyTheFirstPriceAfterTheMarginStartsTheBet() public {
        uint256 id = create(true);
        vm.expectRevert(Challenges.WrongStatus.selector);
        bets.start(id, 1);
        join(id);
        uint256 joined = block.timestamp;
        feed.push(102e8, joined + 30); // round 2, may still show the market as it was before
        feed.push(103e8, joined + 31); // round 3
        feed.push(104e8, joined + 40); // round 4
        vm.warp(joined + 50);
        uint80[4] memory wrong = [uint80(0), 2, 4, 5];
        for (uint256 i; i < 4; i++) {
            vm.expectRevert(PriceRounds.WrongRound.selector);
            bets.start(id, wrong[i]);
        }
        bets.start(id, 3);
        assertEq(bets.getChallenge(id).startPrice, 103e8);
        assertEq(bets.endsAt(id), joined + 31 + 1 hours, "runs its full length from the starting price");
        vm.expectRevert(Challenges.WrongStatus.selector);
        bets.start(id, 3);
    }

    function test_onlyThePriceInForceAtTheEndCounts() public {
        uint256 id = create(true);
        startAt(id, 100e8); // round 2
        uint256 end = bets.endsAt(id);
        feed.push(101e8, end - 100); // round 3
        feed.push(102e8, end); // round 4
        vm.warp(end);
        vm.expectRevert(Challenges.NotExpired.selector);
        bets.finish(id, one(4));
        vm.warp(end + 5);
        feed.push(50e8, end + 5); // round 5
        vm.expectRevert(PriceRounds.WrongRound.selector);
        bets.finish(id, one(3));
        vm.expectRevert(PriceRounds.WrongRound.selector);
        bets.finish(id, one(5));
        vm.expectRevert(PriceRounds.WrongRound.selector);
        bets.finish(id, new uint80[](0));
        bets.finish(id, one(4));
        assertEq(bets.getChallenge(id).winner, ann);
        vm.expectRevert(Challenges.WrongStatus.selector);
        bets.finish(id, one(4));
        vm.warp(end + 60 days);
        vm.expectRevert(Challenges.WrongStatus.selector);
        bets.refund(id, one(4));
    }

    /// Such a bet used to hold both stakes for its whole length and a day more.
    function test_aBetThatNeverStartsIsRefundedAtOnce() public {
        vm.prank(ann);
        uint256 id = bets.create(0, true, 20e6, 8 days, 1 days, address(0));
        join(id); // after round 1
        uint256 joined = block.timestamp;
        vm.warp(joined + 75 minutes);
        vm.expectRevert(Challenges.RefundNotReady.selector);
        bets.refund(id, one(1));
        vm.warp(joined + 75 minutes + 1);
        uint256 snap = vm.snapshotState();
        bets.refund(id, one(1)); // nothing published at all
        assertEq(usd.balanceOf(ann), 1_000_000e6);
        assertEq(usd.balanceOf(ben), 1_000_000e6);
        vm.revertToState(snap);
        feed.push(100e8, block.timestamp); // too late
        vm.expectRevert(PriceRounds.StalePrice.selector);
        bets.start(id, 2);
        bets.refund(id, one(1));
        assertEq(status(id), uint8(Challenges.Status.Refunded));
    }

    function test_noRefundForABetThatCanStart() public {
        uint256 id = create(true);
        join(id);
        feed.push(100e8, block.timestamp + 40);
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(Challenges.RefundNotReady.selector);
        bets.refund(id, one(1));
        vm.expectRevert(PriceRounds.WrongRound.selector); // hiding the round that would start it
        bets.refund(id, one(2));
        bets.start(id, 2);
    }

    /// The loser could once cancel a lost bet a day after it ended.
    function test_noRefundWhileAFinalPriceExists() public {
        uint256 id = create(true);
        startAt(id, 100e8);
        uint256 end = bets.endsAt(id);
        feed.push(120e8, end - 10); // round 3
        feed.push(121e8, end + 10);
        vm.warp(end + 30 days);
        vm.expectRevert(Challenges.RefundNotReady.selector);
        bets.refund(id, one(3));
        vm.expectRevert(PriceRounds.WrongRound.selector);
        bets.refund(id, one(2));
        bets.finish(id, one(3));
        assertEq(bets.getChallenge(id).winner, ann);
    }

    function test_staleFinalPriceIsRefunded() public {
        vm.prank(ann);
        uint256 id = bets.create(0, true, 20e6, 1 days, 1 days, address(0));
        startAt(id, 100e8);
        uint80 round = feed.last();
        uint256 end = bets.endsAt(id);
        vm.expectRevert(Challenges.RefundNotReady.selector);
        bets.refund(id, one(round));
        feed.push(120e8, end + 1);
        vm.warp(end + 2);
        vm.expectRevert(PriceRounds.StalePrice.selector);
        bets.finish(id, one(round));
        vm.warp(end + 1 days); // a contract that replaces the feed may still turn out to have the price
        vm.expectRevert(Challenges.RefundNotReady.selector);
        bets.refund(id, one(round));
        vm.warp(end + 1 days + 1);
        bets.refund(id, one(round));
        assertEq(usd.balanceOf(ann), 1_000_000e6);
    }

    /// A price too large to store would once have been cut down to a small one.
    function test_anAbsurdPriceDecidesNothing() public {
        uint256 id = create(true);
        join(id);
        uint256 at = block.timestamp + 40;
        feed.push(int256(1 << 128) + 5, at);
        vm.warp(block.timestamp + 75 minutes + 1);
        uint80 round = feed.last();
        vm.expectRevert(PriceRounds.StalePrice.selector);
        bets.start(id, round);
        bets.refund(id, one(round - 1));
        assertEq(usd.balanceOf(ann), 1_000_000e6);
    }

    function test_lastResortNeedsNoFeed() public {
        uint256 waiting = create(true);
        join(waiting);
        uint256 running = create(true);
        startAt(running, 100e8);
        vm.mockCallRevert(address(feed), bytes(""), bytes("gone"));
        vm.warp(block.timestamp + 30 days + 2 hours);
        bets.refund(waiting, one(0));
        bets.refund(running, one(0));
        assertEq(usd.balanceOf(ann), 1_000_000e6);
        assertEq(usd.balanceOf(ben), 1_000_000e6);
    }

    function test_joiningRules() public {
        vm.prank(ann);
        uint256 invited = bets.create(0, true, 20e6, 1 hours, 1 days, owner);
        vm.prank(ben);
        vm.expectRevert(Challenges.NotInvited.selector);
        bets.accept(invited);
        uint256 id = create(true);
        vm.prank(ann);
        vm.expectRevert(Challenges.NotInvited.selector);
        bets.accept(id);
        join(id);
        vm.prank(ben);
        vm.expectRevert(Challenges.WrongStatus.selector);
        bets.accept(id);
        id = create(true);
        vm.warp(block.timestamp + 1 days + 1);
        vm.prank(ben);
        vm.expectRevert(Challenges.JoinClosed.selector);
        bets.accept(id);
    }

    function test_cancel() public {
        uint256 id = create(true);
        vm.prank(ben);
        vm.expectRevert(Challenges.NotMaker.selector);
        bets.cancel(id);
        vm.prank(ann);
        bets.cancel(id);
        assertEq(usd.balanceOf(ann), 1_000_000e6);
        vm.prank(ann);
        vm.expectRevert(Challenges.WrongStatus.selector);
        bets.cancel(id);
        id = create(true);
        vm.warp(block.timestamp + 1 days + 1);
        bets.cancel(id); // anyone, once nobody can join
        assertEq(usd.balanceOf(ann), 1_000_000e6);
        id = create(true);
        join(id);
        vm.prank(ann);
        vm.expectRevert(Challenges.WrongStatus.selector);
        bets.cancel(id);
    }

    function test_termsAreChecked() public {
        vm.startPrank(ann);
        vm.expectRevert(Challenges.BadTerms.selector);
        bets.create(0, true, 1e6 - 1, 1 hours, 1 days, address(0));
        vm.expectRevert(Challenges.BadTerms.selector);
        bets.create(0, true, 500e6 + 1, 1 hours, 1 days, address(0));
        vm.expectRevert(Challenges.BadTerms.selector);
        bets.create(0, true, 20e6, 15 minutes - 1, 1 days, address(0));
        vm.expectRevert(Challenges.BadTerms.selector);
        bets.create(0, true, 20e6, 8 days + 1, 1 days, address(0));
        vm.expectRevert(Challenges.BadTerms.selector);
        bets.create(0, true, 20e6, 1 hours, 7 days + 1, address(0));
        vm.expectRevert(Challenges.BadTerms.selector);
        bets.create(0, true, 20e6, 1 hours, 1 days, ann);
        vm.expectRevert(Challenges.MarketClosed.selector);
        bets.create(1, true, 20e6, 1 hours, 1 days, address(0));
        vm.stopPrank();
    }

    function test_pausingNeverBlocksPayouts() public {
        uint256 waiting = create(true);
        uint256 id = create(true);
        join(id);
        vm.startPrank(owner);
        bets.setPaused(true);
        bets.setMarketOpen(0, false);
        vm.stopPrank();
        vm.prank(ann);
        vm.expectRevert(Challenges.NewBetsPaused.selector);
        bets.create(0, true, 20e6, 1 hours, 1 days, address(0));
        vm.prank(ben);
        vm.expectRevert(Challenges.NewBetsPaused.selector);
        bets.accept(waiting);
        vm.prank(ann);
        bets.cancel(waiting);
        feed.push(100e8, block.timestamp + 31);
        bets.start(id, feed.last());
        endAt(id, 110e8);
        assertEq(usd.balanceOf(ann), 1_000_020e6);
    }

    function test_onlyOwnerManages() public {
        bytes memory err = abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(this));
        vm.expectRevert(err);
        bets.addMarket(feed, 1);
        vm.expectRevert(err);
        bets.setMarketOpen(0, false);
        vm.expectRevert(err);
        bets.setPaused(true);
        vm.expectRevert(err);
        bets.setTerms(1, 1, 0);
        vm.expectRevert(err);
        bets.withdrawFees(address(this));
        vm.prank(owner);
        vm.expectRevert(Payouts.BadConfig.selector);
        bets.renounceOwnership();
    }
}

/// Random bets, joins, cancels, prices, finishes and refunds.
contract ChallengeHandler is ChallengeFixture {
    uint256[] public live;
    uint256 public held;

    function open(bool up, uint256 stake, uint256 duration) external {
        stake = bound(stake, 1e6, 500e6);
        vm.prank(ann);
        live.push(bets.create(0, up, uint96(stake), uint32(bound(duration, 15 minutes, 8 days)), 1 days, address(0)));
        held += stake;
    }

    function setFee(uint256 bps) external {
        vm.prank(owner);
        bets.setTerms(1e6, 500e6, uint16(bound(bps, 0, 500)));
    }

    function step(uint256 pick, uint256 price, bool stop) external {
        if (live.length == 0) return;
        pick = bound(pick, 0, live.length - 1);
        uint256 id = live[pick];
        Challenges.Challenge memory c = bets.getChallenge(id);
        int256 p = int256(bound(price, 95e8, 105e8));
        if (c.status == Challenges.Status.Open) {
            if (stop || block.timestamp > c.joinBy) {
                vm.prank(ann);
                bets.cancel(id);
                held -= c.stake;
                return _drop(pick);
            }
            held += c.stake;
            if (price % 3 == 0) return join(id);
            return startAt(id, p);
        }
        uint256 end = bets.endsAt(id);
        if (c.status == Challenges.Status.Accepted || block.timestamp > end) {
            uint256 from = c.status == Challenges.Status.Accepted ? c.acceptedAt : end;
            if (block.timestamp <= from + 30 days + 30) vm.warp(from + 30 days + 31);
            vm.mockCallRevert(address(feed), bytes(""), bytes("gone"));
            bets.refund(id, one(0));
            vm.clearMockedCalls();
        } else {
            (,,, uint256 lastAt,) = feed.latestRoundData();
            if (lastAt > end - 10) return;
            endAt(id, p);
            if (bets.getChallenge(id).winner != address(0)) held += uint256(c.stake) * 2 * c.feeBps / 10_000;
        }
        held -= uint256(c.stake) * 2;
        _drop(pick);
    }

    function collect() external {
        held -= bets.fees();
        vm.prank(owner);
        bets.withdrawFees(owner);
    }

    function _drop(uint256 pick) private {
        live[pick] = live[live.length - 1];
        live.pop();
    }

    function sums() external view returns (uint256, uint256) {
        return (held, usd.balanceOf(address(bets)));
    }
}

contract ChallengesInvariants is Test {
    ChallengeHandler handler;

    function setUp() public {
        handler = new ChallengeHandler();
        handler.setUp();
        bytes4[] memory s = new bytes4[](4);
        s[0] = ChallengeHandler.open.selector;
        s[1] = ChallengeHandler.step.selector;
        s[2] = ChallengeHandler.setFee.selector;
        s[3] = ChallengeHandler.collect.selector;
        targetSelector(FuzzSelector(address(handler), s));
        targetContract(address(handler));
    }

    function invariant_holdsExactlyWhatItOwes() public view {
        (uint256 owed, uint256 balance) = handler.sums();
        assertEq(owed, balance);
    }
}
