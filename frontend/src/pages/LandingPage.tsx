import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Blocks,
  CheckCircle2,
  EyeOff,
  Lock,
  ShieldCheck,
  UserRound,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import type { PublicSummary } from '../types';
import { formatEth } from '../utils/format';

export function LandingPage() {
  const { user, openAuthModal, contractConfig } = useAuth();
  const [summary, setSummary] = useState<PublicSummary | null>(null);

  useEffect(() => {
    api
      .getPublicSummary()
      .then(setSummary)
      .catch(() => {});
  }, []);

  return (
    <div className="mx-auto max-w-5xl px-4 py-12 sm:px-6 sm:py-16">
      {/* Minimal Light Hero */}
      <section className="max-w-3xl">
        <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600">
          Zero-Fee Double-Deposit Escrow · {contractConfig.networkName}
        </p>
        <h1 className="mt-3 text-3xl font-bold tracking-tight text-slate-950 sm:text-5xl">
          Zero-fee escrow powered by mutual honesty deposits.
        </h1>
        <p className="mt-4 text-base leading-relaxed text-slate-600 sm:text-lg">
          FairLock protects both client and worker with transparent 2x/1x mutual deposits and zero
          platform fees. Sign in with a standard FairLock account or connect MetaMask to settle
          directly on Ethereum Sepolia.
        </p>

        <div className="mt-7 flex flex-wrap items-center gap-3">
          {user ? (
            <Link
              to="/create"
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-indigo-700"
            >
              <span>Create Escrow Deal</span>
              <ArrowRight className="h-4 w-4" />
            </Link>
          ) : (
            <button
              type="button"
              onClick={openAuthModal}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-indigo-700 cursor-pointer"
            >
              <UserRound className="h-4 w-4" />
              <span>Get Started</span>
            </button>
          )}

          <Link
            to="/dashboard"
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50"
          >
            <span>Browse Deals</span>
          </Link>

          <Link
            to="/blockchain"
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50"
          >
            <Blocks className="h-4 w-4 text-indigo-600" />
            <span>Blockchain Details</span>
          </Link>
        </div>
      </section>

      {/* Lightweight Live Metrics Strip */}
      <section className="mt-12 grid grid-cols-2 gap-4 border-y border-slate-200 py-6 sm:grid-cols-4">
        <div>
          <p className="text-xs text-slate-500">Platform Fee</p>
          <p className="mt-1 font-mono text-lg font-semibold text-emerald-700">0%</p>
        </div>
        <div>
          <p className="text-xs text-slate-500">Recorded Deals</p>
          <p className="mt-1 font-mono text-lg font-semibold text-slate-900">
            {summary?.totalDeals ?? 0}
          </p>
        </div>
        <div>
          <p className="text-xs text-slate-500">Active Escrow Locked</p>
          <p className="mt-1 font-mono text-lg font-semibold text-slate-900">
            {formatEth(summary?.lockedEth ?? 0)}
          </p>
        </div>
        <div>
          <p className="text-xs text-slate-500">Ethereum Network</p>
          <p className="mt-1 font-mono text-sm font-semibold text-slate-900">
            {contractConfig.networkName}
          </p>
        </div>
      </section>

      {/* Simple 3-Step Protocol Explanation */}
      <section className="mt-14">
        <h2 className="text-xl font-semibold text-slate-950">How Double-Deposit Escrow Works</h2>
        <p className="mt-1 text-sm text-slate-600">
          Built for every user—use a standard FairLock account or connect a MetaMask wallet for
          direct Ethereum on-chain settlement.
        </p>

        <div className="mt-6 grid grid-cols-1 gap-6 md:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 text-indigo-700">
              <Lock className="h-4 w-4" />
            </div>
            <h3 className="mt-3 text-sm font-semibold text-slate-900">
              1. Client Locks 2x Deposit
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
              Client commits 1x work payment + 1x refundable honesty deposit. Can cancel and reclaim
              100% anytime before a worker joins.
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 text-indigo-700">
              <ShieldCheck className="h-4 w-4" />
            </div>
            <h3 className="mt-3 text-sm font-semibold text-slate-900">
              2. Worker Locks 1x Deposit
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
              Worker accepts terms with a 1x refundable deposit (3x total vault) and starts the
              delivery &amp; approval countdown window.
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700">
              <CheckCircle2 className="h-4 w-4" />
            </div>
            <h3 className="mt-3 text-sm font-semibold text-slate-900">
              3. Honest Release or Charity Timeout
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
              Client approves work: worker gets 2x, client gets 1x back ($0 fee). If the deadline
              expires unresolved, all 3x goes to public charity.
            </p>
          </div>
        </div>
      </section>

      {/* Clear Public On-Chain vs Private Off-Chain Privacy Table */}
      <section className="mt-14 rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex items-center gap-2">
          <EyeOff className="h-4 w-4 text-indigo-600" />
          <h2 className="text-base font-semibold text-slate-950">
            Privacy Architecture: Public Proof vs. Private Deal Room
          </h2>
        </div>
        <p className="mt-1 text-sm text-slate-600">
          FairLock minimizes public exposure so sensitive project details, deliverables, and
          messages stay strictly between the client and assigned worker.
        </p>

        <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 text-sm">
          <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4">
            <p className="font-semibold text-slate-900">Public Settlement Proof (On-Chain Deals)</p>
            <ul className="mt-2 space-y-1.5 text-xs text-slate-600 list-disc pl-4">
              <li>Participating wallet addresses (client &amp; worker)</li>
              <li>Escrow ETH deposit amounts &amp; deadline timestamp</li>
              <li>Deal status &amp; transaction hashes (verifiable on Etherscan)</li>
              <li>Non-reversible keccak256 hashes of title &amp; deliverable link</li>
            </ul>
          </div>

          <div className="rounded-lg border border-emerald-200 bg-emerald-50/40 p-4">
            <p className="font-semibold text-emerald-950">Private Off-Chain (Participant-Only)</p>
            <ul className="mt-2 space-y-1.5 text-xs text-emerald-900 list-disc pl-4">
              <li>Detailed project scope &amp; acceptance notes</li>
              <li>Deliverable links (only client &amp; worker can view)</li>
              <li>Deal Room chat messages (blocked for non-participants)</li>
              <li>Never collected: private keys, seed phrases, emails, or IDs</li>
            </ul>
          </div>
        </div>
      </section>
    </div>
  );
}
