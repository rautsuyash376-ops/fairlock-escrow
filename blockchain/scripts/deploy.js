const hre = require("hardhat");
const fs = require("fs");
const path = require("path");

async function main() {
  const [deployer] = await hre.ethers.getSigners();
  const network = await hre.ethers.provider.getNetwork();
  const chainId = Number(network.chainId);

  // Public Charity Vault address (immutable after deployment)
  const charityAddress =
    process.env.CHARITY_ADDRESS || "0x71C7656EC7ab88b098defB751B7401B5f6d8976F";
  // Allow single-wallet testing unless explicitly set to "false"
  const allowSelfLock = process.env.ALLOW_SELF_LOCK !== "false";

  console.log("------------------------------------------------------------");
  console.log("Deploying FairLock ETH Escrow Contract");
  console.log("Network:        ", hre.network.name, `(Chain ID: ${chainId})`);
  console.log("Admin/Deployer: ", deployer.address);
  console.log("Charity Vault:  ", charityAddress);
  console.log("Self-Lock Mode: ", allowSelfLock);
  console.log("------------------------------------------------------------");

  const FairLock = await hre.ethers.getContractFactory("FairLock");
  const fairLock = await FairLock.deploy(charityAddress, allowSelfLock);

  const deployTx = fairLock.deploymentTransaction();
  console.log("Waiting for deployment confirmation...");
  console.log("Deployment Tx:  ", deployTx.hash);

  const receipt = await deployTx.wait(chainId === 11155111 ? 3 : 1);
  const fairLockAddress = await fairLock.getAddress();

  const isSepolia = chainId === 11155111;
  const explorerUrl = "https://sepolia.etherscan.io";

  console.log("FairLock Address:", fairLockAddress);
  console.log("Confirmed Block: ", receipt.blockNumber);
  if (isSepolia) {
    console.log("Etherscan Link:  ", `${explorerUrl}/address/${fairLockAddress}`);
  }

  // Export ABI, bytecode & deployment metadata to frontend/src/contracts/
  const outputDir = path.join(__dirname, "../../frontend/src/contracts");
  fs.mkdirSync(outputDir, { recursive: true });

  const artifact = await hre.artifacts.readArtifact("FairLock");
  fs.writeFileSync(
    path.join(outputDir, "FairLock.json"),
    JSON.stringify(
      {
        contractName: artifact.contractName,
        abi: artifact.abi,
        bytecode: artifact.bytecode,
      },
      null,
      2
    )
  );

  const deploymentMeta = {
    networkName: isSepolia ? "Ethereum Sepolia Testnet" : hre.network.name,
    chainId,
    contractAddress: fairLockAddress,
    deploymentTxHash: deployTx.hash,
    deployedAtBlock: receipt.blockNumber,
    adminAddress: deployer.address,
    allowSelfLock,
    charityAddress,
    explorerUrl,
    deployedAt: new Date().toISOString(),
  };

  fs.writeFileSync(
    path.join(outputDir, "deployment.json"),
    JSON.stringify(deploymentMeta, null, 2)
  );

  console.log("Exported ABI, bytecode & deployment.json to frontend/src/contracts/");

  if (isSepolia && process.env.ETHERSCAN_API_KEY) {
    console.log("Verifying contract source code on Etherscan...");
    try {
      await hre.run("verify:verify", {
        address: fairLockAddress,
        constructorArguments: [charityAddress, allowSelfLock],
      });
      console.log("Etherscan verification complete!");
    } catch (err) {
      if (String(err.message).toLowerCase().includes("already verified")) {
        console.log("Contract is already verified on Etherscan.");
      } else {
        console.warn("Etherscan verification skipped/failed:", err.message);
      }
    }
  }

  console.log("------------------------------------------------------------");
  console.log("FAIRLOCK_CONTRACT_ADDRESS=" + fairLockAddress);
  console.log("FAIRLOCK_DEPLOY_TX_HASH=" + deployTx.hash);
  console.log("FAIRLOCK_DEPLOY_BLOCK=" + receipt.blockNumber);
  console.log("CHARITY_ADDRESS=" + charityAddress);
  console.log("VITE_FAIRLOCK_CONTRACT_ADDRESS=" + fairLockAddress);
  console.log("------------------------------------------------------------");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
