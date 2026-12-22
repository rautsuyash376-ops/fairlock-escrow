import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ExternalLink, FilePlus2, RefreshCw } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import type { Deal } from '../types';
import {
  formatDuration,
  formatEth,
  getStatusMeta,
  shortAddress,
  shortHash,
} from '../utils/format';

type FilterTab = 'ALL' | 'OPEN' | 'MINE' | 'COMPLETED';

export function DashboardPage() {
  const { user, openAuthModal, contractConfig } = useAuth();
  const [tab, setTab] = useState<FilterTab>('ALL');
  const [deals, setDeals] = useState<Deal[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadDeals = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params =
        tab === 'MINE'
          ? { mine: true }
          : tab === 'OPEN'
            ? { status: 'OPEN' }
            : tab === 'COMPLETED'
              ? { status: 'COMPLETED' }
              : undefined;

      const res = await api.listDeals(params);
      setDeals(res.deals);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [tab]);

  useEffect(() => {
    loadDeals();
  }, [loadDeals, user?.id, user?.walletAddress]);

  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-950">Escrow Deals</h1>
          <p className="mt-1 text-sm text-slate-600">
            Browse active deals, join open engagements, or launch a new escrow agreement.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadDeals}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh</span>
          </button>

          <Link
            to="/create"
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
          >
            <FilePlus2 className="h-3.5 w-3.5" />
            <span>New Deal</span>
          </Link>
        </div>
      </div>

      {/* Filter Tabs */}
      <div className="mt-6 flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3">
        {(
          [
            { key: 'ALL', label: 'All Deals' },
            { key: 'OPEN', label: 'Open to Join' },
            { key: 'MINE', label: 'My Deals' },
            { key: 'COMPLETED', label: 'Completed' },
          ] as { key: FilterTab; label: string }[]
        ).map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setTab(item.key)}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
              tab === item.key
                ? 'bg-indigo-50 text-indigo-700 font-semibold'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="mt-6 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      {tab === 'MINE' && !user ? (
        <div className="mt-8 rounded-xl border border-slate-200 bg-white p-8 text-center">
          <p className="text-sm font-medium text-slate-800">
            Sign in with your FairLock account to view your deals.
          </p>
          <button
            type="button"
            onClick={openAuthModal}
            className="mt-4 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 cursor-pointer"
          >
            Sign In
          </button>
        </div>
      ) : loading ? (
        <div className="mt-8 rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          Loading deals...
        </div>
      ) : deals.length === 0 ? (
        <div className="mt-8 rounded-xl border border-slate-200 bg-white p-10 text-center">
          <p className="text-sm font-semibold text-slate-900">No deals in this view yet</p>
          <p className="mt-1 text-xs text-slate-500">
            Create a new escrow deal to get started with zero platform fees.
          </p>
          <Link
            to="/create"
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
          >
            <span>Create First Deal</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      ) : (
        <div className="mt-6 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
          {deals.map((deal) => {
            const statusMeta = getStatusMeta(deal.status);
            const isOnChain = deal.settlementMode === 'ON_CHAIN';
            return (
              <div
                key={deal.id}
                className="flex flex-col gap-3 p-4 transition-colors hover:bg-slate-50/70 sm:flex-row sm:items-center sm:justify-between sm:px-5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-mono text-slate-400">
                      {isOnChain && deal.onChainDealId !== null
                        ? `#${deal.onChainDealId}`
                        : deal.id.slice(0, 10)}
                    </span>
                    <span className="text-slate-300">·</span>
                    <span
                      className={`font-medium ${
                        deal.txHashVerify
                          ? 'text-emerald-700'
                          : deal.status === 'ACTIVE'
                            ? 'text-amber-700'
                            : statusMeta.textClass
                      }`}
                    >
                      {deal.txHashVerify
                        ? 'Verified on Sepolia'
                        : deal.status === 'ACTIVE'
                          ? 'Locked · Pending Admin Verification'
                          : statusMeta.label}
                    </span>
                    <span className="text-slate-300">·</span>
                    <span className="text-slate-500">{deal.category}</span>
                  </div>

                  <Link
                    to={`/deal/${deal.id}`}
                    className="mt-1 block truncate text-base font-semibold text-slate-900 hover:text-indigo-700"
                  >
                    {deal.title}
                  </Link>

                  <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                    <span>
                      Client:{' '}
                      <span className="font-medium text-slate-700">
                        {deal.clientProfile.displayName || shortAddress(deal.clientAddress)}
                      </span>
                    </span>
                    <span>
                      Worker:{' '}
                      <span className="font-medium text-slate-700">
                        {deal.workerProfile
                          ? deal.workerProfile.displayName
                          : deal.workerAddress
                            ? shortAddress(deal.workerAddress)
                            : 'Unassigned'}
                      </span>
                    </span>
                    <span>Window: {formatDuration(deal.durationSeconds)}</span>
                    {deal.txHashVerify && (
                      <a
                        href={`${contractConfig.explorerUrl}/tx/${deal.txHashVerify}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-mono font-semibold text-emerald-700 hover:underline"
                      >
                        <span>Verified Tx: {shortHash(deal.txHashVerify)}</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                    {!deal.txHashVerify && isOnChain && deal.txHashCreate && (
                      <a
                        href={`${contractConfig.explorerUrl}/tx/${deal.txHashCreate}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-mono text-indigo-600 hover:underline"
                      >
                        <span>{shortHash(deal.txHashCreate)}</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-4 sm:flex-col sm:items-end shrink-0">
                  <div className="text-left sm:text-right">
                    <p className="font-mono text-sm font-semibold text-slate-950">
                      {formatEth(deal.amountEth)}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      Vault: {formatEth(deal.amountEth * 3)}
                    </p>
                  </div>
                  <Link
                    to={`/deal/${deal.id}`}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:border-indigo-300 hover:text-indigo-700"
                  >
                    <span>Open Room</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
