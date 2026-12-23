// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IPriceFeed, PriceRounds} from "../src/PriceRounds.sol";

/// A Chainlink proxy with three phases that can fail in every way we know of.
contract BrokenFeed is IPriceFeed {
    uint8 public constant decimals = 8;
    uint80 public current;
    /// Refuses to show anything from this phase.
    mapping(uint80 phase => bool) public refuses;
    /// Reverts for rounds that do not exist, instead of returning zeros.
    mapping(uint80 phase => bool) public strict;
    mapping(uint80 phase => uint256[]) public times;
    mapping(uint80 phase => int256[]) public answers;

    function set(uint80 p, bool refuses_, bool strict_) external {
        (refuses[p], strict[p]) = (refuses_, strict_);
    }

    function setCurrent(uint80 p) external {
        current = p;
    }

    function push(uint80 p, int256 answer, uint256 at) external {
        times[p].push(at);
        answers[p].push(answer);
    }

    function count(uint80 p) external view returns (uint256) {
        return times[p].length;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return getRoundData((current << 64) | uint80(times[current].length));
    }

    function getRoundData(uint80 id) public view returns (uint80, int256, uint256, uint256, uint80) {
        uint80 p = id >> 64;
        uint256 n = uint64(id);
        require(p != 0 && p <= current, "no such phase");
        require(!refuses[p], "No access");
        if (n == 0 || n > times[p].length) {
            require(!strict[p], "No data present");
            return (p << 64, 0, 0, 0, p << 64);
        }
        return (id, answers[p][n - 1], times[p][n - 1], times[p][n - 1], id);
    }
}

contract Rounds {
    using PriceRounds for IPriceFeed;

    function price(IPriceFeed f, uint256 time, uint80[] calldata rounds) external view returns (uint256) {
        return f.priceAt(1, time, 1 hours, rounds);
    }

    function none(IPriceFeed f, uint256 time, uint80[] calldata rounds) external view returns (bool) {
        return f.noPriceAt(1, time, 1 hours, rounds);
    }
}

/// @notice Breaks a feed at random, then tries every list of rounds anyone could hand in.
contract OneOutcomeTest is Test {
    uint256 constant END = 1_800_000_000;
    Rounds rounds = new Rounds();
    uint256 found;
    bool refundable;

    /// forge-config: default.fuzz.runs = 1500
    function testFuzz_everyBetHasExactlyOneOutcome(uint256 seed, bool late, bool healthy) public {
        BrokenFeed f = _feed(seed, healthy);
        vm.warp(END + (late ? 30 days + 1 : 1 days + 1));
        (found, refundable) = (0, false);
        for (uint80 a; a < 5; a++) {
            _try(f, _list(1, a, 0, 0));
            for (uint80 b; b < 5; b++) {
                _try(f, _list(2, a, b, 0));
                for (uint80 c; c < 5; c++) {
                    _try(f, _list(3, a, b, c));
                }
            }
        }
        assertFalse(found != 0 && refundable, "both a price and a refund");
        if (late || healthy) assertTrue(found != 0 || refundable, "stuck for ever");
    }

    function _feed(uint256 seed, bool healthy) private returns (BrokenFeed f) {
        f = new BrokenFeed();
        f.setCurrent(uint80(1 + _next(seed, 0) % 3));
        for (uint80 p = 1; p <= 3; p++) {
            if (!healthy) f.set(p, _next(seed, p * 10) % 3 == 0, _next(seed, p * 10 + 1) % 3 == 0);
            uint256 at = END - _next(seed, p * 10 + 2) % 3 hours;
            uint256 n = _next(seed, p * 10 + 3) % 4;
            if (healthy && n == 0) n = 1;
            for (uint256 i; i < n; i++) {
                // Every price is different, so that two outcomes can be told apart.
                int256 answer = _next(seed, p * 10 + 4 + i) % 8 == 0 ? int256(0) : int256(uint256(p) * 100 + i);
                f.push(p, answer, at);
                at += 1 + _next(seed, p * 100 + i) % 90 minutes;
            }
        }
    }

    function _try(BrokenFeed f, uint80[] memory list) private {
        try rounds.price(f, END, list) returns (uint256 p) {
            if (p != 0) {
                assertTrue(found == 0 || found == p, "two prices");
                found = p;
            }
        } catch {}
        try rounds.none(f, END, list) returns (bool yes) {
            if (yes) refundable = true;
        } catch {}
    }

    function _next(uint256 seed, uint256 i) private pure returns (uint256) {
        return uint256(keccak256(abi.encode(seed, i)));
    }

    function _list(uint256 n, uint80 a, uint80 b, uint80 c) private pure returns (uint80[] memory list) {
        list = new uint80[](n);
        list[0] = (1 << 64) | a;
        if (n > 1) list[1] = (2 << 64) | b;
        if (n > 2) list[2] = (3 << 64) | c;
    }
}
