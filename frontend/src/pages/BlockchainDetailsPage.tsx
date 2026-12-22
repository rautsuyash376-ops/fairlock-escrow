import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Link2,
  Loader2,
  RefreshCw,
  Rocket,
  Shield,
  Wallet,
} from 'lucide-react';
import { TxStatusModal } from '../components/TxStatusModal';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { api } from '../services/api';
import {
  deployFairLockContractOnSepolia,
  getPendingWithdrawalEth,
  withdrawPendingOnChain,
  type TxStatusUpdate,
} from '../services/web3';
import type { BlockchainDetails } from '../types';
import { formatDateTime, formatEth, shortAddress, shortHash } from '../utils/format';

export function BlockchainDetailsPage() {
  const {
    user,
    hasWallet,
    ethBalance,
    chainId,
    isCorrectNetwork,
    openAuthModal,
    refreshBalance,
    refreshContractConfig,
    switchNetwork,
  } = useAuth();
  const { toast } = useToast();
  const [details, setDetails] = useState<BlockchainDetails | null>(null);
  const [pendingEth, setPendingEth] = useState<string>('0');
  const [txModalOpen, setTxModalOpen] = useState(false);
  const [txModalTitle, setTxModalTitle] = useState('Claim Pending Escrow ETH');
  const [txModalSubtitle, setTxModalSubtitle] = useState('');
  const [txStatus, setTxStatus] = useState<TxStatusUpdate | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [deploying, setDeploying] = useState(false);
  const [showAttachForm, setShowAttachForm] = useState(false);
  const [showUpdatePanel, setShowUpdatePanel] = useState(false);
  const [attachAddress, setAttachAddress] = useState('');
  const [attachTxHash, setAttachTxHash] = useState('');
  const [attaching, setAttaching] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);

  const loadDetails = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getBlockchainDetails();
      setDetails(res);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDetails();
    if (hasWallet && user?.walletAddress) {
      getPendingWithdrawalEth(user.walletAddress).then(setPendingEth);
    } else {
      setPendingEth('0');
    }
  }, [loadDetails, user?.walletAddress, hasWallet]);

  async function handleWithdrawPending() {
    setTxModalTitle('Claim Pending Escrow ETH');
    setTxModalSubtitle(`Withdrawing ${formatEth(pendingEth)} to your connected wallet`);
    setTxStatus(null);
    setTxModalOpen(true);
    try {
      await withdrawPendingOnChain(setTxStatus);
      await Promise.all([loadDetails(), refreshBalance()]);
      if (user?.walletAddress) {
        setPendingEth(await getPendingWithdrawalEth(user.walletAddress));
      }
      setTxModalOpen(false);
      toast({
        variant: 'success',
        title: 'Pending ETH Claimed',
        description: 'Your withdrawal was confirmed on Ethereum Sepolia.',
      });
    } catch (err) {
      toast({ variant: 'error', title: 'Withdrawal Failed', description: (err as Error).message });
    }
  }

  async function handleDeployContract() {
    setSetupError(null);
    if (!hasWallet) {
      openAuthModal();
      return;
    }
    setDeploying(true);
    setTxModalTitle('Deploy FairLock Contract to Sepolia');
    setTxModalSubtitle('Your MetaMask wallet becomes the on-chain admin (Single-Wallet Mode enabled)');
    setTxStatus(null);
    setTxModalOpen(true);

    try {
      const deployed = await deployFairLockContractOnSepolia({
        allowSelfLock: true,
        onStatus: setTxStatus,
      });

      const saved = await api.registerActiveContract({
        contractAddress: deployed.contractAddress,
        deploymentTxHash: deployed.deploymentTxHash,
      });
      setDetails(saved.snapshot);
      await Promise.all([refreshContractConfig(), refreshBalance()]);
      setShowUpdatePanel(false);
      setTxModalOpen(false);
      toast({
        variant: 'success',
        title: 'FairLock Deployed on Ethereum Sepolia',
        description: `Contract ${shortAddress(deployed.contractAddress)} is live and verified.`,
      });
    } catch (err) {
      const msg = (err as Error).message;
      setSetupError(msg);
      toast({ variant: 'error', title: 'Deployment Failed', description: msg });
    } finally {
      setDeploying(false);
    }
  }

  async function handleAttachContract(e: React.FormEvent) {
    e.preventDefault();
    setSetupError(null);
    if (!hasWallet) {
      openAuthModal();
      return;
    }
    setAttaching(true);
    try {
      const saved = await api.registerActiveContract({
        contractAddress: attachAddress.trim(),
        deploymentTxHash: attachTxHash.trim() || undefined,
      });
      setDetails(saved.snapshot);
      await refreshContractConfig();
      setAttachAddress('');
      setAttachTxHash('');
      setShowAttachForm(false);
      setShowUpdatePanel(false);
      toast({
        variant: 'success',
        title: 'Smart Contract Connected',
        description: `Verified ${shortAddress(saved.contract.contractAddress)} on Ethereum Sepolia.`,
      });
    } catch (err) {
      const msg = (err as Error).message;
      setSetupError(msg);
      toast({ variant: 'error', title: 'Verification Failed', description: msg });
    } finally {
      setAttaching(false);
    }
  }

  function copyValue(key: string, text: string) {
    navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
  }

  if (loading) {
    return (
      <div className="mx-auto max-w-5xl px-4 py-12 text-center text-sm text-slate-500">
        Loading Ethereum Sepolia verification details...
      </div>
    );
  }

  if (error || !details) {
    return (
      <div className="mx-auto max-w-5xl px-4 py-12">
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-800">
          {error || 'Unable to load blockchain details.'}
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600">
            On-Chain Verification
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-950">
            Blockchain Details
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Verify live Ethereum network status, public block explorer records, and your linked
            wallet&apos;s confirmed transactions.
          </p>
        </div>

        <button
          type="button"
          onClick={loadDetails}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>Refresh On-Chain Data</span>
        </button>
      </div>

      {details.rpcNotice && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{details.rpcNotice}</span>
        </div>
      )}

      {/* Deploy / Attach FairLock Contract on Ethereum Sepolia */}
      {(() => {
        const isAdminWallet = Boolean(
          hasWallet &&
            user?.walletAddress &&
            details.adminAddress &&
            user.walletAddress.toLowerCase() === details.adminAddress.toLowerCase()
        );
        const canManageContract = !details.isDeployed || isAdminWallet;
        if (!canManageContract) return null;

        const panelOpen = !details.isDeployed || showUpdatePanel;

        return (
          <section className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 text-indigo-700">
                  <Rocket className="h-4 w-4" />
                  <h2 className="text-base font-semibold text-slate-950">
                    Deploy FairLock Contract on Ethereum Sepolia (Single-Wallet Mode)
                  </h2>
                </div>
                <p className="mt-1 text-xs text-slate-600">
                  Deploy directly from your MetaMask wallet with zero CLI setup or private keys.
                  Your wallet becomes the on-chain admin, allowing one wallet to create, lock, and
                  approve deals with real Sepolia Etherscan proof.
                </p>
              </div>
              {details.isDeployed && (
                <button
                  type="button"
                  onClick={() => setShowUpdatePanel((prev) => !prev)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <span>{panelOpen ? 'Hide Setup' : 'Deploy / Replace'}</span>
                  {panelOpen ? (
                    <ChevronUp className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" />
                  )}
                </button>
              )}
            </div>

            {panelOpen && (
              <div className="mt-4 space-y-4">
                {setupError && (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
                    {setupError}
                  </div>
                )}

                {hasWallet && !isCorrectNetwork && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                    <span>Switch MetaMask to Ethereum Sepolia before deploying.</span>
                    <button
                      type="button"
                      onClick={() => switchNetwork().catch(() => {})}
                      className="rounded-md bg-amber-700 px-3 py-1 text-xs font-semibold text-white hover:bg-amber-800 cursor-pointer"
                    >
                      Switch to Sepolia
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-3">
                  {hasWallet ? (
                    <button
                      type="button"
                      disabled={deploying}
                      onClick={handleDeployContract}
                      className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-60 cursor-pointer"
                    >
                      {deploying ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Rocket className="h-4 w-4" />
                      )}
                      <span>
                        {deploying
                          ? 'Deploying on Ethereum Sepolia...'
                          : 'Deploy Contract to Sepolia (MetaMask)'}
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={openAuthModal}
                      className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-indigo-700 cursor-pointer"
                    >
                      <Wallet className="h-4 w-4" />
                      <span>Connect MetaMask to Deploy</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setShowAttachForm((prev) => !prev)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    <Link2 className="h-3.5 w-3.5" />
                    <span>Already deployed? Attach contract address</span>
                  </button>
                </div>

                {showAttachForm && (
                  <form
                    onSubmit={handleAttachContract}
                    className="rounded-lg border border-slate-200 bg-white p-4 space-y-3"
                  >
                    <p className="text-xs font-semibold text-slate-900">
                      Attach Existing Sepolia FairLock Contract
                    </p>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label
                          htmlFor="attach-contract-addr"
                          className="block text-[11px] font-medium text-slate-600"
                        >
                          Contract Address (0x...)
                        </label>
                        <input
                          id="attach-contract-addr"
                          type="text"
                          required
                          value={attachAddress}
                          onChange={(e) => setAttachAddress(e.target.value)}
                          placeholder="0x..."
                          className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs text-slate-900"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="attach-deploy-tx"
                          className="block text-[11px] font-medium text-slate-600"
                        >
                          Deployment Tx Hash (Optional)
                        </label>
                        <input
                          id="attach-deploy-tx"
                          type="text"
                          value={attachTxHash}
                          onChange={(e) => setAttachTxHash(e.target.value)}
                          placeholder="0x..."
                          className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs text-slate-900"
                        />
                      </div>
                    </div>
                    <button
                      type="submit"
                      disabled={attaching}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
                    >
                      {attaching && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      <span>{attaching ? 'Verifying on Sepolia...' : 'Verify & Attach Contract'}</span>
                    </button>
                  </form>
                )}
              </div>
            )}
          </section>
        );
      })()}

      {/* 1. Public Network & Block Explorer Verification */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <h2 className="text-base font-semibold text-slate-950">Network &amp; Explorer Status</h2>

        <dl className="mt-4 divide-y divide-slate-100 text-sm">
          <div className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between">
            <dt className="text-slate-500">Blockchain Network</dt>
            <dd className="font-medium text-slate-950">{details.networkName}</dd>
          </div>

          <div className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between">
            <dt className="text-slate-500">Chain ID</dt>
            <dd className="font-mono font-semibold text-slate-950">{details.chainId}</dd>
          </div>

          <div className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between">
            <dt className="text-slate-500">Smart Contract Address</dt>
            <dd className="flex flex-wrap items-center gap-2">
              {details.isDeployed ? (
                <>
                  <code className="font-mono text-xs font-semibold text-slate-900 break-all">
                    {details.contractAddress}
                  </code>
                  <button
                    type="button"
                    onClick={() => copyValue('contract', details.contractAddress)}
                    className="rounded border border-slate-200 p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
                    aria-label="Copy contract address"
                  >
                    {copiedKey === 'contract' ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                  {details.contractExplorerUrl && (
                    <a
                      href={details.contractExplorerUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline"
                    >
                      <span>View on Sepolia Etherscan</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                </>
              ) : (
                <span className="text-xs font-medium text-amber-700">Deployment pending</span>
              )}
            </dd>
          </div>

          {details.deploymentTxHash && (
            <div className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between">
              <dt className="text-slate-500">Deployment Tx Hash</dt>
              <dd className="flex flex-wrap items-center gap-2">
                <code className="font-mono text-xs text-slate-900">
                  {shortHash(details.deploymentTxHash)}
                </code>
                <button
                  type="button"
                  onClick={() => copyValue('deployTx', details.deploymentTxHash)}
                  className="rounded border border-slate-200 p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
                  aria-label="Copy deployment transaction hash"
                >
                  {copiedKey === 'deployTx' ? (
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
                {details.deploymentTxUrl && (
                  <a
                    href={details.deploymentTxUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline"
                  >
                    <span>Verify Tx on Etherscan</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </dd>
            </div>
          )}

          {details.adminAddress && (
            <div className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between">
              <dt className="text-slate-500">Admin Wallet Address</dt>
              <dd className="flex flex-wrap items-center gap-2">
                <code className="font-mono text-xs font-semibold text-slate-900">
                  {shortAddress(details.adminAddress)}
                </code>
                <button
                  type="button"
                  onClick={() => copyValue('admin', details.adminAddress)}
                  className="rounded border border-slate-200 p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
                  aria-label="Copy admin wallet address"
                >
                  {copiedKey === 'admin' ? (
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
                <a
                  href={`${details.explorerUrl}/address/${details.adminAddress}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline"
                >
                  <span>Etherscan</span>
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </dd>
            </div>
          )}

          <div className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between">
            <dt className="text-slate-500">Single-Wallet Mode</dt>
            <dd
              className={`text-xs font-semibold ${
                details.allowSelfLock ? 'text-emerald-700' : 'text-slate-700'
              }`}
            >
              {details.isDeployed
                ? details.allowSelfLock
                  ? 'Enabled (One wallet can create, lock, and approve)'
                  : 'Disabled (Two separate wallets required)'
                : 'Enabled by default when deployed'}
            </dd>
          </div>

          <div className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between">
            <dt className="text-slate-500">Live On-Chain State</dt>
            <dd className="font-mono text-xs text-slate-800">
              {details.isDeployed && details.liveDealCount !== null
                ? `${details.liveDealCount} deals on-chain · Vault Balance: ${formatEth(details.contractBalanceEth ?? 0)}`
                : 'Awaiting live deployment'}
            </dd>
          </div>
        </dl>

        {details.isDeployed && (
          <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-4 text-xs">
            {details.contractExplorerUrl && (
              <a
                href={details.contractExplorerUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-medium text-slate-800 hover:border-indigo-300 hover:text-indigo-700"
              >
                <span>Open on Etherscan</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
            {details.verifiedCodeUrl && (
              <a
                href={details.verifiedCodeUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-medium text-slate-800 hover:border-indigo-300 hover:text-indigo-700"
              >
                <span>Inspect Verified Contract on Etherscan</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>
        )}
      </section>

      {/* 2. Linked MetaMask Wallet Status */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Wallet className="h-4 w-4 text-indigo-600" />
            <h2 className="text-base font-semibold text-slate-950">MetaMask Wallet Status</h2>
          </div>

          {!hasWallet && (
            <button
              type="button"
              onClick={openAuthModal}
              className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 cursor-pointer"
            >
              {user ? 'Link MetaMask Wallet' : 'Connect MetaMask'}
            </button>
          )}
        </div>

        {hasWallet && user?.walletAddress ? (
          <div className="mt-4 grid grid-cols-1 gap-4 text-xs sm:grid-cols-3">
            <div className="rounded-lg bg-slate-50 p-3">
              <p className="text-slate-500">Wallet Address</p>
              <p className="mt-1 font-mono font-semibold text-slate-900">
                {shortAddress(user.walletAddress)}
              </p>
            </div>
            <div className="rounded-lg bg-slate-50 p-3">
              <p className="text-slate-500">Sepolia Balance</p>
              <p className="mt-1 font-mono text-sm font-semibold text-indigo-700">
                {ethBalance !== null ? formatEth(ethBalance) : '—'}
              </p>
            </div>
            <div className="rounded-lg bg-slate-50 p-3">
              <p className="text-slate-500">Wallet Network</p>
              <p
                className={`mt-1 font-semibold ${
                  isCorrectNetwork ? 'text-emerald-700' : 'text-amber-700'
                }`}
              >
                {isCorrectNetwork
                  ? `Connected to ${details.networkName}`
                  : `Wrong Network (Chain ID ${chainId ?? 'Unknown'})`}
              </p>
            </div>

            {Number(pendingEth) > 0 && (
              <div className="sm:col-span-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-950">
                <span>
                  You have <strong className="font-mono">{formatEth(pendingEth)}</strong> available
                  to claim from escrow withdrawal recovery.
                </span>
                <button
                  type="button"
                  onClick={handleWithdrawPending}
                  className="rounded-lg bg-amber-700 px-3.5 py-1.5 font-semibold text-white hover:bg-amber-800 cursor-pointer"
                >
                  Withdraw Pending ETH
                </button>
              </div>
            )}

            {details.userTransactions.length > 0 && (
              <div className="sm:col-span-3 border-t border-slate-100 pt-3">
                <p className="text-xs font-semibold text-slate-900">
                  Your Verified Transactions ({details.userTransactions.length})
                </p>
                <div className="mt-2 space-y-1.5">
                  {details.userTransactions.slice(0, 8).map((tx) => (
                    <div
                      key={tx.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs"
                    >
                      <div>
                        <p className="font-medium text-slate-800">{tx.action}</p>
                        <p className="text-[11px] text-slate-500">{formatDateTime(tx.createdAt)}</p>
                      </div>
                      <a
                        href={tx.explorerTxUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-mono text-indigo-600 hover:underline"
                      >
                        <span>{shortHash(tx.txHash)}</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <p className="mt-3 text-xs text-slate-500">
            {user
              ? 'No Ethereum wallet is linked to your account yet. Link MetaMask anytime to enable direct on-chain Sepolia ETH settlement.'
              : 'Sign in with MetaMask or link a wallet to your FairLock account to view your on-chain balance and verified transaction history.'}
          </p>
        )}
      </section>

      {/* 3. Live On-Chain Public Events */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <h2 className="text-base font-semibold text-slate-950">Recent On-Chain Activity</h2>
        <p className="mt-1 text-xs text-slate-500">
          Public Ethereum Sepolia event logs. Private project details, deliverable links, and deal
          messages are never written to the blockchain.
        </p>

        {details.recentEvents.length === 0 ? (
          <p className="mt-4 rounded-lg bg-slate-50 p-4 text-xs text-slate-500">
            No recent on-chain events recorded yet.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-4 font-medium">Event</th>
                  <th className="py-2 pr-4 font-medium">Deal</th>
                  <th className="py-2 pr-4 font-medium">Actor</th>
                  <th className="py-2 pr-4 font-medium">Amount</th>
                  <th className="py-2 pr-4 font-medium">Block</th>
                  <th className="py-2 font-medium">Tx Hash</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {details.recentEvents.map((ev, i) => (
                  <tr key={`${ev.txHash}-${i}`}>
                    <td className="py-2.5 pr-4 font-semibold text-slate-900">{ev.eventName}</td>
                    <td className="py-2.5 pr-4 font-mono text-slate-700">
                      {ev.dealId !== null ? `#${ev.dealId}` : '—'}
                    </td>
                    <td className="py-2.5 pr-4 font-mono text-slate-600">
                      {shortAddress(ev.actor)}
                    </td>
                    <td className="py-2.5 pr-4 font-mono text-slate-800">
                      {ev.amountEth ? formatEth(ev.amountEth) : '—'}
                    </td>
                    <td className="py-2.5 pr-4 font-mono text-slate-500">{ev.blockNumber}</td>
                    <td className="py-2.5">
                      <a
                        href={ev.explorerTxUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-mono text-indigo-600 hover:underline"
                      >
                        <span>{shortHash(ev.txHash)}</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 4. User Privacy Summary */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 text-xs text-slate-600">
        <div className="flex items-center gap-2">
          <Shield className="h-4 w-4 text-emerald-600" />
          <h2 className="text-sm font-semibold text-slate-950">Privacy &amp; Data Protection</h2>
        </div>
        <ul className="mt-2.5 list-disc space-y-1 pl-4">
          <li>Private keys, recovery phrases, and personal emails are never requested or stored.</li>
          <li>Deliverable links, scope notes, and Deal Room chat remain strictly off-chain and participant-only.</li>
          <li>Every on-chain state transition is verified directly against Ethereum Sepolia before saving.</li>
        </ul>
      </section>

      <TxStatusModal
        open={txModalOpen}
        title={txModalTitle}
        subtitle={txModalSubtitle}
        status={txStatus}
        onClose={() => setTxModalOpen(false)}
      />
    </div>
  );
}
