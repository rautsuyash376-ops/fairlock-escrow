import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  FileText,
  Flame,
  Lock,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import { ConfirmModal } from '../components/ConfirmModal';
import { HonestyInlineLabel } from '../components/Navbar';
import { ReceiptModal } from '../components/ReceiptModal';
import { TxStatusModal } from '../components/TxStatusModal';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { useUIMode } from '../context/UIModeContext';
import { api, ApiError } from '../services/api';
import {
  adminApproveDealOnChain,
  adminVerifyDealOnChain,
  approveWorkOnChain,
  cancelDealOnChain,
  joinDealOnChain,
  submitWorkOnChain,
  triggerCharityOnChain,
  type TxStatusUpdate,
} from '../services/web3';
import type { ActivityLog, Deal, Message } from '../types';
import {
  formatDateTime,
  formatDuration,
  formatEth,
  getStatusMeta,
  isSafeHttpUrl,
  shortAddress,
  shortHash,
} from '../utils/format';

const SAMPLE_DELIVERABLE_URLS = [
  'https://github.com/fairlock-demo/deliverable-',
  'https://figma.com/file/fairlock-demo/handoff-',
  'https://docs.google.com/document/d/fairlock-demo-',
];

const SAMPLE_DELIVERABLE_NOTES = [
  'Completed all requested scope items and verified responsive layouts before handoff.',
  'Deliverables are organized, tested, and ready for final review and approval.',
  'All milestones outlined in the deal scope are finished and linked above.',
];

const SAMPLE_CHAT_MESSAGES = [
  'Hi, I have reviewed the scope and locked the deal for Admin verification.',
  'Quick update: all deal terms look clear on my end.',
  'Ready to proceed — please review the details and let me know if anything needs adjustment.',
];

function generateRandomDealRoomDraft() {
  const tag = Math.floor(100 + Math.random() * 900);
  const urlBase =
    SAMPLE_DELIVERABLE_URLS[Math.floor(Math.random() * SAMPLE_DELIVERABLE_URLS.length)];
  return {
    deliverableUrl: `${urlBase}${tag}`,
    deliverableNotes:
      SAMPLE_DELIVERABLE_NOTES[Math.floor(Math.random() * SAMPLE_DELIVERABLE_NOTES.length)],
    chatInput:
      SAMPLE_CHAT_MESSAGES[Math.floor(Math.random() * SAMPLE_CHAT_MESSAGES.length)],
  };
}

export function DealRoomPage() {
  const { id } = useParams<{ id: string }>();
  const { isAdminMode } = useUIMode();
  const {
    user,
    hasWallet,
    isCorrectNetwork,
    switchNetwork,
    contractConfig,
    openAuthModal,
    refreshBalance,
    refreshUser,
  } = useAuth();
  const { toast } = useToast();

  const [deal, setDeal] = useState<Deal | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [charityAddress, setCharityAddress] = useState('');
  const [contractAddress, setContractAddress] = useState('');
  const [adminAddress, setAdminAddress] = useState('');
  const [allowSelfLock, setAllowSelfLock] = useState(false);
  const [explorerUrl, setExplorerUrl] = useState('https://sepolia.etherscan.io');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [initialInputs] = useState(() => generateRandomDealRoomDraft());
  const [deliverableUrl, setDeliverableUrl] = useState(initialInputs.deliverableUrl);
  const [deliverableNotes, setDeliverableNotes] = useState(initialInputs.deliverableNotes);
  const [chatInput, setChatInput] = useState(initialInputs.chatInput);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [nowMs, setNowMs] = useState(Date.now());
  const [txModal, setTxModal] = useState<{ open: boolean; title: string; subtitle: string }>({
    open: false,
    title: '',
    subtitle: '',
  });
  const [txStatus, setTxStatus] = useState<TxStatusUpdate | null>(null);
  const [confirmKind, setConfirmKind] = useState<'CANCEL' | 'APPROVE' | 'CHARITY' | null>(null);
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pendingSync, setPendingSync] = useState<{
    label: string;
    txHash: string;
    retry: () => Promise<void>;
  } | null>(null);

  const loadDeal = useCallback(async () => {
    if (!id) return;
    try {
      const res = await api.getDeal(id);
      setDeal(res.deal);
      setMessages(res.messages);
      setLogs(res.activityLogs);
      setCharityAddress(res.charityAddress);
      setContractAddress(res.contractAddress || contractConfig.contractAddress || '');
      setAdminAddress(res.adminAddress || '');
      setAllowSelfLock(Boolean(res.allowSelfLock));
      setExplorerUrl(res.explorerUrl);
      if (res.deal.deliverableUrl) setDeliverableUrl(res.deal.deliverableUrl);
      if (res.deal.deliverableNotes) setDeliverableNotes(res.deal.deliverableNotes);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    loadDeal();
  }, [loadDeal, user?.id, user?.walletAddress]);

  // Countdown tick every second when Active or Submitted
  useEffect(() => {
    if (!deal?.deadlineAt || (deal.status !== 'ACTIVE' && deal.status !== 'SUBMITTED')) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [deal?.deadlineAt, deal?.status]);

  if (loading) {
    return (
      <div className="mx-auto max-w-5xl px-4 py-12 text-center text-sm text-slate-500">
        Loading Deal Room...
      </div>
    );
  }

  if (error || !deal) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-12">
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-800">
          {error || 'Deal not found.'}
        </div>
        <Link to="/dashboard" className="mt-4 inline-block text-sm text-indigo-700 hover:underline">
          ← Back to Deals
        </Link>
      </div>
    );
  }

  const isOnChainDeal = deal.settlementMode === 'ON_CHAIN';
  const viewerAddr = user?.walletAddress?.toLowerCase() || '';
  const isClient = Boolean(
    user &&
      ((deal.clientUserId && deal.clientUserId === user.id) ||
        (viewerAddr && viewerAddr === deal.clientAddress.toLowerCase()))
  );
  const isWorker = Boolean(
    user &&
      ((deal.workerUserId && deal.workerUserId === user.id) ||
        (viewerAddr && deal.workerAddress && viewerAddr === deal.workerAddress.toLowerCase()))
  );
  const isParticipant = isClient || isWorker;
  const isAdminWallet = Boolean(
    hasWallet &&
      user?.walletAddress &&
      adminAddress &&
      user.walletAddress.toLowerCase() === adminAddress.toLowerCase()
  );

  function copyValue(key: string, text: string) {
    navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
  }

  const deadlineMs = deal.deadlineAt ? new Date(deal.deadlineAt).getTime() : null;
  const remainingSec = deadlineMs ? Math.max(0, Math.floor((deadlineMs - nowMs) / 1000)) : null;
  const isExpired = remainingSec === 0 && (deal.status === 'ACTIVE' || deal.status === 'SUBMITTED');
  const statusMeta = getStatusMeta(deal.status);

  function formatCountdown(sec: number): string {
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    if (d > 0) return `${d}d ${h}h ${m}m`;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  async function runSyncWithRecovery(
    label: string,
    txHash: string,
    syncFn: () => Promise<void>,
    successTitle: string,
    successDesc: string
  ) {
    try {
      await syncFn();
      setPendingSync(null);
      await Promise.all([loadDeal(), refreshBalance(), refreshUser()]);
      setTxModal((prev) => ({ ...prev, open: false }));
      toast({ variant: 'success', title: successTitle, description: successDesc });
    } catch (syncErr) {
      setTxModal((prev) => ({ ...prev, open: false }));
      setPendingSync({
        label,
        txHash,
        retry: async () => {
          setBusy(true);
          try {
            await runSyncWithRecovery(label, txHash, syncFn, successTitle, successDesc);
          } finally {
            setBusy(false);
          }
        },
      });
      const isAuthError = syncErr instanceof ApiError && syncErr.status === 401 && syncErr.code === 'AUTH_REQUIRED';
      const cleanMsg = (syncErr as Error).message.replace(/\.+$/, '');
      toast({
        variant: 'error',
        title: 'On-Chain Tx Confirmed — Sync Retry Available',
        description: isAuthError
          ? 'Your session expired before saving this transaction. Re-sign in with MetaMask, then click "Retry Sync" (no extra ETH spent).'
          : `${cleanMsg}. Click "Retry Sync" (no extra ETH spent).`,
      });
    }
  }

  async function handleJoin() {
    if (!user) {
      openAuthModal();
      return;
    }

    if (!isOnChainDeal) {
      setBusy(true);
      try {
        await api.joinDeal(deal!.id);
        await Promise.all([loadDeal(), refreshUser()]);
        toast({
          variant: 'success',
          title: 'Joined Escrow Deal',
          description: `Committed ${formatEth(deal!.amountEth)} worker deposit. Countdown is now active.`,
        });
      } catch (err) {
        toast({ variant: 'error', title: 'Join Failed', description: (err as Error).message });
      } finally {
        setBusy(false);
      }
      return;
    }

    if (!hasWallet) {
      openAuthModal();
      return;
    }

    setBusy(true);
    setTxModal({
      open: true,
      title: 'Join Deal on Ethereum Sepolia',
      subtitle: `Locks ${formatEth(deal!.amountEth)} (1x worker deposit) + Sepolia gas`,
    });
    try {
      const { txHash } = await joinDealOnChain(
        deal!.onChainDealId!,
        deal!.amountWei,
        setTxStatus
      );
      await runSyncWithRecovery(
        'Join Deal',
        txHash,
        async () => {
          await api.joinDeal(deal!.id, txHash);
        },
        'Joined Escrow Vault',
        `Locked ${formatEth(deal!.amountEth)} on Sepolia. Countdown is now live.`
      );
    } catch (err) {
      toast({ variant: 'error', title: 'Join Failed', description: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function handleLockForVerification() {
    if (!user) {
      openAuthModal();
      return;
    }
    setBusy(true);
    try {
      await api.lockDeal(deal!.id);
      await Promise.all([loadDeal(), refreshUser()]);
      toast({
        variant: 'success',
        title: 'Deal Locked ($0 Gas)',
        description: 'Sent to Admin for Ethereum Sepolia verification.',
      });
    } catch (err) {
      toast({ variant: 'error', title: 'Lock Failed', description: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function handleAdminVerify() {
    if (!hasWallet) {
      openAuthModal();
      return;
    }
    setBusy(true);
    setTxStatus(null);
    setTxModal({
      open: true,
      title: 'Verify Deal on Ethereum Sepolia',
      subtitle: `Recording "${deal!.title}" permanently on-chain (minimal gas only — 0 ETH locked)`,
    });
    try {
      const chainRes = await adminVerifyDealOnChain({
        dealId: deal!.id,
        metadataHash: deal!.metadataHash,
        amountWei: deal!.amountWei,
        durationSeconds: deal!.durationSeconds,
        onStatus: setTxStatus,
      });
      await runSyncWithRecovery(
        'Admin Verify Deal',
        chainRes.txHash,
        async () => {
          await api.adminVerifyDeal(deal!.id, chainRes.txHash);
        },
        'Deal Verified on Ethereum Sepolia',
        'Contract address and transaction hash are now live on Sepolia Etherscan.'
      );
    } catch (err) {
      toast({ variant: 'error', title: 'Verification Failed', description: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function handleCancel() {
    setConfirmKind(null);
    if (!isOnChainDeal) {
      setBusy(true);
      try {
        await api.cancelDeal(deal!.id);
        await loadDeal();
        toast({
          variant: 'success',
          title: 'Deal Cancelled',
          description: `Released ${formatEth(deal!.amountEth * 2)} client deposit.`,
        });
      } catch (err) {
        toast({ variant: 'error', title: 'Cancel Failed', description: (err as Error).message });
      } finally {
        setBusy(false);
      }
      return;
    }

    setBusy(true);
    setTxModal({
      open: true,
      title: 'Cancel Deal & Reclaim ETH',
      subtitle: `Returns ${formatEth(deal!.amountEth * 2)} directly to your wallet`,
    });
    try {
      const { txHash } = await cancelDealOnChain(deal!.onChainDealId!, setTxStatus);
      await runSyncWithRecovery(
        'Cancel Deal',
        txHash,
        async () => {
          await api.cancelDeal(deal!.id, txHash);
        },
        'Deal Cancelled On-Chain',
        `Reclaimed ${formatEth(deal!.amountEth * 2)} back to your wallet.`
      );
    } catch (err) {
      toast({ variant: 'error', title: 'Cancel Failed', description: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmitWork(e: React.FormEvent) {
    e.preventDefault();
    const cleanUrl = deliverableUrl.trim();
    const cleanNotes = deliverableNotes.trim();
    if (!isSafeHttpUrl(cleanUrl)) {
      toast({
        variant: 'error',
        title: 'Invalid URL',
        description: 'Deliverable link must start with https:// or http://.',
      });
      return;
    }

    if (!isOnChainDeal) {
      setBusy(true);
      try {
        await api.submitWork(deal!.id, {
          deliverableUrl: cleanUrl,
          deliverableNotes: cleanNotes,
        });
        await loadDeal();
        toast({
          variant: 'success',
          title: 'Deliverable Submitted',
          description: 'Your deliverable is now ready for client review and approval.',
        });
      } catch (err) {
        toast({ variant: 'error', title: 'Submit Failed', description: (err as Error).message });
      } finally {
        setBusy(false);
      }
      return;
    }

    setBusy(true);
    setTxModal({
      open: true,
      title: 'Commit Deliverable Proof Hash',
      subtitle: 'Stores only keccak256 hash on-chain (URL stays private off-chain)',
    });
    try {
      const { txHash } = await submitWorkOnChain(deal!.onChainDealId!, cleanUrl, setTxStatus);
      await runSyncWithRecovery(
        'Submit Work',
        txHash,
        async () => {
          await api.submitWork(deal!.id, {
            deliverableUrl: cleanUrl,
            deliverableNotes: cleanNotes,
            txHash,
          });
        },
        'Deliverable Submitted',
        'Proof hash recorded on Ethereum. Awaiting client approval.'
      );
    } catch (err) {
      toast({ variant: 'error', title: 'Submit Failed', description: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function handleApprove() {
    setConfirmKind(null);
    if (!isOnChainDeal) {
      setBusy(true);
      try {
        await api.approveWork(deal!.id);
        await Promise.all([loadDeal(), refreshUser()]);
        toast({
          variant: 'success',
          title: 'Honest Settlement Complete',
          description: 'Worker credited 2x and Client refunded 1x with 0% platform fee.',
        });
      } catch (err) {
        toast({ variant: 'error', title: 'Approval Failed', description: (err as Error).message });
      } finally {
        setBusy(false);
      }
      return;
    }

    setBusy(true);
    setTxModal({
      open: true,
      title: isAdminWallet ? 'Admin Approve Deal & Release ETH' : 'Approve Work & Release ETH',
      subtitle: isAdminWallet
        ? `Releases ${formatEth(deal!.amountEth * 3)} from the smart contract vault on Sepolia`
        : `Sends ${formatEth(deal!.amountEth * 2)} to Worker & ${formatEth(deal!.amountEth)} back to you`,
    });
    try {
      const { txHash } = isAdminWallet
        ? await adminApproveDealOnChain(deal!.onChainDealId!, setTxStatus)
        : await approveWorkOnChain(deal!.onChainDealId!, setTxStatus);
      await runSyncWithRecovery(
        isAdminWallet ? 'Admin Approve Deal' : 'Approve Work',
        txHash,
        async () => {
          await api.approveWork(deal!.id, txHash);
        },
        isAdminWallet ? 'Deal Approved by Admin' : 'Honest Settlement Complete',
        'ETH released on Ethereum Sepolia with 0% platform fee.'
      );
    } catch (err) {
      toast({ variant: 'error', title: 'Approval Failed', description: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function handleCharity() {
    setConfirmKind(null);
    if (!isOnChainDeal) {
      setBusy(true);
      try {
        await api.triggerCharity(deal!.id);
        await loadDeal();
        toast({
          variant: 'success',
          title: 'Deadline Timeout Executed',
          description: `All ${formatEth(deal!.amountEth * 3)} routed to Public Charity.`,
        });
      } catch (err) {
        toast({ variant: 'error', title: 'Timeout Failed', description: (err as Error).message });
      } finally {
        setBusy(false);
      }
      return;
    }

    setBusy(true);
    setTxModal({
      open: true,
      title: 'Trigger Charity Timeout',
      subtitle: `Routes all ${formatEth(deal!.amountEth * 3)} permanently to Public Charity`,
    });
    try {
      const { txHash } = await triggerCharityOnChain(deal!.onChainDealId!, setTxStatus);
      await runSyncWithRecovery(
        'Charity Timeout',
        txHash,
        async () => {
          await api.triggerCharity(deal!.id, txHash);
        },
        'Donated to Public Charity',
        `All ${formatEth(deal!.amountEth * 3)} routed on-chain.`
      );
    } catch (err) {
      toast({ variant: 'error', title: 'Timeout Failed', description: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function handleSendMessage(e: React.FormEvent) {
    e.preventDefault();
    if (!chatInput.trim()) return;
    try {
      const res = await api.postMessage(deal!.id, chatInput.trim());
      setMessages((prev) => [...prev, res.message]);
      setChatInput('');
    } catch (err) {
      toast({ variant: 'error', title: 'Message Failed', description: (err as Error).message });
    }
  }

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/dashboard"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to Deals</span>
        </Link>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(window.location.href);
              setCopiedLink(true);
              setTimeout(() => setCopiedLink(false), 1600);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            {copiedLink ? (
              <Check className="h-3.5 w-3.5 text-emerald-600" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            <span>{copiedLink ? 'Link Copied' : 'Share Deal Link'}</span>
          </button>

          {(deal.status === 'COMPLETED' ||
            deal.status === 'DONATED_TO_CHARITY' ||
            deal.status === 'CANCELLED') && (
            <button
              type="button"
              onClick={() => setReceiptOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 cursor-pointer"
            >
              <FileText className="h-3.5 w-3.5" />
              <span>View Receipt</span>
            </button>
          )}
        </div>
      </div>

      {/* Deal Header */}
      <div className="mt-4 rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-mono font-semibold text-slate-500">
              {isOnChainDeal && deal.onChainDealId !== null
                ? `Ethereum Deal #${deal.onChainDealId}`
                : `Standard Deal · ${deal.id.slice(0, 10)}`}
            </span>
            <span className="text-slate-300">·</span>
            <span className={`font-semibold ${statusMeta.textClass}`}>{statusMeta.label}</span>
          </div>

          {remainingSec !== null && (deal.status === 'ACTIVE' || deal.status === 'SUBMITTED') && (
            <div
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1 font-mono text-xs font-semibold ${
                isExpired
                  ? 'bg-rose-50 text-rose-700 border border-rose-200'
                  : 'bg-amber-50 text-amber-800 border border-amber-200'
              }`}
            >
              <Clock className="h-3.5 w-3.5" />
              <span>{isExpired ? 'Deadline Expired' : formatCountdown(remainingSec)}</span>
            </div>
          )}
        </div>

        <h1 className="mt-2 text-2xl font-bold text-slate-950">{deal.title}</h1>
        <p className="mt-2 text-sm leading-relaxed text-slate-600">{deal.description}</p>

        {isOnChainDeal && contractAddress && (
          <div className="mt-4 flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
            <span className="text-slate-500">Smart Contract:</span>
            <code className="font-mono font-semibold text-slate-900 break-all">
              {contractAddress}
            </code>
            <button
              type="button"
              onClick={() => copyValue('headerContract', contractAddress)}
              className="rounded border border-slate-200 bg-white p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
              aria-label="Copy smart contract address"
            >
              {copiedKey === 'headerContract' ? (
                <Check className="h-3 w-3 text-emerald-600" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
            </button>
            <a
              href={`${explorerUrl}/address/${contractAddress}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium text-indigo-600 hover:underline"
            >
              <span>View on Sepolia Etherscan</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        )}

        {/* Vault Summary Row */}
        <div className="mt-5 grid grid-cols-2 gap-4 border-t border-slate-100 pt-4 text-xs sm:grid-cols-4">
          <div>
            <p className="text-slate-500">Work Payment (1x)</p>
            <p className="mt-0.5 font-mono text-sm font-semibold text-slate-900">
              {formatEth(deal.amountEth)}
            </p>
          </div>
          <div>
            <p className="text-slate-500">Client Deposit (2x)</p>
            <p className="mt-0.5 font-mono text-sm font-semibold text-indigo-700">
              {formatEth(deal.amountEth * 2)}
            </p>
          </div>
          <div>
            <p className="text-slate-500">Total Vault (3x)</p>
            <p className="mt-0.5 font-mono text-sm font-semibold text-slate-900">
              {formatEth(deal.amountEth * 3)}
            </p>
          </div>
          <div>
            <p className="text-slate-500">Window</p>
            <p className="mt-0.5 text-sm font-medium text-slate-900">
              {formatDuration(deal.durationSeconds)}
            </p>
          </div>
        </div>
      </div>

      {isAdminMode && isOnChainDeal && hasWallet && !isCorrectNetwork && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
          <span>
            MetaMask is not on <strong>{contractConfig.networkName}</strong>. Switch networks
            before sending any on-chain Deal Room transaction.
          </span>
          <button
            type="button"
            onClick={() => switchNetwork().catch(() => {})}
            className="rounded-md bg-amber-700 px-3 py-1.5 font-semibold text-white hover:bg-amber-800 cursor-pointer"
          >
            Switch to Sepolia
          </button>
        </div>
      )}

      {/* Main Content Grid */}
      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left Column: Actions & Deliverable & Private Chat */}
        <div className="space-y-6 lg:col-span-7">
          {pendingSync && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-xs text-emerald-950">
              <p className="font-semibold">
                {pendingSync.label} Confirmed on Ethereum — Retry Sync Needed ($0 gas)
              </p>
              <p className="mt-1">
                Tx Hash:{' '}
                <a
                  href={`${explorerUrl}/tx/${pendingSync.txHash}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-mono text-indigo-700 underline"
                >
                  <span>{shortHash(pendingSync.txHash)}</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() => pendingSync.retry()}
                className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-2 font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>{busy ? 'Syncing...' : 'Retry Sync Deal Room ($0 gas)'}</span>
              </button>
            </div>
          )}

          {/* Action Card */}
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="text-sm font-semibold text-slate-950">
              {deal.txHashVerify
                ? 'Verified on Ethereum Sepolia'
                : isOnChainDeal
                  ? 'Ethereum Escrow Action'
                  : 'Deal Status & Action'}
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              {deal.txHashVerify
                ? 'This deal is permanently verified on Ethereum Sepolia. View the contract address and transaction hash on Etherscan.'
                : isOnChainDeal
                  ? 'Actions below execute directly on Ethereum Sepolia via MetaMask.'
                  : 'Creating and locking deals require $0 gas (no Sepolia ETH). Only Admin verification executes on Ethereum Sepolia.'}
            </p>

            <div className="mt-4">
              {deal.status === 'OPEN' && (
                <div className="flex flex-wrap items-center gap-3">
                  {!user ? (
                    <button
                      type="button"
                      onClick={openAuthModal}
                      className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 cursor-pointer"
                    >
                      Sign In to Lock This Deal ($0 Gas)
                    </button>
                  ) : !isOnChainDeal ? (
                    <>
                      <p className="w-full text-xs text-slate-600">
                        Lock this deal at <strong>$0 gas</strong> (no Sepolia ETH needed) to send it
                        to Admin for Ethereum Sepolia verification.
                      </p>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={handleLockForVerification}
                        className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-60 cursor-pointer"
                      >
                        <Lock className="h-3.5 w-3.5" />
                        <span>Lock Deal &amp; Send for Admin Verification ($0 Gas)</span>
                      </button>
                      {isClient && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setConfirmKind('CANCEL')}
                          className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 cursor-pointer"
                        >
                          Cancel Deal
                        </button>
                      )}
                    </>
                  ) : isClient ? (
                    <>
                      <p className="w-full text-xs text-slate-600">
                        {isOnChainDeal && allowSelfLock
                          ? 'Single-Wallet Mode is enabled. Lock this deal right now with your same MetaMask wallet (1x ETH deposit), or cancel to reclaim your 2x ETH.'
                          : `Share this Deal Room link with your worker. You can cancel and reclaim ${formatEth(deal.amountEth * 2)} anytime before they join.`}
                      </p>
                      {isOnChainDeal && allowSelfLock && hasWallet && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={handleJoin}
                          className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-60 cursor-pointer"
                        >
                          <Lock className="h-3.5 w-3.5" />
                          <span>Lock Deal ({formatEth(deal.amountEth)} — Same Wallet)</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmKind('CANCEL')}
                        className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 cursor-pointer"
                      >
                        Cancel Deal &amp; Reclaim {formatEth(deal.amountEth * 2)}
                      </button>
                    </>
                  ) : isOnChainDeal && !hasWallet ? (
                    isAdminMode ? (
                      <div className="w-full rounded-lg border border-indigo-200 bg-indigo-50/60 p-3.5 text-xs text-indigo-950">
                        <p className="font-semibold">Admin MetaMask wallet required</p>
                        <p className="mt-1 text-indigo-900/80">
                          This deal settles directly on Ethereum Sepolia. Connect MetaMask in the
                          Admin Interface to proceed.
                        </p>
                        <button
                          type="button"
                          onClick={openAuthModal}
                          className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 cursor-pointer"
                        >
                          <Wallet className="h-3.5 w-3.5" />
                          <span>Connect Admin MetaMask</span>
                        </button>
                      </div>
                    ) : (
                      <div className="w-full rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs text-slate-700">
                        <p className="font-semibold text-slate-900">Managed in Admin Interface</p>
                        <p className="mt-1 text-slate-600">
                          No wallet connection is needed in the User Interface. On-chain actions for
                          this deal are handled by the Admin.
                        </p>
                      </div>
                    )
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleJoin}
                      className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-60 cursor-pointer"
                    >
                      <Lock className="h-3.5 w-3.5" />
                      <span>
                        Lock Deal &amp; Commit {formatEth(deal.amountEth)} (1x Deposit)
                      </span>
                    </button>
                  )}
                </div>
              )}

              {(deal.status === 'ACTIVE' || deal.status === 'SUBMITTED') && (
                <div className="space-y-4">
                  {/* Worker Deliverable Submission */}
                  {isWorker && !isExpired && (
                    <form onSubmit={handleSubmitWork} className="space-y-3 rounded-lg bg-slate-50 p-4">
                      <p className="text-xs font-semibold text-slate-900">
                        {isOnChainDeal
                          ? 'Submit Deliverable (URL stays private off-chain; proof hash recorded on Ethereum)'
                          : 'Submit Deliverable (Private to Client & Worker)'}
                      </p>
                      <input
                        type="url"
                        required
                        value={deliverableUrl}
                        onChange={(e) => setDeliverableUrl(e.target.value)}
                        placeholder="https://github.com/... or https://figma.com/..."
                        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
                      />
                      <textarea
                        rows={2}
                        value={deliverableNotes}
                        onChange={(e) => setDeliverableNotes(e.target.value)}
                        placeholder="Optional handoff notes for the client..."
                        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
                      />
                      <button
                        type="submit"
                        disabled={busy}
                        className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-60 cursor-pointer"
                      >
                        {isOnChainDeal ? 'Commit Proof Hash On-Chain' : 'Submit Deliverable'}
                      </button>
                    </form>
                  )}

                  {/* Participant-Only Deliverable Viewer */}
                  {isParticipant && deal.deliverableUrl && isSafeHttpUrl(deal.deliverableUrl) && (
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-4 text-xs">
                      <p className="font-semibold text-emerald-900">
                        Submitted Deliverable (Visible Only to Participants)
                      </p>
                      <a
                        href={deal.deliverableUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-1 inline-flex items-center gap-1 font-medium text-indigo-700 hover:underline break-all"
                      >
                        <span>{deal.deliverableUrl}</span>
                        <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                      </a>
                      {deal.deliverableNotes && (
                        <p className="mt-1.5 text-slate-700">{deal.deliverableNotes}</p>
                      )}
                    </div>
                  )}

                  {!isOnChainDeal && !deal.txHashVerify && (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950">
                      <div className="flex items-center gap-2">
                        <Clock className="h-4 w-4 text-amber-700 shrink-0" />
                        <span>
                          <strong>Locked ($0 gas) — Waiting for Admin Verification</strong> on
                          Ethereum Sepolia.
                        </span>
                      </div>
                      {isAdminMode && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={handleAdminVerify}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
                        >
                          <ShieldCheck className="h-3.5 w-3.5" />
                          <span>Verify on Sepolia</span>
                        </button>
                      )}
                    </div>
                  )}

                  {isOnChainDeal && (
                    <div className="flex items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50/50 px-3.5 py-2.5 text-xs font-medium text-indigo-950">
                      <Lock className="h-4 w-4 text-indigo-600 shrink-0" />
                      <span>
                        Locked in Smart Contract Vault ({formatEth(deal.amountEth * 3)} — 3x ETH
                        held on Ethereum Sepolia)
                      </span>
                    </div>
                  )}

                  {/* Admin Approve or Client Approve Work */}
                  {(isOnChainDeal ? isAdminWallet || isClient : isAdminMode && isClient) && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmKind('APPROVE')}
                      className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      <span>
                        {isOnChainDeal && isAdminWallet
                          ? `Admin Approve Deal & Release ${formatEth(deal.amountEth * 3)}`
                          : `Approve Work & Release ${formatEth(deal.amountEth * 2)} to Worker (0% Fee)`}
                      </span>
                    </button>
                  )}

                  {/* Charity Timeout when expired */}
                  {isExpired && (
                    <div className="rounded-lg border border-rose-200 bg-rose-50 p-4">
                      <p className="text-xs font-semibold text-rose-900">
                        Deadline Expired — Charity Timeout Unlocked
                      </p>
                      <p className="mt-1 text-xs text-rose-800">
                        The delivery and approval deadline has passed. All{' '}
                        <strong className="font-mono">{formatEth(deal.amountEth * 3)}</strong> can
                        now be routed to Public Charity.
                      </p>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          user && (!isOnChainDeal || hasWallet)
                            ? setConfirmKind('CHARITY')
                            : openAuthModal()
                        }
                        className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700 cursor-pointer"
                      >
                        <Flame className="h-3.5 w-3.5" />
                        <span>
                          {isOnChainDeal
                            ? 'Trigger Charity Timeout On-Chain'
                            : 'Execute Charity Timeout'}
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {deal.status === 'COMPLETED' && (
                <div className="space-y-2.5 rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-xs text-emerald-950">
                  <div className="flex items-center gap-2 font-semibold text-emerald-900">
                    <ShieldCheck className="h-4 w-4 shrink-0" />
                    <span>
                      {deal.txHashVerify
                        ? 'Verified & Recorded on Ethereum Sepolia'
                        : `Settled honestly${isOnChainDeal ? ' on Ethereum Sepolia' : ''}`}
                    </span>
                  </div>
                  {deal.txHashVerify ? (
                    <div className="space-y-1.5 pt-1 border-t border-emerald-200/70">
                      {(deal.contractAddress || contractAddress) && (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-emerald-800">Smart Contract Address</span>
                          <a
                            href={`${explorerUrl}/address/${deal.contractAddress || contractAddress}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 font-mono font-semibold text-indigo-700 hover:underline break-all"
                          >
                            <span>{deal.contractAddress || contractAddress}</span>
                            <ExternalLink className="h-3 w-3 shrink-0" />
                          </a>
                        </div>
                      )}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-emerald-800">Verification Tx Hash</span>
                        <a
                          href={`${explorerUrl}/tx/${deal.txHashVerify}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-mono font-semibold text-indigo-700 hover:underline"
                        >
                          <span>{shortHash(deal.txHashVerify)}</span>
                          <ExternalLink className="h-3 w-3 shrink-0" />
                        </a>
                      </div>
                    </div>
                  ) : (
                    <span>
                      Worker received{' '}
                      <strong className="font-mono">{formatEth(deal.amountEth * 2)}</strong> and
                      Client received{' '}
                      <strong className="font-mono">{formatEth(deal.amountEth)}</strong> back (0%
                      fee).
                    </span>
                  )}
                </div>
              )}

              {deal.status === 'DONATED_TO_CHARITY' && (
                <div className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-900">
                  <ShieldAlert className="h-4 w-4 shrink-0" />
                  <span>
                    Timeout executed: all{' '}
                    <strong className="font-mono">{formatEth(deal.amountEth * 3)}</strong> was
                    permanently routed to Public Charity
                    {charityAddress ? ` (${shortAddress(charityAddress)})` : ''}.
                  </span>
                </div>
              )}

              {deal.status === 'CANCELLED' && (
                <p className="text-xs text-slate-600">
                  Cancelled by the client before any worker joined. Full 2x deposit returned.
                </p>
              )}
            </div>
          </div>

          {/* Private Participant-Only Chat */}
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-950">Private Deal Chat</h2>
              <span className="text-[11px] text-slate-500">Participant-Only · $0 Gas</span>
            </div>

            {!isParticipant ? (
              <p className="mt-3 rounded-lg bg-slate-50 p-4 text-xs text-slate-600">
                Privacy protection: Deal chat messages and deliverable links are only visible to the
                client and assigned worker.
              </p>
            ) : (
              <>
                <div className="mt-3 max-h-64 space-y-2.5 overflow-y-auto rounded-lg bg-slate-50 p-3">
                  {messages.length === 0 ? (
                    <p className="text-center text-xs text-slate-400 py-4">
                      No messages yet. Coordinate milestones privately here.
                    </p>
                  ) : (
                    messages.map((msg) => (
                      <div
                        key={msg.id}
                        className="rounded-lg border border-slate-200 bg-white p-2.5 text-xs"
                      >
                        <div className="flex items-center justify-between text-[11px] text-slate-500">
                          <span className="font-medium text-slate-800">{msg.senderName}</span>
                          <span>{formatDateTime(msg.createdAt)}</span>
                        </div>
                        <p className="mt-1 text-slate-700 whitespace-pre-wrap">{msg.content}</p>
                      </div>
                    ))
                  )}
                </div>

                <form onSubmit={handleSendMessage} className="mt-3 flex gap-2">
                  <input
                    type="text"
                    maxLength={1000}
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    placeholder="Write a private message..."
                    className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900"
                  />
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
                  >
                    <Send className="h-3.5 w-3.5" />
                    <span>Send</span>
                  </button>
                </form>
              </>
            )}
          </div>
        </div>

        {/* Right Column: Parties & Audit Trail */}
        <div className="space-y-6 lg:col-span-5">
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <h2 className="text-sm font-semibold text-slate-950">Participants</h2>

            <div className="space-y-3 text-xs">
              <div className="rounded-lg bg-slate-50 p-3">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-slate-500">Client</span>
                  <HonestyInlineLabel count={deal.clientProfile.honestDealsCount} />
                </div>
                <p className="mt-1 font-medium text-slate-900">{deal.clientProfile.displayName}</p>
                {deal.clientProfile.walletAddress && (
                  <p className="mt-0.5 font-mono text-[11px] text-slate-500 break-all">
                    {isParticipant
                      ? deal.clientProfile.walletAddress
                      : shortAddress(deal.clientProfile.walletAddress)}
                  </p>
                )}
              </div>

              <div className="rounded-lg bg-slate-50 p-3">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-slate-500">Worker</span>
                  {deal.workerProfile && (
                    <HonestyInlineLabel count={deal.workerProfile.honestDealsCount} />
                  )}
                </div>
                {deal.workerProfile ? (
                  <>
                    <p className="mt-1 font-medium text-slate-900">
                      {deal.workerProfile.displayName}
                    </p>
                    {deal.workerProfile.walletAddress && (
                      <p className="mt-0.5 font-mono text-[11px] text-slate-500 break-all">
                        {isParticipant
                          ? deal.workerProfile.walletAddress
                          : shortAddress(deal.workerProfile.walletAddress)}
                      </p>
                    )}
                  </>
                ) : (
                  <p className="mt-1 text-slate-500">Waiting for worker to join</p>
                )}
              </div>
            </div>
          </div>

          {/* On-Chain Proof (Sepolia Etherscan) */}
          {(isOnChainDeal || deal.txHashVerify) && (
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-950">
                  On-Chain Proof (Sepolia Etherscan)
                </h2>
              </div>
              <div className="space-y-2.5 text-xs">
                {(deal.contractAddress || contractAddress) && (
                  <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100">
                    <span className="text-slate-500">Contract Address</span>
                    <div className="flex items-center gap-1.5">
                      <code className="font-mono text-slate-800">
                        {shortAddress(deal.contractAddress || contractAddress)}
                      </code>
                      <button
                        type="button"
                        onClick={() =>
                          copyValue('proofContract', (deal.contractAddress || contractAddress)!)
                        }
                        className="text-slate-400 hover:text-slate-700 cursor-pointer"
                        aria-label="Copy contract address"
                      >
                        {copiedKey === 'proofContract' ? (
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <a
                        href={`${explorerUrl}/address/${deal.contractAddress || contractAddress}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-indigo-600 hover:text-indigo-800"
                        aria-label="View contract on Sepolia Etherscan"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    </div>
                  </div>
                )}

                {[
                  { label: 'Admin Verification Tx', hash: deal.txHashVerify },
                  { label: 'Create Deal Tx', hash: deal.txHashCreate },
                  { label: 'Lock Deal Tx', hash: deal.txHashJoin },
                  { label: 'Submit Proof Tx', hash: deal.txHashSubmit },
                  { label: 'Admin Approval / Settlement Tx', hash: deal.txHashSettle },
                ]
                  .filter((row) => isOnChainDeal || Boolean(row.hash))
                  .map((row) => (
                    <div key={row.label} className="flex items-center justify-between gap-2">
                      <span className="text-slate-500">{row.label}</span>
                      {row.hash ? (
                        <div className="flex items-center gap-1.5">
                          <code className="font-mono text-slate-800">{shortHash(row.hash)}</code>
                          <button
                            type="button"
                            onClick={() => copyValue(row.label, row.hash!)}
                            className="text-slate-400 hover:text-slate-700 cursor-pointer"
                            aria-label={`Copy ${row.label}`}
                          >
                            {copiedKey === row.label ? (
                              <Check className="h-3.5 w-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                          </button>
                          <a
                            href={`${explorerUrl}/tx/${row.hash}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-indigo-600 hover:text-indigo-800"
                            aria-label={`View ${row.label} on Sepolia Etherscan`}
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        </div>
                      ) : (
                        <span className="text-[11px] text-slate-400">Pending</span>
                      )}
                    </div>
                  ))}
              </div>
            </div>
          )}

          {/* Audit Trail */}
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="text-sm font-semibold text-slate-950">
              {isOnChainDeal ? 'Ethereum Transaction History' : 'Deal Activity History'}
            </h2>
            {!isParticipant ? (
              <p className="mt-3 rounded-lg bg-slate-50 p-3.5 text-xs text-slate-600">
                Detailed deal activity history is restricted to the client and assigned worker.
              </p>
            ) : (
              <div className="mt-3 space-y-3">
                {logs.map((log) => (
                  <div key={log.id} className="border-l-2 border-indigo-200 pl-3 text-xs">
                    <p className="font-medium text-slate-900">{log.action}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                      <span>{formatDateTime(log.createdAt)}</span>
                      {log.txHash && (
                        <a
                          href={`${explorerUrl}/tx/${log.txHash}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-mono text-indigo-600 hover:underline"
                        >
                          <span>{shortHash(log.txHash)}</span>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      <ConfirmModal
        open={confirmKind === 'CANCEL'}
        title={isOnChainDeal ? 'Cancel Deal on Ethereum?' : 'Cancel Open Deal?'}
        description={
          isOnChainDeal
            ? `MetaMask will ask you to confirm cancelling Deal #${deal.onChainDealId}. All ${formatEth(deal.amountEth * 2)} will be refunded to your wallet.`
            : `This cancels the open deal and releases your ${formatEth(deal.amountEth * 2)} client deposit.`
        }
        confirmLabel={isOnChainDeal ? 'Cancel & Reclaim ETH' : 'Cancel Deal'}
        tone="rose"
        onConfirm={handleCancel}
        onCancel={() => setConfirmKind(null)}
      />

      <ConfirmModal
        open={confirmKind === 'APPROVE'}
        title={
          isOnChainDeal && isAdminWallet
            ? 'Admin Approve Deal & Release ETH?'
            : isOnChainDeal
              ? 'Approve Work & Release ETH?'
              : 'Approve Work & Settle Deal?'
        }
        description={
          isOnChainDeal && isAdminWallet
            ? `MetaMask will execute Admin Approval on Deal #${deal.onChainDealId}. The smart contract will release ${formatEth(deal.amountEth * 3)} (2x payout + 1x deposit refund) directly on Ethereum Sepolia with 0% fee.`
            : isOnChainDeal
              ? `MetaMask will confirm approving Deal #${deal.onChainDealId}. The smart contract will immediately send ${formatEth(deal.amountEth * 2)} to the worker and return ${formatEth(deal.amountEth)} to you with 0% fee.`
              : `Confirms honest completion: credits ${formatEth(deal.amountEth * 2)} to the worker, returns ${formatEth(deal.amountEth)} to you (0% fee), and increments both accounts' verified honest deal records.`
        }
        confirmLabel={
          isOnChainDeal && isAdminWallet
            ? 'Admin Approve & Release'
            : isOnChainDeal
              ? 'Approve & Release ETH'
              : 'Approve & Settle'
        }
        onConfirm={handleApprove}
        onCancel={() => setConfirmKind(null)}
      />

      <ConfirmModal
        open={confirmKind === 'CHARITY'}
        title="Execute Charity Timeout?"
        description={
          isOnChainDeal
            ? `This irreversible Ethereum transaction routes all ${formatEth(deal.amountEth * 3)} permanently to the immutable Public Charity address.`
            : `The deal deadline has passed. Executing this timeout permanently closes the deal and routes all ${formatEth(deal.amountEth * 3)} to Public Charity.`
        }
        confirmLabel="Donate Vault to Charity"
        tone="rose"
        onConfirm={handleCharity}
        onCancel={() => setConfirmKind(null)}
      />

      <TxStatusModal
        open={txModal.open}
        title={txModal.title}
        subtitle={txModal.subtitle}
        status={txStatus}
        onClose={() => setTxModal((prev) => ({ ...prev, open: false }))}
      />

      <ReceiptModal
        open={receiptOpen}
        deal={deal}
        explorerUrl={explorerUrl}
        charityAddress={charityAddress}
        contractAddress={contractAddress}
        onClose={() => setReceiptOpen(false)}
      />
    </div>
  );
}
