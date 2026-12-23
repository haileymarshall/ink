// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {OptionsDesk} from "src/OptionsDesk.sol";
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

/// A Chainlink proxy as on Ink: round id = phase << 64 | number, every phase keeps its own contract for
/// ever, missing rounds are zeros, an unknown phase reverts. A phase whose contract refuses to be read
/// ("No access", a wrong address confirmed by mistake) makes every read of that phase revert, and
/// latestRoundData too while it is the current one. The other phases stay readable.
contract PhasedProxy is IPriceFeed {
    uint8 public constant decimals = 8;
    uint16 public phaseId;
    mapping(uint16 => int256[]) private _answers;
    mapping(uint16 => uint256[]) private _at;
    mapping(uint16 => bool) public broken;

    function confirmAggregator(bool broken_) external {
        phaseId++;
        broken[phaseId] = broken_;
    }

    function push(uint16 phase, int256 answer) external returns (uint80) {
        _answers[phase].push(answer);
        _at[phase].push(block.timestamp);
        return (uint80(phase) << 64) | uint80(_answers[phase].length);
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return getRoundData((uint80(phaseId) << 64) | uint80(_answers[phaseId].length));
    }

    function getRoundData(uint80 id) public view returns (uint80, int256, uint256, uint256, uint80) {
        uint16 phase = uint16(id >> 64);
        require(phase != 0 && phase <= phaseId, "no such phase");
        require(!broken[phase], "No access");
        uint256 n = uint64(id);
        uint80 none = uint80(phase) << 64;
        if (n == 0 || n > _answers[phase].length) return (none, 0, 0, 0, none);
        return (id, _answers[phase][n - 1], _at[phase][n - 1], _at[phase][n - 1], id);
    }
}

abstract contract Base is Test {
    uint256 constant T0 = 1_800_000_000;
    uint256 constant QUOTER_KEY = 0xA11CE;
    ScratchUsd usd;
    PhasedProxy feed;
    OptionsDesk desk;
    Challenges bets;
    address owner = makeAddr("owner");
    address ann = makeAddr("ann");
    address ben = makeAddr("ben");

    function _setUp(uint32 betMaxAge) internal {
        vm.warp(T0);
        usd = new ScratchUsd();
        feed = new PhasedProxy();
        feed.confirmAggregator(false); // phase 1
        feed.push(1, 2000e8);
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
        bets = new Challenges(IERC20(address(usd)), owner, IPriceFeed(address(0)), 1e6, 1000e6, 100);
        vm.startPrank(owner);
        desk.addMarket(IPriceFeed(address(feed)), 1 hours, 1 hours, false);
        bets.addMarket(IPriceFeed(address(feed)), betMaxAge);
        vm.stopPrank();
        usd.mint(address(desk), 100_000e6);
        usd.mint(ann, 1_000e6);
        usd.mint(ben, 100e6);
        vm.startPrank(ann);
        usd.approve(address(desk), type(uint256).max);
        usd.approve(address(bets), type(uint256).max);
        vm.stopPrank();
        vm.prank(ben);
        usd.approve(address(bets), type(uint256).max);
    }

    /// Ann buys a call at 2000 for 100, paying at most 1000.
    function _buyCall(uint256 expiry) internal returns (uint256 id) {
        OptionsDesk.Quote memory q = OptionsDesk.Quote({
            buyer: ann,
            marketId: 0,
            isCall: true,
            strike: 2000e8,
            size: 1e18,
            expiry: expiry,
            premium: 100e6,
            maxPayout: 1000e6,
            deadline: T0 + 60,
            nonce: 1
        });
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(QUOTER_KEY, desk.quoteDigest(q));
        vm.prank(ann);
        id = desk.buy(q, abi.encodePacked(r, s, v));
    }

    /// Ann bets 100 on up for 15 minutes, Ben takes the other side, and the bet starts at 2000.
    function _liveBet() internal returns (uint256 id, uint80 startRound) {
        vm.prank(ann);
        id = bets.create(0, true, 100e6, 15 minutes, 1 hours, address(0));
        vm.warp(T0 + 10);
        vm.prank(ben);
        bets.accept(id);
        vm.warp(T0 + 60);
        startRound = feed.push(1, 2000e8);
        bets.start(id, startRound);
    }
}

/// OptionsDesk.refund: "An option that has one [a usable settlement price] can only be settled, however
/// long nobody does so." PriceRounds.unreadable is true as soon as latestRoundData reverts, although
/// settle and finish never call it: the rounds of the bet's own phase are still served by the proxy.
contract VoidWhileProvableTest is Base {
    function setUp() public {
        _setUp(1 hours);
    }

    /// The call ended deep in the money. Nobody settled it. The proxy's current contract then stops
    /// answering. Thirty days on the owner must not be able to close it for the 100 premium.
    function test_aWonOptionIsNotClosedForItsPremiumWhileItsPriceIsReadable() public {
        uint256 id = _buyCall(T0 + 1 hours);
        vm.warp(T0 + 59 minutes);
        uint80 inForce = feed.push(1, 4000e8);
        vm.warp(T0 + 10 days);
        feed.confirmAggregator(true); // phase 2 reverts on every read; phase 1 is untouched
        vm.warp(T0 + 1 hours + 30 days + 1);

        uint256 before = usd.balanceOf(ann);
        vm.prank(owner);
        try desk.refund(id, new uint80[](0)) {} catch {}
        assertFalse(desk.getOption(id).closed, "a won option was closed without proof");

        uint80[] memory rounds = new uint80[](1);
        rounds[0] = inForce;
        desk.settle(id, rounds);
        assertEq(usd.balanceOf(ann) - before, 1000e6, "the winner is paid in full");
    }

    /// Ann won the bet. Nobody called finish. Thirty days on Ben must not be able to void it.
    function test_theLoserCannotVoidADecidedBetWhileItsPriceIsReadable() public {
        (uint256 id,) = _liveBet(); // ends at T0 + 16 minutes
        vm.warp(T0 + 11 minutes);
        uint80 endRound = feed.push(1, 2100e8); // the price rose: ann won
        vm.warp(T0 + 10 days);
        feed.confirmAggregator(true);
        vm.warp(T0 + 16 minutes + 30 days + 1);

        vm.prank(ben);
        try bets.refund(id, new uint80[](0)) {} catch {}
        assertEq(usd.balanceOf(ben), 0, "the loser took the stake back without proof");

        uint80[] memory rounds = new uint80[](1);
        rounds[0] = endRound;
        bets.finish(id, rounds);
        assertEq(usd.balanceOf(ann), 900e6 + 198e6, "the winner is paid the pot less the 1% fee");
    }
}
