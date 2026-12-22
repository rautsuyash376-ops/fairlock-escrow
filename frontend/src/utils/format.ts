import type { DealStatus } from '../types';

export function formatEth(amount: number | string, maxDecimals = 4): string {
  const num = typeof amount === 'string' ? Number(amount) : amount;
  if (!Number.isFinite(num)) return '0 ETH';
  const fixed = num.toFixed(maxDecimals).replace(/\.?0+$/, '');
  return `${fixed || '0'} ETH`;
}

export function shortAddress(address?: string | null): string {
  if (!address) return 'Unassigned';
  if (address.length < 12) return address;
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

export function shortHash(hash?: string | null): string {
  if (!hash) return '—';
  if (hash.length < 16) return hash;
  return `${hash.slice(0, 10)}...${hash.slice(-6)}`;
}

export function formatDuration(seconds: number): string {
  if (seconds < 60) {
    return `${seconds} ${seconds === 1 ? 'Second' : 'Seconds'}`;
  }
  if (seconds < 3600) {
    const mins = Math.round(seconds / 60);
    return `${mins} ${mins === 1 ? 'Minute' : 'Minutes'}`;
  }
  if (seconds < 86400) {
    const hrs = Math.round(seconds / 3600);
    return `${hrs} ${hrs === 1 ? 'Hour' : 'Hours'}`;
  }
  const days = Math.round(seconds / 86400);
  return `${days} ${days === 1 ? 'Day' : 'Days'}`;
}

export function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(iso));
}

export function isSafeHttpUrl(url?: string | null): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function getStatusMeta(status: DealStatus): {
  label: string;
  textClass: string;
} {
  switch (status) {
    case 'OPEN':
      return { label: 'Open · Awaiting Worker', textClass: 'text-indigo-700' };
    case 'ACTIVE':
      return { label: 'Active · ETH Locked', textClass: 'text-amber-700' };
    case 'SUBMITTED':
      return { label: 'Delivered · Awaiting Approval', textClass: 'text-sky-700' };
    case 'COMPLETED':
      return { label: 'Completed · Settled On-Chain', textClass: 'text-emerald-700' };
    case 'CANCELLED':
      return { label: 'Cancelled · ETH Refunded', textClass: 'text-slate-500' };
    case 'DONATED_TO_CHARITY':
      return { label: 'Donated to Public Charity', textClass: 'text-rose-700' };
  }
}
