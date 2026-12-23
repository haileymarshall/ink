// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @notice Pays people straight away. If the dollar token refuses one of them, the money is kept for that
/// person and nobody else has to wait.
abstract contract Payouts is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    IERC20 public immutable usd;
    mapping(address who => uint256) public owed;
    /// Sum of everything in `owed`.
    uint256 public owedTotal;

    event KeptForLater(address indexed who, uint256 amount);
    event Claimed(address indexed who, uint256 amount);

    error BadConfig();

    constructor(IERC20 usd_, address owner_) Ownable(owner_) {
        usd = usd_;
    }

    /// @notice Sends `who` a payout that could not be delivered before. Anyone can call this.
    function claim(address who) external nonReentrant {
        _claim(who, who);
    }

    /// @notice Sends your own kept payout to another address, for when the token refuses yours for good.
    function claimTo(address to) external nonReentrant {
        _claim(msg.sender, to);
    }

    function _claim(address who, address to) private {
        uint256 amount = owed[who];
        owed[who] = 0;
        owedTotal -= amount;
        emit Claimed(who, amount);
        usd.safeTransfer(to, amount);
    }

    function _pay(address who, uint256 amount) internal {
        if (amount == 0 || usd.trySafeTransfer(who, amount)) return;
        owed[who] += amount;
        owedTotal += amount;
        emit KeptForLater(who, amount);
    }

    /// @dev Without an owner the reserve and the fees could never be taken out again.
    function renounceOwnership() public view override onlyOwner {
        revert BadConfig();
    }
}
