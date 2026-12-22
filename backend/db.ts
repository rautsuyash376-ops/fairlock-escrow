import type Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import pg, { type PoolClient } from 'pg';

const { Pool } = pg;

function normalizePgUrl(raw: string): string {
  const cleaned = raw.trim().replace(/^['"]|['"]$/g, '');
  if (!cleaned || cleaned.toUpperCase().includes('YOUR_POSTGRES_CONNECTION_STRING')) {
    return '';
  }
  return cleaned;
}

const DATABASE_URL =
  normalizePgUrl(process.env.DATABASE_URL || '') ||
  normalizePgUrl(process.env.POSTGRES_URL || '') ||
  normalizePgUrl(process.env.POSTGRES_PRISMA_URL || '') ||
  normalizePgUrl(process.env.NEON_DATABASE_URL || '') ||
  normalizePgUrl(process.env.DATABASE_URL_UNPOOLED || '');
export const isPostgres = Boolean(DATABASE_URL);

let pgPool: pg.Pool | null = null;
let sqliteDb: Database.Database | null = null;

// Serializes async SQLite transactions so concurrent requests never hit nested BEGIN errors
let sqliteTxQueue: Promise<void> = Promise.resolve();

function getConnectionStringForPg(rawUrl: string): { connectionString: string; ssl: false | { rejectUnauthorized: boolean } } {
  const isLocalPg = rawUrl.includes('localhost') || rawUrl.includes('127.0.0.1');
  if (process.env.DATABASE_SSL === 'false' || isLocalPg) {
    return { connectionString: rawUrl, ssl: false };
  }
  try {
    const parsed = new URL(rawUrl);
    // Avoid pg-connection-string overriding our ssl config on sslmode=require/prefer/verify-ca
    parsed.searchParams.delete('sslmode');
    parsed.searchParams.delete('channel_binding');
    return { connectionString: parsed.toString(), ssl: { rejectUnauthorized: false } };
  } catch {
    return { connectionString: rawUrl, ssl: { rejectUnauthorized: false } };
  }
}

let pgPoolInitError: Error | null = null;

if (isPostgres) {
  try {
    const { connectionString, ssl } = getConnectionStringForPg(DATABASE_URL);
    pgPool = new Pool({
      connectionString,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 20_000,
      ssl,
    });
    pgPool.on('error', (err) => {
      console.error('[FairLock DB Pool Error]', err.message);
    });
  } catch (err) {
    pgPoolInitError = err instanceof Error ? err : new Error(String(err));
  }
}

async function ensureSqliteDb(): Promise<Database.Database> {
  if (sqliteDb) return sqliteDb;
  const { default: DatabaseCtor } = await import('better-sqlite3');
  const isVercel = Boolean(process.env.VERCEL);
  const rawPath =
    process.env.DATABASE_PATH?.trim() ||
    (isVercel ? '/tmp/fairlock.db' : 'backend/fairlock.db');
  if (isVercel) {
    console.warn(
      '[FairLock DB] DATABASE_URL is not set on Vercel; using temporary /tmp/fairlock.db. Set DATABASE_URL to PostgreSQL for persistent data.'
    );
  }
  if (rawPath === ':memory:') {
    sqliteDb = new DatabaseCtor(':memory:');
  } else {
    const dbPath = path.resolve(process.cwd(), rawPath);
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    sqliteDb = new DatabaseCtor(dbPath);
    sqliteDb.pragma('journal_mode = WAL');
  }
  sqliteDb.pragma('foreign_keys = ON');
  sqliteDb.pragma('busy_timeout = 5000');
  return sqliteDb;
}

export interface DbExecutor {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  queryOne<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null>;
  execute(sql: string, params?: unknown[]): Promise<number>;
}

/**
 * Converts PostgreSQL positional placeholders ($1, $2) into SQLite (?)
 * while preserving exact parameter order even when placeholders repeat.
 */
function adaptForSqlite(sql: string, params: unknown[]): { sql: string; params: unknown[] } {
  const mappedParams: unknown[] = [];
  const adaptedSql = sql.replace(/\$(\d+)/g, (_, idxStr: string) => {
    const idx = Number(idxStr) - 1;
    mappedParams.push(params[idx]);
    return '?';
  });
  return { sql: adaptedSql, params: mappedParams };
}

function makePgExecutor(runner: pg.Pool | PoolClient): DbExecutor {
  return {
    async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
      const result = await runner.query(sql, params);
      return result.rows as T[];
    },
    async queryOne<T = Record<string, unknown>>(
      sql: string,
      params: unknown[] = []
    ): Promise<T | null> {
      const result = await runner.query(sql, params);
      return (result.rows[0] as T) ?? null;
    },
    async execute(sql: string, params: unknown[] = []): Promise<number> {
      const result = await runner.query(sql, params);
      return result.rowCount ?? 0;
    },
  };
}

const sqliteExecutor: DbExecutor = {
  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    const db = await ensureSqliteDb();
    const adapted = adaptForSqlite(sql, params);
    return db.prepare(adapted.sql).all(...adapted.params) as T[];
  },
  async queryOne<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T | null> {
    const db = await ensureSqliteDb();
    const adapted = adaptForSqlite(sql, params);
    return (db.prepare(adapted.sql).get(...adapted.params) as T) ?? null;
  },
  async execute(sql: string, params: unknown[] = []): Promise<number> {
    const db = await ensureSqliteDb();
    const adapted = adaptForSqlite(sql, params);
    const info = db.prepare(adapted.sql).run(...adapted.params);
    return info.changes;
  },
};

const rootExecutor: DbExecutor = pgPool ? makePgExecutor(pgPool) : sqliteExecutor;

export async function query<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = []
): Promise<T[]> {
  return rootExecutor.query<T>(sql, params);
}

export async function queryOne<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = []
): Promise<T | null> {
  return rootExecutor.queryOne<T>(sql, params);
}

export async function execute(sql: string, params: unknown[] = []): Promise<number> {
  return rootExecutor.execute(sql, params);
}

/**
 * Executes multiple database statements atomically inside a real ACID transaction.
 * Rolls back all changes if any step fails.
 */
export async function withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
  if (pgPool) {
    const client = await pgPool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(makePgExecutor(client));
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  let releaseMutex!: () => void;
  const previous = sqliteTxQueue;
  sqliteTxQueue = new Promise<void>((resolve) => {
    releaseMutex = resolve;
  });

  await previous;
  try {
    const db = await ensureSqliteDb();
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = await fn(sqliteExecutor);
      db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Ignore if already rolled back
      }
      throw err;
    }
  } finally {
    releaseMutex();
  }
}

export function generateId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

async function initDatabase(): Promise<void> {
  const statements = [
    `CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE,
      password_hash TEXT,
      wallet_address TEXT UNIQUE,
      display_name TEXT NOT NULL,
      honest_deals_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS auth_nonces (
      nonce TEXT PRIMARY KEY,
      wallet_address TEXT NOT NULL,
      message TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE TABLE IF NOT EXISTS deals (
      id TEXT PRIMARY KEY,
      on_chain_deal_id INTEGER UNIQUE,
      settlement_mode TEXT NOT NULL DEFAULT 'ON_CHAIN',
      client_user_id TEXT,
      worker_user_id TEXT,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      category TEXT NOT NULL,
      amount_wei TEXT NOT NULL,
      amount_eth TEXT NOT NULL,
      duration_seconds INTEGER NOT NULL,
      deadline_at TEXT,
      client_address TEXT NOT NULL,
      worker_address TEXT,
      metadata_hash TEXT NOT NULL,
      deliverable_url TEXT,
      deliverable_hash TEXT,
      deliverable_notes TEXT,
      status TEXT NOT NULL DEFAULT 'OPEN',
      tx_hash_create TEXT UNIQUE,
      tx_hash_join TEXT,
      tx_hash_submit TEXT,
      tx_hash_settle TEXT,
      tx_hash_verify TEXT,
      verified_at TEXT,
      verified_by_address TEXT,
      contract_address TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      deal_id TEXT NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
      sender_address TEXT NOT NULL,
      sender_name TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS activity_logs (
      id TEXT PRIMARY KEY,
      deal_id TEXT NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
      actor_address TEXT NOT NULL,
      action TEXT NOT NULL,
      tx_hash TEXT,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_deals_status ON deals(status)`,
    `CREATE INDEX IF NOT EXISTS idx_messages_deal ON messages(deal_id)`,
    `CREATE INDEX IF NOT EXISTS idx_logs_deal ON activity_logs(deal_id)`,
    `CREATE INDEX IF NOT EXISTS idx_nonces_wallet ON auth_nonces(wallet_address)`,
    `CREATE INDEX IF NOT EXISTS idx_nonces_expires ON auth_nonces(expires_at)`,
  ];

  for (const stmt of statements) {
    await execute(stmt);
  }

  // Safe idempotent schema upgrades for existing databases
  if (isPostgres) {
    const pgMigrations = [
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS username TEXT UNIQUE`,
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT`,
      `ALTER TABLE users ALTER COLUMN wallet_address DROP NOT NULL`,
      `ALTER TABLE deals ADD COLUMN IF NOT EXISTS settlement_mode TEXT NOT NULL DEFAULT 'ON_CHAIN'`,
      `ALTER TABLE deals ADD COLUMN IF NOT EXISTS client_user_id TEXT`,
      `ALTER TABLE deals ADD COLUMN IF NOT EXISTS worker_user_id TEXT`,
      `ALTER TABLE deals ALTER COLUMN on_chain_deal_id DROP NOT NULL`,
      `ALTER TABLE deals ALTER COLUMN tx_hash_create DROP NOT NULL`,
      `ALTER TABLE deals ADD COLUMN IF NOT EXISTS tx_hash_verify TEXT`,
      `ALTER TABLE deals ADD COLUMN IF NOT EXISTS verified_at TEXT`,
      `ALTER TABLE deals ADD COLUMN IF NOT EXISTS verified_by_address TEXT`,
      `ALTER TABLE deals ADD COLUMN IF NOT EXISTS contract_address TEXT`,
    ];
    for (const stmt of pgMigrations) {
      await execute(stmt);
    }
  } else {
    const db = await ensureSqliteDb();
    const userCols = db.prepare('PRAGMA table_info(users)').all() as Array<{
      name: string;
      notnull: number;
    }>;
    const walletCol = userCols.find((c) => c.name === 'wallet_address');
    const hasUsername = userCols.some((c) => c.name === 'username');
    if ((walletCol && walletCol.notnull === 1) || !hasUsername) {
      db.exec(`
        PRAGMA foreign_keys = OFF;
        BEGIN TRANSACTION;
        CREATE TABLE users_v2 (
          id TEXT PRIMARY KEY,
          username TEXT UNIQUE,
          password_hash TEXT,
          wallet_address TEXT UNIQUE,
          display_name TEXT NOT NULL,
          honest_deals_count INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        INSERT INTO users_v2 (id, wallet_address, display_name, honest_deals_count, created_at)
        SELECT id, wallet_address, display_name, honest_deals_count, created_at FROM users;
        DROP TABLE users;
        ALTER TABLE users_v2 RENAME TO users;
        COMMIT;
        PRAGMA foreign_keys = ON;
      `);
    }

    const dealCols = db.prepare('PRAGMA table_info(deals)').all() as Array<{
      name: string;
      notnull: number;
    }>;
    const txCreateCol = dealCols.find((c) => c.name === 'tx_hash_create');
    const hasSettlement = dealCols.some((c) => c.name === 'settlement_mode');
    if ((txCreateCol && txCreateCol.notnull === 1) || !hasSettlement) {
      db.exec(`
        PRAGMA foreign_keys = OFF;
        BEGIN TRANSACTION;
        CREATE TABLE deals_v2 (
          id TEXT PRIMARY KEY,
          on_chain_deal_id INTEGER UNIQUE,
          settlement_mode TEXT NOT NULL DEFAULT 'ON_CHAIN',
          client_user_id TEXT,
          worker_user_id TEXT,
          title TEXT NOT NULL,
          description TEXT NOT NULL,
          category TEXT NOT NULL,
          amount_wei TEXT NOT NULL,
          amount_eth TEXT NOT NULL,
          duration_seconds INTEGER NOT NULL,
          deadline_at TEXT,
          client_address TEXT NOT NULL,
          worker_address TEXT,
          metadata_hash TEXT NOT NULL,
          deliverable_url TEXT,
          deliverable_hash TEXT,
          deliverable_notes TEXT,
          status TEXT NOT NULL DEFAULT 'OPEN',
          tx_hash_create TEXT UNIQUE,
          tx_hash_join TEXT,
          tx_hash_submit TEXT,
          tx_hash_settle TEXT,
          tx_hash_verify TEXT,
          verified_at TEXT,
          verified_by_address TEXT,
          contract_address TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO deals_v2 (
          id, on_chain_deal_id, title, description, category, amount_wei, amount_eth,
          duration_seconds, deadline_at, client_address, worker_address, metadata_hash,
          deliverable_url, deliverable_hash, deliverable_notes, status,
          tx_hash_create, tx_hash_join, tx_hash_submit, tx_hash_settle, created_at, updated_at
        )
        SELECT
          id, on_chain_deal_id, title, description, category, amount_wei, amount_eth,
          duration_seconds, deadline_at, client_address, worker_address, metadata_hash,
          deliverable_url, deliverable_hash, deliverable_notes, status,
          tx_hash_create, tx_hash_join, tx_hash_submit, tx_hash_settle, created_at, updated_at
        FROM deals;
        DROP TABLE deals;
        ALTER TABLE deals_v2 RENAME TO deals;
        CREATE INDEX IF NOT EXISTS idx_deals_status ON deals(status);
        COMMIT;
        PRAGMA foreign_keys = ON;
      `);
    } else {
      const existingNames = new Set(dealCols.map((c) => c.name));
      const newCols = [
        ['tx_hash_verify', 'TEXT'],
        ['verified_at', 'TEXT'],
        ['verified_by_address', 'TEXT'],
        ['contract_address', 'TEXT'],
      ];
      for (const [colName, colType] of newCols) {
        if (!existingNames.has(colName)) {
          db.exec(`ALTER TABLE deals ADD COLUMN ${colName} ${colType}`);
        }
      }
    }
  }
}

let initPromise: Promise<void> | null = null;

export function ensureDbReady(): Promise<void> {
  if (pgPoolInitError) {
    return Promise.reject(
      new Error(`Invalid PostgreSQL connection string: ${pgPoolInitError.message}`)
    );
  }
  if (!initPromise) {
    initPromise = initDatabase().catch((err) => {
      initPromise = null;
      console.error('[FairLock DB] Initialization failed:', err);
      throw err;
    });
  }
  return initPromise;
}

// Keep export for compatibility without firing a DB connection at serverless module load time.
export const dbReady: Promise<void> = Promise.resolve().then(() => ensureDbReady());
dbReady.catch(() => {});
