// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {OptionsDesk} from "src/OptionsDesk.sol";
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

/// OptionsDesk.refund says: "An option that has one [a usable settlement price] can only be settled,
/// however long nobody does so." Thirty days after expiry it asks for no proof at all, although the
/// feed still answers and the price at expiry is on chain.
contract LastResortDeskTest is Test {
    uint256 constant T0 = 1_800_000_000;
    uint256 constant QUOTER_KEY = 0xA11CE;
    ScratchUsd usd;
    ScratchFeed feed;
    OptionsDesk desk;
    address owner = makeAddr("owner");
    address ann = makeAddr("ann");

    function setUp() public {
        vm.warp(T0);
        usd = new ScratchUsd();
        feed = new ScratchFeed();
        OptionsDesk.Limits memory l = OptionsDesk.Limits({
            minDuration: 5 minutes,
            maxDuration: 7 days,
            strikeToleranceBps: 100,
            maxPayoutMultiple: 20,
            maxPayoutPerOption: 10_000e6,
            maxLockedPerMarket: 100_000e6,
            maxDailyRisk: 50_000e6,
            maxDailyBuyBackLoss: 10_000e6
        });
        desk = new OptionsDesk(IERC20(address(usd)), owner, vm.addr(QUOTER_KEY), IPriceFeed(address(0)), l);
        vm.prank(owner);
        desk.addMarket(IPriceFeed(address(feed)), 1 hours, 1 hours, false);
        usd.mint(address(desk), 100_000e6);
        usd.mint(ann, 10_000e6);
        vm.prank(ann);
        usd.approve(address(desk), type(uint256).max);
        feed.push(2000e8, T0);
    }

    function _buyCall() internal returns (uint256 id) {
        OptionsDesk.Quote memory q = OptionsDesk.Quote({
            buyer: ann,
            marketId: 0,
            isCall: true,
            strike: 2000e8,
            size: 1e18,
            expiry: T0 + 1 hours,
            premium: 100e6,
            maxPayout: 1000e6,
            deadline: T0 + 60,
            nonce: 1
        });
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(QUOTER_KEY, desk.quoteDigest(q));
        vm.prank(ann);
        id = desk.buy(q, abi.encodePacked(r, s, v));
    }

    /// The call ended worthless at a price the feed published one minute before expiry. Nobody settled it.
    /// Thirty days later the buyer must not be able to take the premium back.
    function test_aLostOptionIsNotRefundedAfterThirtyDays() public {
        uint256 id = _buyCall();
        uint80 inForce = feed.push(1900e8, T0 + 59 minutes);
        vm.warp(T0 + 1 hours + 30 days + 1);
        feed.push(1900e8, block.timestamp - 10); // the feed is alive

        uint256 before = usd.balanceOf(ann);
        vm.prank(ann);
        try desk.refund(id, new uint80[](0)) {} catch {}
        assertEq(usd.balanceOf(ann) - before, 0, "a lost option was refunded without proof");

        uint80[] memory rounds = new uint80[](1);
        rounds[0] = inForce;
        assertEq(desk.settle(id, rounds), 0, "the option settles at the price in force at expiry");
    }

    /// The call ended deep in the money (payout capped at 1000). Nobody settled it. Thirty days later the
    /// owner must not be able to close it for the 100 premium and free the other 900 for withdrawal.
    function test_aWonOptionIsNotClosedForItsPremiumAfterThirtyDays() public {
        uint256 id = _buyCall();
        uint80 inForce = feed.push(4000e8, T0 + 59 minutes);
        vm.warp(T0 + 1 hours + 30 days + 1);
        feed.push(4000e8, block.timestamp - 10);

        uint256 before = usd.balanceOf(ann);
        vm.prank(owner);
        try desk.refund(id, new uint80[](0)) {} catch {}
        assertFalse(desk.getOption(id).closed, "a won option was closed without proof");

        uint80[] memory rounds = new uint80[](1);
        rounds[0] = inForce;
        desk.settle(id, rounds);
        assertEq(usd.balanceOf(ann) - before, 1000e6, "the winner is paid in full");
    }
}
