import { Check, Copy, ExternalLink, Printer, X } from 'lucide-react';
import { useState } from 'react';
import type { Deal } from '../types';
import { formatDateTime, formatEth, shortAddress, shortHash } from '../utils/format';

interface ReceiptModalProps {
  open: boolean;
  deal: Deal;
  explorerUrl: string;
  charityAddress: string;
  contractAddress?: string;
  onClose: () => void;
}

export function ReceiptModal({
  open,
  deal,
  explorerUrl,
  charityAddress,
  contractAddress,
  onClose,
}: ReceiptModalProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  if (!open) return null;

  const isOnChain = deal.settlementMode === 'ON_CHAIN';
  const isCompleted = deal.status === 'COMPLETED';
  const isCharity = deal.status === 'DONATED_TO_CHARITY';
  const isCancelled = deal.status === 'CANCELLED';

  function copyText(key: string, value: string) {
    navigator.clipboard?.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
          <div>
            <p className="text-xs font-medium text-indigo-700">
              {deal.txHashVerify || isOnChain
                ? 'Ethereum Sepolia Verified Receipt'
                : 'FairLock Standard Escrow Receipt'}
            </p>
            <h2 className="mt-1 text-lg font-semibold text-slate-950">{deal.title}</h2>
            <p className="mt-0.5 font-mono text-xs text-slate-500">
              {isOnChain && deal.onChainDealId !== null
                ? `On-Chain Deal #${deal.onChainDealId}`
                : `Deal ID ${deal.id}`}{' '}
              · {formatDateTime(deal.updatedAt)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close receipt"
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer no-print"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-4 space-y-2.5 text-sm">
          <div className="flex justify-between text-xs">
            <span className="text-slate-500">Client</span>
            <span className="font-medium text-slate-900">{deal.clientProfile.displayName}</span>
          </div>
          {deal.workerProfile && (
            <div className="flex justify-between text-xs">
              <span className="text-slate-500">Worker</span>
              <span className="font-medium text-slate-900">{deal.workerProfile.displayName}</span>
            </div>
          )}

          <div className="border-t border-slate-100 pt-2.5 space-y-2.5">
            {isCompleted && (
              <>
                <div className="flex justify-between">
                  <span className="text-slate-600">Worker Payout (2x)</span>
                  <span className="font-mono font-semibold text-emerald-700">
                    {formatEth(deal.amountEth * 2)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Client Deposit Refund (1x)</span>
                  <span className="font-mono font-semibold text-slate-900">
                    {formatEth(deal.amountEth)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Platform Fee</span>
                  <span className="font-mono font-semibold text-emerald-700">0 ETH (0%)</span>
                </div>
              </>
            )}

            {isCharity && (
              <>
                <div className="flex justify-between">
                  <span className="text-slate-600">Donated Vault (3x)</span>
                  <span className="font-mono font-semibold text-rose-700">
                    {formatEth(deal.amountEth * 3)}
                  </span>
                </div>
                {charityAddress && (
                  <div className="flex justify-between">
                    <span className="text-slate-600">Public Charity Address</span>
                    <span className="font-mono text-xs text-slate-700">
                      {shortAddress(charityAddress)}
                    </span>
                  </div>
                )}
              </>
            )}

            {isCancelled && (
              <div className="flex justify-between">
                <span className="text-slate-600">Client Refund (2x)</span>
                <span className="font-mono font-semibold text-slate-900">
                  {formatEth(deal.amountEth * 2)}
                </span>
              </div>
            )}
          </div>

          {isOnChain || deal.txHashVerify ? (
            <div className="border-t border-slate-100 pt-3 space-y-2 text-xs">
              {(deal.contractAddress || contractAddress) && (
                <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-100">
                  <span className="text-slate-500">Smart Contract</span>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-slate-800">
                      {shortAddress(deal.contractAddress || contractAddress)}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        copyText('contract', (deal.contractAddress || contractAddress)!)
                      }
                      className="text-slate-400 hover:text-slate-700 cursor-pointer no-print"
                      aria-label="Copy smart contract address"
                    >
                      {copiedKey === 'contract' ? (
                        <Check className="h-3.5 w-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <a
                      href={`${explorerUrl}/address/${deal.contractAddress || contractAddress}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-indigo-600 hover:text-indigo-800 no-print"
                      aria-label="View smart contract on Sepolia Etherscan"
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
                .filter((row) => Boolean(row.hash))
                .map((row) => (
                  <div key={row.label} className="flex items-center justify-between gap-2">
                    <span className="text-slate-500">{row.label}</span>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-slate-800">{shortHash(row.hash)}</span>
                      <button
                        type="button"
                        onClick={() => copyText(row.label, row.hash!)}
                        className="text-slate-400 hover:text-slate-700 cursor-pointer no-print"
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
                        className="text-indigo-600 hover:text-indigo-800 no-print"
                        aria-label={`View ${row.label} on Etherscan`}
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    </div>
                  </div>
                ))}
            </div>
          ) : (
            <div className="border-t border-slate-100 pt-3 text-xs text-slate-500">
              Recorded under FairLock Standard Account Escrow. Both participants&apos; honest deal
              histories have been updated automatically.
            </div>
          )}
        </div>

        <div className="mt-6 flex items-center justify-end gap-2 no-print">
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <Printer className="h-3.5 w-3.5" />
            <span>Print Receipt</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
