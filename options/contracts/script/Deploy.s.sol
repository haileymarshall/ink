// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {OptionsDesk, IPriceFeed} from "../src/OptionsDesk.sol";

interface IMintable is IERC20 {
    function mint(address to, uint256 amount) external;
}

/// Test network only: the reserve is minted test money.
contract Deploy is Script {
    IMintable constant USD = IMintable(0x60F50F902b2E91aef7D6c700Eb22599e297fa86F);

    function run() external {
        require(block.chainid == 763373, "Ink Sepolia only");
        uint256 key = vm.envUint("OPERATOR_KEY");
        address operator = vm.addr(key);
        vm.startBroadcast(key);
        OptionsDesk desk = new OptionsDesk(
            USD,
            operator,
            operator,
            OptionsDesk.Limits({
                minDuration: 1 hours,
                maxDuration: 8 days,
                strikeToleranceBps: 200,
                maxPayoutMultiple: 6,
                maxPayoutPerOption: 1_000e6,
                maxLockedPerMarket: 25_000e6
            })
        );
        // Test feeds only promise one update a day.
        desk.addMarket(IPriceFeed(0x217bB012D0adA0A4A70b7E39DE16678bC64481f5), 25 hours);
        desk.addMarket(IPriceFeed(0xc945377750Fc635fbB18c845857451CB71FF9bF7), 25 hours);
        USD.mint(address(desk), 50_000e6);
        vm.stopBroadcast();
        console.log("DESK_ADDRESS=%s", address(desk));
    }
}
