import { ethers } from 'ethers';
import fs from 'fs';
import path from 'path';
import { ensureDbReady, execute, queryOne } from '../db.ts';

interface DeploymentFile {
  networkName: string;
  chainId: number;
  contractAddress: string;
  deploymentTxHash: string;
  deployedAtBlock: number;
  adminAddress?: string;
  allowSelfLock?: boolean;
  charityAddress: string;
  explorerUrl: string;
  deployedAt: string;
}

interface PersistedContractConfig {
  contractAddress: string;
  deploymentTxHash: string;
  deployedAtBlock: number;
  adminAddress: string;
  allowSelfLock: boolean;
  charityAddress: string;
  updatedAt: string;
}

const deploymentPath = path.resolve(process.cwd(), 'frontend/src/contracts/deployment.json');
const abiPath = path.resolve(process.cwd(), 'frontend/src/contracts/FairLock.json');

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

const deploymentFile = readJsonSafe<DeploymentFile>(deploymentPath, {
  networkName: 'Ethereum Sepolia Testnet',
  chainId: 11155111,
  contractAddress: '',
  deploymentTxHash: '',
  deployedAtBlock: 0,
  adminAddress: '',
  allowSelfLock: true,
  charityAddress: '0x71C7656EC7ab88b098defB751B7401B5f6d8976F',
  explorerUrl: 'https://sepolia.etherscan.io',
  deployedAt: '',
});

const abiArtifact = readJsonSafe<{ contractName: string; abi: ethers.InterfaceAbi }>(abiPath, {
  contractName: 'FairLock',
  abi: [],
});

let persistedOverride: PersistedContractConfig | null = null;
let overrideLoaded = false;

export async function hydrateContractConfigFromDb(): Promise<void> {
  if (overrideLoaded) return;
  await ensureDbReady();
  const row = await queryOne<{ value: string }>(
    'SELECT value FROM app_settings WHERE key = $1',
    ['active_contract']
  );
  if (row?.value) {
    try {
      const parsed = JSON.parse(row.value) as PersistedContractConfig;
      if (ethers.isAddress(parsed.contractAddress)) {
        persistedOverride = parsed;
      }
    } catch {
      // Ignore malformed stored JSON
    }
  }
  overrideLoaded = true;
}

export function getBlockchainConfig() {
  const envAddress = (
    process.env.FAIRLOCK_CONTRACT_ADDRESS ||
    process.env.VITE_FAIRLOCK_CONTRACT_ADDRESS ||
    ''
  ).trim();

  const contractAddress = (
    persistedOverride?.contractAddress ||
    envAddress ||
    deploymentFile.contractAddress ||
    ''
  ).trim();

  const deploymentTxHash = (
    persistedOverride?.deploymentTxHash ||
    process.env.FAIRLOCK_DEPLOY_TX_HASH ||
    deploymentFile.deploymentTxHash ||
    ''
  ).trim();

  const deployedAtBlock = Number(
    persistedOverride?.deployedAtBlock ||
      process.env.FAIRLOCK_DEPLOY_BLOCK ||
      deploymentFile.deployedAtBlock ||
      0
  );

  const charityAddress = (
    persistedOverride?.charityAddress ||
    process.env.CHARITY_ADDRESS ||
    deploymentFile.charityAddress ||
    '0x71C7656EC7ab88b098defB751B7401B5f6d8976F'
  ).trim();

  return {
    networkName:
      process.env.NETWORK_NAME || deploymentFile.networkName || 'Ethereum Sepolia Testnet',
    chainId: Number(process.env.SEPOLIA_CHAIN_ID || deploymentFile.chainId || 11155111),
    rpcUrl: process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com',
    contractAddress,
    deploymentTxHash,
    deployedAtBlock,
    adminAddress: (persistedOverride?.adminAddress || deploymentFile.adminAddress || '').trim(),
    allowSelfLock:
      persistedOverride?.allowSelfLock !== undefined
        ? persistedOverride.allowSelfLock
        : Boolean(deploymentFile.allowSelfLock ?? false),
    charityAddress,
    explorerUrl: (
      process.env.ETHERSCAN_URL ||
      deploymentFile.explorerUrl ||
      'https://sepolia.etherscan.io'
    ).replace(/\/$/, ''),
    abi: abiArtifact.abi,
  };
}

export const BLOCKCHAIN_CONFIG = getBlockchainConfig();

export function isContractConfigured(): boolean {
  return ethers.isAddress(getBlockchainConfig().contractAddress);
}

let cachedProvider: { rpcUrl: string; chainId: number; provider: ethers.JsonRpcProvider } | null =
  null;
const contractInterface = new ethers.Interface(abiArtifact.abi);

function getProvider(): ethers.JsonRpcProvider {
  const cfg = getBlockchainConfig();
  if (
    !cachedProvider ||
    cachedProvider.rpcUrl !== cfg.rpcUrl ||
    cachedProvider.chainId !== cfg.chainId
  ) {
    cachedProvider = {
      rpcUrl: cfg.rpcUrl,
      chainId: cfg.chainId,
      provider: new ethers.JsonRpcProvider(cfg.rpcUrl, cfg.chainId, { staticNetwork: true }),
    };
  }
  return cachedProvider.provider;
}

const TX_HASH_REGEX = /^0x[0-9a-fA-F]{64}$/;

/**
 * Verifies a newly deployed or existing FairLock contract directly against Sepolia RPC,
 * confirms the signed-in wallet is the on-chain admin, and persists it in app_settings.
 */
export async function verifyAndSaveActiveContract(params: {
  contractAddress: string;
  deploymentTxHash?: string;
  requesterWallet: string;
}): Promise<PersistedContractConfig> {
  await hydrateContractConfigFromDb();

  if (!ethers.isAddress(params.contractAddress)) {
    throw new Error('Please provide a valid Ethereum contract address.');
  }

  const checksumAddr = ethers.getAddress(params.contractAddress);
  const current = getBlockchainConfig();

  // Prevent non-admin wallets from overwriting an already-registered active contract
  if (
    ethers.isAddress(current.adminAddress) &&
    current.adminAddress.toLowerCase() !== params.requesterWallet.toLowerCase()
  ) {
    throw new Error('Only the current contract admin wallet can replace the active contract.');
  }

  const provider = getProvider();
  const code = await provider.getCode(checksumAddr);
  if (!code || code === '0x') {
    throw new Error(
      'No smart contract bytecode found at this address on Ethereum Sepolia yet. Wait a few seconds and retry.'
    );
  }

  const contract = new ethers.Contract(checksumAddr, current.abi, provider);
  let onChainAdmin = '';
  let onChainSelfLock = false;
  let onChainCharity = current.charityAddress;

  try {
    const [adminAddr, selfLockVal, charityAddr] = await Promise.all([
      contract.admin() as Promise<string>,
      contract.allowSelfLock() as Promise<boolean>,
      contract.charityAddress() as Promise<string>,
    ]);
    onChainAdmin = ethers.getAddress(adminAddr);
    onChainSelfLock = Boolean(selfLockVal);
    onChainCharity = ethers.getAddress(charityAddr);
  } catch {
    throw new Error(
      'This address does not match the FairLock contract interface (missing admin/allowSelfLock).'
    );
  }

  if (onChainAdmin.toLowerCase() !== params.requesterWallet.toLowerCase()) {
    throw new Error(
      'Your connected MetaMask wallet is not the admin of this smart contract.'
    );
  }

  let verifiedDeployTx = '';
  let deployedAtBlock = 0;

  if (params.deploymentTxHash && params.deploymentTxHash.trim()) {
    const txHash = params.deploymentTxHash.trim();
    if (!TX_HASH_REGEX.test(txHash)) {
      throw new Error('Invalid deployment transaction hash format.');
    }
    let receipt = await provider.getTransactionReceipt(txHash);
    if (!receipt) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      receipt = await provider.getTransactionReceipt(txHash);
    }
    if (!receipt) {
      throw new Error(
        'Deployment transaction not confirmed on Sepolia RPC yet. Wait a few seconds and retry.'
      );
    }
    if (receipt.status !== 1) {
      throw new Error('Deployment transaction reverted on Ethereum Sepolia.');
    }
    if (
      receipt.contractAddress &&
      receipt.contractAddress.toLowerCase() !== checksumAddr.toLowerCase()
    ) {
      throw new Error('Deployment transaction hash does not match this contract address.');
    }
    verifiedDeployTx = txHash;
    deployedAtBlock = receipt.blockNumber;
  }

  const record: PersistedContractConfig = {
    contractAddress: checksumAddr,
    deploymentTxHash: verifiedDeployTx,
    deployedAtBlock,
    adminAddress: onChainAdmin,
    allowSelfLock: onChainSelfLock,
    charityAddress: onChainCharity,
    updatedAt: new Date().toISOString(),
  };

  const existing = await queryOne<{ key: string }>(
    'SELECT key FROM app_settings WHERE key = $1',
    ['active_contract']
  );
  if (existing) {
    await execute(
      'UPDATE app_settings SET value = $1, updated_at = $2 WHERE key = $3',
      [JSON.stringify(record), record.updatedAt, 'active_contract']
    );
  } else {
    await execute(
      'INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, $3)',
      ['active_contract', JSON.stringify(record), record.updatedAt]
    );
  }

  persistedOverride = record;
  overrideLoaded = true;
  return record;
}

/**
 * Reads live admin() address from chain when configured, falling back to stored config.
 */
export async function getOnChainAdminAddress(): Promise<string> {
  await hydrateContractConfigFromDb();
  const cfg = getBlockchainConfig();
  if (ethers.isAddress(cfg.adminAddress)) return cfg.adminAddress;
  if (!ethers.isAddress(cfg.contractAddress)) return '';
  try {
    const provider = getProvider();
    const contract = new ethers.Contract(cfg.contractAddress, cfg.abi, provider);
    const addr = (await contract.admin()) as string;
    return ethers.isAddress(addr) ? ethers.getAddress(addr) : '';
  } catch {
    return '';
  }
}

/**
 * Fetches a confirmed Ethereum transaction receipt and verifies it targeted the
 * configured FairLock smart contract and succeeded on-chain.
 */
async function fetchVerifiedReceipt(txHash: string): Promise<ethers.TransactionReceipt> {
  await hydrateContractConfigFromDb();
  const cfg = getBlockchainConfig();
  if (!ethers.isAddress(cfg.contractAddress)) {
    throw new Error('Escrow contract is not deployed on Ethereum Sepolia yet.');
  }
  if (!TX_HASH_REGEX.test(txHash)) {
    throw new Error('Invalid Ethereum transaction hash format.');
  }

  const provider = getProvider();
  let receipt = await provider.getTransactionReceipt(txHash);
  if (!receipt) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    receipt = await provider.getTransactionReceipt(txHash);
  }

  if (!receipt) {
    throw new Error(
      'Transaction not confirmed on Ethereum Sepolia yet. Wait a few seconds and retry sync.'
    );
  }
  if (receipt.status !== 1) {
    throw new Error('This Ethereum transaction reverted on-chain.');
  }
  const targetAddr = cfg.contractAddress.toLowerCase();
  const directlyTargeted = Boolean(receipt.to && receipt.to.toLowerCase() === targetAddr);
  const emittedFromContract = receipt.logs.some(
    (log) => log.address.toLowerCase() === targetAddr
  );
  if (!directlyTargeted && !emittedFromContract) {
    throw new Error('Transaction did not interact with the verified FairLock smart contract.');
  }

  return receipt;
}

function findContractEvent(
  receipt: ethers.TransactionReceipt,
  eventName: string
): ethers.LogDescription | null {
  const target = getBlockchainConfig().contractAddress.toLowerCase();
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== target) continue;
    try {
      const parsed = contractInterface.parseLog(log);
      if (parsed && parsed.name === eventName) {
        return parsed;
      }
    } catch {
      // Ignore logs from unrelated events
    }
  }
  return null;
}

export async function verifyDealCreatedTx(txHash: string, expectedClient: string) {
  const receipt = await fetchVerifiedReceipt(txHash);
  const event = findContractEvent(receipt, 'DealCreated');
  if (!event) {
    throw new Error('Transaction receipt does not contain a valid DealCreated event.');
  }

  const client = String(event.args.client);
  if (client.toLowerCase() !== expectedClient.toLowerCase()) {
    throw new Error('On-chain deal creator does not match your signed-in wallet.');
  }

  const onChainDealId = Number(event.args.dealId);
  const amountWei = BigInt(event.args.amountWei).toString();
  const amountEth = ethers.formatEther(amountWei);
  const durationSeconds = Number(event.args.durationSeconds);
  const metadataHash = String(event.args.metadataHash);

  return {
    onChainDealId,
    amountWei,
    amountEth,
    durationSeconds,
    metadataHash,
    blockNumber: receipt.blockNumber,
  };
}

export async function verifyDealJoinedTx(
  txHash: string,
  expectedDealId: number,
  expectedWorker: string
) {
  const receipt = await fetchVerifiedReceipt(txHash);
  const event = findContractEvent(receipt, 'DealJoined');
  if (!event) {
    throw new Error('Transaction receipt does not contain a valid DealJoined event.');
  }

  if (Number(event.args.dealId) !== expectedDealId) {
    throw new Error('On-chain deal ID does not match this deal.');
  }
  if (String(event.args.worker).toLowerCase() !== expectedWorker.toLowerCase()) {
    throw new Error('On-chain worker address does not match your signed-in wallet.');
  }

  const deadlineUnix = Number(event.args.deadline);
  return {
    deadlineIso: new Date(deadlineUnix * 1000).toISOString(),
    depositWei: BigInt(event.args.depositWei).toString(),
  };
}

export async function verifyWorkSubmittedTx(
  txHash: string,
  expectedDealId: number,
  expectedWorker: string
) {
  const receipt = await fetchVerifiedReceipt(txHash);
  const event = findContractEvent(receipt, 'WorkSubmitted');
  if (!event) {
    throw new Error('Transaction receipt does not contain a valid WorkSubmitted event.');
  }
  if (Number(event.args.dealId) !== expectedDealId) {
    throw new Error('On-chain deal ID does not match this deal.');
  }
  if (String(event.args.worker).toLowerCase() !== expectedWorker.toLowerCase()) {
    throw new Error('On-chain submitter does not match the assigned worker.');
  }
  return {
    deliverableHash: String(event.args.deliverableHash),
  };
}

export async function verifyDealCompletedTx(
  txHash: string,
  expectedDealId: number,
  expectedClient: string,
  expectedActor: string
): Promise<{ approvedByAdmin: boolean; adminAddress: string }> {
  const receipt = await fetchVerifiedReceipt(txHash);
  const event = findContractEvent(receipt, 'DealCompleted');
  if (!event) {
    throw new Error('Transaction receipt does not contain a valid DealCompleted event.');
  }
  if (Number(event.args.dealId) !== expectedDealId) {
    throw new Error('On-chain deal ID does not match this deal.');
  }

  const adminEvent = findContractEvent(receipt, 'DealApprovedByAdmin');
  if (adminEvent) {
    const adminAddr = String(adminEvent.args.admin);
    if (adminAddr.toLowerCase() !== expectedActor.toLowerCase()) {
      throw new Error('On-chain admin approver does not match your signed-in wallet.');
    }
    return { approvedByAdmin: true, adminAddress: adminAddr };
  }

  if (String(event.args.client).toLowerCase() !== expectedClient.toLowerCase()) {
    throw new Error('On-chain approver does not match the deal client or contract admin.');
  }
  if (expectedActor.toLowerCase() !== expectedClient.toLowerCase()) {
    throw new Error('Only the deal client or contract admin can approve this deal.');
  }
  return { approvedByAdmin: false, adminAddress: '' };
}

export async function verifyDealCancelledTx(
  txHash: string,
  expectedDealId: number,
  expectedClient: string,
  expectedActor: string
) {
  const receipt = await fetchVerifiedReceipt(txHash);
  const event = findContractEvent(receipt, 'DealCancelled');
  if (!event) {
    throw new Error('Transaction receipt does not contain a valid DealCancelled event.');
  }
  if (Number(event.args.dealId) !== expectedDealId) {
    throw new Error('On-chain deal ID does not match this deal.');
  }
  const onChainAdmin = await getOnChainAdminAddress();
  const isActorClient = expectedActor.toLowerCase() === expectedClient.toLowerCase();
  const isActorAdmin =
    Boolean(onChainAdmin) && expectedActor.toLowerCase() === onChainAdmin.toLowerCase();

  if (String(event.args.client).toLowerCase() !== expectedClient.toLowerCase()) {
    throw new Error('On-chain cancelled deal client does not match this deal.');
  }
  if (!isActorClient && !isActorAdmin) {
    throw new Error('Only the deal creator or contract admin can cancel this deal.');
  }
}

export async function verifyDealDonatedTx(txHash: string, expectedDealId: number) {
  const receipt = await fetchVerifiedReceipt(txHash);
  const event = findContractEvent(receipt, 'DealDonatedToCharity');
  if (!event) {
    throw new Error('Transaction receipt does not contain a valid DealDonatedToCharity event.');
  }
  if (Number(event.args.dealId) !== expectedDealId) {
    throw new Error('On-chain deal ID does not match this deal.');
  }
}

export async function verifyAdminVerifyDealTx(
  txHash: string,
  expectedDealRefHash: string,
  expectedMetadataHash: string,
  expectedAdmin: string
): Promise<{
  verificationId: number;
  adminAddress: string;
  contractAddress: string;
  verifiedAtIso: string;
  blockNumber: number;
}> {
  const receipt = await fetchVerifiedReceipt(txHash);
  const event = findContractEvent(receipt, 'DealVerifiedByAdmin');
  if (!event) {
    throw new Error('Transaction receipt does not contain a valid DealVerifiedByAdmin event.');
  }

  const eventAdmin = String(event.args.admin);
  if (eventAdmin.toLowerCase() !== expectedAdmin.toLowerCase()) {
    throw new Error('On-chain verifying admin wallet does not match your signed-in wallet.');
  }

  const onChainAdmin = await getOnChainAdminAddress();
  if (onChainAdmin && eventAdmin.toLowerCase() !== onChainAdmin.toLowerCase()) {
    throw new Error('Only the contract admin wallet can verify deals on-chain.');
  }

  const eventRefHash = String(event.args.dealRefHash);
  if (eventRefHash.toLowerCase() !== expectedDealRefHash.toLowerCase()) {
    throw new Error('On-chain deal reference hash does not match this deal.');
  }

  const eventMetaHash = String(event.args.metadataHash);
  if (eventMetaHash.toLowerCase() !== expectedMetadataHash.toLowerCase()) {
    throw new Error('On-chain metadata hash does not match this deal.');
  }

  const verifiedAtUnix = Number(event.args.verifiedAt);
  const cfg = getBlockchainConfig();

  return {
    verificationId: Number(event.args.verificationId),
    adminAddress: ethers.getAddress(eventAdmin),
    contractAddress: ethers.getAddress(cfg.contractAddress),
    verifiedAtIso: new Date(verifiedAtUnix * 1000).toISOString(),
    blockNumber: receipt.blockNumber,
  };
}

export interface OnChainEventSummary {
  eventName: string;
  txHash: string;
  blockNumber: number;
  dealId: number | null;
  actor: string | null;
  amountEth: string | null;
  explorerTxUrl: string;
}

export async function getOnChainContractSnapshot(): Promise<{
  isDeployed: boolean;
  networkName: string;
  chainId: number;
  contractAddress: string;
  deploymentTxHash: string;
  deployedAtBlock: number;
  adminAddress: string;
  allowSelfLock: boolean;
  explorerUrl: string;
  contractExplorerUrl: string | null;
  verifiedCodeUrl: string | null;
  deploymentTxUrl: string | null;
  liveDealCount: number | null;
  contractBalanceEth: string | null;
  recentEvents: OnChainEventSummary[];
  rpcNotice: string | null;
}> {
  await hydrateContractConfigFromDb();
  const cfg = getBlockchainConfig();
  const deployed = ethers.isAddress(cfg.contractAddress);
  const base = cfg.explorerUrl;
  const addr = cfg.contractAddress;

  let liveDealCount: number | null = null;
  let contractBalanceEth: string | null = null;
  let adminAddress = cfg.adminAddress;
  let allowSelfLock = cfg.allowSelfLock;
  let recentEvents: OnChainEventSummary[] = [];
  let rpcNotice: string | null = null;

  if (deployed) {
    try {
      const provider = getProvider();
      const contract = new ethers.Contract(addr, cfg.abi, provider);

      const [countBn, balanceWei, latestBlock] = await Promise.all([
        contract.dealCount() as Promise<bigint>,
        provider.getBalance(addr),
        provider.getBlockNumber(),
      ]);

      try {
        const [onChainAdmin, onChainSelfLock] = await Promise.all([
          contract.admin() as Promise<string>,
          contract.allowSelfLock() as Promise<boolean>,
        ]);
        adminAddress = ethers.getAddress(onChainAdmin);
        allowSelfLock = Boolean(onChainSelfLock);
      } catch {
        // Legacy contract without admin/allowSelfLock getters
      }

      liveDealCount = Number(countBn);
      contractBalanceEth = ethers.formatEther(balanceWei);

      const fromBlock =
        cfg.deployedAtBlock > 0
          ? Math.max(cfg.deployedAtBlock, latestBlock - 20000)
          : Math.max(0, latestBlock - 20000);

      const logs = await provider.getLogs({
        address: addr,
        fromBlock,
        toBlock: latestBlock,
      });

      recentEvents = logs
        .slice(-25)
        .reverse()
        .map((log) => {
          let eventName = 'ContractEvent';
          let dealId: number | null = null;
          let actor: string | null = null;
          let amountEth: string | null = null;
          try {
            const parsed = contractInterface.parseLog(log);
            if (parsed) {
              eventName = parsed.name;
              if (parsed.args.dealId !== undefined) dealId = Number(parsed.args.dealId);
              if (parsed.args.admin) actor = String(parsed.args.admin);
              else if (parsed.args.client) actor = String(parsed.args.client);
              else if (parsed.args.worker) actor = String(parsed.args.worker);
              else if (parsed.args.triggeredBy) actor = String(parsed.args.triggeredBy);

              const rawWei =
                parsed.args.amountWei ??
                parsed.args.depositWei ??
                parsed.args.workerPayoutWei ??
                parsed.args.refundedWei ??
                parsed.args.donatedWei;
              if (rawWei !== undefined) {
                amountEth = ethers.formatEther(BigInt(rawWei));
              }
            }
          } catch {
            // Keep generic event entry
          }
          return {
            eventName,
            txHash: log.transactionHash,
            blockNumber: log.blockNumber,
            dealId,
            actor,
            amountEth,
            explorerTxUrl: `${base}/tx/${log.transactionHash}`,
          };
        });
    } catch {
      rpcNotice =
        'Live Sepolia network telemetry is temporarily unavailable. Use Etherscan to inspect on-chain state directly.';
    }
  } else {
    rpcNotice =
      'No smart contract is deployed yet. Connect your MetaMask wallet on Ethereum Sepolia and click Deploy Contract.';
  }

  return {
    isDeployed: deployed,
    networkName: cfg.networkName,
    chainId: cfg.chainId,
    contractAddress: addr,
    deploymentTxHash: cfg.deploymentTxHash,
    deployedAtBlock: cfg.deployedAtBlock,
    adminAddress,
    allowSelfLock,
    explorerUrl: base,
    contractExplorerUrl: deployed ? `${base}/address/${addr}` : null,
    verifiedCodeUrl: deployed ? `${base}/address/${addr}#code` : null,
    deploymentTxUrl: cfg.deploymentTxHash ? `${base}/tx/${cfg.deploymentTxHash}` : null,
    liveDealCount,
    contractBalanceEth,
    recentEvents,
    rpcNotice,
  };
}
