import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Database,
  Lock,
  ShieldCheck,
  Shuffle,
  UserRound,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { api } from '../services/api';
import { formatDuration, formatEth } from '../utils/format';

const CATEGORIES = [
  'Engineering',
  'Smart Contracts',
  'Design',
  'Writing',
  'Security Review',
  'Other',
];

const ETH_PRESETS = ['0.0001', '0.0005', '0.001', '0.01'];

const DEADLINE_PRESETS = [
  { label: '1 Minute (Quick)', seconds: 60 },
  { label: '5 Minutes', seconds: 300 },
  { label: '24 Hours', seconds: 86400 },
  { label: '7 Days', seconds: 604800 },
];

const SAMPLE_DEAL_TEMPLATES: Array<{
  title: string;
  category: string;
  description: string;
}> = [
  {
    title: 'Landing Page Redesign',
    category: 'Design',
    description:
      'Deliver responsive desktop and mobile mockups with clean typography, hero section, and finalized Figma handoff specs.',
  },
  {
    title: 'REST API Integration',
    category: 'Engineering',
    description:
      'Build and test authenticated API endpoints with input validation, error handling, and concise integration documentation.',
  },
  {
    title: 'Smart Contract Security Audit',
    category: 'Security Review',
    description:
      'Review contract access controls, edge cases, and gas usage, then deliver a prioritized findings report with remediation notes.',
  },
  {
    title: 'Token Vault Contract Setup',
    category: 'Smart Contracts',
    description:
      'Implement unit-tested Solidity contract logic with event logging, role guards, and deployment checklist.',
  },
  {
    title: 'Product Launch Documentation',
    category: 'Writing',
    description:
      'Write clear onboarding guides, FAQ entries, and a quick-start walkthrough ready for non-technical users.',
  },
  {
    title: 'Checkout Flow Optimization',
    category: 'Engineering',
    description:
      'Streamline multi-step form validation, improve mobile usability, and verify end-to-end submission states.',
  },
  {
    title: 'Brand Identity Kit',
    category: 'Design',
    description:
      'Provide primary logo marks, color palette guidelines, typography pairing, and social preview assets.',
  },
  {
    title: 'Database Migration Checklist',
    category: 'Security Review',
    description:
      'Validate schema constraints, backup recovery steps, and access permissions prior to production rollout.',
  },
];

function generateRandomDealDraft() {
  const template =
    SAMPLE_DEAL_TEMPLATES[Math.floor(Math.random() * SAMPLE_DEAL_TEMPLATES.length)];
  const amountEthInput = ETH_PRESETS[Math.floor(Math.random() * ETH_PRESETS.length)];
  const durationPreset =
    DEADLINE_PRESETS[Math.floor(Math.random() * DEADLINE_PRESETS.length)];
  const tag = Math.floor(100 + Math.random() * 900);

  return {
    title: `${template.title} #${tag}`,
    category: template.category,
    amountEthInput,
    durationSeconds: durationPreset.seconds,
    description: template.description,
  };
}

export function CreateDealPage() {
  const navigate = useNavigate();
  const { user, openAuthModal } = useAuth();
  const { toast } = useToast();

  const [initialDraft] = useState(() => generateRandomDealDraft());
  const [step, setStep] = useState<'FORM' | 'REVIEW'>('FORM');
  const [title, setTitle] = useState(initialDraft.title);
  const [category, setCategory] = useState(initialDraft.category);
  const [amountEthInput, setAmountEthInput] = useState(initialDraft.amountEthInput);
  const [durationSeconds, setDurationSeconds] = useState(initialDraft.durationSeconds);
  const [description, setDescription] = useState(initialDraft.description);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  function handleRandomizeFields() {
    const next = generateRandomDealDraft();
    setTitle(next.title);
    setCategory(next.category);
    setAmountEthInput(next.amountEthInput);
    setDurationSeconds(next.durationSeconds);
    setDescription(next.description);
    setError(null);
  }

  const amountEth = Math.max(0, Number(amountEthInput) || 0);
  const clientLockEth = amountEth * 2;
  const workerLockEth = amountEth;
  const totalVaultEth = amountEth * 3;

  function handleProceedToReview(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!user) {
      openAuthModal();
      return;
    }
    if (title.trim().length < 3) {
      setError('Enter a project title of at least 3 characters.');
      return;
    }
    if (!Number.isFinite(amountEth) || amountEth < 0.0001 || amountEth > 100) {
      setError('Deal value must be between 0.0001 ETH and 100 ETH.');
      return;
    }

    setStep('REVIEW');
  }

  async function handleConfirmDeal(lockImmediately: boolean) {
    setError(null);
    if (!user) {
      openAuthModal();
      return;
    }

    const trimmedTitle = title.trim();
    const trimmedDesc =
      description.trim() ||
      `Deliverable scope for "${trimmedTitle}" protected by FairLock Double-Deposit Escrow.`;

    setSubmitting(true);
    try {
      const res = await api.createDeal({
        settlementMode: 'STANDARD',
        title: trimmedTitle,
        category,
        description: trimmedDesc,
        amountEth,
        durationSeconds,
      });

      if (lockImmediately) {
        await api.lockDeal(res.deal.id);
        toast({
          variant: 'success',
          title: 'Deal Created & Locked ($0 Gas)',
          description: 'Sent to Admin for verification on Ethereum Sepolia.',
        });
      } else {
        toast({
          variant: 'success',
          title: 'Deal Created ($0 Gas)',
          description: 'Lock this deal inside the Deal Room when ready for Admin verification.',
        });
      }
      navigate(`/deal/${res.deal.id}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
      <Link
        to="/dashboard"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        <span>Back to Deals</span>
      </Link>

      <h1 className="mt-3 text-2xl font-bold tracking-tight text-slate-950">Create Deal</h1>
      <p className="mt-1 text-sm text-slate-600">
        Create and lock deals with <strong>$0 gas</strong> — no Sepolia ETH needed. Once locked,
        your deal is sent to Admin for verification on Ethereum Sepolia.
      </p>

      {/* Simple Step Indicator */}
      <div className="mt-6 flex items-center gap-3 text-xs font-medium">
        <span className={user ? 'text-emerald-700' : 'text-indigo-700 font-semibold'}>
          1. Account {user ? '✓' : ''}
        </span>
        <span className="text-slate-300">/</span>
        <span className={step === 'FORM' ? 'text-indigo-700 font-semibold' : 'text-emerald-700'}>
          2. Deal Details {step === 'REVIEW' ? '✓' : ''}
        </span>
        <span className="text-slate-300">/</span>
        <span className={step === 'REVIEW' ? 'text-indigo-700 font-semibold' : 'text-slate-400'}>
          3. Create &amp; Lock ($0 Gas)
        </span>
      </div>

      {/* Zero-Gas Info Bar */}
      <div className="mt-5 flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50/60 p-3.5 text-xs text-emerald-950">
        <ShieldCheck className="mt-0.5 h-4 w-4 text-emerald-700 shrink-0" />
        <span>
          <strong>No Sepolia ETH required for users:</strong> Creating and locking deals here costs{' '}
          <strong>$0</strong>. Only Admin verification records the final proof on Ethereum Sepolia
          Etherscan.
        </span>
      </div>

      {error && (
        <div className="mt-5 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
          {error}
        </div>
      )}

      {step === 'FORM' ? (
        <form
          onSubmit={handleProceedToReview}
          className="mt-6 space-y-5 rounded-xl border border-slate-200 bg-white p-6"
        >
          <div>
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="deal-title" className="block text-sm font-medium text-slate-900">
                Project Title
              </label>
              <button
                type="button"
                onClick={handleRandomizeFields}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-600 transition-colors hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 cursor-pointer"
              >
                <Shuffle className="h-3 w-3" />
                <span>Randomize fields</span>
              </button>
            </div>
            <input
              id="deal-title"
              type="text"
              required
              minLength={3}
              maxLength={120}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Portfolio Website Redesign"
              className="mt-1.5 w-full rounded-lg border border-slate-200 px-3.5 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="deal-category" className="block text-sm font-medium text-slate-900">
                Category
              </label>
              <select
                id="deal-category"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              >
                {CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="deal-amount" className="block text-sm font-medium text-slate-900">
                Deal Value (ETH)
              </label>
              <input
                id="deal-amount"
                type="number"
                required
                min={0.0001}
                max={100}
                step="0.0001"
                value={amountEthInput}
                onChange={(e) => setAmountEthInput(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-slate-200 px-3.5 py-2 font-mono text-sm font-semibold text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
              <div className="mt-1.5 flex items-center gap-1.5">
                {ETH_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setAmountEthInput(preset)}
                    className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] text-slate-600 hover:border-indigo-300 hover:text-indigo-700 cursor-pointer"
                  >
                    {preset} ETH
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div>
            <span className="block text-sm font-medium text-slate-900">
              Delivery &amp; Approval Window
            </span>
            <p className="mt-0.5 text-xs text-slate-500">
              Countdown starts once the deal is locked and sent for Admin verification.
            </p>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {DEADLINE_PRESETS.map((preset) => (
                <button
                  key={preset.seconds}
                  type="button"
                  onClick={() => setDurationSeconds(preset.seconds)}
                  className={`rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors cursor-pointer ${
                    durationSeconds === preset.seconds
                      ? 'border-indigo-600 bg-indigo-50 text-indigo-800'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label htmlFor="deal-scope" className="block text-sm font-medium text-slate-900">
              Scope &amp; Deliverable Notes (Private Off-Chain)
            </label>
            <textarea
              id="deal-scope"
              rows={3}
              maxLength={1500}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Describe what should be delivered. Private notes never go on the blockchain."
              className="mt-1.5 w-full rounded-lg border border-slate-200 px-3.5 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>

          <div className="rounded-lg bg-slate-50 p-3.5 text-xs text-slate-600 flex flex-wrap items-center justify-between gap-2">
            <span>
              Total Agreement Pool:{' '}
              <strong className="font-mono text-slate-900">{formatEth(totalVaultEth)}</strong> (2x
              + 1x structure)
            </span>
            <span className="font-medium text-emerald-700">$0 gas to create &amp; lock</span>
          </div>

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            {!user ? (
              <button
                type="button"
                onClick={openAuthModal}
                className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 cursor-pointer"
              >
                <UserRound className="h-4 w-4" />
                <span>Sign In to Continue</span>
              </button>
            ) : (
              <button
                type="submit"
                className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 cursor-pointer"
              >
                <span>Review Deal</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            )}
          </div>
        </form>
      ) : (
        <div className="mt-6 space-y-5 rounded-xl border border-slate-200 bg-white p-6">
          <div>
            <h2 className="text-base font-semibold text-slate-950">Review Deal Terms</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Create your deal now (open), or create and lock it immediately to send to Admin for
              Ethereum Sepolia verification.
            </p>
          </div>

          <div className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm">
            <div className="flex justify-between px-4 py-2.5">
              <span className="text-slate-500">Project Title</span>
              <span className="font-medium text-slate-900">{title}</span>
            </div>
            <div className="flex justify-between px-4 py-2.5">
              <span className="text-slate-500">Deal Value (1x)</span>
              <span className="font-mono font-medium text-slate-900">{formatEth(amountEth)}</span>
            </div>
            <div className="flex justify-between px-4 py-2.5">
              <span className="text-slate-500">Client Deposit (2x)</span>
              <span className="font-mono font-semibold text-indigo-700">
                {formatEth(clientLockEth)}
              </span>
            </div>
            <div className="flex justify-between px-4 py-2.5">
              <span className="text-slate-500">Counterparty Deposit (1x)</span>
              <span className="font-mono text-slate-900">{formatEth(workerLockEth)}</span>
            </div>
            <div className="flex justify-between px-4 py-2.5">
              <span className="text-slate-500">Window</span>
              <span className="text-slate-900">{formatDuration(durationSeconds)}</span>
            </div>
            <div className="flex justify-between px-4 py-2.5">
              <span className="text-slate-500">User Gas Cost</span>
              <span className="font-semibold text-emerald-700">$0 (No Sepolia ETH Needed)</span>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-xs">
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-3.5">
              <div className="flex items-center gap-1.5 font-semibold text-emerald-900">
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>Gas-Free User Workflow</span>
              </div>
              <p className="mt-1 text-emerald-900/80">
                Locking sends this deal to the Admin verification queue. Only the Admin records the
                final cryptographic proof on Ethereum Sepolia.
              </p>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
              <div className="flex items-center gap-1.5 font-semibold text-slate-900">
                <Database className="h-3.5 w-3.5 text-slate-600" />
                <span>Private Details Protected</span>
              </div>
              <p className="mt-1 text-slate-600">
                Your description, deliverable links, and messages remain strictly private off-chain
                — only verification hashes reach Sepolia.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={() => setStep('FORM')}
              disabled={submitting}
              className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
            >
              Edit Details
            </button>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => handleConfirmDeal(false)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
              >
                Create Open Deal
              </button>

              <button
                type="button"
                disabled={submitting}
                onClick={() => handleConfirmDeal(true)}
                className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
              >
                <Lock className="h-4 w-4" />
                <span>
                  {submitting
                    ? 'Saving Deal...'
                    : 'Create & Lock Deal ($0 Gas)'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
