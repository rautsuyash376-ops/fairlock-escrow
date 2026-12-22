import { ethers } from 'ethers';
import FairLockArtifact from '../contracts/FairLock.json';
import deploymentDefaults from '../contracts/deployment.json';

interface EthereumProvider {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
  isMetaMask?: boolean;
  providers?: EthereumProvider[];
}

interface EIP6963AnnounceEvent extends Event {
  detail?: {
    info?: { rdns?: string; name?: string };
    provider?: EthereumProvider;
  };
}

declare global {
  interface Window {
    ethereum?: EthereumProvider;
  }
}

let discoveredMetaMaskProvider: EthereumProvider | null = null;
let discoveredFallbackProvider: EthereumProvider | null = null;
let eip6963Initialized = false;
const providerListeners = new Set<() => void>();

function initEip6963Discovery(): void {
  if (typeof window === 'undefined' || eip6963Initialized) return;
  eip6963Initialized = true;

  window.addEventListener('eip6963:announceProvider', (event: Event) => {
    const detail = (event as EIP6963AnnounceEvent).detail;
    const provider = detail?.provider;
    if (!provider || typeof provider.request !== 'function') return;

    const rdns = (detail?.info?.rdns || '').toLowerCase();
    const name = (detail?.info?.name || '').toLowerCase();
    if (rdns.includes('metamask') || name.includes('metamask') || provider.isMetaMask) {
      discoveredMetaMaskProvider = provider;
    } else if (!discoveredFallbackProvider) {
      discoveredFallbackProvider = provider;
    }
    providerListeners.forEach((cb) => cb());
  });

  window.dispatchEvent(new Event('eip6963:requestProvider'));
}

export function getEthereumProvider(): EthereumProvider | null {
  if (typeof window === 'undefined') return null;
  initEip6963Discovery();

  if (discoveredMetaMaskProvider) return discoveredMetaMaskProvider;

  const eth = window.ethereum;
  if (eth) {
    if (Array.isArray(eth.providers) && eth.providers.length > 0) {
      const mm = eth.providers.find((p) => p?.isMetaMask);
      if (mm) return mm;
      return eth.providers[0];
    }
    return eth;
  }

  return discoveredFallbackProvider;
}

export function subscribeToWalletProvider(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  initEip6963Discovery();
  providerListeners.add(onChange);

  const onEthereumInit = () => onChange();
  window.addEventListener('ethereum#initialized', onEthereumInit);
  window.dispatchEvent(new Event('eip6963:requestProvider'));

  return () => {
    providerListeners.delete(onChange);
    window.removeEventListener('ethereum#initialized', onEthereumInit);
  };
}

export function isRunningInIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export interface RuntimeContractConfig {
  networkName: string;
  chainId: number;
  contractAddress: string;
  deploymentTxHash?: string;
  adminAddress?: string;
  allowSelfLock?: boolean;
  explorerUrl: string;
}

let runtimeConfig: RuntimeContractConfig = {
  networkName: deploymentDefaults.networkName || 'Ethereum Sepolia Testnet',
  chainId: Number(
    import.meta.env.VITE_SEPOLIA_CHAIN_ID || deploymentDefaults.chainId || 11155111
  ),
  contractAddress: (
    import.meta.env.VITE_FAIRLOCK_CONTRACT_ADDRESS ||
    deploymentDefaults.contractAddress ||
    ''
  ).trim(),
  deploymentTxHash: (deploymentDefaults.deploymentTxHash || '').trim(),
  adminAddress: '',
  allowSelfLock: true,
  explorerUrl: (
    import.meta.env.VITE_ETHERSCAN_URL ||
    deploymentDefaults.explorerUrl ||
    'https://sepolia.etherscan.io'
  ).replace(/\/$/, ''),
};

export function setRuntimeContractConfig(next: Partial<RuntimeContractConfig>): void {
  runtimeConfig = {
    networkName: next.networkName || runtimeConfig.networkName,
    chainId: next.chainId || runtimeConfig.chainId,
    contractAddress:
      next.contractAddress !== undefined
        ? next.contractAddress.trim()
        : runtimeConfig.contractAddress,
    deploymentTxHash:
      next.deploymentTxHash !== undefined
        ? next.deploymentTxHash.trim()
        : runtimeConfig.deploymentTxHash,
    adminAddress:
      next.adminAddress !== undefined ? next.adminAddress.trim() : runtimeConfig.adminAddress,
    allowSelfLock:
      next.allowSelfLock !== undefined ? next.allowSelfLock : runtimeConfig.allowSelfLock,
    explorerUrl: (next.explorerUrl || runtimeConfig.explorerUrl).replace(/\/$/, ''),
  };
}

export function getRuntimeContractConfig(): RuntimeContractConfig {
  return runtimeConfig;
}

export function getExplorerTxUrl(txHash: string): string {
  return `${runtimeConfig.explorerUrl}/tx/${txHash}`;
}

export function getExplorerAddressUrl(address: string): string {
  return `${runtimeConfig.explorerUrl}/address/${address}`;
}

export function isMetaMaskAvailable(): boolean {
  return getEthereumProvider() !== null;
}

export type TxLifecycleState =
  | 'WAITING_SIGNATURE'
  | 'PENDING'
  | 'CONFIRMED'
  | 'REJECTED'
  | 'FAILED';

export interface TxStatusUpdate {
  state: TxLifecycleState;
  label: string;
  txHash?: string;
  blockNumber?: number;
  explorerUrl?: string;
  error?: string;
}

export function parseWeb3Error(err: unknown): { isRejected: boolean; message: string } {
  const e = err as {
    code?: number | string;
    shortMessage?: string;
    reason?: string;
    message?: string;
    info?: { error?: { code?: number; message?: string } };
  };

  const errCode = e?.code ?? e?.info?.error?.code;
  if (errCode === 4001 || errCode === 'ACTION_REJECTED') {
    return {
      isRejected: true,
      message: 'Request was cancelled in MetaMask. No ETH or gas was spent.',
    };
  }

  const raw = e?.reason || e?.shortMessage || e?.info?.error?.message || e?.message || '';
  const lower = raw.toLowerCase();

  if (
    errCode === -32002 ||
    lower.includes('already processing') ||
    lower.includes('already pending')
  ) {
    return {
      isRejected: false,
      message:
        'A MetaMask request is already waiting. Click the MetaMask extension icon in your browser toolbar to approve or cancel it.',
    };
  }
  if (errCode === 4100 || lower.includes('not been authorized')) {
    return {
      isRejected: false,
      message: 'MetaMask is locked or blocked access. Unlock MetaMask and try connecting again.',
    };
  }
  if (lower.includes('failed to fetch') || lower.includes('could not coalesce error')) {
    return {
      isRejected: false,
      message:
        'Could not reach MetaMask or the Ethereum network. Unlock MetaMask, verify your connection, and try again.',
    };
  }

  if (lower.includes('insufficient funds') || e?.code === 'INSUFFICIENT_FUNDS') {
    return {
      isRejected: false,
      message:
        'Insufficient Sepolia ETH in your MetaMask wallet to cover the escrow deposit plus gas fee.',
    };
  }
  if (lower.includes('selfdealnotallowed')) {
    return {
      isRejected: false,
      message: 'You cannot join your own deal. Switch to a second MetaMask account as the worker.',
    };
  }
  if (lower.includes('deadlinenotreached')) {
    return {
      isRejected: false,
      message: 'The deadline has not expired yet on Ethereum. Wait until the countdown finishes.',
    };
  }
  if (lower.includes('deadlinepassed')) {
    return {
      isRejected: false,
      message: 'The deal deadline has already passed on Ethereum.',
    };
  }
  if (lower.includes('unauthorized')) {
    return {
      isRejected: false,
      message: 'Your currently selected MetaMask wallet is not authorized for this action.',
    };
  }
  if (lower.includes('invalidamount')) {
    return {
      isRejected: false,
      message: 'ETH deposit amount must be at least 0.0001 ETH (0.0002 ETH client lock).',
    };
  }
  if (lower.includes('invalidduration')) {
    return {
      isRejected: false,
      message: 'Deal duration must be between 1 minute and 90 days.',
    };
  }
  if (lower.includes('alreadyverified')) {
    return {
      isRejected: false,
      message: 'This deal has already been verified on Ethereum Sepolia.',
    };
  }

  return {
    isRejected: false,
    message: raw || 'Blockchain transaction failed. Please check MetaMask and try again.',
  };
}

export async function getConnectedChainId(): Promise<number | null> {
  const ethereum = getEthereumProvider();
  if (!ethereum) return null;
  try {
    const hexChainId = (await ethereum.request({
      method: 'eth_chainId',
    })) as string;
    const parsed = parseInt(hexChainId, 16);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Prompts MetaMask to switch to Ethereum Sepolia (Chain ID 11155111).
 */
export async function switchToTargetNetwork(): Promise<void> {
  const ethereum = getEthereumProvider();
  if (!ethereum) {
    throw new Error('MetaMask is not installed.');
  }
  const targetHex = `0x${runtimeConfig.chainId.toString(16)}`;
  try {
    await ethereum.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: targetHex }],
    });
  } catch (err: unknown) {
    const switchErr = err as { code?: number };
    if (switchErr?.code === 4902 && runtimeConfig.chainId === 11155111) {
      await ethereum.request({
        method: 'wallet_addEthereumChain',
        params: [
          {
            chainId: '0xaa36a7',
            chainName: 'Ethereum Sepolia Testnet',
            nativeCurrency: { name: 'Sepolia ETH', symbol: 'ETH', decimals: 18 },
            rpcUrls: ['https://ethereum-sepolia-rpc.publicnode.com'],
            blockExplorerUrls: ['https://sepolia.etherscan.io'],
          },
        ],
      });
    } else {
      throw err;
    }
  }
}

export async function connectMetaMaskAccount(): Promise<{
  address: string;
  chainId: number;
  balanceEth: string | null;
}> {
  const ethereum = getEthereumProvider();
  if (!ethereum) {
    throw new Error(
      isRunningInIframe()
        ? 'MetaMask cannot inject inside an embedded preview frame. Open FairLock in a new browser tab to connect your wallet.'
        : 'MetaMask browser extension not found. Install or enable MetaMask and refresh the page.'
    );
  }

  const rawAccounts = (await ethereum.request({
    method: 'eth_requestAccounts',
  })) as string[] | undefined;

  if (!Array.isArray(rawAccounts) || rawAccounts.length === 0 || !rawAccounts[0]) {
    throw new Error('MetaMask is locked or no account was selected. Unlock MetaMask and try again.');
  }

  const address = ethers.getAddress(rawAccounts[0]);
  const chainId = (await getConnectedChainId()) ?? 0;

  // Balance lookup must NEVER block wallet connection if the current RPC is slow/offline
  let balanceEth: string | null = null;
  try {
    const balanceHex = (await ethereum.request({
      method: 'eth_getBalance',
      params: [address, 'latest'],
    })) as string;
    if (typeof balanceHex === 'string' && balanceHex.startsWith('0x')) {
      balanceEth = ethers.formatEther(BigInt(balanceHex));
    }
  } catch {
    balanceEth = null;
  }

  return {
    address,
    chainId,
    balanceEth,
  };
}

export async function getWalletBalanceEth(address: string): Promise<string | null> {
  const ethereum = getEthereumProvider();
  if (!ethereum || !ethers.isAddress(address)) return null;
  try {
    const balanceHex = (await ethereum.request({
      method: 'eth_getBalance',
      params: [address, 'latest'],
    })) as string;
    if (typeof balanceHex === 'string' && balanceHex.startsWith('0x')) {
      return ethers.formatEther(BigInt(balanceHex));
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Signs a human-readable login message in MetaMask (EIP-191 personal_sign).
 * Completely gas-free — does NOT send a blockchain transaction and works on any network.
 */
export async function signLoginMessage(message: string, address?: string): Promise<string> {
  const ethereum = getEthereumProvider();
  if (!ethereum) {
    throw new Error('MetaMask is not installed.');
  }

  if (address && ethers.isAddress(address)) {
    const hexMessage = ethers.hexlify(ethers.toUtf8Bytes(message));
    try {
      const signature = (await ethereum.request({
        method: 'personal_sign',
        params: [hexMessage, address],
      })) as string;
      if (typeof signature === 'string' && signature.startsWith('0x')) {
        return signature;
      }
    } catch (err) {
      const parsed = parseWeb3Error(err);
      if (parsed.isRejected) throw err;
      // Fallback below for non-rejection provider quirks
    }
  }

  const provider = new ethers.BrowserProvider(ethereum);
  const signer = address ? await provider.getSigner(address) : await provider.getSigner();
  return signer.signMessage(message);
}

async function getVerifiedContractSigner() {
  const ethereum = getEthereumProvider();
  if (!ethereum) {
    throw new Error('MetaMask is not installed.');
  }
  if (!ethers.isAddress(runtimeConfig.contractAddress)) {
    throw new Error('Escrow contract is not active on this network yet.');
  }

  const currentChain = await getConnectedChainId();
  if (currentChain !== runtimeConfig.chainId) {
    await switchToTargetNetwork();
  }

  const provider = new ethers.BrowserProvider(ethereum);
  const network = await provider.getNetwork();
  if (Number(network.chainId) !== runtimeConfig.chainId) {
    throw new Error(
      `Please switch MetaMask to ${runtimeConfig.networkName} (Chain ID ${runtimeConfig.chainId}).`
    );
  }

  const signer = await provider.getSigner();
  const contract = new ethers.Contract(
    runtimeConfig.contractAddress,
    FairLockArtifact.abi,
    signer
  );
  return { provider, signer, contract };
}

/**
 * Helper that wraps a real on-chain contract transaction with consistent
 * MetaMask signature -> pending -> confirmed / rejected / failed status reporting.
 */
async function executeOnChainTx(
  actionLabel: string,
  sendTx: (contract: ethers.Contract) => Promise<ethers.ContractTransactionResponse>,
  onStatus?: (status: TxStatusUpdate) => void
): Promise<ethers.ContractTransactionReceipt> {
  try {
    const { contract } = await getVerifiedContractSigner();
    onStatus?.({
      state: 'WAITING_SIGNATURE',
      label: `Confirm "${actionLabel}" in MetaMask`,
    });

    const tx = await sendTx(contract);
    const explorerUrl = getExplorerTxUrl(tx.hash);

    onStatus?.({
      state: 'PENDING',
      label: 'Transaction broadcast to Ethereum Sepolia — waiting for confirmation...',
      txHash: tx.hash,
      explorerUrl,
    });

    const receipt = await tx.wait(1);
    if (!receipt || receipt.status !== 1) {
      throw new Error('Transaction reverted on Ethereum Sepolia.');
    }

    onStatus?.({
      state: 'CONFIRMED',
      label: 'Confirmed on Ethereum Sepolia',
      txHash: tx.hash,
      blockNumber: receipt.blockNumber,
      explorerUrl,
    });

    return receipt;
  } catch (err) {
    const parsed = parseWeb3Error(err);
    onStatus?.({
      state: parsed.isRejected ? 'REJECTED' : 'FAILED',
      label: parsed.isRejected ? 'Cancelled in MetaMask' : 'Transaction Failed',
      error: parsed.message,
    });
    throw new Error(parsed.message);
  }
}

export function computeMetadataHash(title: string, description: string): string {
  return ethers.keccak256(ethers.toUtf8Bytes(`${title.trim()}|${description.trim()}`));
}

export function computeDeliverableHash(deliverableUrl: string): string {
  return ethers.keccak256(ethers.toUtf8Bytes(deliverableUrl.trim()));
}

/**
 * Real Ethereum Transaction: Client locks 2x Sepolia ETH to create a FairLock deal.
 */
export async function createDealOnChain(
  amountEthStr: string,
  durationSeconds: number,
  title: string,
  description: string,
  onStatus?: (status: TxStatusUpdate) => void
): Promise<{ txHash: string; onChainDealId: number; metadataHash: string }> {
  const baseWei = ethers.parseEther(amountEthStr);
  const clientLockWei = baseWei * 2n;
  const metadataHash = computeMetadataHash(title, description);

  const receipt = await executeOnChainTx(
    `Lock ${ethers.formatEther(clientLockWei)} ETH`,
    (contract) =>
      contract.createDeal(durationSeconds, metadataHash, { value: clientLockWei }),
    onStatus
  );

  const iface = new ethers.Interface(FairLockArtifact.abi);
  let onChainDealId = 0;
  for (const log of receipt.logs) {
    try {
      const parsed = iface.parseLog(log);
      if (parsed?.name === 'DealCreated') {
        onChainDealId = Number(parsed.args.dealId);
        break;
      }
    } catch {
      // ignore non-matching logs
    }
  }

  return { txHash: receipt.hash, onChainDealId, metadataHash };
}

/**
 * Real Ethereum Transaction: Worker locks 1x Sepolia ETH to join an Open deal.
 */
export async function joinDealOnChain(
  onChainDealId: number,
  amountWei: string,
  onStatus?: (status: TxStatusUpdate) => void
): Promise<{ txHash: string }> {
  const depositWei = BigInt(amountWei);
  const receipt = await executeOnChainTx(
    `Lock ${ethers.formatEther(depositWei)} ETH Deposit`,
    (contract) => contract.joinDeal(onChainDealId, { value: depositWei }),
    onStatus
  );
  return { txHash: receipt.hash };
}

/**
 * Real Ethereum Transaction: Worker commits keccak256 proof hash of deliverable link.
 */
export async function submitWorkOnChain(
  onChainDealId: number,
  deliverableUrl: string,
  onStatus?: (status: TxStatusUpdate) => void
): Promise<{ txHash: string; deliverableHash: string }> {
  const deliverableHash = computeDeliverableHash(deliverableUrl);
  const receipt = await executeOnChainTx(
    'Submit Deliverable Proof Hash',
    (contract) => contract.submitWork(onChainDealId, deliverableHash),
    onStatus
  );
  return { txHash: receipt.hash, deliverableHash };
}

/**
 * Real Ethereum Transaction: Admin approves a locked deal and releases 2x to worker / 1x refund to client.
 */
export async function adminApproveDealOnChain(
  onChainDealId: number,
  onStatus?: (status: TxStatusUpdate) => void
): Promise<{ txHash: string }> {
  const receipt = await executeOnChainTx(
    'Admin Approve Deal & Release ETH',
    (contract) => contract.adminApproveDeal(onChainDealId),
    onStatus
  );
  return { txHash: receipt.hash };
}

/**
 * Checks whether the currently active Sepolia contract includes the gas-saving adminVerifyDeal method.
 */
export async function contractSupportsAdminVerify(): Promise<boolean> {
  const ethereum = getEthereumProvider();
  if (!ethereum || !ethers.isAddress(runtimeConfig.contractAddress)) return false;
  try {
    const currentChain = await getConnectedChainId();
    if (currentChain !== null && currentChain !== runtimeConfig.chainId) {
      return true;
    }
    const provider = new ethers.BrowserProvider(ethereum);
    const contract = new ethers.Contract(
      runtimeConfig.contractAddress,
      FairLockArtifact.abi,
      provider
    );
    await contract.verifiedDealCount();
    return true;
  } catch {
    return false;
  }
}

/**
 * Gas-saving real Ethereum Sepolia transaction: Admin verifies a locked off-chain deal
 * permanently on-chain with ZERO locked ETH (only minimal gas fee).
 */
export async function adminVerifyDealOnChain(params: {
  dealId: string;
  metadataHash: string;
  amountWei: string;
  durationSeconds: number;
  onStatus?: (status: TxStatusUpdate) => void;
}): Promise<{ txHash: string; verificationId: number; contractAddress: string }> {
  const dealRefHash = ethers.keccak256(ethers.toUtf8Bytes(params.dealId));
  const receipt = await executeOnChainTx(
    'Verify Deal on Ethereum Sepolia (Zero ETH Locked)',
    (contract) =>
      contract.adminVerifyDeal(
        dealRefHash,
        params.metadataHash,
        BigInt(params.amountWei),
        params.durationSeconds
      ),
    params.onStatus
  );

  const iface = new ethers.Interface(FairLockArtifact.abi);
  let verificationId = 0;
  for (const log of receipt.logs) {
    try {
      const parsed = iface.parseLog(log);
      if (parsed?.name === 'DealVerifiedByAdmin') {
        verificationId = Number(parsed.args.verificationId);
        break;
      }
    } catch {
      // ignore non-matching logs
    }
  }

  return {
    txHash: receipt.hash,
    verificationId,
    contractAddress: runtimeConfig.contractAddress,
  };
}

/**
 * Real Ethereum Transaction: Client approves work and releases 2x to worker / 1x refund to client.
 */
export async function approveWorkOnChain(
  onChainDealId: number,
  onStatus?: (status: TxStatusUpdate) => void
): Promise<{ txHash: string }> {
  const receipt = await executeOnChainTx(
    'Approve Work & Release ETH',
    (contract) => contract.approveWork(onChainDealId),
    onStatus
  );
  return { txHash: receipt.hash };
}

/**
 * Deploys a fresh FairLock smart contract directly from the user's connected MetaMask wallet
 * on Ethereum Sepolia (zero private keys or CLI required).
 * The deploying wallet becomes the immutable on-chain admin.
 */
export async function deployFairLockContractOnSepolia(options?: {
  allowSelfLock?: boolean;
  charityAddress?: string;
  onStatus?: (status: TxStatusUpdate) => void;
}): Promise<{
  contractAddress: string;
  deploymentTxHash: string;
  blockNumber: number;
  adminAddress: string;
  allowSelfLock: boolean;
  charityAddress: string;
}> {
  const allowSelfLock = options?.allowSelfLock !== false;
  const charityAddress =
    options?.charityAddress && ethers.isAddress(options.charityAddress)
      ? ethers.getAddress(options.charityAddress)
      : deploymentDefaults.charityAddress || '0x71C7656EC7ab88b098defB751B7401B5f6d8976F';
  const onStatus = options?.onStatus;

  const bytecode = (FairLockArtifact as { bytecode?: string }).bytecode;
  if (!bytecode || bytecode.length < 10) {
    throw new Error('Compiled contract bytecode is missing. Run hardhat compile first.');
  }

  try {
    const ethereum = getEthereumProvider();
    if (!ethereum) {
      throw new Error('MetaMask is not installed.');
    }
    const currentChain = await getConnectedChainId();
    if (currentChain !== runtimeConfig.chainId) {
      await switchToTargetNetwork();
    }

    const provider = new ethers.BrowserProvider(ethereum);
    const network = await provider.getNetwork();
    if (Number(network.chainId) !== runtimeConfig.chainId) {
      throw new Error(
        `Please switch MetaMask to ${runtimeConfig.networkName} (Chain ID ${runtimeConfig.chainId}).`
      );
    }

    const signer = await provider.getSigner();
    const adminAddress = await signer.getAddress();

    onStatus?.({
      state: 'WAITING_SIGNATURE',
      label: 'Confirm FairLock smart contract deployment in MetaMask',
    });

    const factory = new ethers.ContractFactory(FairLockArtifact.abi, bytecode, signer);
    const deployedContract = await factory.deploy(charityAddress, allowSelfLock);
    const deployTx = deployedContract.deploymentTransaction();
    if (!deployTx) {
      throw new Error('Could not obtain deployment transaction from MetaMask.');
    }

    const explorerUrl = getExplorerTxUrl(deployTx.hash);
    onStatus?.({
      state: 'PENDING',
      label: 'Deploying FairLock to Ethereum Sepolia — waiting for confirmation...',
      txHash: deployTx.hash,
      explorerUrl,
    });

    const receipt = await deployTx.wait(1);
    if (!receipt || receipt.status !== 1) {
      throw new Error('Contract deployment reverted on Ethereum Sepolia.');
    }

    const contractAddress = await deployedContract.getAddress();
    onStatus?.({
      state: 'CONFIRMED',
      label: 'FairLock contract deployed on Ethereum Sepolia!',
      txHash: deployTx.hash,
      blockNumber: receipt.blockNumber,
      explorerUrl,
    });

    return {
      contractAddress,
      deploymentTxHash: deployTx.hash,
      blockNumber: receipt.blockNumber,
      adminAddress,
      allowSelfLock,
      charityAddress,
    };
  } catch (err) {
    const parsed = parseWeb3Error(err);
    onStatus?.({
      state: parsed.isRejected ? 'REJECTED' : 'FAILED',
      label: parsed.isRejected ? 'Deployment Cancelled in MetaMask' : 'Deployment Failed',
      error: parsed.message,
    });
    throw new Error(parsed.message);
  }
}

/**
 * Real Ethereum Transaction: Client cancels an Open deal and reclaims 2x ETH.
 */
export async function cancelDealOnChain(
  onChainDealId: number,
  onStatus?: (status: TxStatusUpdate) => void
): Promise<{ txHash: string }> {
  const receipt = await executeOnChainTx(
    'Cancel Deal & Reclaim ETH',
    (contract) => contract.cancelDeal(onChainDealId),
    onStatus
  );
  return { txHash: receipt.hash };
}

/**
 * Real Ethereum Transaction: Anyone triggers Charity Timeout once deadline passes.
 */
export async function triggerCharityOnChain(
  onChainDealId: number,
  onStatus?: (status: TxStatusUpdate) => void
): Promise<{ txHash: string }> {
  const receipt = await executeOnChainTx(
    'Trigger Charity Timeout',
    (contract) => contract.triggerCharityTimeout(onChainDealId),
    onStatus
  );
  return { txHash: receipt.hash };
}

/**
 * Checks if the connected wallet has any unclaimed ETH in the contract's pull-payment fallback.
 */
export async function getPendingWithdrawalEth(address: string): Promise<string> {
  const ethereum = getEthereumProvider();
  if (!ethereum || !ethers.isAddress(runtimeConfig.contractAddress)) return '0';
  try {
    const provider = new ethers.BrowserProvider(ethereum);
    const contract = new ethers.Contract(
      runtimeConfig.contractAddress,
      FairLockArtifact.abi,
      provider
    );
    const pendingWei = (await contract.pendingWithdrawals(address)) as bigint;
    return ethers.formatEther(pendingWei);
  } catch {
    return '0';
  }
}

/**
 * Real Ethereum Transaction: Claims pending pull-payment ETH from FairLock.sol.
 */
export async function withdrawPendingOnChain(
  onStatus?: (status: TxStatusUpdate) => void
): Promise<{ txHash: string }> {
  const receipt = await executeOnChainTx(
    'Withdraw Pending ETH',
    (contract) => contract.withdrawPending(),
    onStatus
  );
  return { txHash: receipt.hash };
}

