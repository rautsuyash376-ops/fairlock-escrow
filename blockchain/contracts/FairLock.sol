// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title FairLock — Double-Deposit ETH Escrow with Admin Approval & Single-Wallet Support
 * @notice Protects clients and workers on Ethereum Sepolia with zero platform fees:
 *
 *         1. Client creates a deal and locks 2x ETH (1x payment + 1x refundable deposit).
 *         2. Worker (or the same wallet when allowSelfLock is enabled) locks 1x ETH.
 *         3. Total locked vault = 3x ETH.
 *         4. Approval Path:
 *            - Admin calls adminApproveDeal(dealId) (or Client calls approveWork(dealId))
 *            - Worker receives 2x ETH, Client receives 1x ETH refund (0% fee).
 *         5. Timeout Path: If the deadline passes without approval, anyone can trigger
 *            Charity Timeout -> all 3x ETH is permanently donated to the immutable charity address.
 *
 * @dev Privacy guarantee: Only non-sensitive cryptographic hashes (metadataHash, deliverableHash),
 *      wallet addresses, amounts, and status codes are stored on-chain. Project descriptions,
 *      chat messages, and deliverable URLs stay off-chain.
 */
contract FairLock is ReentrancyGuard {
    enum Status {
        Open,
        Active,
        Submitted,
        Completed,
        Cancelled,
        DonatedToCharity
    }

    struct Deal {
        uint256 id;
        address client;
        address worker;
        uint256 amountWei; // 1x base payment in wei (Client locks 2x, Worker locks 1x)
        uint64 durationSeconds;
        uint64 deadline; // Unix timestamp set when deal is locked
        Status status;
        bytes32 metadataHash; // keccak256 hash of off-chain title/scope (no PII on-chain)
        bytes32 deliverableHash; // keccak256 hash of off-chain deliverable URL (no private URL on-chain)
    }

    uint256 public constant MIN_DEAL_WEI = 0.0001 ether;
    uint256 public constant MAX_DEAL_WEI = 100 ether;
    uint64 public constant MIN_DURATION = 60; // 1 minute minimum
    uint64 public constant MAX_DURATION = 90 days;

    address public immutable admin;
    address public immutable charityAddress;
    bool public immutable allowSelfLock;

    struct VerifiedDealRecord {
        uint256 id;
        bytes32 dealRefHash;
        bytes32 metadataHash;
        uint256 amountWei;
        uint64 durationSeconds;
        uint64 verifiedAt;
        address admin;
    }

    uint256 public dealCount;
    uint256 public verifiedDealCount;
    mapping(uint256 => Deal) public deals;
    mapping(uint256 => VerifiedDealRecord) public verifiedDeals;
    mapping(bytes32 => bool) public verifiedDealRefUsed;
    mapping(address => uint256) public honestDealsCount;
    mapping(address => uint256) public pendingWithdrawals;

    event DealCreated(
        uint256 indexed dealId,
        address indexed client,
        uint256 amountWei,
        uint64 durationSeconds,
        bytes32 metadataHash
    );
    event DealCancelled(
        uint256 indexed dealId,
        address indexed client,
        uint256 refundedWei
    );
    event DealJoined(
        uint256 indexed dealId,
        address indexed worker,
        uint256 depositWei,
        uint64 deadline
    );
    event WorkSubmitted(
        uint256 indexed dealId,
        address indexed worker,
        bytes32 deliverableHash
    );
    event DealApprovedByAdmin(
        uint256 indexed dealId,
        address indexed admin
    );
    event DealCompleted(
        uint256 indexed dealId,
        address indexed client,
        address indexed worker,
        uint256 workerPayoutWei,
        uint256 clientRefundWei
    );
    event DealDonatedToCharity(
        uint256 indexed dealId,
        address indexed triggeredBy,
        uint256 donatedWei
    );
    event DealVerifiedByAdmin(
        uint256 indexed verificationId,
        address indexed admin,
        bytes32 indexed dealRefHash,
        bytes32 metadataHash,
        uint256 amountWei,
        uint64 durationSeconds,
        uint64 verifiedAt
    );
    event WithdrawalCredited(address indexed recipient, uint256 amountWei);
    event WithdrawalClaimed(address indexed recipient, uint256 amountWei);

    error InvalidCharityAddress();
    error InvalidAmount();
    error InvalidDuration();
    error InvalidHash();
    error DealNotFound();
    error InvalidDealStatus();
    error Unauthorized();
    error SelfDealNotAllowed();
    error DeadlinePassed();
    error DeadlineNotReached();
    error NothingToWithdraw();
    error WithdrawalFailed();
    error DirectTransfersDisabled();
    error AlreadyVerified();

    constructor(address _charityAddress, bool _allowSelfLock) {
        if (_charityAddress == address(0)) revert InvalidCharityAddress();
        admin = msg.sender;
        charityAddress = _charityAddress;
        allowSelfLock = _allowSelfLock;
    }

    /**
     * @notice Client creates a new escrow deal by sending exact 2x ETH (payment + honesty deposit).
     * @param durationSeconds Delivery & approval window once locked (60s to 90 days).
     * @param metadataHash keccak256 hash of off-chain deal metadata (keeps private text off-chain).
     */
    function createDeal(
        uint64 durationSeconds,
        bytes32 metadataHash
    ) external payable nonReentrant returns (uint256 dealId) {
        if (durationSeconds < MIN_DURATION || durationSeconds > MAX_DURATION) {
            revert InvalidDuration();
        }
        if (metadataHash == bytes32(0)) revert InvalidHash();
        if (
            msg.value < MIN_DEAL_WEI * 2 ||
            msg.value > MAX_DEAL_WEI * 2 ||
            msg.value % 2 != 0
        ) {
            revert InvalidAmount();
        }

        uint256 amountWei = msg.value / 2;

        unchecked {
            dealId = ++dealCount;
        }

        deals[dealId] = Deal({
            id: dealId,
            client: msg.sender,
            worker: address(0),
            amountWei: amountWei,
            durationSeconds: durationSeconds,
            deadline: 0,
            status: Status.Open,
            metadataHash: metadataHash,
            deliverableHash: bytes32(0)
        });

        emit DealCreated(dealId, msg.sender, amountWei, durationSeconds, metadataHash);
    }

    /**
     * @notice Safety hatch: Client cancels an Open deal before it is locked and reclaims 2x ETH.
     */
    function cancelDeal(uint256 dealId) external nonReentrant {
        Deal storage deal = _requireDeal(dealId);
        if (deal.status != Status.Open) revert InvalidDealStatus();
        if (msg.sender != deal.client && msg.sender != admin) revert Unauthorized();

        uint256 refundWei = deal.amountWei * 2;

        // Checks-Effects-Interactions: update state before sending ETH
        deal.status = Status.Cancelled;
        _safeSendEth(deal.client, refundWei);

        emit DealCancelled(dealId, deal.client, refundWei);
    }

    /**
     * @notice Locks an Open deal between client and worker by sending exact 1x ETH deposit.
     *         When allowSelfLock is true (single-wallet mode), the creator wallet may also lock it.
     *         Starts the on-chain countdown deadline.
     */
    function joinDeal(uint256 dealId) external payable nonReentrant {
        Deal storage deal = _requireDeal(dealId);
        if (deal.status != Status.Open) revert InvalidDealStatus();
        if (!allowSelfLock && msg.sender == deal.client) revert SelfDealNotAllowed();
        if (msg.value != deal.amountWei) revert InvalidAmount();

        uint64 deadline = uint64(block.timestamp) + deal.durationSeconds;

        deal.worker = msg.sender;
        deal.status = Status.Active;
        deal.deadline = deadline;

        emit DealJoined(dealId, msg.sender, msg.value, deadline);
    }

    /**
     * @notice Worker records a cryptographic hash of the off-chain deliverable before deadline.
     */
    function submitWork(uint256 dealId, bytes32 deliverableHash) external {
        Deal storage deal = _requireDeal(dealId);
        if (deal.status != Status.Active && deal.status != Status.Submitted) {
            revert InvalidDealStatus();
        }
        if (msg.sender != deal.worker) revert Unauthorized();
        if (block.timestamp >= deal.deadline) revert DeadlinePassed();
        if (deliverableHash == bytes32(0)) revert InvalidHash();

        deal.deliverableHash = deliverableHash;
        deal.status = Status.Submitted;

        emit WorkSubmitted(dealId, msg.sender, deliverableHash);
    }

    /**
     * @notice Admin approves a locked deal and releases the full 3x vault (2x worker, 1x client).
     */
    function adminApproveDeal(uint256 dealId) external nonReentrant {
        if (msg.sender != admin) revert Unauthorized();
        emit DealApprovedByAdmin(dealId, msg.sender);
        _completeDeal(dealId);
    }

    /**
     * @notice Gas-saving on-chain verification: records a user-created & locked off-chain deal
     *         permanently on Ethereum Sepolia without locking any ETH (gas only).
     *         Only non-sensitive cryptographic hashes, amount, and duration are stored on-chain.
     */
    function adminVerifyDeal(
        bytes32 dealRefHash,
        bytes32 metadataHash,
        uint256 amountWei,
        uint64 durationSeconds
    ) external returns (uint256 verificationId) {
        if (msg.sender != admin) revert Unauthorized();
        if (dealRefHash == bytes32(0) || metadataHash == bytes32(0)) revert InvalidHash();
        if (verifiedDealRefUsed[dealRefHash]) revert AlreadyVerified();
        if (amountWei < MIN_DEAL_WEI || amountWei > MAX_DEAL_WEI) revert InvalidAmount();
        if (durationSeconds < MIN_DURATION || durationSeconds > MAX_DURATION) {
            revert InvalidDuration();
        }

        verifiedDealRefUsed[dealRefHash] = true;
        unchecked {
            verificationId = ++verifiedDealCount;
        }
        uint64 verifiedAt = uint64(block.timestamp);

        verifiedDeals[verificationId] = VerifiedDealRecord({
            id: verificationId,
            dealRefHash: dealRefHash,
            metadataHash: metadataHash,
            amountWei: amountWei,
            durationSeconds: durationSeconds,
            verifiedAt: verifiedAt,
            admin: msg.sender
        });

        emit DealVerifiedByAdmin(
            verificationId,
            msg.sender,
            dealRefHash,
            metadataHash,
            amountWei,
            durationSeconds,
            verifiedAt
        );
    }

    /**
     * @notice Client or Admin approves work and releases vault with 0% fee.
     *         Worker receives 2x ETH; Client receives 1x ETH deposit refund.
     */
    function approveWork(uint256 dealId) external nonReentrant {
        Deal storage deal = _requireDeal(dealId);
        if (msg.sender != deal.client && msg.sender != admin) revert Unauthorized();
        if (msg.sender == admin) {
            emit DealApprovedByAdmin(dealId, msg.sender);
        }
        _completeDeal(dealId);
    }

    /**
     * @notice Timeout Path: Once the deadline expires without approval, anyone can route
     *         the entire 3x ETH vault permanently to the immutable charity address.
     */
    function triggerCharityTimeout(uint256 dealId) external nonReentrant {
        Deal storage deal = _requireDeal(dealId);
        if (deal.status != Status.Active && deal.status != Status.Submitted) {
            revert InvalidDealStatus();
        }
        if (block.timestamp < deal.deadline) revert DeadlineNotReached();

        uint256 totalVault = deal.amountWei * 3;

        // Checks-Effects-Interactions
        deal.status = Status.DonatedToCharity;
        _safeSendEth(charityAddress, totalVault);

        emit DealDonatedToCharity(dealId, msg.sender, totalVault);
    }

    /**
     * @notice Pull-payment fallback if a direct ETH transfer ever failed during settlement.
     */
    function withdrawPending() external nonReentrant {
        uint256 amount = pendingWithdrawals[msg.sender];
        if (amount == 0) revert NothingToWithdraw();

        pendingWithdrawals[msg.sender] = 0;
        (bool ok, ) = payable(msg.sender).call{value: amount}("");
        if (!ok) revert WithdrawalFailed();

        emit WithdrawalClaimed(msg.sender, amount);
    }

    function getDeal(uint256 dealId) external view returns (Deal memory) {
        return _requireDeal(dealId);
    }

    function _completeDeal(uint256 dealId) internal {
        Deal storage deal = _requireDeal(dealId);
        if (deal.status != Status.Active && deal.status != Status.Submitted) {
            revert InvalidDealStatus();
        }
        if (deal.worker == address(0)) revert InvalidDealStatus();

        uint256 workerPayout = deal.amountWei * 2;
        uint256 clientRefund = deal.amountWei;

        // Checks-Effects-Interactions: finalize state & reputation before ETH transfers
        deal.status = Status.Completed;
        unchecked {
            honestDealsCount[deal.client] += 1;
            if (deal.worker != deal.client) {
                honestDealsCount[deal.worker] += 1;
            }
        }

        _safeSendEth(deal.worker, workerPayout);
        _safeSendEth(deal.client, clientRefund);

        emit DealCompleted(dealId, deal.client, deal.worker, workerPayout, clientRefund);
    }

    function _requireDeal(uint256 dealId) internal view returns (Deal storage deal) {
        if (dealId == 0 || dealId > dealCount) revert DealNotFound();
        deal = deals[dealId];
    }

    /**
     * @dev Sends ETH safely with a bounded gas stipend (30,000 gas) so a malicious
     *      worker/client contract cannot gas-grief or revert settlement for the other party.
     *      If the direct push fails, credits pendingWithdrawals for pull-payment claiming.
     */
    function _safeSendEth(address recipient, uint256 amountWei) internal {
        (bool ok, ) = payable(recipient).call{value: amountWei, gas: 30_000}("");
        if (!ok) {
            pendingWithdrawals[recipient] += amountWei;
            emit WithdrawalCredited(recipient, amountWei);
        }
    }

    receive() external payable {
        revert DirectTransfersDisabled();
    }

    fallback() external payable {
        revert DirectTransfersDisabled();
    }
}
