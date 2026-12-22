import {
  CheckCircle2,
  ExternalLink,
  Loader2,
  X,
  XCircle,
} from 'lucide-react';
import type { TxStatusUpdate } from '../services/web3';
import { shortHash } from '../utils/format';

interface TxStatusModalProps {
  open: boolean;
  title: string;
  subtitle?: string;
  status: TxStatusUpdate | null;
  onClose: () => void;
}

export function TxStatusModal({
  open,
  title,
  subtitle,
  status,
  onClose,
}: TxStatusModalProps) {
  if (!open || !status) return null;

  const canClose =
    status.state === 'CONFIRMED' ||
    status.state === 'REJECTED' ||
    status.state === 'FAILED';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">{title}</h3>
            {subtitle && <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p>}
          </div>
          {canClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close transaction status"
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </div>

        <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
          <div className="flex items-start gap-3">
            {(status.state === 'WAITING_SIGNATURE' || status.state === 'PENDING') && (
              <Loader2 className="mt-0.5 h-5 w-5 animate-spin text-indigo-600 shrink-0" />
            )}
            {status.state === 'CONFIRMED' && (
              <CheckCircle2 className="mt-0.5 h-5 w-5 text-emerald-600 shrink-0" />
            )}
            {(status.state === 'REJECTED' || status.state === 'FAILED') && (
              <XCircle className="mt-0.5 h-5 w-5 text-rose-600 shrink-0" />
            )}

            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-slate-900">{status.label}</p>
              {status.state === 'WAITING_SIGNATURE' && (
                <p className="mt-1 text-xs text-slate-600">
                  Review the ETH deposit and Sepolia gas fee inside your MetaMask popup and click{' '}
                  <strong>Confirm</strong>.
                </p>
              )}
              {status.state === 'PENDING' && (
                <p className="mt-1 text-xs text-slate-600">
                  Your signed transaction has been broadcast to Ethereum Sepolia. Usually confirms
                  in 10–20 seconds.
                </p>
              )}
              {status.error && (
                <p className="mt-1.5 text-xs text-rose-700">{status.error}</p>
              )}
              {status.txHash && (
                <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs">
                  <span className="font-mono text-slate-700">
                    {shortHash(status.txHash)}
                  </span>
                  {status.explorerUrl && (
                    <a
                      href={status.explorerUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-medium text-indigo-600 hover:text-indigo-800"
                    >
                      <span>Etherscan</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {canClose && (
          <div className="mt-5 flex justify-end">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 cursor-pointer"
            >
              Close
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
