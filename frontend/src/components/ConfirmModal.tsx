import { AlertTriangle, CheckCircle2, X } from 'lucide-react';

export interface ConfirmSummaryRow {
  label: string;
  value: string;
  tone?: 'default' | 'emerald' | 'rose' | 'indigo';
}

interface ConfirmModalProps {
  open: boolean;
  title: string;
  description: string;
  summaryRows?: ConfirmSummaryRow[];
  confirmLabel: string;
  tone?: 'emerald' | 'rose' | 'indigo';
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmModal({
  open,
  title,
  description,
  summaryRows,
  confirmLabel,
  tone = 'indigo',
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmModalProps) {
  if (!open) return null;

  const confirmBtnClass =
    tone === 'emerald'
      ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
      : tone === 'rose'
        ? 'bg-rose-600 hover:bg-rose-700 text-white'
        : 'bg-gradient-to-r from-indigo-600 to-violet-600 hover:opacity-95 text-white';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-modal-title"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {tone === 'rose' ? (
              <AlertTriangle className="h-5 w-5 shrink-0 text-rose-600" />
            ) : (
              <CheckCircle2
                className={`h-5 w-5 shrink-0 ${
                  tone === 'emerald' ? 'text-emerald-600' : 'text-indigo-600'
                }`}
              />
            )}
            <h3
              id="confirm-modal-title"
              className="text-lg font-bold tracking-tight text-slate-950"
            >
              {title}
            </h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer disabled:opacity-40"
            aria-label="Close confirmation"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-2.5 text-sm leading-relaxed text-slate-600">{description}</p>

        {summaryRows && summaryRows.length > 0 && (
          <div className="mt-4 divide-y divide-slate-100 rounded-xl border border-slate-200 bg-slate-50/70 text-sm">
            {summaryRows.map((row) => {
              const valClass =
                row.tone === 'emerald'
                  ? 'text-emerald-700'
                  : row.tone === 'rose'
                    ? 'text-rose-700'
                    : row.tone === 'indigo'
                      ? 'text-indigo-700'
                      : 'text-slate-950';
              return (
                <div key={row.label} className="flex items-center justify-between px-4 py-2.5">
                  <span className="text-xs text-slate-600">{row.label}</span>
                  <span className={`font-mono text-xs font-semibold tabular-nums ${valClass}`}>
                    {row.value}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        <div className="mt-6 flex items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className={`rounded-lg px-4 py-2 text-sm font-semibold transition-colors cursor-pointer disabled:opacity-50 ${confirmBtnClass}`}
          >
            {busy ? 'Processing...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
