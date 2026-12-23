// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Challenges} from "../src/Challenges.sol";
import {OptionsDesk} from "../src/OptionsDesk.sol";
import {IPriceFeed} from "../src/PriceRounds.sol";
import {TestFeed, TestFeedHub} from "../src/TestFeedHub.sol";

interface IMintable is IERC20 {
    function mint(address to, uint256 amount) external;
}

/// Test network only: the reserve is minted test money.
/// Markets are added in the order server/src/config.ts lists them.
/// Set OLD_DESK_ADDRESS when replacing a contract, so its test feeds are used again.
/// QUOTER_ADDRESS signs prices and OWNER_ADDRESS controls the contracts. Both default to the operator here;
/// with real money they must be three different keys, and the owner a multisig.
contract Deploy is Script {
    IMintable constant USD = IMintable(0x60F50F902b2E91aef7D6c700Eb22599e297fa86F);

    function run() external {
        require(block.chainid == 763373, "Ink Sepolia only");
        address old = vm.envOr("OLD_DESK_ADDRESS", address(0));
        uint256 oldCount = old == address(0) ? 0 : OptionsDesk(old).marketCount();
        string[18] memory names = [
            "BTC", "ETH", "LINK", "SOL", "XRP", "HYPE", "DOGE", "GOLD", "SPY",
            "QQQ", "NVDA", "TSLA", "AAPL", "GOOGL", "META", "AMZN", "MSFT", "AMD"
        ];
        address[3] memory chainlink = [
            0x217bB012D0adA0A4A70b7E39DE16678bC64481f5,
            0xc945377750Fc635fbB18c845857451CB71FF9bF7,
            0xc1645c81D955681FB24Ea87a2ca2572f27c7EbFc
        ];

        uint256 key = vm.envUint("OPERATOR_KEY");
        address operator = vm.addr(key);
        address quoter = vm.envOr("QUOTER_ADDRESS", operator);
        address owner = vm.envOr("OWNER_ADDRESS", operator);
        IPriceFeed noSequencerFeed = IPriceFeed(address(0)); // Chainlink has none on this network
        vm.startBroadcast(key);
        OptionsDesk desk = new OptionsDesk(
            USD,
            operator,
            quoter,
            noSequencerFeed,
            OptionsDesk.Limits({
                minDuration: 1 hours,
                maxDuration: 8 days,
                strikeToleranceBps: 200,
                maxPayoutMultiple: 6,
                maxPayoutPerOption: 1_000e6,
                maxLockedPerMarket: 25_000e6,
                maxDailyRisk: 25_000e6,
                maxDailyBuyBackLoss: 2_500e6
            })
        );
        Challenges bets = new Challenges(USD, operator, noSequencerFeed, 1e6, 500e6, 0);
        TestFeedHub hub = oldCount > 3 ? TestFeedHub(TestFeed(_feed(old, 3)).hub()) : new TestFeedHub();
        for (uint256 i; i < names.length; i++) {
            // Chainlink's test feeds update too rarely for short bets, so those always use a test feed.
            address test = i >= 3 && i < oldCount
                ? _feed(old, i)
                : address(hub.create(string.concat(names[i], " / USD (test)")));
            // The three Chainlink test feeds may stand still for a day. Ours are written at least once an hour.
            if (i < 3) desk.addMarket(IPriceFeed(chainlink[i]), 25 hours, 25 hours, false);
            else desk.addMarket(IPriceFeed(test), 2 hours, 2 hours, i >= 8);
            bets.addMarket(IPriceFeed(test), 10 minutes);
        }
        USD.mint(address(desk), 50_000e6);
        if (owner != operator) {
            desk.transferOwnership(owner);
            bets.transferOwnership(owner);
        }
        vm.stopBroadcast();
        console.log("DESK_ADDRESS=%s", address(desk));
        console.log("CHALLENGES_ADDRESS=%s", address(bets));
    }

    function _feed(address desk, uint256 id) private view returns (address feed) {
        // The first field is the feed in every version of the contract.
        (bool ok, bytes memory data) = desk.staticcall(abi.encodeWithSignature("markets(uint256)", id));
        require(ok, "no such market");
        assembly {
            feed := mload(add(data, 32))
        }
    }
}
