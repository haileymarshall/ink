// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {TestFeed, TestFeedHub} from "../src/TestFeedHub.sol";

contract TestFeedHubTest is Test {
    function test_onlyTheOwnerPublishes() public {
        TestFeedHub hub = new TestFeedHub();
        TestFeed[] memory feeds = new TestFeed[](2);
        feeds[0] = hub.create("SOL / USD");
        feeds[1] = hub.create("XRP / USD");
        int192[] memory prices = new int192[](2);
        (prices[0], prices[1]) = (58e8, 76e6);
        hub.publish(feeds, prices);

        vm.warp(block.timestamp + 60);
        prices[0] = 59e8;
        hub.publish(feeds, prices);
        (uint80 id, int256 answer,, uint256 at,) = feeds[0].latestRoundData();
        assertEq(id, 2);
        assertEq(answer, 59e8);
        assertEq(at, block.timestamp);
        (, answer,, at,) = feeds[0].getRoundData(1);
        assertEq(answer, 58e8);
        (,,, at,) = feeds[0].getRoundData(3);
        assertEq(at, 0);

        vm.expectRevert();
        feeds[0].push(1);
        vm.prank(address(0xBEEF));
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(0xBEEF)));
        hub.publish(feeds, prices);
    }

    function test_refusesRealNetworks() public {
        vm.chainId(57073);
        vm.expectRevert("test networks only");
        new TestFeedHub();
    }
}
