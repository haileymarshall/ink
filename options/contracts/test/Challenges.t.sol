// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Challenges} from "../src/Challenges.sol";
import {TestDollar, TestFeed} from "./OptionsDesk.t.sol";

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
        bets = new Challenges(IERC20(address(usd)), owner, 1e6, 500e6, 0);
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

    /// Accepts at the current time and locks in `price` five seconds later.
    function startAt(uint256 id, int256 price) internal {
        join(id);
        feed.push(price, block.timestamp + 5);
        vm.warp(block.timestamp + 6);
        bets.start(id, feed.last());
    }

    function endAt(uint256 id, int256 price) internal {
        uint256 end = bets.endsAt(id);
        feed.push(price, end - 10);
        uint80 round = feed.last();
        feed.push(price * 3, end + 1);
        vm.warp(end + 2);
        bets.finish(id, round);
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
        vm.expectRevert(Challenges.BadConfig.selector);
        bets.setTerms(1e6, 500e6, 501);
    }

    function test_onlyTheFirstPriceAfterAcceptingStartsTheBet() public {
        uint256 id = create(true);
        vm.expectRevert(Challenges.WrongStatus.selector);
        bets.start(id, 1);
        feed.push(101e8, block.timestamp); // round 2, same second as accepting
        join(id);
        feed.push(102e8, block.timestamp + 5); // round 3
        feed.push(103e8, block.timestamp + 9); // round 4
        vm.warp(block.timestamp + 10);
        vm.expectRevert(Challenges.WrongRound.selector);
        bets.start(id, 2);
        vm.expectRevert(Challenges.WrongRound.selector);
        bets.start(id, 4);
        vm.expectRevert(Challenges.WrongRound.selector);
        bets.start(id, 5);
        bets.start(id, 3);
        assertEq(bets.getChallenge(id).startPrice, 102e8);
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
        bets.finish(id, 4);
        vm.warp(end + 5);
        vm.expectRevert(Challenges.WrongRound.selector); // no later round yet
        bets.finish(id, 4);
        feed.push(50e8, end + 5); // round 5
        vm.expectRevert(Challenges.WrongRound.selector);
        bets.finish(id, 3);
        vm.expectRevert(Challenges.WrongRound.selector);
        bets.finish(id, 5);
        bets.finish(id, 4);
        assertEq(bets.getChallenge(id).winner, ann);
        vm.expectRevert(Challenges.WrongStatus.selector);
        bets.finish(id, 4);
        vm.warp(end + 2 days);
        vm.expectRevert(Challenges.WrongStatus.selector);
        bets.refund(id);
    }

    function test_refundWhenNoPriceArrives() public {
        uint256 late = create(true);
        join(late);
        uint256 dead = create(true);
        startAt(dead, 100e8); // also the first round after `late`
        uint256 unstarted = create(true);
        join(unstarted);
        feed.push(100e8, block.timestamp + 11 minutes);
        vm.warp(block.timestamp + 12 minutes);
        uint80 round = feed.last();
        vm.expectRevert(Challenges.StalePrice.selector);
        bets.start(unstarted, round);

        uint256 end = bets.endsAt(unstarted);
        vm.warp(end + 1 days);
        vm.expectRevert(Challenges.RefundNotReady.selector);
        bets.refund(unstarted);
        vm.warp(end + 1 days + 1);
        bets.refund(unstarted);
        bets.refund(dead);
        bets.refund(late);
        assertEq(usd.balanceOf(ann), 1_000_000e6);
        assertEq(usd.balanceOf(ben), 1_000_000e6);
    }

    function test_staleFinalPriceIsRefused() public {
        vm.prank(ann);
        uint256 id = bets.create(0, true, 20e6, 1 days, 1 days, address(0));
        startAt(id, 100e8);
        uint80 round = feed.last();
        uint256 end = bets.endsAt(id);
        feed.push(120e8, end + 1);
        vm.warp(end + 2);
        vm.expectRevert(Challenges.StalePrice.selector);
        bets.finish(id, round);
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
        bets.create(0, true, 20e6, 5 minutes - 1, 1 days, address(0));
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
        feed.push(100e8, block.timestamp + 5);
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
    }
}

/// Random bets, joins, cancels, prices, finishes and refunds.
contract ChallengeHandler is ChallengeFixture {
    uint256[] public live;
    uint256 public held;

    function open(bool up, uint256 stake, uint256 duration) external {
        stake = bound(stake, 1e6, 500e6);
        vm.prank(ann);
        live.push(bets.create(0, up, uint96(stake), uint32(bound(duration, 5 minutes, 8 days)), 1 days, address(0)));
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
            if (block.timestamp <= end + 1 days) vm.warp(end + 1 days + 1);
            bets.refund(id);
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
