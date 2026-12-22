export type DealStatus =
  | 'OPEN'
  | 'ACTIVE'
  | 'SUBMITTED'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'DONATED_TO_CHARITY';

export type SettlementMode = 'ON_CHAIN' | 'STANDARD';

export type UIMode = 'ADMIN' | 'USER';

export interface User {
  id: string;
  username: string | null;
  walletAddress: string | null;
  hasWallet: boolean;
  displayName: string;
  honestDealsCount: number;
  createdAt: string;
}

export interface UserSummary {
  userId?: string | null;
  username?: string | null;
  walletAddress: string | null;
  hasWallet?: boolean;
  displayName: string;
  honestDealsCount: number;
}

export interface Deal {
  id: string;
  onChainDealId: number | null;
  settlementMode: SettlementMode;
  title: string;
  description: string;
  category: string;
  amountWei: string;
  amountEth: number;
  durationSeconds: number;
  deadlineAt: string | null;
  clientUserId: string | null;
  workerUserId: string | null;
  clientAddress: string;
  workerAddress: string | null;
  metadataHash: string;
  dealRefHash?: string;
  deliverableHash: string | null;
  deliverableUrl: string | null;
  deliverableNotes: string | null;
  isParticipant: boolean;
  status: DealStatus;
  txHashCreate: string | null;
  txHashJoin: string | null;
  txHashSubmit: string | null;
  txHashSettle: string | null;
  txHashVerify?: string | null;
  verifiedAt?: string | null;
  verifiedByAddress?: string | null;
  contractAddress?: string | null;
  createdAt: string;
  updatedAt: string;
  clientProfile: UserSummary;
  workerProfile: UserSummary | null;
}

export interface Message {
  id: string;
  dealId: string;
  senderAddress: string;
  senderName: string;
  content: string;
  createdAt: string;
}

export interface ActivityLog {
  id: string;
  dealId: string;
  actorAddress: string;
  action: string;
  txHash: string | null;
  createdAt: string;
}

export interface OnChainEventSummary {
  eventName: string;
  txHash: string;
  blockNumber: number;
  dealId: number | null;
  actor: string | null;
  amountEth: string | null;
  explorerTxUrl: string;
}

export interface RecordedTransaction {
  id: string;
  dealId: string;
  actorAddress?: string;
  action: string;
  txHash: string;
  explorerTxUrl: string;
  createdAt: string;
}

export interface BlockchainDetails {
  isDeployed: boolean;
  networkName: string;
  chainId: number;
  contractAddress: string;
  deploymentTxHash: string;
  deployedAtBlock: number;
  adminAddress: string;
  allowSelfLock: boolean;
  explorerUrl: string;
  contractExplorerUrl: string | null;
  verifiedCodeUrl: string | null;
  deploymentTxUrl: string | null;
  liveDealCount: number | null;
  contractBalanceEth: string | null;
  recentEvents: OnChainEventSummary[];
  rpcNotice: string | null;
  summary: {
    totalDeals: number;
    activeDeals: number;
    completedDeals: number;
    lockedEth: number;
    settledEth: number;
    donatedEth: number;
  };
  userTransactions: RecordedTransaction[];
}

export interface PublicSummary {
  totalDeals: number;
  openDeals: number;
  completedDeals: number;
  lockedEth: number;
  settledEth: number;
  networkName: string;
  chainId: number;
  contractAddress: string;
  deploymentTxHash?: string;
  adminAddress?: string;
  allowSelfLock?: boolean;
  explorerUrl: string;
}
