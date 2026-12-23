// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {OptionsDesk, IPriceFeed} from "../src/OptionsDesk.sol";
import {TestFeed, TestFeedHub} from "../src/TestFeedHub.sol";

/// Adds every market after BTC and ETH, in the order server/src/config.ts lists them.
contract AddMarkets is Script {
    address constant LINK_FEED = 0xc1645c81D955681FB24Ea87a2ca2572f27c7EbFc;

    function run() external {
        require(block.chainid == 763373, "Ink Sepolia only");
        OptionsDesk desk = OptionsDesk(vm.envAddress("DESK_ADDRESS"));
        require(desk.marketCount() == 2, "markets already added");
        string[9] memory names = ["SOL", "XRP", "HYPE", "DOGE", "GOLD", "SPY", "QQQ", "NVDA", "TSLA"];
        vm.startBroadcast(vm.envUint("OPERATOR_KEY"));
        desk.addMarket(IPriceFeed(LINK_FEED), 25 hours);
        TestFeedHub hub = new TestFeedHub();
        for (uint256 i; i < names.length; i++) {
            desk.addMarket(hub.create(string.concat(names[i], " / USD (test)")), 25 hours);
        }
        vm.stopBroadcast();
        console.log("FEED_HUB=%s", address(hub));
    }
}
