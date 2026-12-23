// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

interface IPriceFeed {
    function decimals() external view returns (uint8);
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
    function getRoundData(uint80 roundId) external view returns (uint80, int256, uint256, uint256, uint80);
}

/// @title Finds the one price that counts at a given moment, so no caller can pick between two.
/// @notice A Chainlink round id is `phase << 64 | number`, and the phase goes up when Chainlink swaps
/// the contract behind a feed. Two phases can publish at the same time, so every bet remembers the phase
/// it began in. The price at a moment is the last one published at or before it in that phase. Only if
/// that price is too old does the next phase count, by the same rule.
/// Rounds are stamped with the block time, so once a moment has passed its price can never change.
/// That is true of Chainlink's standard proxies only. Never list an SVR proxy: it shows each round up to
/// a minute late, and in that minute an older price would still be accepted.
library PriceRounds {
    error WrongRound();
    error StalePrice();
    error SequencerDown();

    /// How long the network must have been back before prices are trusted for new money.
    uint256 internal constant SEQUENCER_GRACE = 1 hours;
    /// How long to wait before "there is no price" is believed. A contract that replaces a stalled feed
    /// can hold the price already, but it cannot be read until Chainlink has confirmed it.
    uint256 internal constant REFUND_WAIT = 1 days;
    /// How long a feed that refuses to answer holds a bet up. From then on, a round it will not show counts
    /// as never published, so every bet can be closed. A price it still shows decides the bet as before.
    uint256 internal constant LAST_RESORT = 30 days;

    function phaseOf(uint80 roundId) internal pure returns (uint16) {
        return uint16(roundId >> 64);
    }

    function currentPhase(IPriceFeed feed) internal view returns (uint16) {
        (uint80 roundId,,,,) = feed.latestRoundData();
        return phaseOf(roundId);
    }

    /// @notice Checks that `roundId` is the last round of its phase published at or before `time`.
    /// `phase << 64` stands for "nothing was published yet".
    function requireInForce(IPriceFeed feed, uint80 roundId, uint256 time)
        internal
        view
        returns (uint256 answer, uint256 at)
    {
        bool late = block.timestamp > time + LAST_RESORT;
        if (uint64(roundId) != 0) {
            (answer,, at) = read(feed, roundId, late);
            if (at == 0 || at > time) revert WrongRound();
        }
        (,, uint256 nextAt) = read(feed, roundId + 1, late);
        if (nextAt != 0 && nextAt <= time) revert WrongRound();
    }

    /// @notice One round. An answer nobody could use, zero or below or absurdly large, reads as zero.
    /// @param late Whether a round the feed refuses to show counts as one that was never published. Only
    /// after the last resort: until then a feed that has stopped answering may still come back.
    /// @dev Nobody can fake a refusal by sending too little gas. Of the gas a read runs out of, 1/64 is
    /// left, and that does not pay for closing a bet.
    function read(IPriceFeed feed, uint80 roundId, bool late)
        internal
        view
        returns (uint256 answer, uint256 observedAt, uint256 at)
    {
        int256 raw;
        if (late) {
            try feed.getRoundData(roundId) returns (uint80, int256 a, uint256 b, uint256 c, uint80) {
                (raw, observedAt, at) = (a, b, c);
            } catch {}
        } else {
            (, raw, observedAt, at,) = feed.getRoundData(roundId);
        }
        if (raw > 0 && raw <= int256(uint256(type(uint128).max))) answer = uint256(raw);
    }

    /// @notice The price at `time`, which must have passed. Zero if no phase listed has a usable one.
    /// @param rounds The round in force in `phase`, then in each phase after it that is needed.
    function priceAt(IPriceFeed feed, uint16 phase, uint256 time, uint256 maxAge, uint80[] calldata rounds)
        internal
        view
        returns (uint256)
    {
        if (rounds.length == 0) revert WrongRound();
        for (uint256 i; i < rounds.length; i++) {
            if (phaseOf(rounds[i]) != phase + i) revert WrongRound();
            (uint256 answer, uint256 at) = requireInForce(feed, rounds[i], time);
            if (answer != 0 && at + maxAge >= time) return answer;
        }
        return 0;
    }

    /// @notice Whether `rounds` proves that no phase up to the current one has a usable price at `time`.
    function noPriceAt(IPriceFeed feed, uint16 phase, uint256 time, uint256 maxAge, uint80[] calldata rounds)
        internal
        view
        returns (bool)
    {
        if (priceAt(feed, phase, time, maxAge, rounds) != 0) return false;
        uint256 next = phase + rounds.length;
        if (block.timestamp <= time + LAST_RESORT) return next > currentPhase(feed);
        try feed.latestRoundData() returns (uint80 roundId, int256, uint256, uint256, uint80) {
            return next > phaseOf(roundId);
        } catch {
            // The feed cannot say which phase is current, so none of the next few may show anything.
            for (uint256 p = next; p < next + 8; p++) {
                (,, uint256 at) = read(feed, (uint80(p) << 64) | 1, true);
                if (at != 0) return false;
            }
            return true;
        }
    }

    /// @notice Refuses to go on while the network is down or has only just come back, when prices on it
    /// are behind the real ones. A zero address means the network has no such feed.
    function requireSequencerUp(IPriceFeed sequencer) internal view {
        if (address(sequencer) == address(0)) return;
        (, int256 down, uint256 since,,) = sequencer.latestRoundData();
        if (down != 0 || since == 0 || block.timestamp < since + SEQUENCER_GRACE) revert SequencerDown();
    }
}
