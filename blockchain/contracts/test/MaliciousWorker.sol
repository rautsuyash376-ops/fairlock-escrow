// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface IFairLock {
    function joinDeal(uint256 dealId) external payable;
    function approveWork(uint256 dealId) external;
    function withdrawPending() external;
}

/**
 * @dev Test-only malicious worker contract that attempts both:
 *      1. Reverting on ETH receipt (DoS attack against client's approveWork)
 *      2. Reentering approveWork during ETH receipt
 */
contract MaliciousWorker {
    IFairLock public immutable target;
    bool public rejectEth = true;
    bool public tryReenter = false;
    uint256 public attackDealId;

    constructor(address _target) {
        target = IFairLock(_target);
    }

    function join(uint256 dealId) external payable {
        attackDealId = dealId;
        target.joinDeal{value: msg.value}(dealId);
    }

    function setAcceptEth(bool accept) external {
        rejectEth = !accept;
    }

    function claimPending() external {
        target.withdrawPending();
    }

    receive() external payable {
        if (tryReenter) {
            target.approveWork(attackDealId);
        }
        if (rejectEth) {
            revert("Malicious revert on ETH receive");
        }
    }
}
