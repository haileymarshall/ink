// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IPriceFeed} from "./PriceRounds.sol";

/// @notice Test network only. A price feed its operator writes to, for markets that have no
/// Chainlink feed there. Never use it with real money: whoever runs the hub decides who wins.
contract TestFeed is IPriceFeed {
    struct Round {
        int192 answer;
        uint64 updatedAt;
    }

    uint8 public constant decimals = 8;
    address public immutable hub = msg.sender;
    string public description;
    uint80 public last;
    mapping(uint80 => Round) private _rounds;

    constructor(string memory description_) {
        description = description_;
    }

    function push(int192 answer) external {
        require(msg.sender == hub && answer > 0);
        _rounds[++last] = Round(answer, uint64(block.timestamp));
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return getRoundData(last);
    }

    function getRoundData(uint80 id) public view returns (uint80, int256, uint256, uint256, uint80) {
        Round memory r = _rounds[id];
        return (id, r.answer, r.updatedAt, r.updatedAt, id);
    }
}

/// @notice Test network only. Writes to several test feeds in one transaction.
contract TestFeedHub is Ownable(msg.sender) {
    event FeedCreated(address feed, string description);

    constructor() {
        require(block.chainid == 763373 || block.chainid == 31337, "test networks only");
    }

    function create(string calldata description) external onlyOwner returns (TestFeed feed) {
        feed = new TestFeed(description);
        emit FeedCreated(address(feed), description);
    }

    function publish(TestFeed[] calldata feeds, int192[] calldata answers) external onlyOwner {
        require(feeds.length == answers.length);
        for (uint256 i; i < feeds.length; i++) feeds[i].push(answers[i]);
    }
}
