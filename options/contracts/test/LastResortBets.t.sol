// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Challenges} from "src/Challenges.sol";
import {IPriceFeed} from "src/PriceRounds.sol";

contract ScratchUsd is ERC20("USD", "USD") {
    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 v) external {
        _mint(to, v);
    }
}

/// A healthy feed: one phase, rounds stamped with the block time, missing rounds are zeros.
contract ScratchFeed is IPriceFeed {
    uint8 public constant decimals = 8;
    int256[] private _answers;
    uint256[] private _at;

    function push(int256 answer, uint256 at) external returns (uint80) {
        _answers.push(answer);
        _at.push(at);
        return (uint80(1) << 64) | uint80(_answers.length);
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return getRoundData((uint80(1) << 64) | uint80(_answers.length));
    }

    function getRoundData(uint80 id) public view returns (uint80, int256, uint256, uint256, uint80) {
        uint256 n = uint64(id);
        require(id >> 64 == 1, "no such phase");
        if (n == 0 || n > _answers.length) return (uint80(1) << 64, 0, 0, 0, uint80(1) << 64);
        return (id, _answers[n - 1], _at[n - 1], _at[n - 1], id);
    }
}

/// Challenges.refund says: "A bet that has one [a usable price] can only be finished, however long
/// nobody does so." Thirty days on it asks for no proof, so the loser can void a bet that was decided.
/// Every round is pushed at the block time it is stamped with, and every call comes after the moment it
/// is about, so the test does not depend on how the proof check is repaired.
contract LastResortBetsTest is Test {
    uint256 constant T0 = 1_800_000_000;
    ScratchUsd usd;
    ScratchFeed feed;
    Challenges bets;
    address owner = makeAddr("owner");
    address ann = makeAddr("ann"); // maker, bets up
    address ben = makeAddr("ben"); // taker, bets down
    uint256 id;
    uint80 startRound;
    uint80 endRound;

    function setUp() public {
        vm.warp(T0);
        usd = new ScratchUsd();
        feed = new ScratchFeed();
        bets = new Challenges(IERC20(address(usd)), owner, IPriceFeed(address(0)), 1e6, 1000e6, 100);
        vm.prank(owner);
        bets.addMarket(IPriceFeed(address(feed)), 1 hours);
        usd.mint(ann, 100e6);
        usd.mint(ben, 100e6);
        vm.prank(ann);
        usd.approve(address(bets), type(uint256).max);
        vm.prank(ben);
        usd.approve(address(bets), type(uint256).max);
        feed.push(2000e8, T0);

        vm.prank(ann);
        id = bets.create(0, true, 100e6, 15 minutes, 1 hours, address(0));
        vm.warp(T0 + 10);
        vm.prank(ben);
        bets.accept(id);
        vm.warp(T0 + 60);
        startRound = feed.push(2000e8, T0 + 60); // first round more than 30 seconds after accepting
        vm.warp(T0 + 60 + 10 minutes);
        endRound = feed.push(2100e8, T0 + 60 + 10 minutes); // the price rose: ann won
    }

    function _thirtyDaysLater(uint256 from) internal {
        vm.warp(from + 30 days + 1 - 600);
        feed.push(2100e8, block.timestamp); // the feed is alive
        vm.warp(from + 30 days + 1);
    }

    /// Started, decided, but nobody called finish for thirty days.
    function test_theLoserCannotVoidAFinishedBetAfterThirtyDays() public {
        bets.start(id, startRound);
        assertEq(bets.endsAt(id), T0 + 60 + 15 minutes);
        _thirtyDaysLater(T0 + 60 + 15 minutes);

        vm.prank(ben);
        try bets.refund(id, new uint80[](0)) {} catch {}
        assertEq(usd.balanceOf(ben), 0, "the loser took the stake back without proof");

        uint80[] memory rounds = new uint80[](1);
        rounds[0] = endRound;
        bets.finish(id, rounds);
        assertEq(usd.balanceOf(ann), 198e6, "the winner is paid the pot less the 1% fee");
    }

    /// Accepted, a valid starting price exists, but nobody called start for thirty days.
    function test_theLoserCannotVoidAnUnstartedBetThatHasAStartPrice() public {
        _thirtyDaysLater(T0 + 10);

        vm.prank(ben);
        try bets.refund(id, new uint80[](0)) {} catch {}
        assertEq(usd.balanceOf(ben), 0, "the loser took the stake back without proof");

        bets.start(id, startRound);
        uint80[] memory rounds = new uint80[](1);
        rounds[0] = endRound;
        bets.finish(id, rounds);
        assertEq(usd.balanceOf(ann), 198e6, "the winner is paid the pot less the 1% fee");
    }
}
