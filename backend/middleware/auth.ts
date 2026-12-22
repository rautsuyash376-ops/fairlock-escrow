import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { ensureDbReady, execute, queryOne } from '../db.ts';

export interface AuthUser {
  id: string;
  username: string | null;
  walletAddress: string | null;
  hasWallet: boolean;
  displayName: string;
  honestDealsCount: number;
  createdAt: string;
}

export interface AuthedRequest extends Request {
  user?: AuthUser;
}

interface UserRow {
  id: string;
  username: string | null;
  wallet_address: string | null;
  display_name: string;
  honest_deals_count: number;
  created_at: string;
}

const EPHEMERAL_DEV_SECRET = crypto.randomBytes(32).toString('hex');
const SESSION_SECRET_SETTING_KEY = 'session_secret';
let dbBackedSecret: string | null = null;
let secretLoadPromise: Promise<string> | null = null;

function readEnvSessionSecret(): string | null {
  const configured = process.env.SESSION_SECRET?.trim().replace(/^['"]|['"]$/g, '');
  if (
    !configured ||
    configured.length < 32 ||
    configured.toLowerCase().includes('replace-with')
  ) {
    return null;
  }
  return configured;
}

export async function ensureSessionSecret(): Promise<string> {
  const envSecret = readEnvSessionSecret();
  if (envSecret) return envSecret;
  if (dbBackedSecret) return dbBackedSecret;

  if (!secretLoadPromise) {
    secretLoadPromise = (async () => {
      await ensureDbReady();
      const existing = await queryOne<{ value: string }>(
        'SELECT value FROM app_settings WHERE key = $1',
        [SESSION_SECRET_SETTING_KEY]
      );
      if (existing?.value && existing.value.length >= 32) {
        dbBackedSecret = existing.value;
        return dbBackedSecret;
      }

      const candidate = crypto.randomBytes(32).toString('hex');
      const nowIso = new Date().toISOString();
      await execute(
        `INSERT INTO app_settings (key, value, updated_at)
         VALUES ($1, $2, $3)
         ON CONFLICT (key) DO NOTHING`,
        [SESSION_SECRET_SETTING_KEY, candidate, nowIso]
      );

      const stored = await queryOne<{ value: string }>(
        'SELECT value FROM app_settings WHERE key = $1',
        [SESSION_SECRET_SETTING_KEY]
      );
      dbBackedSecret = stored?.value && stored.value.length >= 32 ? stored.value : candidate;

      if (process.env.NODE_ENV === 'production' || process.env.VERCEL) {
        console.warn(
          '[FairLock Security] SESSION_SECRET env var is missing or under 32 characters; using persistent database-stored random secret. Set SESSION_SECRET in Vercel for best practice.'
        );
      }
      return dbBackedSecret;
    })().catch(() => {
      secretLoadPromise = null;
      return EPHEMERAL_DEV_SECRET;
    });
  }

  return secretLoadPromise;
}

function getSessionSecret(): string {
  return readEnvSessionSecret() || dbBackedSecret || EPHEMERAL_DEV_SECRET;
}

const TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

export function createSessionToken(userId: string, walletAddress?: string | null): string {
  const now = Date.now();
  const payload = Buffer.from(
    JSON.stringify({
      uid: userId,
      addr: walletAddress ? walletAddress.toLowerCase() : '',
      iat: now,
      exp: now + TOKEN_TTL_MS,
    })
  ).toString('base64url');

  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

export function verifySessionToken(
  token: string
): { uid: string; addr: string } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payload)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (
      typeof decoded.uid !== 'string' ||
      typeof decoded.addr !== 'string' ||
      typeof decoded.exp !== 'number'
    ) {
      return null;
    }
    if (Date.now() > decoded.exp) return null;
    return { uid: decoded.uid, addr: decoded.addr };
  } catch {
    return null;
  }
}

function mapUserRow(row: UserRow): AuthUser {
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

async function resolveUserFromRequest(req: Request): Promise<AuthUser | null> {
  await ensureDbReady();
  await ensureSessionSecret();
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  const claims = verifySessionToken(token);
  if (!claims) return null;

  const row = await queryOne<UserRow>(
    'SELECT id, username, wallet_address, display_name, honest_deals_count, created_at FROM users WHERE id = $1',
    [claims.uid]
  );
  if (!row) return null;
  if (claims.addr && row.wallet_address?.toLowerCase() !== claims.addr) return null;
  return mapUserRow(row);
}

/**
 * Wraps Express 4 async route handlers so rejected promises always route to
 * the centralized error middleware instead of hanging or crashing the process.
 */
export function asyncHandler(
  fn: (req: AuthedRequest, res: Response, next: NextFunction) => Promise<void>
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req as AuthedRequest, res, next)).catch(next);
  };
}

export const optionalAuth = asyncHandler(async (req, _res, next) => {
  const user = await resolveUserFromRequest(req);
  if (user) req.user = user;
  next();
});

export const requireAuth = asyncHandler(async (req, res, next) => {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    res.status(401).json({
      error: 'MetaMask sign-in required. Connect your wallet and sign the login message.',
      code: 'AUTH_REQUIRED',
    });
    return;
  }
  req.user = user;
  next();
});
