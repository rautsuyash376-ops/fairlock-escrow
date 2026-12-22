import type { Request, Response } from 'express';
import { ensureDbReady, query } from '../db.ts';
import type { AuthedRequest } from '../middleware/auth.ts';
import {
  getBlockchainConfig,
  getOnChainContractSnapshot,
  hydrateContractConfigFromDb,
  verifyAndSaveActiveContract,
} from '../services/blockchain.ts';

interface DealStatsRow {
  status: string;
  amount_eth: string;
}

/**
 * GET /api/stats/blockchain
 */
export async function getBlockchainDetails(req: AuthedRequest, res: Response): Promise<void> {
  await ensureDbReady();
  await hydrateContractConfigFromDb();
  const cfg = getBlockchainConfig();
  const userAddress = req.user?.walletAddress?.toLowerCase() || null;

  const [snapshot, dealRows, userLogs] = await Promise.all([
    getOnChainContractSnapshot(),
    query<DealStatsRow>('SELECT status, amount_eth FROM deals'),
    userAddress
      ? query<{
          id: string;
          deal_id: string;
          action: string;
          tx_hash: string;
          created_at: string;
        }>(
          `SELECT id, deal_id, action, tx_hash, created_at
           FROM activity_logs
           WHERE tx_hash IS NOT NULL AND lower(actor_address) = $1
           ORDER BY created_at DESC
           LIMIT 30`,
          [userAddress]
        )
      : Promise.resolve([]),
  ]);

  let lockedEth = 0;
  let settledEth = 0;
  let donatedEth = 0;
  let completedCount = 0;
  let activeCount = 0;

  for (const row of dealRows) {
    const amt = Number(row.amount_eth) || 0;
    if (row.status === 'OPEN') {
      lockedEth += amt * 2;
      activeCount += 1;
    } else if (row.status === 'ACTIVE' || row.status === 'SUBMITTED') {
      lockedEth += amt * 3;
      activeCount += 1;
    } else if (row.status === 'COMPLETED') {
      settledEth += amt;
      completedCount += 1;
    } else if (row.status === 'DONATED_TO_CHARITY') {
      donatedEth += amt * 3;
    }
  }

  const userTransactions = userLogs.map((l) => ({
    id: l.id,
    dealId: l.deal_id,
    action: l.action,
    txHash: l.tx_hash,
    explorerTxUrl: `${cfg.explorerUrl}/tx/${l.tx_hash}`,
    createdAt: l.created_at,
  }));

  res.json({
    ...snapshot,
    summary: {
      totalDeals: dealRows.length,
      activeDeals: activeCount,
      completedDeals: completedCount,
      lockedEth: Number(lockedEth.toFixed(6)),
      settledEth: Number(settledEth.toFixed(6)),
      donatedEth: Number(donatedEth.toFixed(6)),
    },
    userTransactions,
  });
}

/**
 * POST /api/stats/contract
 * Verifies a deployed FairLock contract on Ethereum Sepolia via RPC and registers it as active.
 * Restricted strictly to the contract's on-chain admin wallet.
 */
export async function registerActiveContract(req: AuthedRequest, res: Response): Promise<void> {
  await ensureDbReady();
  const user = req.user!;
  if (!user.hasWallet || !user.walletAddress) {
    res.status(400).json({
      error: 'Connect and sign in with MetaMask to deploy or attach a Sepolia smart contract.',
    });
    return;
  }

  const contractAddress =
    typeof req.body?.contractAddress === 'string' ? req.body.contractAddress.trim() : '';
  const deploymentTxHash =
    typeof req.body?.deploymentTxHash === 'string' ? req.body.deploymentTxHash.trim() : '';

  try {
    const saved = await verifyAndSaveActiveContract({
      contractAddress,
      deploymentTxHash: deploymentTxHash || undefined,
      requesterWallet: user.walletAddress,
    });
    const snapshot = await getOnChainContractSnapshot();
    res.status(200).json({ contract: saved, snapshot });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
}

/**
 * GET /api/stats/summary
 */
export async function getPublicSummary(_req: Request, res: Response): Promise<void> {
  await ensureDbReady();
  await hydrateContractConfigFromDb();
  const cfg = getBlockchainConfig();
  const rows = await query<DealStatsRow>('SELECT status, amount_eth FROM deals');

  let lockedEth = 0;
  let settledEth = 0;
  let completedDeals = 0;
  let openDeals = 0;

  for (const row of rows) {
    const amt = Number(row.amount_eth) || 0;
    if (row.status === 'OPEN') {
      lockedEth += amt * 2;
      openDeals += 1;
    } else if (row.status === 'ACTIVE' || row.status === 'SUBMITTED') {
      lockedEth += amt * 3;
    } else if (row.status === 'COMPLETED') {
      settledEth += amt;
      completedDeals += 1;
    }
  }

  res.json({
    totalDeals: rows.length,
    openDeals,
    completedDeals,
    lockedEth: Number(lockedEth.toFixed(6)),
    settledEth: Number(settledEth.toFixed(6)),
    networkName: cfg.networkName,
    chainId: cfg.chainId,
    contractAddress: cfg.contractAddress,
    deploymentTxHash: cfg.deploymentTxHash,
    adminAddress: cfg.adminAddress,
    allowSelfLock: cfg.allowSelfLock,
    explorerUrl: cfg.explorerUrl,
  });
}
