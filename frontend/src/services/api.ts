import type {
  ActivityLog,
  BlockchainDetails,
  Deal,
  Message,
  PublicSummary,
  SettlementMode,
  User,
} from '../types';

let authToken: string | null = null;

export function setAuthToken(token: string | null) {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };

  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }

  const res = await fetch(path, {
    ...options,
    headers,
  });

  const rawText = await res.text().catch(() => '');
  let data: { error?: string; code?: string } = {};
  if (rawText) {
    try {
      data = JSON.parse(rawText) as { error?: string; code?: string };
    } catch {
      // Non-JSON response (e.g., Vercel platform error page)
    }
  }
  if (!res.ok) {
    const snippet =
      !data.error && rawText
        ? rawText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140)
        : '';
    throw new ApiError(
      data.error || (snippet ? `Request failed (${res.status}): ${snippet}` : `Request failed (${res.status})`),
      res.status,
      data.code
    );
  }
  return data as T;
}

export const api = {
  // Wallet authentication (MetaMask EIP-191)
  getAuthNonce: (address: string) =>
    request<{ nonce: string; message: string; expiresAt: string }>(
      `/api/auth/nonce?address=${encodeURIComponent(address)}`
    ),

  verifyWalletSignature: (payload: {
    walletAddress: string;
    nonce: string;
    signature: string;
  }) =>
    request<{ token: string; user: User }>('/api/auth/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Standard account authentication (no wallet required)
  registerAccount: (payload: {
    username: string;
    displayName: string;
    password: string;
  }) =>
    request<{ token: string; user: User }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  loginAccount: (payload: { username: string; password: string }) =>
    request<{ token: string; user: User }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Optional: link a MetaMask wallet to an existing account
  linkWallet: (payload: { walletAddress: string; nonce: string; signature: string }) =>
    request<{ token: string; user: User }>('/api/auth/link-wallet', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getMe: () => request<{ user: User }>('/api/auth/me'),

  updateProfile: (displayName: string) =>
    request<{ user: User }>('/api/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify({ displayName }),
    }),

  listDeals: (params?: {
    status?: string;
    mine?: boolean;
    filter?: 'pending_verification' | 'verified';
  }) => {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
    if (params?.mine) query.set('mine', 'true');
    if (params?.filter) query.set('filter', params.filter);
    const qs = query.toString();
    return request<{ deals: Deal[] }>(`/api/deals${qs ? `?${qs}` : ''}`);
  },

  getDeal: (id: string) =>
    request<{
      deal: Deal;
      messages: Message[];
      activityLogs: ActivityLog[];
      charityAddress: string;
      contractAddress: string;
      adminAddress: string;
      allowSelfLock: boolean;
      explorerUrl: string;
    }>(`/api/deals/${encodeURIComponent(id)}`),

  createDeal: (payload: {
    settlementMode: SettlementMode;
    title: string;
    description: string;
    category: string;
    txHashCreate?: string;
    amountEth?: number;
    durationSeconds?: number;
  }) =>
    request<{ deal: Deal }>('/api/deals', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  cancelDeal: (id: string, txHash?: string) =>
    request<{ deal: Deal }>(`/api/deals/${encodeURIComponent(id)}/cancel`, {
      method: 'PATCH',
      body: JSON.stringify(txHash ? { txHash } : {}),
    }),

  lockDeal: (id: string) =>
    request<{ deal: Deal }>(`/api/deals/${encodeURIComponent(id)}/lock`, {
      method: 'PATCH',
    }),

  adminVerifyDeal: (id: string, txHashVerify: string) =>
    request<{ deal: Deal }>(`/api/deals/${encodeURIComponent(id)}/admin-verify`, {
      method: 'PATCH',
      body: JSON.stringify({ txHashVerify }),
    }),

  joinDeal: (id: string, txHashJoin?: string) =>
    request<{ deal: Deal }>(`/api/deals/${encodeURIComponent(id)}/join`, {
      method: 'PATCH',
      body: JSON.stringify(txHashJoin ? { txHashJoin } : {}),
    }),

  submitWork: (
    id: string,
    payload: { deliverableUrl: string; deliverableNotes: string; txHash?: string }
  ) =>
    request<{ deal: Deal }>(`/api/deals/${encodeURIComponent(id)}/submit`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  approveWork: (id: string, txHashSettle?: string) =>
    request<{ deal: Deal }>(`/api/deals/${encodeURIComponent(id)}/approve`, {
      method: 'PATCH',
      body: JSON.stringify(txHashSettle ? { txHashSettle } : {}),
    }),

  triggerCharity: (id: string, txHashSettle?: string) =>
    request<{ deal: Deal }>(`/api/deals/${encodeURIComponent(id)}/charity`, {
      method: 'PATCH',
      body: JSON.stringify(txHashSettle ? { txHashSettle } : {}),
    }),

  postMessage: (id: string, content: string) =>
    request<{ message: Message }>(`/api/deals/${encodeURIComponent(id)}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content }),
    }),

  getBlockchainDetails: () => request<BlockchainDetails>('/api/stats/blockchain'),

  registerActiveContract: (payload: { contractAddress: string; deploymentTxHash?: string }) =>
    request<{
      contract: {
        contractAddress: string;
        deploymentTxHash: string;
        deployedAtBlock: number;
        adminAddress: string;
        allowSelfLock: boolean;
      };
      snapshot: BlockchainDetails;
    }>('/api/stats/contract', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getPublicSummary: () => request<PublicSummary>('/api/stats/summary'),
};
