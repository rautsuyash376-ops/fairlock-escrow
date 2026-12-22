import { ethers } from 'ethers';
import type { Response } from 'express';
import { ensureDbReady, execute, generateId, query, queryOne, withTransaction } from '../db.ts';
import type { AuthUser, AuthedRequest } from '../middleware/auth.ts';
import {
  getBlockchainConfig,
  getOnChainAdminAddress,
  hydrateContractConfigFromDb,
  verifyAdminVerifyDealTx,
  verifyDealCancelledTx,
  verifyDealCompletedTx,
  verifyDealCreatedTx,
  verifyDealDonatedTx,
  verifyDealJoinedTx,
  verifyWorkSubmittedTx,
} from '../services/blockchain.ts';

interface DealRow {
  id: string;
  on_chain_deal_id: number | null;
  settlement_mode: 'ON_CHAIN' | 'STANDARD' | null;
  title: string;
  description: string;
  category: string;
  amount_wei: string;
  amount_eth: string;
  duration_seconds: number;
  deadline_at: string | null;
  client_user_id: string | null;
  worker_user_id: string | null;
  client_address: string;
  worker_address: string | null;
  metadata_hash: string;
  deliverable_url: string | null;
  deliverable_hash: string | null;
  deliverable_notes: string | null;
  status: 'OPEN' | 'ACTIVE' | 'SUBMITTED' | 'COMPLETED' | 'CANCELLED' | 'DONATED_TO_CHARITY';
  tx_hash_create: string | null;
  tx_hash_join: string | null;
  tx_hash_submit: string | null;
  tx_hash_settle: string | null;
  tx_hash_verify: string | null;
  verified_at: string | null;
  verified_by_address: string | null;
  contract_address: string | null;
  created_at: string;
  updated_at: string;
}

interface UserProfileRow {
  id: string;
  username: string | null;
  wallet_address: string | null;
  display_name: string;
  honest_deals_count: number;
}

const VALID_STATUSES = new Set([
  'OPEN',
  'ACTIVE',
  'SUBMITTED',
  'COMPLETED',
  'CANCELLED',
  'DONATED_TO_CHARITY',
]);

function isSafeHttpUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function getActorHandle(user: AuthUser): string {
  if (user.walletAddress) return user.walletAddress;
  if (user.username) return `@${user.username}`;
  return user.id;
}

function getDealSettlementMode(deal: DealRow): 'ON_CHAIN' | 'STANDARD' {
  if (deal.settlement_mode === 'STANDARD') return 'STANDARD';
  if (deal.settlement_mode === 'ON_CHAIN') return 'ON_CHAIN';
  return deal.on_chain_deal_id !== null && deal.on_chain_deal_id !== undefined
    ? 'ON_CHAIN'
    : 'STANDARD';
}

function isClientUser(deal: DealRow, user?: AuthUser | null): boolean {
  if (!user) return false;
  if (deal.client_user_id && deal.client_user_id === user.id) return true;
  if (
    user.walletAddress &&
    deal.client_address.toLowerCase() === user.walletAddress.toLowerCase()
  ) {
    return true;
  }
  return false;
}

function isWorkerUser(deal: DealRow, user?: AuthUser | null): boolean {
  if (!user) return false;
  if (deal.worker_user_id && deal.worker_user_id === user.id) return true;
  if (
    user.walletAddress &&
    deal.worker_address &&
    deal.worker_address.toLowerCase() === user.walletAddress.toLowerCase()
  ) {
    return true;
  }
  return false;
}

function isParticipant(deal: DealRow, user?: AuthUser | null): boolean {
  return isClientUser(deal, user) || isWorkerUser(deal, user);
}

function fallbackDisplayName(addressOrHandle: string): string {
  if (addressOrHandle.startsWith('0x') && addressOrHandle.length === 42) {
    return `${addressOrHandle.slice(0, 6)}...${addressOrHandle.slice(-4)}`;
  }
  return addressOrHandle;
}

async function resolveProfile(
  userId: string | null,
  addressOrHandle: string | null
): Promise<UserProfileRow | null> {
  if (userId) {
    const byId = await queryOne<UserProfileRow>(
      'SELECT id, username, wallet_address, display_name, honest_deals_count FROM users WHERE id = $1',
      [userId]
    );
    if (byId) return byId;
  }
  if (addressOrHandle && addressOrHandle.startsWith('0x')) {
    return queryOne<UserProfileRow>(
      'SELECT id, username, wallet_address, display_name, honest_deals_count FROM users WHERE lower(wallet_address) = $1',
      [addressOrHandle.toLowerCase()]
    );
  }
  return null;
}

async function formatDeal(
  deal: DealRow,
  viewer?: AuthUser | null,
  isAdminViewer = false
) {
  const client = await resolveProfile(deal.client_user_id, deal.client_address);
  const worker =
    deal.worker_user_id || deal.worker_address
      ? await resolveProfile(deal.worker_user_id, deal.worker_address)
      : null;

  const canSeePrivate = isParticipant(deal, viewer);
  const canSeeOpenDetails = deal.status === 'OPEN' || canSeePrivate;
  const settlementMode = getDealSettlementMode(deal);

  return {
    id: deal.id,
    onChainDealId:
      deal.on_chain_deal_id !== null && deal.on_chain_deal_id !== undefined
        ? Number(deal.on_chain_deal_id)
        : null,
    settlementMode,
    title: deal.title,
    description: canSeeOpenDetails
      ? deal.description
      : 'Private deal scope — visible only to the client and assigned worker.',
    category: deal.category,
    amountWei: deal.amount_wei,
    amountEth: Number(deal.amount_eth),
    durationSeconds: Number(deal.duration_seconds),
    deadlineAt: deal.deadline_at,
    clientUserId: deal.client_user_id || client?.id || null,
    workerUserId: deal.worker_user_id || worker?.id || null,
    clientAddress: deal.client_address,
    workerAddress: deal.worker_address,
    metadataHash: canSeePrivate || isAdminViewer ? deal.metadata_hash : '',
    dealRefHash: ethers.keccak256(ethers.toUtf8Bytes(deal.id)),
    deliverableHash: canSeePrivate ? deal.deliverable_hash : null,
    deliverableUrl: canSeePrivate ? deal.deliverable_url : null,
    deliverableNotes: canSeePrivate ? deal.deliverable_notes : null,
    isParticipant: canSeePrivate,
    status: deal.status,
    txHashCreate: deal.tx_hash_create,
    txHashJoin: canSeePrivate ? deal.tx_hash_join : null,
    txHashSubmit: canSeePrivate ? deal.tx_hash_submit : null,
    txHashSettle: canSeePrivate ? deal.tx_hash_settle : null,
    txHashVerify: deal.tx_hash_verify || null,
    verifiedAt: deal.verified_at || null,
    verifiedByAddress: deal.verified_by_address || null,
    contractAddress: deal.contract_address || null,
    createdAt: deal.created_at,
    updatedAt: deal.updated_at,
    clientProfile: {
      userId: client?.id || deal.client_user_id || null,
      username: client?.username || null,
      walletAddress: client?.wallet_address || (deal.client_address.startsWith('0x') ? deal.client_address : null),
      hasWallet: Boolean(client?.wallet_address || deal.client_address.startsWith('0x')),
      displayName: client?.display_name || fallbackDisplayName(deal.client_address),
      honestDealsCount: Number(client?.honest_deals_count) || 0,
    },
    workerProfile:
      deal.worker_address || deal.worker_user_id
        ? {
            userId: worker?.id || deal.worker_user_id || null,
            username: worker?.username || null,
            walletAddress:
              worker?.wallet_address ||
              (deal.worker_address?.startsWith('0x') ? deal.worker_address : null),
            hasWallet: Boolean(
              worker?.wallet_address || deal.worker_address?.startsWith('0x')
            ),
            displayName:
              worker?.display_name ||
              fallbackDisplayName(deal.worker_address || deal.worker_user_id || 'Worker'),
            honestDealsCount: Number(worker?.honest_deals_count) || 0,
          }
        : null,
  };
}

/**
 * GET /api/deals
 */
export async function listDeals(req: AuthedRequest, res: Response): Promise<void> {
  await ensureDbReady();
  const statusFilter =
    typeof req.query.status === 'string' ? req.query.status.toUpperCase() : '';
  const filter = typeof req.query.filter === 'string' ? req.query.filter.toLowerCase() : '';
  const mineOnly = req.query.mine === 'true';

  let rows: DealRow[];
  if (filter === 'pending_verification') {
    rows = await query<DealRow>(
      `SELECT * FROM deals
       WHERE status IN ('ACTIVE', 'SUBMITTED') AND (tx_hash_verify IS NULL OR tx_hash_verify = '')
       ORDER BY updated_at DESC`
    );
  } else if (filter === 'verified') {
    rows = await query<DealRow>(
      `SELECT * FROM deals
       WHERE tx_hash_verify IS NOT NULL AND tx_hash_verify != ''
       ORDER BY verified_at DESC, updated_at DESC`
    );
  } else if (statusFilter && VALID_STATUSES.has(statusFilter)) {
    rows = await query<DealRow>(
      'SELECT * FROM deals WHERE status = $1 ORDER BY created_at DESC',
      [statusFilter]
    );
  } else {
    rows = await query<DealRow>('SELECT * FROM deals ORDER BY created_at DESC');
  }

  if (mineOnly) {
    if (!req.user) {
      res.json({ deals: [] });
      return;
    }
    rows = rows.filter((d) => isParticipant(d, req.user));
  }

  await hydrateContractConfigFromDb();
  const onChainAdmin = await getOnChainAdminAddress();
  const isAdminViewer = Boolean(
    onChainAdmin &&
      req.user?.walletAddress &&
      req.user.walletAddress.toLowerCase() === onChainAdmin.toLowerCase()
  );

  const deals = await Promise.all(rows.map((r) => formatDeal(r, req.user, isAdminViewer)));
  res.json({ deals });
}

/**
 * GET /api/deals/:id
 */
export async function getDealById(req: AuthedRequest, res: Response): Promise<void> {
  await ensureDbReady();
  const deal = await queryOne<DealRow>('SELECT * FROM deals WHERE id = $1', [req.params.id]);
  if (!deal) {
    res.status(404).json({ error: 'Deal not found.' });
    return;
  }

  const canSeePrivate = isParticipant(deal, req.user);

  const messages = canSeePrivate
    ? await query(
        `SELECT id, deal_id AS "dealId", sender_address AS "senderAddress",
                sender_name AS "senderName", content, created_at AS "createdAt"
         FROM messages WHERE deal_id = $1 ORDER BY created_at ASC`,
        [deal.id]
      )
    : [];

  const activityLogs = canSeePrivate
    ? await query(
        `SELECT id, deal_id AS "dealId", actor_address AS "actorAddress",
                action, tx_hash AS "txHash", created_at AS "createdAt"
         FROM activity_logs WHERE deal_id = $1 ORDER BY created_at ASC`,
        [deal.id]
      )
    : [];

  await hydrateContractConfigFromDb();
  const cfg = getBlockchainConfig();
  const isOnChain = getDealSettlementMode(deal) === 'ON_CHAIN';
  const adminAddress =
    isOnChain || Boolean(cfg.contractAddress) ? await getOnChainAdminAddress() : '';
  const isAdminViewer = Boolean(
    adminAddress &&
      req.user?.walletAddress &&
      req.user.walletAddress.toLowerCase() === adminAddress.toLowerCase()
  );
  res.json({
    deal: await formatDeal(deal, req.user, isAdminViewer),
    messages,
    activityLogs,
    charityAddress:
      deal.status === 'DONATED_TO_CHARITY' && isOnChain ? cfg.charityAddress : '',
    contractAddress: deal.contract_address || cfg.contractAddress || '',
    adminAddress,
    allowSelfLock: isOnChain ? cfg.allowSelfLock : true,
    explorerUrl: cfg.explorerUrl,
  });
}

/**
 * POST /api/deals
 * Supports two real deal settlement tracks:
 * - ON_CHAIN: requires a linked MetaMask wallet & verifies the real Sepolia createDeal() receipt/event.
 * - STANDARD: for accounts without a wallet (or users opting for Standard Account Escrow), persisted directly in DB with zero fake tx hashes.
 */
export async function createDeal(req: AuthedRequest, res: Response): Promise<void> {
  await ensureDbReady();
  const user = req.user!;

  const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
  const rawDescription =
    typeof req.body?.description === 'string' ? req.body.description.trim() : '';
  const category =
    typeof req.body?.category === 'string' && req.body.category.trim()
      ? req.body.category.trim().slice(0, 48)
      : 'Engineering';

  if (title.length < 3 || title.length > 120) {
    res.status(400).json({ error: 'Title must be between 3 and 120 characters.' });
    return;
  }

  const requestedMode =
    req.body?.settlementMode === 'STANDARD'
      ? 'STANDARD'
      : req.body?.settlementMode === 'ON_CHAIN'
        ? 'ON_CHAIN'
        : typeof req.body?.txHashCreate === 'string' && req.body.txHashCreate.trim()
          ? 'ON_CHAIN'
          : user.hasWallet
            ? 'ON_CHAIN'
            : 'STANDARD';

  const fallbackDesc = `Deliverable scope for "${title}" protected by FairLock Double-Deposit Escrow.`;
  const safeDesc = (rawDescription || fallbackDesc).slice(0, 1500);

  if (requestedMode === 'STANDARD') {
    const rawAmount = Number(req.body?.amountEth);
    const rawDuration = Number(req.body?.durationSeconds);

    if (!Number.isFinite(rawAmount) || rawAmount < 0.0001 || rawAmount > 100) {
      res.status(400).json({ error: 'Deal value must be between 0.0001 and 100 ETH.' });
      return;
    }
    if (!Number.isInteger(rawDuration) || rawDuration < 60 || rawDuration > 7_776_000) {
      res.status(400).json({
        error: 'Deadline duration must be between 1 minute and 90 days.',
      });
      return;
    }

    const amountStr = rawAmount.toFixed(6).replace(/\.?0+$/, '');
    const amountWei = ethers.parseEther(amountStr).toString();
    const metadataHash = ethers.keccak256(ethers.toUtf8Bytes(`${title}|${safeDesc}`));
    const id = generateId('fl');
    const now = new Date().toISOString();
    const actorHandle = getActorHandle(user);
    const clientLockEth = (rawAmount * 2).toFixed(4);

    await withTransaction(async (tx) => {
      await tx.execute(
        `INSERT INTO deals (
          id, on_chain_deal_id, settlement_mode, title, description, category, amount_wei, amount_eth,
          duration_seconds, deadline_at, client_user_id, worker_user_id, client_address, worker_address,
          metadata_hash, deliverable_url, deliverable_hash, deliverable_notes, status,
          tx_hash_create, tx_hash_join, tx_hash_submit, tx_hash_settle, created_at, updated_at
        ) VALUES (
          $1, NULL, 'STANDARD', $2, $3, $4, $5, $6,
          $7, NULL, $8, NULL, $9, NULL,
          $10, NULL, NULL, NULL, 'OPEN',
          NULL, NULL, NULL, NULL, $11, $12
        )`,
        [
          id,
          title,
          safeDesc,
          category,
          amountWei,
          amountStr,
          rawDuration,
          user.id,
          actorHandle,
          metadataHash,
          now,
          now,
        ]
      );

      await tx.execute(
        `INSERT INTO activity_logs (id, deal_id, actor_address, action, tx_hash, created_at)
         VALUES ($1, $2, $3, $4, NULL, $5)`,
        [
          generateId('log'),
          id,
          actorHandle,
          `Created Standard Escrow Deal & committed ${clientLockEth} ETH (2x client deposit)`,
          now,
        ]
      );
    });

    const created = await queryOne<DealRow>('SELECT * FROM deals WHERE id = $1', [id]);
    res.status(201).json({ deal: await formatDeal(created!, user) });
    return;
  }

  // ON_CHAIN track: requires linked wallet + real Sepolia transaction verification
  if (!user.hasWallet || !user.walletAddress) {
    res.status(400).json({
      error:
        'Connect and link a MetaMask wallet to create an Ethereum on-chain deal, or choose Standard Escrow.',
    });
    return;
  }

  const txHashCreate =
    typeof req.body?.txHashCreate === 'string' ? req.body.txHashCreate.trim() : '';
  if (!txHashCreate) {
    res.status(400).json({ error: 'A confirmed Ethereum transaction hash is required.' });
    return;
  }

  // Idempotent recovery: if this exact tx was already saved by this client, return it cleanly
  const existing = await queryOne<DealRow>(
    'SELECT * FROM deals WHERE lower(tx_hash_create) = $1',
    [txHashCreate.toLowerCase()]
  );
  if (existing) {
    if (isClientUser(existing, user)) {
      res.status(200).json({ deal: await formatDeal(existing, user) });
      return;
    }
    res.status(409).json({ error: 'This Ethereum transaction is already recorded.' });
    return;
  }

  let verified;
  try {
    verified = await verifyDealCreatedTx(txHashCreate, user.walletAddress);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
    return;
  }

  // Integrity check: verify off-chain title+scope matches the cryptographic hash committed on-chain
  const expectedHashDirect = ethers.keccak256(
    ethers.toUtf8Bytes(`${title}|${rawDescription}`)
  );
  const legacyFallbackDesc = `Deliverable scope for "${title}" protected by FairLock ETH Escrow.`;
  const expectedHashFallback = ethers.keccak256(
    ethers.toUtf8Bytes(`${title}|${legacyFallbackDesc}`)
  );
  const expectedHashNewFallback = ethers.keccak256(
    ethers.toUtf8Bytes(`${title}|${fallbackDesc}`)
  );
  const onChainHash = verified.metadataHash.toLowerCase();
  if (
    onChainHash !== expectedHashDirect.toLowerCase() &&
    onChainHash !== expectedHashFallback.toLowerCase() &&
    onChainHash !== expectedHashNewFallback.toLowerCase()
  ) {
    res.status(400).json({
      error:
        'Off-chain deal title/scope does not match the cryptographic metadataHash committed on Ethereum.',
    });
    return;
  }

  const id = generateId('fl');
  const now = new Date().toISOString();
  const clientLockEth = (Number(verified.amountEth) * 2).toFixed(4);

  await withTransaction(async (tx) => {
    await tx.execute(
      `INSERT INTO deals (
        id, on_chain_deal_id, settlement_mode, title, description, category, amount_wei, amount_eth,
        duration_seconds, deadline_at, client_user_id, worker_user_id, client_address, worker_address,
        metadata_hash, deliverable_url, deliverable_hash, deliverable_notes, status,
        tx_hash_create, tx_hash_join, tx_hash_submit, tx_hash_settle, created_at, updated_at
      ) VALUES (
        $1, $2, 'ON_CHAIN', $3, $4, $5, $6, $7,
        $8, NULL, $9, NULL, $10, NULL,
        $11, NULL, NULL, NULL, 'OPEN',
        $12, NULL, NULL, NULL, $13, $14
      )`,
      [
        id,
        verified.onChainDealId,
        title,
        safeDesc,
        category,
        verified.amountWei,
        verified.amountEth,
        verified.durationSeconds,
        user.id,
        user.walletAddress,
        verified.metadataHash,
        txHashCreate,
        now,
        now,
      ]
    );

    await tx.execute(
      `INSERT INTO activity_logs (id, deal_id, actor_address, action, tx_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        generateId('log'),
        id,
        user.walletAddress,
        `Created on-chain Deal #${verified.onChainDealId} & locked ${clientLockEth} ETH (2x client deposit)`,
        txHashCreate,
        now,
      ]
    );
  });

  const created = await queryOne<DealRow>('SELECT * FROM deals WHERE id = $1', [id]);
  res.status(201).json({ deal: await formatDeal(created!, user) });
}

/**
 * PATCH /api/deals/:id/cancel
 */
export async function cancelDeal(req: AuthedRequest, res: Response): Promise<void> {
  await ensureDbReady();
  const user = req.user!;
  const deal = await queryOne<DealRow>('SELECT * FROM deals WHERE id = $1', [req.params.id]);

  if (!deal) {
    res.status(404).json({ error: 'Deal not found.' });
    return;
  }
  const mode = getDealSettlementMode(deal);
  const onChainAdmin = mode === 'ON_CHAIN' ? await getOnChainAdminAddress() : '';
  const isAdminWallet = Boolean(
    onChainAdmin &&
      user.walletAddress &&
      user.walletAddress.toLowerCase() === onChainAdmin.toLowerCase()
  );
  if (!isClientUser(deal, user) && !isAdminWallet) {
    res.status(403).json({ error: 'Only the deal creator or contract admin can cancel this deal.' });
    return;
  }

  if (mode === 'STANDARD') {
    if (deal.status === 'CANCELLED') {
      res.json({ deal: await formatDeal(deal, user) });
      return;
    }
    if (deal.status !== 'OPEN') {
      res.status(400).json({ error: 'Only open deals without a worker can be cancelled.' });
      return;
    }

    const now = new Date().toISOString();
    const refundEth = (Number(deal.amount_eth) * 2).toFixed(4);
    const actorHandle = getActorHandle(user);

    await withTransaction(async (tx) => {
      await tx.execute(
        `UPDATE deals SET status = 'CANCELLED', updated_at = $1 WHERE id = $2 AND status = 'OPEN'`,
        [now, deal.id]
      );
      await tx.execute(
        `INSERT INTO activity_logs (id, deal_id, actor_address, action, tx_hash, created_at)
         VALUES ($1, $2, $3, $4, NULL, $5)`,
        [
          generateId('log'),
          deal.id,
          actorHandle,
          `Cancelled open deal & released ${refundEth} ETH client deposit`,
          now,
        ]
      );
    });

    const updated = await queryOne<DealRow>('SELECT * FROM deals WHERE id = $1', [deal.id]);
    res.json({ deal: await formatDeal(updated!, user) });
    return;
  }

  // ON_CHAIN cancel
  if (!user.hasWallet || !user.walletAddress) {
    res.status(400).json({ error: 'A linked MetaMask wallet is required for on-chain actions.' });
    return;
  }

  const txHash = typeof req.body?.txHash === 'string' ? req.body.txHash.trim() : '';

  if (
    deal.status === 'CANCELLED' &&
    deal.tx_hash_settle?.toLowerCase() === txHash.toLowerCase()
  ) {
    res.json({ deal: await formatDeal(deal, user) });
    return;
  }
  if (deal.status !== 'OPEN') {
    res.status(400).json({ error: 'Only open deals without a worker can be cancelled.' });
    return;
  }

  try {
    await verifyDealCancelledTx(
      txHash,
      Number(deal.on_chain_deal_id),
      deal.client_address,
      user.walletAddress
    );
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
    return;
  }

  const now = new Date().toISOString();
  const refundEth = (Number(deal.amount_eth) * 2).toFixed(4);

  await withTransaction(async (tx) => {
    await tx.execute(
      `UPDATE deals SET status = 'CANCELLED', tx_hash_settle = $1, updated_at = $2 WHERE id = $3`,
      [txHash, now, deal.id]
    );

    await tx.execute(
      `INSERT INTO activity_logs (id, deal_id, actor_address, action, tx_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        generateId('log'),
        deal.id,
        user.walletAddress,
        `Cancelled open deal on-chain & reclaimed ${refundEth} ETH`,
        txHash,
        now,
      ]
    );
  });

  const updated = await queryOne<DealRow>('SELECT * FROM deals WHERE id = $1', [deal.id]);
  res.json({ deal: await formatDeal(updated!, user) });
}

/**
 * PATCH /api/deals/:id/join
 */
export async function joinDeal(req: AuthedRequest, res: Response): Promise<void> {
  await ensureDbReady();
  const user = req.user!;
  const deal = await queryOne<DealRow>('SELECT * FROM deals WHERE id = $1', [req.params.id]);

  if (!deal) {
    res.status(404).json({ error: 'Deal not found.' });
    return;
  }

  const mode = getDealSettlementMode(deal);

  if (mode === 'STANDARD') {
    if (deal.status === 'ACTIVE' && isWorkerUser(deal, user)) {
      res.json({ deal: await formatDeal(deal, user) });
      return;
    }
    if (deal.status !== 'OPEN') {
      res.status(400).json({ error: 'This deal is no longer open.' });
      return;
    }
    if (isClientUser(deal, user)) {
      res.status(400).json({ error: 'Client cannot join their own deal.' });
      return;
    }

    const now = new Date().toISOString();
    const deadlineIso = new Date(Date.now() + Number(deal.duration_seconds) * 1000).toISOString();
    const totalEth = (Number(deal.amount_eth) * 3).toFixed(4);
    const actorHandle = getActorHandle(user);

    await withTransaction(async (tx) => {
      const updatedRows = await tx.execute(
        `UPDATE deals
         SET worker_user_id = $1, worker_address = $2, status = 'ACTIVE', deadline_at = $3, updated_at = $4
         WHERE id = $5 AND status = 'OPEN'`,
        [user.id, actorHandle, deadlineIso, now, deal.id]
      );
      if (updatedRows !== 1) return;

      await tx.execute(
        `INSERT INTO activity_logs (id, deal_id, actor_address, action, tx_hash, created_at)
         VALUES ($1, $2, $3, $4, NULL, $5)`,
        [
          generateId('log'),
          deal.id,
          actorHandle,
          `Joined deal & committed ${Number(deal.amount_eth).toFixed(4)} ETH worker bond (Total Vault: ${totalEth} ETH)`,
          now,
        ]
      );
    });

    const updated = await queryOne<DealRow>('SELECT * FROM deals WHERE id = $1', [deal.id]);
    res.json({ deal: await formatDeal(updated!, user) });
    return;
  }

  // ON_CHAIN join
  if (!user.hasWallet || !user.walletAddress) {
    res.status(400).json({
      error: 'Link a MetaMask wallet to join an Ethereum on-chain deal.',
    });
    return;
  }

  const txHashJoin = typeof req.body?.txHashJoin === 'string' ? req.body.txHashJoin.trim() : '';

  if (
    deal.status === 'ACTIVE' &&
    isWorkerUser(deal, user) &&
    deal.tx_hash_join?.toLowerCase() === txHashJoin.toLowerCase()
  ) {
    res.json({ deal: await formatDeal(deal, user) });
    return;
  }
  if (deal.status !== 'OPEN') {
    res.status(400).json({ error: 'This deal is no longer open.' });
    return;
  }
  await hydrateContractConfigFromDb();
  const cfg = getBlockchainConfig();
  if (isClientUser(deal, user) && !cfg.allowSelfLock) {
    res.status(400).json({
      error: 'Client cannot lock their own deal in multi-user mode. Switch to another wallet or deploy with single-wallet mode enabled.',
    });
    return;
  }

  let verified;
  try {
    verified = await verifyDealJoinedTx(
      txHashJoin,
      Number(deal.on_chain_deal_id),
      user.walletAddress
    );
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
    return;
  }

  const now = new Date().toISOString();
  const totalEth = (Number(deal.amount_eth) * 3).toFixed(4);

  await withTransaction(async (tx) => {
    await tx.execute(
      `UPDATE deals
       SET worker_user_id = $1, worker_address = $2, status = 'ACTIVE', deadline_at = $3, tx_hash_join = $4, updated_at = $5
       WHERE id = $6`,
      [user.id, user.walletAddress, verified.deadlineIso, txHashJoin, now, deal.id]
    );

    await tx.execute(
      `INSERT INTO activity_logs (id, deal_id, actor_address, action, tx_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        generateId('log'),
        deal.id,
        user.walletAddress,
        `Joined deal on-chain & locked ${Number(deal.amount_eth).toFixed(4)} ETH (Total Vault: ${totalEth} ETH)`,
        txHashJoin,
        now,
      ]
    );
  });

  const updated = await queryOne<DealRow>('SELECT * FROM deals WHERE id = $1', [deal.id]);
  res.json({ deal: await formatDeal(updated!, user) });
}

/**
 * PATCH /api/deals/:id/submit
 */
export async function submitWork(req: AuthedRequest, res: Response): Promise<void> {
  await ensureDbReady();
  const user = req.user!;
  const deal = await queryOne<DealRow>('SELECT * FROM deals WHERE id = $1', [req.params.id]);

  if (!deal) {
    res.status(404).json({ error: 'Deal not found.' });
    return;
  }
  if (deal.status !== 'ACTIVE' && deal.status !== 'SUBMITTED') {
    res.status(400).json({ error: 'Work can only be submitted on an active deal.' });
    return;
  }
  if (!isWorkerUser(deal, user)) {
    res.status(403).json({ error: 'Only the assigned worker can submit deliverables.' });
    return;
  }

  const deliverableUrl =
    typeof req.body?.deliverableUrl === 'string' ? req.body.deliverableUrl.trim() : '';
  const deliverableNotes =
    typeof req.body?.deliverableNotes === 'string' ? req.body.deliverableNotes.trim() : '';

  if (!deliverableUrl || !isSafeHttpUrl(deliverableUrl)) {
    res.status(400).json({
      error: 'Please enter a valid deliverable link starting with https:// or http://.',
    });
    return;
  }

  const expectedHash = ethers.keccak256(ethers.toUtf8Bytes(deliverableUrl));
  const mode = getDealSettlementMode(deal);

  if (mode === 'STANDARD') {
    if (deal.deadline_at && Date.now() >= new Date(deal.deadline_at).getTime()) {
      res.status(400).json({ error: 'Deal deadline has already passed.' });
      return;
    }

    const now = new Date().toISOString();
    const actorHandle = getActorHandle(user);

    await withTransaction(async (tx) => {
      await tx.execute(
        `UPDATE deals
         SET deliverable_url = $1, deliverable_hash = $2, deliverable_notes = $3,
             status = 'SUBMITTED', updated_at = $4
         WHERE id = $5`,
        [
          deliverableUrl.slice(0, 500),
          expectedHash,
          deliverableNotes.slice(0, 1000),
          now,
          deal.id,
        ]
      );

      await tx.execute(
        `INSERT INTO activity_logs (id, deal_id, actor_address, action, tx_hash, created_at)
         VALUES ($1, $2, $3, $4, NULL, $5)`,
        [
          generateId('log'),
          deal.id,
          actorHandle,
          'Submitted private deliverable proof for client review',
          now,
        ]
      );
    });

    const updated = await queryOne<DealRow>('SELECT * FROM deals WHERE id = $1', [deal.id]);
    res.json({ deal: await formatDeal(updated!, user) });
    return;
  }

  // ON_CHAIN submit
  if (!user.hasWallet || !user.walletAddress) {
    res.status(400).json({ error: 'A linked MetaMask wallet is required for on-chain actions.' });
    return;
  }

  const txHash = typeof req.body?.txHash === 'string' ? req.body.txHash.trim() : '';

  let verified;
  try {
    verified = await verifyWorkSubmittedTx(
      txHash,
      Number(deal.on_chain_deal_id),
      user.walletAddress
    );
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
    return;
  }

  if (expectedHash.toLowerCase() !== verified.deliverableHash.toLowerCase()) {
    res.status(400).json({
      error: 'Deliverable link does not match the cryptographic hash committed on-chain.',
    });
    return;
  }

  const now = new Date().toISOString();
  await withTransaction(async (tx) => {
    await tx.execute(
      `UPDATE deals
       SET deliverable_url = $1, deliverable_hash = $2, deliverable_notes = $3,
           status = 'SUBMITTED', tx_hash_submit = $4, updated_at = $5
       WHERE id = $6`,
      [
        deliverableUrl.slice(0, 500),
        verified.deliverableHash,
        deliverableNotes.slice(0, 1000),
        txHash,
        now,
        deal.id,
      ]
    );

    await tx.execute(
      `INSERT INTO activity_logs (id, deal_id, actor_address, action, tx_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        generateId('log'),
        deal.id,
        user.walletAddress,
        'Committed deliverable proof hash on-chain (link kept private off-chain)',
        txHash,
        now,
      ]
    );
  });

  const updated = await queryOne<DealRow>('SELECT * FROM deals WHERE id = $1', [deal.id]);
  res.json({ deal: await formatDeal(updated!, user) });
}

/**
 * PATCH /api/deals/:id/approve
 */
export async function approveWork(req: AuthedRequest, res: Response): Promise<void> {
  await ensureDbReady();
  const user = req.user!;
  const deal = await queryOne<DealRow>('SELECT * FROM deals WHERE id = $1', [req.params.id]);

  if (!deal) {
    res.status(404).json({ error: 'Deal not found.' });
    return;
  }
  const mode = getDealSettlementMode(deal);
  const onChainAdmin = mode === 'ON_CHAIN' ? await getOnChainAdminAddress() : '';
  const isAdminWallet = Boolean(
    onChainAdmin &&
      user.walletAddress &&
      user.walletAddress.toLowerCase() === onChainAdmin.toLowerCase()
  );

  if (!isClientUser(deal, user) && !isAdminWallet) {
    res.status(403).json({ error: 'Only the client or contract admin can approve and release funds.' });
    return;
  }

  const workerPayoutEth = (Number(deal.amount_eth) * 2).toFixed(4);
  const clientRefundEth = Number(deal.amount_eth).toFixed(4);

  if (mode === 'STANDARD') {
    if (deal.status === 'COMPLETED') {
      res.json({ deal: await formatDeal(deal, user) });
      return;
    }
    if (deal.status !== 'ACTIVE' && deal.status !== 'SUBMITTED') {
      res.status(400).json({ error: 'Deal must be active or submitted to approve.' });
      return;
    }
    if (!deal.worker_address && !deal.worker_user_id) {
      res.status(400).json({ error: 'No worker has joined this deal.' });
      return;
    }

    const now = new Date().toISOString();
    const actorHandle = getActorHandle(user);

    await withTransaction(async (tx) => {
      const updatedRows = await tx.execute(
        `UPDATE deals
         SET status = 'COMPLETED', updated_at = $1
         WHERE id = $2 AND status IN ('ACTIVE', 'SUBMITTED')`,
        [now, deal.id]
      );
      if (updatedRows !== 1) return;

      if (deal.client_user_id) {
        await tx.execute(
          'UPDATE users SET honest_deals_count = honest_deals_count + 1 WHERE id = $1',
          [deal.client_user_id]
        );
      } else {
        await tx.execute(
          'UPDATE users SET honest_deals_count = honest_deals_count + 1 WHERE lower(wallet_address) = $1',
          [deal.client_address.toLowerCase()]
        );
      }

      if (deal.worker_user_id && deal.worker_user_id !== deal.client_user_id) {
        await tx.execute(
          'UPDATE users SET honest_deals_count = honest_deals_count + 1 WHERE id = $1',
          [deal.worker_user_id]
        );
      } else if (
        deal.worker_address &&
        deal.worker_address.toLowerCase() !== deal.client_address.toLowerCase()
      ) {
        await tx.execute(
          'UPDATE users SET honest_deals_count = honest_deals_count + 1 WHERE lower(wallet_address) = $1',
          [deal.worker_address.toLowerCase()]
        );
      }

      await tx.execute(
        `INSERT INTO activity_logs (id, deal_id, actor_address, action, tx_hash, created_at)
         VALUES ($1, $2, $3, $4, NULL, $5)`,
        [
          generateId('log'),
          deal.id,
          actorHandle,
          `Approved work & settled — Worker credited ${workerPayoutEth} ETH, Client refunded ${clientRefundEth} ETH (0% fee)`,
          now,
        ]
      );
    });

    const updated = await queryOne<DealRow>('SELECT * FROM deals WHERE id = $1', [deal.id]);
    res.json({ deal: await formatDeal(updated!, user) });
    return;
  }

  // ON_CHAIN approve (supports Client OR Contract Admin via adminApproveDeal)
  if (!user.hasWallet || !user.walletAddress) {
    res.status(400).json({ error: 'A linked MetaMask wallet is required for on-chain actions.' });
    return;
  }

  const txHashSettle =
    typeof req.body?.txHashSettle === 'string' ? req.body.txHashSettle.trim() : '';

  if (
    deal.status === 'COMPLETED' &&
    deal.tx_hash_settle?.toLowerCase() === txHashSettle.toLowerCase()
  ) {
    res.json({ deal: await formatDeal(deal, user) });
    return;
  }
  if (deal.status !== 'ACTIVE' && deal.status !== 'SUBMITTED') {
    res.status(400).json({ error: 'Deal must be active or submitted to approve.' });
    return;
  }
  if (!deal.worker_address) {
    res.status(400).json({ error: 'No worker has joined this deal.' });
    return;
  }

  let approvalResult: { approvedByAdmin: boolean; adminAddress: string };
  try {
    approvalResult = await verifyDealCompletedTx(
      txHashSettle,
      Number(deal.on_chain_deal_id),
      deal.client_address,
      user.walletAddress
    );
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
    return;
  }

  const now = new Date().toISOString();

  await withTransaction(async (tx) => {
    const updatedRows = await tx.execute(
      `UPDATE deals
       SET status = 'COMPLETED', tx_hash_settle = $1, updated_at = $2
       WHERE id = $3 AND status IN ('ACTIVE', 'SUBMITTED')`,
      [txHashSettle, now, deal.id]
    );
    if (updatedRows !== 1) return;

    if (deal.client_user_id) {
      await tx.execute(
        'UPDATE users SET honest_deals_count = honest_deals_count + 1 WHERE id = $1',
        [deal.client_user_id]
      );
    } else {
      await tx.execute(
        'UPDATE users SET honest_deals_count = honest_deals_count + 1 WHERE lower(wallet_address) = $1',
        [deal.client_address.toLowerCase()]
      );
    }

    const sameAccount =
      (deal.worker_user_id && deal.worker_user_id === deal.client_user_id) ||
      deal.worker_address!.toLowerCase() === deal.client_address.toLowerCase();

    if (!sameAccount) {
      if (deal.worker_user_id) {
        await tx.execute(
          'UPDATE users SET honest_deals_count = honest_deals_count + 1 WHERE id = $1',
          [deal.worker_user_id]
        );
      } else {
        await tx.execute(
          'UPDATE users SET honest_deals_count = honest_deals_count + 1 WHERE lower(wallet_address) = $1',
          [deal.worker_address!.toLowerCase()]
        );
      }
    }

    const logAction = approvalResult.approvedByAdmin
      ? `Admin approved deal on-chain — Worker paid ${workerPayoutEth} ETH, Client refunded ${clientRefundEth} ETH (0% fee)`
      : `Approved work on-chain — Worker paid ${workerPayoutEth} ETH, Client refunded ${clientRefundEth} ETH (0% fee)`;

    await tx.execute(
      `INSERT INTO activity_logs (id, deal_id, actor_address, action, tx_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [generateId('log'), deal.id, user.walletAddress, logAction, txHashSettle, now]
    );
  });

  const updated = await queryOne<DealRow>('SELECT * FROM deals WHERE id = $1', [deal.id]);
  res.json({ deal: await formatDeal(updated!, user) });
}

/**
 * PATCH /api/deals/:id/charity
 */
export async function triggerCharityTimeout(req: AuthedRequest, res: Response): Promise<void> {
  await ensureDbReady();
  const user = req.user!;
  const deal = await queryOne<DealRow>('SELECT * FROM deals WHERE id = $1', [req.params.id]);

  if (!deal) {
    res.status(404).json({ error: 'Deal not found.' });
    return;
  }

  const mode = getDealSettlementMode(deal);
  const donatedEth = (Number(deal.amount_eth) * 3).toFixed(4);

  if (mode === 'STANDARD') {
    if (deal.status === 'DONATED_TO_CHARITY') {
      res.json({ deal: await formatDeal(deal, user) });
      return;
    }
    if (deal.status !== 'ACTIVE' && deal.status !== 'SUBMITTED') {
      res.status(400).json({ error: 'Only active or submitted deals can trigger charity timeout.' });
      return;
    }
    if (!deal.deadline_at || Date.now() < new Date(deal.deadline_at).getTime()) {
      res.status(400).json({ error: 'Cannot trigger timeout before the deal deadline expires.' });
      return;
    }

    const now = new Date().toISOString();
    const actorHandle = getActorHandle(user);

    await withTransaction(async (tx) => {
      const updatedRows = await tx.execute(
        `UPDATE deals
         SET status = 'DONATED_TO_CHARITY', updated_at = $1
         WHERE id = $2 AND status IN ('ACTIVE', 'SUBMITTED')`,
        [now, deal.id]
      );
      if (updatedRows !== 1) return;

      await tx.execute(
        `INSERT INTO activity_logs (id, deal_id, actor_address, action, tx_hash, created_at)
         VALUES ($1, $2, $3, $4, NULL, $5)`,
        [
          generateId('log'),
          deal.id,
          actorHandle,
          `Deadline expired — ${donatedEth} ETH escrow pool permanently routed to Public Charity`,
          now,
        ]
      );
    });

    const updated = await queryOne<DealRow>('SELECT * FROM deals WHERE id = $1', [deal.id]);
    res.json({ deal: await formatDeal(updated!, user) });
    return;
  }

  // ON_CHAIN timeout
  if (!user.hasWallet || !user.walletAddress) {
    res.status(400).json({ error: 'A linked MetaMask wallet is required for on-chain actions.' });
    return;
  }

  const txHashSettle =
    typeof req.body?.txHashSettle === 'string' ? req.body.txHashSettle.trim() : '';

  if (
    deal.status === 'DONATED_TO_CHARITY' &&
    deal.tx_hash_settle?.toLowerCase() === txHashSettle.toLowerCase()
  ) {
    res.json({ deal: await formatDeal(deal, user) });
    return;
  }
  if (deal.status !== 'ACTIVE' && deal.status !== 'SUBMITTED') {
    res.status(400).json({ error: 'Only active or submitted deals can trigger charity timeout.' });
    return;
  }

  try {
    await verifyDealDonatedTx(txHashSettle, Number(deal.on_chain_deal_id));
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
    return;
  }

  const now = new Date().toISOString();

  await withTransaction(async (tx) => {
    const updatedRows = await tx.execute(
      `UPDATE deals
       SET status = 'DONATED_TO_CHARITY', tx_hash_settle = $1, updated_at = $2
       WHERE id = $3 AND status IN ('ACTIVE', 'SUBMITTED')`,
      [txHashSettle, now, deal.id]
    );
    if (updatedRows !== 1) return;

    await tx.execute(
      `INSERT INTO activity_logs (id, deal_id, actor_address, action, tx_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        generateId('log'),
        deal.id,
        user.walletAddress,
        `Charity Timeout triggered on-chain — ${donatedEth} ETH permanently routed to Public Charity`,
        txHashSettle,
        now,
      ]
    );
  });

  const updated = await queryOne<DealRow>('SELECT * FROM deals WHERE id = $1', [deal.id]);
  res.json({ deal: await formatDeal(updated!, user) });
}

/**
 * PATCH /api/deals/:id/lock
 * Gas-free User Interface action: locks a STANDARD deal ($0 gas / no Sepolia ETH needed)
 * so it enters the Admin Verification Queue. Allows locking by the creator or a second user.
 */
export async function lockDeal(req: AuthedRequest, res: Response): Promise<void> {
  await ensureDbReady();
  const user = req.user!;
  const deal = await queryOne<DealRow>('SELECT * FROM deals WHERE id = $1', [req.params.id]);

  if (!deal) {
    res.status(404).json({ error: 'Deal not found.' });
    return;
  }
  if (getDealSettlementMode(deal) !== 'STANDARD') {
    res.status(400).json({ error: 'Use the on-chain join action for direct Ethereum deals.' });
    return;
  }
  if (deal.status === 'ACTIVE' && isParticipant(deal, user)) {
    res.json({ deal: await formatDeal(deal, user) });
    return;
  }
  if (deal.status !== 'OPEN') {
    res.status(400).json({ error: 'Only open deals can be locked for verification.' });
    return;
  }

  const now = new Date().toISOString();
  const deadlineIso = new Date(Date.now() + Number(deal.duration_seconds) * 1000).toISOString();
  const actorHandle = getActorHandle(user);

  await withTransaction(async (tx) => {
    const updatedRows = await tx.execute(
      `UPDATE deals
       SET worker_user_id = $1, worker_address = $2, status = 'ACTIVE', deadline_at = $3, updated_at = $4
       WHERE id = $5 AND status = 'OPEN'`,
      [user.id, actorHandle, deadlineIso, now, deal.id]
    );
    if (updatedRows !== 1) return;

    await tx.execute(
      `INSERT INTO activity_logs (id, deal_id, actor_address, action, tx_hash, created_at)
       VALUES ($1, $2, $3, $4, NULL, $5)`,
      [
        generateId('log'),
        deal.id,
        actorHandle,
        'Locked deal ($0 gas) — sent to Admin for Ethereum Sepolia verification',
        now,
      ]
    );
  });

  const updated = await queryOne<DealRow>('SELECT * FROM deals WHERE id = $1', [deal.id]);
  res.json({ deal: await formatDeal(updated!, user) });
}

/**
 * PATCH /api/deals/:id/admin-verify
 * Admin-only action: verifies a locked user deal on Ethereum Sepolia (one minimal-gas transaction)
 * and persists the verified contract address and transaction hash for Etherscan proof.
 */
export async function adminVerifyDeal(req: AuthedRequest, res: Response): Promise<void> {
  await ensureDbReady();
  const user = req.user!;
  const deal = await queryOne<DealRow>('SELECT * FROM deals WHERE id = $1', [req.params.id]);

  if (!deal) {
    res.status(404).json({ error: 'Deal not found.' });
    return;
  }
  if (!user.hasWallet || !user.walletAddress) {
    res.status(400).json({
      error: 'Connect the Admin MetaMask wallet to verify deals on Ethereum Sepolia.',
    });
    return;
  }

  await hydrateContractConfigFromDb();
  const onChainAdmin = await getOnChainAdminAddress();
  if (!onChainAdmin || user.walletAddress.toLowerCase() !== onChainAdmin.toLowerCase()) {
    res.status(403).json({
      error: 'Only the contract admin wallet can verify locked deals on Ethereum Sepolia.',
    });
    return;
  }

  const txHashVerify =
    typeof req.body?.txHashVerify === 'string' ? req.body.txHashVerify.trim() : '';
  if (!txHashVerify) {
    res.status(400).json({ error: 'A confirmed Ethereum verification transaction hash is required.' });
    return;
  }

  // Idempotent retry support
  if (deal.tx_hash_verify?.toLowerCase() === txHashVerify.toLowerCase()) {
    res.json({ deal: await formatDeal(deal, user) });
    return;
  }
  if (deal.status !== 'ACTIVE' && deal.status !== 'SUBMITTED') {
    res.status(400).json({
      error: 'Deal must be locked by the user before Admin can verify it on Sepolia.',
    });
    return;
  }
  if (deal.tx_hash_verify) {
    res.status(409).json({ error: 'This deal has already been verified on Ethereum Sepolia.' });
    return;
  }

  const dealRefHash = ethers.keccak256(ethers.toUtf8Bytes(deal.id));
  let verified;
  try {
    verified = await verifyAdminVerifyDealTx(
      txHashVerify,
      dealRefHash,
      deal.metadata_hash,
      user.walletAddress
    );
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
    return;
  }

  const now = new Date().toISOString();

  await withTransaction(async (tx) => {
    const updatedRows = await tx.execute(
      `UPDATE deals
       SET status = 'COMPLETED',
           tx_hash_verify = $1,
           verified_at = $2,
           verified_by_address = $3,
           contract_address = $4,
           updated_at = $5
       WHERE id = $6 AND status IN ('ACTIVE', 'SUBMITTED') AND (tx_hash_verify IS NULL OR tx_hash_verify = '')`,
      [
        txHashVerify,
        verified.verifiedAtIso,
        verified.adminAddress,
        verified.contractAddress,
        now,
        deal.id,
      ]
    );
    if (updatedRows !== 1) return;

    if (deal.client_user_id) {
      await tx.execute(
        'UPDATE users SET honest_deals_count = honest_deals_count + 1 WHERE id = $1',
        [deal.client_user_id]
      );
    } else {
      await tx.execute(
        'UPDATE users SET honest_deals_count = honest_deals_count + 1 WHERE lower(wallet_address) = $1',
        [deal.client_address.toLowerCase()]
      );
    }

    const sameAccount =
      (deal.worker_user_id && deal.worker_user_id === deal.client_user_id) ||
      (deal.worker_address &&
        deal.worker_address.toLowerCase() === deal.client_address.toLowerCase());

    if (!sameAccount) {
      if (deal.worker_user_id) {
        await tx.execute(
          'UPDATE users SET honest_deals_count = honest_deals_count + 1 WHERE id = $1',
          [deal.worker_user_id]
        );
      } else if (deal.worker_address) {
        await tx.execute(
          'UPDATE users SET honest_deals_count = honest_deals_count + 1 WHERE lower(wallet_address) = $1',
          [deal.worker_address.toLowerCase()]
        );
      }
    }

    await tx.execute(
      `INSERT INTO activity_logs (id, deal_id, actor_address, action, tx_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        generateId('log'),
        deal.id,
        verified.adminAddress,
        `Admin verified locked deal #${verified.verificationId} on Ethereum Sepolia (zero ETH locked)`,
        txHashVerify,
        now,
      ]
    );
  });

  const updated = await queryOne<DealRow>('SELECT * FROM deals WHERE id = $1', [deal.id]);
  res.json({ deal: await formatDeal(updated!, user) });
}

/**
 * GET /api/deals/:id/messages
 */
export async function getDealMessages(req: AuthedRequest, res: Response): Promise<void> {
  await ensureDbReady();
  const deal = await queryOne<DealRow>('SELECT * FROM deals WHERE id = $1', [req.params.id]);
  if (!deal) {
    res.status(404).json({ error: 'Deal not found.' });
    return;
  }
  if (!isParticipant(deal, req.user)) {
    res.status(403).json({
      error: 'Deal chat is private. Only the client and assigned worker can view messages.',
    });
    return;
  }

  const messages = await query(
    `SELECT id, deal_id AS "dealId", sender_address AS "senderAddress",
            sender_name AS "senderName", content, created_at AS "createdAt"
     FROM messages WHERE deal_id = $1 ORDER BY created_at ASC`,
    [deal.id]
  );
  res.json({ messages });
}

/**
 * POST /api/deals/:id/messages
 */
export async function postDealMessage(req: AuthedRequest, res: Response): Promise<void> {
  await ensureDbReady();
  const user = req.user!;
  const deal = await queryOne<DealRow>('SELECT * FROM deals WHERE id = $1', [req.params.id]);
  if (!deal) {
    res.status(404).json({ error: 'Deal not found.' });
    return;
  }
  if (!isParticipant(deal, user)) {
    res.status(403).json({
      error: 'Only the client and assigned worker can send messages in this deal room.',
    });
    return;
  }

  const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
  if (!content || content.length > 1000) {
    res.status(400).json({ error: 'Message must be between 1 and 1,000 characters.' });
    return;
  }

  const id = generateId('msg');
  const createdAt = new Date().toISOString();
  const senderHandle = getActorHandle(user);

  await execute(
    `INSERT INTO messages (id, deal_id, sender_address, sender_name, content, created_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, deal.id, senderHandle, user.displayName, content, createdAt]
  );

  res.status(201).json({
    message: {
      id,
      dealId: deal.id,
      senderAddress: senderHandle,
      senderName: user.displayName,
      content,
      createdAt,
    },
  });
}
