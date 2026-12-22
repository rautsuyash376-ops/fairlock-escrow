import crypto from 'crypto';
import { ethers } from 'ethers';
import type { Request, Response } from 'express';
import { ensureDbReady, execute, generateId, queryOne, withTransaction } from '../db.ts';
import { createSessionToken, ensureSessionSecret, type AuthedRequest } from '../middleware/auth.ts';
import { getBlockchainConfig } from '../services/blockchain.ts';

interface NonceRow {
  nonce: string;
  wallet_address: string;
  message: string;
  expires_at: string;
  used: number;
}

interface UserRow {
  id: string;
  username: string | null;
  password_hash?: string | null;
  wallet_address: string | null;
  display_name: string;
  honest_deals_count: number;
  created_at: string;
}

const NONCE_TTL_MS = 1000 * 60 * 5; // 5 minutes
const USERNAME_REGEX = /^[a-zA-Z0-9._-]{3,24}$/;

function formatUser(row: UserRow) {
  return {
    id: row.id,
    username: row.username ?? null,
    walletAddress: row.wallet_address ?? null,
    hasWallet: Boolean(row.wallet_address),
    displayName: row.display_name,
    honestDealsCount: Number(row.honest_deals_count) || 0,
    createdAt: row.created_at,
  };
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, storedHash?: string | null): boolean {
  if (!storedHash) return false;
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

/**
 * POST /api/auth/register
 * Creates a real FairLock user account using username + password (no wallet required).
 */
export async function registerAccount(req: Request, res: Response): Promise<void> {
  await ensureDbReady();
  const rawUsername = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const rawName = typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (!USERNAME_REGEX.test(rawUsername)) {
    res.status(400).json({
      error: 'Username must be 3–24 characters using only letters, numbers, dots, underscores, or hyphens.',
    });
    return;
  }
  if (password.length < 8 || password.length > 128) {
    res.status(400).json({ error: 'Password must be between 8 and 128 characters.' });
    return;
  }

  const normalizedUsername = rawUsername.toLowerCase();
  const displayName = (rawName || rawUsername).replace(/[<>]/g, '').trim().slice(0, 40);
  if (displayName.length < 2) {
    res.status(400).json({ error: 'Display name must be at least 2 characters.' });
    return;
  }

  const existing = await queryOne<{ id: string }>(
    'SELECT id FROM users WHERE lower(username) = $1',
    [normalizedUsername]
  );
  if (existing) {
    res.status(409).json({ error: 'That username is already taken. Choose another username or sign in.' });
    return;
  }

  const id = generateId('usr');
  const createdAt = new Date().toISOString();
  const passwordHash = hashPassword(password);

  await execute(
    `INSERT INTO users (id, username, password_hash, wallet_address, display_name, honest_deals_count, created_at)
     VALUES ($1, $2, $3, NULL, $4, 0, $5)`,
    [id, normalizedUsername, passwordHash, displayName, createdAt]
  );

  const created = await queryOne<UserRow>(
    'SELECT id, username, wallet_address, display_name, honest_deals_count, created_at FROM users WHERE id = $1',
    [id]
  );

  await ensureSessionSecret();
  const token = createSessionToken(created!.id, null);
  res.status(201).json({ token, user: formatUser(created!) });
}

/**
 * POST /api/auth/login
 * Authenticates an existing FairLock username + password account.
 */
export async function loginAccount(req: Request, res: Response): Promise<void> {
  await ensureDbReady();
  const rawUsername = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (!rawUsername || !password) {
    res.status(400).json({ error: 'Username and password are required.' });
    return;
  }

  const row = await queryOne<UserRow>(
    'SELECT id, username, password_hash, wallet_address, display_name, honest_deals_count, created_at FROM users WHERE lower(username) = $1',
    [rawUsername.toLowerCase()]
  );

  if (!row || !verifyPassword(password, row.password_hash)) {
    res.status(401).json({ error: 'Invalid username or password.' });
    return;
  }

  await ensureSessionSecret();
  const token = createSessionToken(row.id, row.wallet_address);
  res.json({ token, user: formatUser(row) });
}

/**
 * GET /api/auth/nonce?address=0x...
 * Issues a domain-bound, chain-bound, single-use EIP-191 sign-in challenge (gas-free).
 */
export async function requestAuthNonce(req: Request, res: Response): Promise<void> {
  await ensureDbReady();
  const rawAddress = typeof req.query.address === 'string' ? req.query.address.trim() : '';

  if (!ethers.isAddress(rawAddress)) {
    res.status(400).json({ error: 'Please provide a valid Ethereum wallet address.' });
    return;
  }

  const checksumAddress = ethers.getAddress(rawAddress);
  const nonce = crypto.randomBytes(16).toString('hex');
  const nowIso = new Date().toISOString();
  const expiresAt = new Date(Date.now() + NONCE_TTL_MS).toISOString();
  const domain = (req.get('host') || 'fairlock').replace(/[\r\n]/g, '');
  const { networkName, chainId } = getBlockchainConfig();

  const message = [
    `${domain} wants you to sign in with your Ethereum account:`,
    checksumAddress,
    '',
    'Sign in to FairLock — this signature only proves wallet ownership.',
    'It does NOT spend gas or move any ETH.',
    '',
    `Network: ${networkName}`,
    `Chain ID: ${chainId}`,
    `Nonce: ${nonce}`,
    `Issued At: ${nowIso}`,
    `Expiration Time: ${expiresAt}`,
  ].join('\n');

  await execute('DELETE FROM auth_nonces WHERE expires_at < $1 OR used = 1', [nowIso]);

  await execute(
    `INSERT INTO auth_nonces (nonce, wallet_address, message, expires_at, used)
     VALUES ($1, $2, $3, $4, 0)`,
    [nonce, checksumAddress.toLowerCase(), message, expiresAt]
  );

  res.json({ nonce, message, expiresAt });
}

async function verifySignedNonce(
  rawAddress: string,
  nonce: string,
  signature: string
): Promise<
  | { error: string; status: 400 | 401 }
  | { checksumAddress: string; normalizedAddr: string }
> {
  if (!ethers.isAddress(rawAddress) || !nonce || !signature) {
    return { error: 'Wallet address, nonce, and MetaMask signature are required.', status: 400 };
  }

  const checksumAddress = ethers.getAddress(rawAddress);
  const normalizedAddr = checksumAddress.toLowerCase();

  const nonceRow = await queryOne<NonceRow>(
    'SELECT nonce, wallet_address, message, expires_at, used FROM auth_nonces WHERE nonce = $1',
    [nonce]
  );

  if (!nonceRow || Number(nonceRow.used) !== 0) {
    return { error: 'Sign-in challenge is invalid or already used. Please try again.', status: 401 };
  }
  if (nonceRow.wallet_address.toLowerCase() !== normalizedAddr) {
    return { error: 'Sign-in challenge does not match this wallet address.', status: 401 };
  }
  if (Date.now() > new Date(nonceRow.expires_at).getTime()) {
    await execute('UPDATE auth_nonces SET used = 1 WHERE nonce = $1', [nonce]);
    return { error: 'Sign-in challenge expired. Please reconnect MetaMask.', status: 401 };
  }

  let recoveredAddress: string;
  try {
    recoveredAddress = ethers.verifyMessage(nonceRow.message, signature);
  } catch {
    return { error: 'Invalid MetaMask signature.', status: 401 };
  }

  if (recoveredAddress.toLowerCase() !== normalizedAddr) {
    return {
      error: 'Signature verification failed: signer address does not match wallet address.',
      status: 401,
    };
  }

  return { checksumAddress, normalizedAddr };
}

/**
 * POST /api/auth/verify
 * Verifies the MetaMask EIP-191 signature and atomically consumes the single-use nonce.
 */
export async function verifyWalletSignature(req: Request, res: Response): Promise<void> {
  await ensureDbReady();
  const rawAddress =
    typeof req.body?.walletAddress === 'string' ? req.body.walletAddress.trim() : '';
  const nonce = typeof req.body?.nonce === 'string' ? req.body.nonce.trim() : '';
  const signature = typeof req.body?.signature === 'string' ? req.body.signature.trim() : '';

  const check = await verifySignedNonce(rawAddress, nonce, signature);
  if ('error' in check) {
    res.status(check.status).json({ error: check.error });
    return;
  }

  const nowIso = new Date().toISOString();
  const userRow = await withTransaction(async (tx) => {
    const consumed = await tx.execute(
      `UPDATE auth_nonces
       SET used = 1
       WHERE nonce = $1 AND wallet_address = $2 AND used = 0 AND expires_at > $3`,
      [nonce, check.normalizedAddr, nowIso]
    );
    if (consumed !== 1) return null;

    let user = await tx.queryOne<UserRow>(
      'SELECT id, username, wallet_address, display_name, honest_deals_count, created_at FROM users WHERE lower(wallet_address) = $1',
      [check.normalizedAddr]
    );

    if (!user) {
      const id = generateId('usr');
      const createdAt = new Date().toISOString();
      const defaultName = `${check.checksumAddress.slice(0, 6)}...${check.checksumAddress.slice(-4)}`;

      await tx.execute(
        `INSERT INTO users (id, username, password_hash, wallet_address, display_name, honest_deals_count, created_at)
         VALUES ($1, NULL, NULL, $2, $3, 0, $4)`,
        [id, check.checksumAddress, defaultName, createdAt]
      );

      user = await tx.queryOne<UserRow>(
        'SELECT id, username, wallet_address, display_name, honest_deals_count, created_at FROM users WHERE id = $1',
        [id]
      );
    }

    return user;
  });

  if (!userRow) {
    res.status(401).json({ error: 'Sign-in challenge was already consumed. Please sign in again.' });
    return;
  }

  await ensureSessionSecret();
  const token = createSessionToken(userRow.id, userRow.wallet_address);
  res.json({ token, user: formatUser(userRow) });
}

/**
 * POST /api/auth/link-wallet
 * Lets an existing signed-in user without a wallet cryptographically link their MetaMask wallet.
 */
export async function linkWalletToAccount(req: AuthedRequest, res: Response): Promise<void> {
  await ensureDbReady();
  const currentUser = req.user!;
  const rawAddress =
    typeof req.body?.walletAddress === 'string' ? req.body.walletAddress.trim() : '';
  const nonce = typeof req.body?.nonce === 'string' ? req.body.nonce.trim() : '';
  const signature = typeof req.body?.signature === 'string' ? req.body.signature.trim() : '';

  const check = await verifySignedNonce(rawAddress, nonce, signature);
  if ('error' in check) {
    res.status(check.status).json({ error: check.error });
    return;
  }

  const nowIso = new Date().toISOString();
  const result = await withTransaction(async (tx) => {
    const consumed = await tx.execute(
      `UPDATE auth_nonces
       SET used = 1
       WHERE nonce = $1 AND wallet_address = $2 AND used = 0 AND expires_at > $3`,
      [nonce, check.normalizedAddr, nowIso]
    );
    if (consumed !== 1) {
      return { status: 401 as const, error: 'Sign-in challenge was already consumed. Please try again.' };
    }

    const walletOwner = await tx.queryOne<{ id: string }>(
      'SELECT id FROM users WHERE lower(wallet_address) = $1',
      [check.normalizedAddr]
    );
    if (walletOwner && walletOwner.id !== currentUser.id) {
      return {
        status: 409 as const,
        error: 'This MetaMask wallet is already linked to another FairLock account.',
      };
    }

    await tx.execute('UPDATE users SET wallet_address = $1 WHERE id = $2', [
      check.checksumAddress,
      currentUser.id,
    ]);

    const updated = await tx.queryOne<UserRow>(
      'SELECT id, username, wallet_address, display_name, honest_deals_count, created_at FROM users WHERE id = $1',
      [currentUser.id]
    );
    return { status: 200 as const, user: updated! };
  });

  if ('error' in result) {
    res.status(result.status).json({ error: result.error });
    return;
  }

  await ensureSessionSecret();
  const token = createSessionToken(result.user.id, result.user.wallet_address);
  res.json({ token, user: formatUser(result.user) });
}

/**
 * GET /api/auth/me
 */
export async function getCurrentUser(req: AuthedRequest, res: Response): Promise<void> {
  res.json({ user: req.user });
}

/**
 * PATCH /api/auth/profile
 */
export async function updateProfile(req: AuthedRequest, res: Response): Promise<void> {
  await ensureDbReady();
  const user = req.user!;
  const rawName = typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : '';
  const sanitized = rawName.replace(/[<>]/g, '').slice(0, 40);

  if (sanitized.length < 2) {
    res.status(400).json({ error: 'Display name must be between 2 and 40 characters.' });
    return;
  }

  await execute('UPDATE users SET display_name = $1 WHERE id = $2', [sanitized, user.id]);
  const updated = await queryOne<UserRow>(
    'SELECT id, username, wallet_address, display_name, honest_deals_count, created_at FROM users WHERE id = $1',
    [user.id]
  );

  res.json({ user: formatUser(updated!) });
}
