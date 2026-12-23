// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {OptionsDesk} from "../src/OptionsDesk.sol";
import {IPriceFeed} from "../src/PriceRounds.sol";
import {one} from "./OptionsDesk.t.sol";

interface IMintable is IERC20 {
    function mint(address to, uint256 amount) external;
}

/// Runs against the real test dollar and Chainlink feeds on Ink Sepolia.
contract InkSepoliaTest is Test {
    IMintable constant USD = IMintable(0x60F50F902b2E91aef7D6c700Eb22599e297fa86F);
    IPriceFeed constant BTC = IPriceFeed(0x217bB012D0adA0A4A70b7E39DE16678bC64481f5);
    IPriceFeed constant ETH = IPriceFeed(0xc945377750Fc635fbB18c845857451CB71FF9bF7);
    uint256 constant KEY = 0xA11CE;

    function setUp() public {
        vm.createSelectFork("ink_sepolia");
    }

    function test_buyAndSettleOnRealFeeds() public {
        _roundTrip(BTC);
        _roundTrip(ETH);
    }

    struct Rounds {
        uint80 previous;
        uint256 price;
        uint256 expiry;
    }

    function _roundTrip(IPriceFeed feed) private {
        // Expire just before the newest round, so the round before it is the one in force.
        Rounds memory r = _lastTwo(feed);
        uint256 start = r.expiry - 1 hours;
        vm.warp(start);
        OptionsDesk desk = new OptionsDesk(
            USD, address(this), vm.addr(KEY), IPriceFeed(address(0)),
            OptionsDesk.Limits(1 hours, 8 days, 2_000, 10, 1_000e6, 10_000e6, 10_000e6, 1_000e6)
        );
        desk.addMarket(feed, 25 hours, 25 hours, false);
        USD.mint(address(desk), 1_000e6);
        USD.mint(address(this), 10e6);
        USD.approve(address(desk), 10e6);

        uint256 strike = (r.price * 99) / 100;
        uint256 held = USD.balanceOf(address(this)) - 10e6;
        uint256 id = _buy(
            desk,
            OptionsDesk.Quote(address(this), 0, true, strike, 0.01e18, r.expiry, 10e6, 50e6, start + 45, 1)
        );

        vm.warp(r.expiry + 2);
        uint256 expected = (0.01e18 * (r.price - strike)) / 1e20;
        assertGt(expected, 0);
        assertEq(desk.settle(id, one(r.previous)), expected);
        assertEq(desk.settlementPrice(id), r.price);
        assertEq(USD.balanceOf(address(this)) - held, expected);
    }

    function _lastTwo(IPriceFeed feed) private view returns (Rounds memory r) {
        (uint80 latest,,, uint256 updatedAt,) = feed.latestRoundData();
        (, int256 price,, uint256 previousAt,) = feed.getRoundData(latest - 1);
        r = Rounds(latest - 1, uint256(price), updatedAt - 1);
        assertGe(r.expiry, previousAt);
    }

    function _buy(OptionsDesk desk, OptionsDesk.Quote memory q) private returns (uint256) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(KEY, desk.quoteDigest(q));
        return desk.buy(q, abi.encodePacked(r, s, v));
    }
}
