const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

describe("FairLock Double-Deposit ETH Escrow", function () {
  let fairLock;
  let admin;
  let client;
  let worker;
  let charity;
  let bystander;

  const DEAL_AMOUNT = ethers.parseEther("0.1"); // 1x = 0.1 ETH
  const CLIENT_LOCK = ethers.parseEther("0.2"); // 2x = 0.2 ETH
  const TOTAL_VAULT = ethers.parseEther("0.3"); // 3x = 0.3 ETH
  const DURATION = 120; // 2 minutes
  const META_HASH = ethers.keccak256(ethers.toUtf8Bytes("deal-metadata-v1"));
  const DELIVERABLE_HASH = ethers.keccak256(ethers.toUtf8Bytes("https://github.com/example/pr/1"));

  beforeEach(async function () {
    [admin, client, worker, charity, bystander] = await ethers.getSigners();
    const FairLock = await ethers.getContractFactory("FairLock", admin);
    // Multi-user mode (allowSelfLock = false)
    fairLock = await FairLock.deploy(charity.address, false);
    await fairLock.waitForDeployment();
  });

  it("Happy Path: locks 2x + 1x ETH, submits hash, and settles 2x to worker / 1x to client with 0% fee", async function () {
    await expect(
      fairLock.connect(client).createDeal(DURATION, META_HASH, { value: CLIENT_LOCK })
    )
      .to.emit(fairLock, "DealCreated")
      .withArgs(1, client.address, DEAL_AMOUNT, DURATION, META_HASH);

    await expect(
      fairLock.connect(worker).joinDeal(1, { value: DEAL_AMOUNT })
    ).to.emit(fairLock, "DealJoined");

    expect(await ethers.provider.getBalance(await fairLock.getAddress())).to.equal(TOTAL_VAULT);

    await expect(
      fairLock.connect(worker).submitWork(1, DELIVERABLE_HASH)
    )
      .to.emit(fairLock, "WorkSubmitted")
      .withArgs(1, worker.address, DELIVERABLE_HASH);

    const workerBefore = await ethers.provider.getBalance(worker.address);

    await expect(fairLock.connect(client).approveWork(1))
      .to.emit(fairLock, "DealCompleted")
      .withArgs(1, client.address, worker.address, CLIENT_LOCK, DEAL_AMOUNT);

    const workerAfter = await ethers.provider.getBalance(worker.address);
    expect(workerAfter - workerBefore).to.equal(CLIENT_LOCK); // 2x payout
    expect(await ethers.provider.getBalance(await fairLock.getAddress())).to.equal(0n);
    expect(await fairLock.honestDealsCount(client.address)).to.equal(1n);
    expect(await fairLock.honestDealsCount(worker.address)).to.equal(1n);
  });

  it("Single-Wallet Admin Flow: same wallet creates, locks, submits, and admin-approves deal cleanly", async function () {
    const FairLock = await ethers.getContractFactory("FairLock", admin);
    const single = await FairLock.deploy(charity.address, true);
    await single.waitForDeployment();

    expect(await single.admin()).to.equal(admin.address);
    expect(await single.allowSelfLock()).to.equal(true);

    // 1. Single wallet creates deal (locks 2x)
    await expect(
      single.connect(admin).createDeal(DURATION, META_HASH, { value: CLIENT_LOCK })
    ).to.emit(single, "DealCreated");

    // 2. Same wallet locks deal (locks 1x -> 3x total vault)
    await expect(
      single.connect(admin).joinDeal(1, { value: DEAL_AMOUNT })
    ).to.emit(single, "DealJoined");

    expect(await ethers.provider.getBalance(await single.getAddress())).to.equal(TOTAL_VAULT);

    // 3. Same wallet submits deliverable proof hash
    await expect(
      single.connect(admin).submitWork(1, DELIVERABLE_HASH)
    ).to.emit(single, "WorkSubmitted");

    // 4. Non-admin cannot call adminApproveDeal
    await expect(
      single.connect(bystander).adminApproveDeal(1)
    ).to.be.revertedWithCustomError(single, "Unauthorized");

    // 5. Admin approves deal -> vault returns to 0 ETH and both events emit
    await expect(single.connect(admin).adminApproveDeal(1))
      .to.emit(single, "DealApprovedByAdmin")
      .withArgs(1, admin.address)
      .and.to.emit(single, "DealCompleted")
      .withArgs(1, admin.address, admin.address, CLIENT_LOCK, DEAL_AMOUNT);

    expect(await ethers.provider.getBalance(await single.getAddress())).to.equal(0n);
    expect(await single.honestDealsCount(admin.address)).to.equal(1n);
  });

  it("Safety Hatch: client cancels Open deal and reclaims full 2x ETH", async function () {
    await fairLock.connect(client).createDeal(DURATION, META_HASH, { value: CLIENT_LOCK });

    await expect(fairLock.connect(client).cancelDeal(1))
      .to.emit(fairLock, "DealCancelled")
      .withArgs(1, client.address, CLIENT_LOCK);

    expect(await ethers.provider.getBalance(await fairLock.getAddress())).to.equal(0n);
    const deal = await fairLock.getDeal(1);
    expect(deal.status).to.equal(4n); // Cancelled
  });

  it("Timeout Path: anyone can route all 3x ETH to charity after deadline expires", async function () {
    await fairLock.connect(client).createDeal(DURATION, META_HASH, { value: CLIENT_LOCK });
    await fairLock.connect(worker).joinDeal(1, { value: DEAL_AMOUNT });

    await expect(
      fairLock.connect(bystander).triggerCharityTimeout(1)
    ).to.be.revertedWithCustomError(fairLock, "DeadlineNotReached");

    await time.increase(DURATION + 1);

    const charityBefore = await ethers.provider.getBalance(charity.address);
    await expect(fairLock.connect(bystander).triggerCharityTimeout(1))
      .to.emit(fairLock, "DealDonatedToCharity")
      .withArgs(1, bystander.address, TOTAL_VAULT);

    const charityAfter = await ethers.provider.getBalance(charity.address);
    expect(charityAfter - charityBefore).to.equal(TOTAL_VAULT);
    expect(await ethers.provider.getBalance(await fairLock.getAddress())).to.equal(0n);
  });

  it("DoS Protection: malicious reverting worker cannot block admin/client approval and can pull-withdraw later", async function () {
    const MaliciousWorker = await ethers.getContractFactory("MaliciousWorker");
    const malicious = await MaliciousWorker.deploy(await fairLock.getAddress());
    await malicious.waitForDeployment();
    const maliciousAddr = await malicious.getAddress();

    await fairLock.connect(client).createDeal(DURATION, META_HASH, { value: CLIENT_LOCK });
    await malicious.join(1, { value: DEAL_AMOUNT });

    await expect(fairLock.connect(admin).adminApproveDeal(1))
      .to.emit(fairLock, "DealApprovedByAdmin")
      .withArgs(1, admin.address)
      .and.to.emit(fairLock, "WithdrawalCredited")
      .withArgs(maliciousAddr, CLIENT_LOCK)
      .and.to.emit(fairLock, "DealCompleted");

    expect(await fairLock.pendingWithdrawals(maliciousAddr)).to.equal(CLIENT_LOCK);

    await malicious.setAcceptEth(true);
    await expect(malicious.claimPending())
      .to.emit(fairLock, "WithdrawalClaimed")
      .withArgs(maliciousAddr, CLIENT_LOCK);

    expect(await fairLock.pendingWithdrawals(maliciousAddr)).to.equal(0n);
    expect(await ethers.provider.getBalance(maliciousAddr)).to.equal(CLIENT_LOCK);
  });

  it("Security Guards: blocks self-join in multi-user mode, unauthorized actions, late submit, odd/low ETH, and direct transfers", async function () {
    await expect(
      fairLock.connect(client).createDeal(30, META_HASH, { value: CLIENT_LOCK })
    ).to.be.revertedWithCustomError(fairLock, "InvalidDuration");

    await expect(
      fairLock.connect(client).createDeal(DURATION, META_HASH, { value: ethers.parseEther("0.0001") })
    ).to.be.revertedWithCustomError(fairLock, "InvalidAmount");

    await expect(
      fairLock.connect(client).createDeal(DURATION, META_HASH, { value: CLIENT_LOCK + 1n })
    ).to.be.revertedWithCustomError(fairLock, "InvalidAmount");

    await fairLock.connect(client).createDeal(DURATION, META_HASH, { value: CLIENT_LOCK });

    await expect(
      fairLock.connect(client).joinDeal(1, { value: DEAL_AMOUNT })
    ).to.be.revertedWithCustomError(fairLock, "SelfDealNotAllowed");

    await expect(
      fairLock.connect(worker).joinDeal(1, { value: ethers.parseEther("0.05") })
    ).to.be.revertedWithCustomError(fairLock, "InvalidAmount");

    await expect(
      fairLock.connect(worker).cancelDeal(1)
    ).to.be.revertedWithCustomError(fairLock, "Unauthorized");

    await fairLock.connect(worker).joinDeal(1, { value: DEAL_AMOUNT });

    await expect(
      fairLock.connect(worker).approveWork(1)
    ).to.be.revertedWithCustomError(fairLock, "Unauthorized");

    await expect(
      fairLock.connect(bystander).adminApproveDeal(1)
    ).to.be.revertedWithCustomError(fairLock, "Unauthorized");

    await expect(
      bystander.sendTransaction({
        to: await fairLock.getAddress(),
        value: ethers.parseEther("0.01"),
      })
    ).to.be.revertedWithCustomError(fairLock, "DirectTransfersDisabled");

    await time.increase(DURATION + 1);
    await expect(
      fairLock.connect(worker).submitWork(1, DELIVERABLE_HASH)
    ).to.be.revertedWithCustomError(fairLock, "DeadlinePassed");
  });

  it("Gas-Saving Admin Verification: records locked off-chain deal on-chain with zero ETH locked and blocks duplicates or non-admins", async function () {
    const dealRefHash = ethers.keccak256(ethers.toUtf8Bytes("fl_demo_deal_001"));

    await expect(
      fairLock.connect(bystander).adminVerifyDeal(dealRefHash, META_HASH, DEAL_AMOUNT, DURATION)
    ).to.be.revertedWithCustomError(fairLock, "Unauthorized");

    await expect(
      fairLock.connect(admin).adminVerifyDeal(ethers.ZeroHash, META_HASH, DEAL_AMOUNT, DURATION)
    ).to.be.revertedWithCustomError(fairLock, "InvalidHash");

    await expect(
      fairLock.connect(admin).adminVerifyDeal(dealRefHash, META_HASH, DEAL_AMOUNT, DURATION)
    ).to.emit(fairLock, "DealVerifiedByAdmin");

    expect(await fairLock.verifiedDealCount()).to.equal(1n);
    expect(await fairLock.verifiedDealRefUsed(dealRefHash)).to.equal(true);
    expect(await ethers.provider.getBalance(await fairLock.getAddress())).to.equal(0n);

    const record = await fairLock.verifiedDeals(1);
    expect(record.dealRefHash).to.equal(dealRefHash);
    expect(record.metadataHash).to.equal(META_HASH);
    expect(record.amountWei).to.equal(DEAL_AMOUNT);
    expect(record.admin).to.equal(admin.address);

    await expect(
      fairLock.connect(admin).adminVerifyDeal(dealRefHash, META_HASH, DEAL_AMOUNT, DURATION)
    ).to.be.revertedWithCustomError(fairLock, "AlreadyVerified");
  });
});
