// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {OptionsDesk} from "src/OptionsDesk.sol";
import {IPriceFeed} from "src/PriceRounds.sol";

contract Usd is ERC20("USD", "USD") {
    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// Shaped like Chainlink's proxy: one aggregator per phase, and a phase whose aggregator refuses reads.
contract PhasedFeed is IPriceFeed {
    struct Round {
        int256 answer;
        uint256 at;
    }

    mapping(uint16 => mapping(uint64 => Round)) internal _rounds;
    mapping(uint16 => uint64) public last;
    mapping(uint16 => bool) public refusesReads;
    uint16 public phase = 1;

    function decimals() external pure returns (uint8) {
        return 8;
    }

    function push(int256 answer) external {
        _rounds[phase][++last[phase]] = Round(answer, block.timestamp);
    }

    function nextPhase(bool refuses) external {
        refusesReads[++phase] = refuses;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return getRoundData((uint80(phase) << 64) | last[phase]);
    }

    function getRoundData(uint80 id) public view returns (uint80, int256, uint256, uint256, uint80) {
        uint16 p = uint16(id >> 64);
        require(p >= 1 && p <= phase && !refusesReads[p], "No access");
        Round memory r = _rounds[p][uint64(id)];
        return (id, r.answer, r.at, r.at, id);
    }
}

contract MiddlePhaseStuckTest is Test {
    Usd usd = new Usd();
    PhasedFeed feed = new PhasedFeed();
    OptionsDesk desk;
    uint256 quoterKey = 0xA11CE;
    address buyer = address(0xB0B);

    function setUp() public {
        vm.warp(1_800_000_000);
        desk = new OptionsDesk(
            IERC20(address(usd)),
            address(this),
            vm.addr(quoterKey),
            IPriceFeed(address(0)),
            OptionsDesk.Limits(1 hours, 12 days, 200, 6, 1_000e6, 25_000e6, 25_000e6, 2_500e6)
        );
        feed.push(2000e8);
        desk.addMarket(feed, 1 hours, 1 hours, false);
        usd.mint(address(desk), 10_000e6);
        usd.mint(buyer, 10e6);
        vm.prank(buyer);
        usd.approve(address(desk), type(uint256).max);
    }

    /// The option's phase has no usable price at expiry and a later phase cannot be read. Thirty-one days
    /// on, the premium must come back one way or the other.
    function test_premiumComesBackWhenALaterPhaseCannotBeRead() public {
        uint256 expiry = 1_800_000_000 + 2 hours;
        OptionsDesk.Quote memory q =
            OptionsDesk.Quote(buyer, 0, true, 2000e8, 1e18, expiry, 10e6, 50e6, 1_800_000_000 + 60, 1);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(quoterKey, desk.quoteDigest(q));
        vm.prank(buyer);
        uint256 id = desk.buy(q, abi.encodePacked(r, s, v));

        // Phase 1 publishes nothing more: at expiry its last round is two hours old, maxPriceAge is one.
        vm.warp(expiry + 10);
        feed.nextPhase(true); // phase 2: its aggregator refuses reads
        feed.nextPhase(false); // phase 3: healthy, first round after expiry
        feed.push(2100e8);
        vm.warp(expiry + 31 days);
        feed.push(2100e8);

        uint80[] memory proof = new uint80[](3);
        proof[0] = (uint80(1) << 64) | 1;
        proof[1] = uint80(2) << 64;
        proof[2] = uint80(3) << 64;
        try desk.refund(id, new uint80[](0)) {}
        catch {
            desk.refund(id, proof);
        }
        assertTrue(desk.getOption(id).closed, "option still open");
        assertEq(usd.balanceOf(buyer), 10e6, "premium not returned");
        assertEq(desk.locked(), 0, "payout still set aside");
    }
}
