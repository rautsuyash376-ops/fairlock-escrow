import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  Loader2,
  RefreshCw,
  Rocket,
  ShieldCheck,
  UserRound,
  Wallet,
} from 'lucide-react';
import { TxStatusModal } from '../components/TxStatusModal';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { useUIMode } from '../context/UIModeContext';
import { api, ApiError } from '../services/api';
import {
  adminVerifyDealOnChain,
  contractSupportsAdminVerify,
  deployFairLockContractOnSepolia,
  type TxStatusUpdate,
} from '../services/web3';
import type { Deal } from '../types';
import { formatDateTime, formatDuration, formatEth, shortAddress, shortHash } from '../utils/format';

export function AdminPage() {
  const navigate = useNavigate();
  const { setMode } = useUIMode();
  const {
    user,
    hasWallet,
    ethBalance,
    isCorrectNetwork,
    contractConfig,
    openAuthModal,
    switchNetwork,
    refreshBalance,
    refreshContractConfig,
  } = useAuth();
  const { toast } = useToast();

  const [pendingDeals, setPendingDeals] = useState<Deal[]>([]);
  const [verifiedDeals, setVerifiedDeals] = useState<Deal[]>([]);
  const [supportsVerify, setSupportsVerify] = useState<boolean>(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [deploying, setDeploying] = useState(false);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [txModal, setTxModal] = useState<{ open: boolean; title: string; subtitle: string }>({
    open: false,
    title: '',
    subtitle: '',
  });
  const [txStatus, setTxStatus] = useState<TxStatusUpdate | null>(null);
  const [pendingSync, setPendingSync] = useState<{ dealId: string; txHash: string } | null>(null);

  const contractReady = Boolean(contractConfig.contractAddress);
  const isAdminWallet = Boolean(
    hasWallet &&
      user?.walletAddress &&
      contractConfig.adminAddress &&
      user.walletAddress.toLowerCase() === contractConfig.adminAddress.toLowerCase()
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [pendingRes, verifiedRes] = await Promise.all([
        api.listDeals({ filter: 'pending_verification' }),
        api.listDeals({ filter: 'verified' }),
      ]);
      setPendingDeals(pendingRes.deals);
      setVerifiedDeals(verifiedRes.deals);

      if (contractConfig.contractAddress && hasWallet) {
        setSupportsVerify(await contractSupportsAdminVerify());
      } else {
        setSupportsVerify(true);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [contractConfig.contractAddress, hasWallet]);

  useEffect(() => {
    loadData();
  }, [loadData, user?.walletAddress, contractConfig.adminAddress]);

  function copyValue(key: string, value: string) {
    navigator.clipboard?.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
  }

  async function handleDeployContract() {
    if (!hasWallet) {
      openAuthModal();
      return;
    }
    setDeploying(true);
    setTxStatus(null);
    setTxModal({
      open: true,
      title: 'Deploy FairLock Contract to Sepolia',
      subtitle: 'Deploys the verification & escrow contract directly from your Admin MetaMask wallet',
    });

    try {
      const deployed = await deployFairLockContractOnSepolia({
        allowSelfLock: true,
        onStatus: setTxStatus,
      });
      await api.registerActiveContract({
        contractAddress: deployed.contractAddress,
        deploymentTxHash: deployed.deploymentTxHash,
      });
      await Promise.all([refreshContractConfig(), refreshBalance()]);
      setSupportsVerify(true);
      setTxModal((prev) => ({ ...prev, open: false }));
      toast({
        variant: 'success',
        title: 'FairLock Contract Deployed',
        description: `Contract ${shortAddress(deployed.contractAddress)} is live on Ethereum Sepolia.`,
      });
    } catch (err) {
      toast({ variant: 'error', title: 'Deployment Failed', description: (err as Error).message });
    } finally {
      setDeploying(false);
    }
  }

  async function syncVerifiedDeal(dealId: string, txHashVerify: string) {
    try {
      await api.adminVerifyDeal(dealId, txHashVerify);
      setPendingSync(null);
      await Promise.all([loadData(), refreshBalance()]);
      setTxModal((prev) => ({ ...prev, open: false }));
      toast({
        variant: 'success',
        title: 'Deal Verified on Ethereum Sepolia',
        description: 'Contract address and transaction hash are now live on Etherscan.',
      });
    } catch (syncErr) {
      setPendingSync({ dealId, txHash: txHashVerify });
      setTxModal((prev) => ({ ...prev, open: false }));
      const isAuthError = syncErr instanceof ApiError && syncErr.status === 401 && syncErr.code === 'AUTH_REQUIRED';
      const cleanMsg = (syncErr as Error).message.replace(/\.+$/, '');
      toast({
        variant: 'error',
        title: 'Tx Confirmed — Retry Sync Needed',
        description: isAuthError
          ? 'Your session expired before saving this verified transaction. Re-sign in with MetaMask, then click Retry Sync (no extra gas charged).'
          : `${cleanMsg}. Click Retry Sync (no extra gas charged).`,
      });
    }
  }

  async function handleVerifyDeal(deal: Deal) {
    if (!hasWallet) {
      openAuthModal();
      return;
    }
    if (!contractReady) {
      toast({
        variant: 'error',
        title: 'Deploy Contract First',
        description: 'Deploy the FairLock contract on Ethereum Sepolia before verifying deals.',
      });
      return;
    }
    if (!isCorrectNetwork) {
      try {
        await switchNetwork();
      } catch (err) {
        toast({ variant: 'error', title: 'Switch Failed', description: (err as Error).message });
        return;
      }
    }

    setVerifyingId(deal.id);
    setTxStatus(null);
    setTxModal({
      open: true,
      title: 'Verify Deal on Ethereum Sepolia',
      subtitle: `Recording "${deal.title}" permanently on-chain (minimal gas only — 0 ETH locked)`,
    });

    try {
      let metadataHash = deal.metadataHash;
      if (!metadataHash) {
        const fresh = await api.getDeal(deal.id);
        metadataHash = fresh.deal.metadataHash;
      }
      if (!metadataHash) {
        throw new Error(
          'Could not read the deal verification hash. Make sure you are signed in with the contract Admin MetaMask wallet.'
        );
      }

      const chainResult = await adminVerifyDealOnChain({
        dealId: deal.id,
        metadataHash,
        amountWei: deal.amountWei,
        durationSeconds: deal.durationSeconds,
        onStatus: setTxStatus,
      });
      await syncVerifiedDeal(deal.id, chainResult.txHash);
    } catch (err) {
      toast({ variant: 'error', title: 'Verification Failed', description: (err as Error).message });
    } finally {
      setVerifyingId(null);
    }
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600">
            Admin Console · Ethereum Sepolia Verification
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-950">
            Deal Verification &amp; On-Chain Proof
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Users create and lock deals in the User Interface at <strong>$0 gas</strong>. Only
            Admin verification runs on Ethereum Sepolia to save test ETH.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={loadData}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh Queue</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setMode('USER');
              navigate('/dashboard');
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 cursor-pointer"
          >
            <UserRound className="h-3.5 w-3.5" />
            <span>Switch to User Interface</span>
          </button>
        </div>
      </div>

      {/* Recovery Banner if Tx succeeded but DB sync failed */}
      {pendingSync && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-xs text-emerald-950 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-semibold">
              Verification confirmed on Sepolia — retry saving record ($0 gas)
            </p>
            <a
              href={`${contractConfig.explorerUrl}/tx/${pendingSync.txHash}`}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-0.5 inline-flex items-center gap-1 font-mono text-indigo-700 underline"
            >
              <span>{shortHash(pendingSync.txHash)}</span>
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
          <button
            type="button"
            onClick={() => syncVerifiedDeal(pendingSync.dealId, pendingSync.txHash)}
            className="rounded-lg bg-emerald-700 px-3.5 py-2 font-semibold text-white hover:bg-emerald-800 cursor-pointer"
          >
            Retry Sync
          </button>
        </div>
      )}

      {/* Admin Wallet & Smart Contract Card */}
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-slate-950">
              Ethereum Sepolia Smart Contract &amp; Admin Wallet
            </h2>
            <p className="text-xs text-slate-500">
              Connect your single MetaMask wallet here to deploy the contract and verify locked user
              deals on-chain.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!hasWallet ? (
              <button
                type="button"
                onClick={openAuthModal}
                className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 cursor-pointer"
              >
                <Wallet className="h-4 w-4" />
                <span>Connect Admin MetaMask</span>
              </button>
            ) : !isCorrectNetwork ? (
              <button
                type="button"
                onClick={() => switchNetwork().catch(() => {})}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-700 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-800 cursor-pointer"
              >
                <AlertTriangle className="h-3.5 w-3.5" />
                <span>Switch to Sepolia</span>
              </button>
            ) : (
              (!contractReady || !supportsVerify) && (
                <button
                  type="button"
                  disabled={deploying}
                  onClick={handleDeployContract}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-60 cursor-pointer"
                >
                  {deploying ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Rocket className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {deploying
                      ? 'Deploying...'
                      : !contractReady
                        ? 'Deploy Contract to Sepolia'
                        : 'Upgrade Contract for $0-Lock Verify'}
                  </span>
                </button>
              )
            )}
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 border-t border-slate-100 pt-4 text-xs sm:grid-cols-3">
          <div className="rounded-lg bg-slate-50 p-3">
            <p className="text-slate-500">Smart Contract Address</p>
            {contractReady ? (
              <div className="mt-1 flex items-center gap-1.5">
                <code className="font-mono font-semibold text-slate-900">
                  {shortAddress(contractConfig.contractAddress)}
                </code>
                <button
                  type="button"
                  onClick={() => copyValue('adminContract', contractConfig.contractAddress)}
                  className="text-slate-400 hover:text-slate-800 cursor-pointer"
                  aria-label="Copy contract address"
                >
                  {copiedKey === 'adminContract' ? (
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
                <a
                  href={`${contractConfig.explorerUrl}/address/${contractConfig.contractAddress}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 font-medium text-indigo-600 hover:underline"
                >
                  <span>Etherscan</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            ) : (
              <p className="mt-1 font-medium text-amber-700">Not deployed yet</p>
            )}
          </div>

          <div className="rounded-lg bg-slate-50 p-3">
            <p className="text-slate-500">Admin Wallet</p>
            <p className="mt-1 font-mono font-semibold text-slate-900">
              {hasWallet && user?.walletAddress
                ? `${shortAddress(user.walletAddress)} · ${ethBalance !== null ? formatEth(ethBalance) : '—'}`
                : 'Not connected'}
            </p>
            {contractConfig.adminAddress && (
              <p className="mt-0.5 text-[11px] text-slate-500">
                On-chain admin: {shortAddress(contractConfig.adminAddress)}
                {isAdminWallet ? ' (Verified)' : ''}
              </p>
            )}
          </div>

          <div className="rounded-lg bg-slate-50 p-3">
            <p className="text-slate-500">Queue Summary</p>
            <p className="mt-1 text-sm font-semibold text-slate-950">
              {pendingDeals.length} Pending · {verifiedDeals.length} Verified On-Chain
            </p>
          </div>
        </div>

        {contractReady && !supportsVerify && (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              Your currently attached contract uses an older version without gas-free verification.
              Click <strong>Upgrade Contract for $0-Lock Verify</strong> above to deploy the latest
              Sepolia contract from MetaMask.
            </span>
          </div>
        )}
      </section>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
          {error}
        </div>
      )}

      {/* Pending Verification Queue */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-amber-600" />
            <h2 className="text-sm font-semibold text-slate-950">
              Pending Verification Queue ({pendingDeals.length})
            </h2>
          </div>
          <span className="text-[11px] text-slate-500">
            Locked in User Interface ($0 gas) — awaiting Admin Sepolia Tx
          </span>
        </div>

        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">Loading verification queue...</div>
        ) : pendingDeals.length === 0 ? (
          <div className="p-8 text-center space-y-2">
            <p className="text-sm font-medium text-slate-900">No locked deals waiting right now</p>
            <p className="text-xs text-slate-500">
              Switch to the User Interface from the menu to create and lock a deal at $0 gas — it
              will appear here immediately for verification.
            </p>
            <button
              type="button"
              onClick={() => {
                setMode('USER');
                navigate('/create');
              }}
              className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 cursor-pointer"
            >
              <span>Go to User Interface &amp; Create Deal</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {pendingDeals.map((deal) => {
              const busyThis = verifyingId === deal.id;
              return (
                <div
                  key={deal.id}
                  className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono text-slate-400">{deal.id}</span>
                      <span className="text-slate-300">·</span>
                      <span className="font-semibold text-amber-700">Locked · Pending Verification</span>
                      <span className="text-slate-300">·</span>
                      <span className="text-slate-500">{deal.category}</span>
                    </div>
                    <h3 className="mt-1 text-base font-semibold text-slate-950">{deal.title}</h3>
                    <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                      <span>
                        Creator:{' '}
                        <strong className="font-medium text-slate-700">
                          {deal.clientProfile.displayName}
                        </strong>
                      </span>
                      <span>
                        Locked by:{' '}
                        <strong className="font-medium text-slate-700">
                          {deal.workerProfile?.displayName || '—'}
                        </strong>
                      </span>
                      <span>Amount: {formatEth(deal.amountEth)}</span>
                      <span>Window: {formatDuration(deal.durationSeconds)}</span>
                      <span>Locked: {formatDateTime(deal.updatedAt)}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={busyThis || deploying || (hasWallet && contractReady && !supportsVerify)}
                      onClick={() => handleVerifyDeal(deal)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
                    >
                      {busyThis ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <ShieldCheck className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {busyThis
                          ? 'Verifying...'
                          : !hasWallet
                            ? 'Connect Wallet to Verify'
                            : 'Verify on Sepolia'}
                      </span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Verified On-Chain Deals */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            <h2 className="text-sm font-semibold text-slate-950">
              Verified on Ethereum Sepolia ({verifiedDeals.length})
            </h2>
          </div>
          <Link
            to="/blockchain"
            className="text-xs font-medium text-indigo-600 hover:underline"
          >
            View Contract Details →
          </Link>
        </div>

        {verifiedDeals.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            Verified deals will appear here with their permanent Sepolia Etherscan contract address
            and transaction hash.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-100 text-slate-500">
                  <th className="px-5 py-2.5 font-medium">Deal</th>
                  <th className="px-4 py-2.5 font-medium">Amount</th>
                  <th className="px-4 py-2.5 font-medium">Contract Address</th>
                  <th className="px-4 py-2.5 font-medium">Verification Tx Hash</th>
                  <th className="px-4 py-2.5 font-medium">Verified At</th>
                  <th className="px-5 py-2.5 font-medium text-right">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {verifiedDeals.map((deal) => {
                  const contractAddr = deal.contractAddress || contractConfig.contractAddress;
                  return (
                    <tr key={deal.id} className="hover:bg-slate-50/70">
                      <td className="px-5 py-3">
                        <p className="font-semibold text-slate-900">{deal.title}</p>
                        <p className="font-mono text-[11px] text-slate-400">{deal.id}</p>
                      </td>
                      <td className="px-4 py-3 font-mono font-medium text-slate-800">
                        {formatEth(deal.amountEth)}
                      </td>
                      <td className="px-4 py-3">
                        {contractAddr ? (
                          <div className="flex items-center gap-1.5">
                            <a
                              href={`${contractConfig.explorerUrl}/address/${contractAddr}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 font-mono text-indigo-600 hover:underline"
                            >
                              <span>{shortAddress(contractAddr)}</span>
                              <ExternalLink className="h-3 w-3" />
                            </a>
                            <button
                              type="button"
                              onClick={() => copyValue(`c-${deal.id}`, contractAddr)}
                              className="text-slate-400 hover:text-slate-700 cursor-pointer"
                              aria-label="Copy contract address"
                            >
                              {copiedKey === `c-${deal.id}` ? (
                                <Check className="h-3 w-3 text-emerald-600" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                            </button>
                          </div>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {deal.txHashVerify ? (
                          <div className="flex items-center gap-1.5">
                            <a
                              href={`${contractConfig.explorerUrl}/tx/${deal.txHashVerify}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 font-mono text-emerald-700 font-semibold hover:underline"
                            >
                              <span>{shortHash(deal.txHashVerify)}</span>
                              <ExternalLink className="h-3 w-3" />
                            </a>
                            <button
                              type="button"
                              onClick={() => copyValue(`t-${deal.id}`, deal.txHashVerify!)}
                              className="text-slate-400 hover:text-slate-700 cursor-pointer"
                              aria-label="Copy transaction hash"
                            >
                              {copiedKey === `t-${deal.id}` ? (
                                <Check className="h-3 w-3 text-emerald-600" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                            </button>
                          </div>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="px-4 py-3 text-slate-500">
                        {formatDateTime(deal.verifiedAt || deal.updatedAt)}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <Link
                          to={`/deal/${deal.id}`}
                          className="font-medium text-indigo-600 hover:underline"
                        >
                          Open
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <TxStatusModal
        open={txModal.open}
        title={txModal.title}
        subtitle={txModal.subtitle}
        status={txStatus}
        onClose={() => setTxModal((prev) => ({ ...prev, open: false }))}
      />
    </div>
  );
}
