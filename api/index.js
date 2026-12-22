// backend/app.ts
import express from "express";

// backend/db.ts
import crypto from "crypto";
import fs from "fs";
import path from "path";
import pg from "pg";
var { Pool } = pg;
function normalizePgUrl(raw) {
  const cleaned = raw.trim().replace(/^['"]|['"]$/g, "");
  if (!cleaned || cleaned.toUpperCase().includes("YOUR_POSTGRES_CONNECTION_STRING")) {
    return "";
  }
  return cleaned;
}
var DATABASE_URL = normalizePgUrl(process.env.DATABASE_URL || "") || normalizePgUrl(process.env.POSTGRES_URL || "") || normalizePgUrl(process.env.POSTGRES_PRISMA_URL || "") || normalizePgUrl(process.env.NEON_DATABASE_URL || "") || normalizePgUrl(process.env.DATABASE_URL_UNPOOLED || "");
var isPostgres = Boolean(DATABASE_URL);
var pgPool = null;
var sqliteDb = null;
var sqliteTxQueue = Promise.resolve();
function getConnectionStringForPg(rawUrl) {
  const isLocalPg = rawUrl.includes("localhost") || rawUrl.includes("127.0.0.1");
  if (process.env.DATABASE_SSL === "false" || isLocalPg) {
    return { connectionString: rawUrl, ssl: false };
  }
  try {
    const parsed = new URL(rawUrl);
    parsed.searchParams.delete("sslmode");
    parsed.searchParams.delete("channel_binding");
    return { connectionString: parsed.toString(), ssl: { rejectUnauthorized: false } };
  } catch {
    return { connectionString: rawUrl, ssl: { rejectUnauthorized: false } };
  }
}
var pgPoolInitError = null;
if (isPostgres) {
  try {
    const { connectionString, ssl } = getConnectionStringForPg(DATABASE_URL);
    pgPool = new Pool({
      connectionString,
      max: 10,
      idleTimeoutMillis: 3e4,
      connectionTimeoutMillis: 2e4,
      ssl
    });
    pgPool.on("error", (err) => {
      console.error("[FairLock DB Pool Error]", err.message);
    });
  } catch (err) {
    pgPoolInitError = err instanceof Error ? err : new Error(String(err));
  }
}
async function ensureSqliteDb() {
  if (sqliteDb) return sqliteDb;
  const { default: DatabaseCtor } = await import("better-sqlite3");
  const isVercel = Boolean(process.env.VERCEL);
  const rawPath = process.env.DATABASE_PATH?.trim() || (isVercel ? "/tmp/fairlock.db" : "backend/fairlock.db");
  if (isVercel) {
    console.warn(
      "[FairLock DB] DATABASE_URL is not set on Vercel; using temporary /tmp/fairlock.db. Set DATABASE_URL to PostgreSQL for persistent data."
    );
  }
  if (rawPath === ":memory:") {
    sqliteDb = new DatabaseCtor(":memory:");
  } else {
    const dbPath = path.resolve(process.cwd(), rawPath);
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    sqliteDb = new DatabaseCtor(dbPath);
    sqliteDb.pragma("journal_mode = WAL");
  }
  sqliteDb.pragma("foreign_keys = ON");
  sqliteDb.pragma("busy_timeout = 5000");
  return sqliteDb;
}
function adaptForSqlite(sql, params) {
  const mappedParams = [];
  const adaptedSql = sql.replace(/\$(\d+)/g, (_, idxStr) => {
    const idx = Number(idxStr) - 1;
    mappedParams.push(params[idx]);
    return "?";
  });
  return { sql: adaptedSql, params: mappedParams };
}
function makePgExecutor(runner) {
  return {
    async query(sql, params = []) {
      const result = await runner.query(sql, params);
      return result.rows;
    },
    async queryOne(sql, params = []) {
      const result = await runner.query(sql, params);
      return result.rows[0] ?? null;
    },
    async execute(sql, params = []) {
      const result = await runner.query(sql, params);
      return result.rowCount ?? 0;
    }
  };
}
var sqliteExecutor = {
  async query(sql, params = []) {
    const db = await ensureSqliteDb();
    const adapted = adaptForSqlite(sql, params);
    return db.prepare(adapted.sql).all(...adapted.params);
  },
  async queryOne(sql, params = []) {
    const db = await ensureSqliteDb();
    const adapted = adaptForSqlite(sql, params);
    return db.prepare(adapted.sql).get(...adapted.params) ?? null;
  },
  async execute(sql, params = []) {
    const db = await ensureSqliteDb();
    const adapted = adaptForSqlite(sql, params);
    const info = db.prepare(adapted.sql).run(...adapted.params);
    return info.changes;
  }
};
var rootExecutor = pgPool ? makePgExecutor(pgPool) : sqliteExecutor;
async function query(sql, params = []) {
  return rootExecutor.query(sql, params);
}
async function queryOne(sql, params = []) {
  return rootExecutor.queryOne(sql, params);
}
async function execute(sql, params = []) {
  return rootExecutor.execute(sql, params);
}
async function withTransaction(fn) {
  if (pgPool) {
    const client = await pgPool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(makePgExecutor(client));
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {
      });
      throw err;
    } finally {
      client.release();
    }
  }
  let releaseMutex;
  const previous = sqliteTxQueue;
  sqliteTxQueue = new Promise((resolve) => {
    releaseMutex = resolve;
  });
  await previous;
  try {
    const db = await ensureSqliteDb();
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = await fn(sqliteExecutor);
      db.exec("COMMIT");
      return result;
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
      }
      throw err;
    }
  } finally {
    releaseMutex();
  }
}
function generateId(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}
async function initDatabase() {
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
    `CREATE INDEX IF NOT EXISTS idx_nonces_expires ON auth_nonces(expires_at)`
  ];
  for (const stmt of statements) {
    await execute(stmt);
  }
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
      `ALTER TABLE deals ADD COLUMN IF NOT EXISTS contract_address TEXT`
    ];
    for (const stmt of pgMigrations) {
      await execute(stmt);
    }
  } else {
    const db = await ensureSqliteDb();
    const userCols = db.prepare("PRAGMA table_info(users)").all();
    const walletCol = userCols.find((c) => c.name === "wallet_address");
    const hasUsername = userCols.some((c) => c.name === "username");
    if (walletCol && walletCol.notnull === 1 || !hasUsername) {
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
    const dealCols = db.prepare("PRAGMA table_info(deals)").all();
    const txCreateCol = dealCols.find((c) => c.name === "tx_hash_create");
    const hasSettlement = dealCols.some((c) => c.name === "settlement_mode");
    if (txCreateCol && txCreateCol.notnull === 1 || !hasSettlement) {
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
        ["tx_hash_verify", "TEXT"],
        ["verified_at", "TEXT"],
        ["verified_by_address", "TEXT"],
        ["contract_address", "TEXT"]
      ];
      for (const [colName, colType] of newCols) {
        if (!existingNames.has(colName)) {
          db.exec(`ALTER TABLE deals ADD COLUMN ${colName} ${colType}`);
        }
      }
    }
  }
}
var initPromise = null;
function ensureDbReady() {
  if (pgPoolInitError) {
    return Promise.reject(
      new Error(`Invalid PostgreSQL connection string: ${pgPoolInitError.message}`)
    );
  }
  if (!initPromise) {
    initPromise = initDatabase().catch((err) => {
      initPromise = null;
      console.error("[FairLock DB] Initialization failed:", err);
      throw err;
    });
  }
  return initPromise;
}
var dbReady = Promise.resolve().then(() => ensureDbReady());
dbReady.catch(() => {
});

// backend/middleware/auth.ts
import crypto2 from "crypto";
var EPHEMERAL_DEV_SECRET = crypto2.randomBytes(32).toString("hex");
var SESSION_SECRET_SETTING_KEY = "session_secret";
var dbBackedSecret = null;
var secretLoadPromise = null;
function readEnvSessionSecret() {
  const configured = process.env.SESSION_SECRET?.trim().replace(/^['"]|['"]$/g, "");
  if (!configured || configured.length < 32 || configured.toLowerCase().includes("replace-with")) {
    return null;
  }
  return configured;
}
async function ensureSessionSecret() {
  const envSecret = readEnvSessionSecret();
  if (envSecret) return envSecret;
  if (dbBackedSecret) return dbBackedSecret;
  if (!secretLoadPromise) {
    secretLoadPromise = (async () => {
      await ensureDbReady();
      const existing = await queryOne(
        "SELECT value FROM app_settings WHERE key = $1",
        [SESSION_SECRET_SETTING_KEY]
      );
      if (existing?.value && existing.value.length >= 32) {
        dbBackedSecret = existing.value;
        return dbBackedSecret;
      }
      const candidate = crypto2.randomBytes(32).toString("hex");
      const nowIso = (/* @__PURE__ */ new Date()).toISOString();
      await execute(
        `INSERT INTO app_settings (key, value, updated_at)
         VALUES ($1, $2, $3)
         ON CONFLICT (key) DO NOTHING`,
        [SESSION_SECRET_SETTING_KEY, candidate, nowIso]
      );
      const stored = await queryOne(
        "SELECT value FROM app_settings WHERE key = $1",
        [SESSION_SECRET_SETTING_KEY]
      );
      dbBackedSecret = stored?.value && stored.value.length >= 32 ? stored.value : candidate;
      if (process.env.NODE_ENV === "production" || process.env.VERCEL) {
        console.warn(
          "[FairLock Security] SESSION_SECRET env var is missing or under 32 characters; using persistent database-stored random secret. Set SESSION_SECRET in Vercel for best practice."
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
function getSessionSecret() {
  return readEnvSessionSecret() || dbBackedSecret || EPHEMERAL_DEV_SECRET;
}
var TOKEN_TTL_MS = 1e3 * 60 * 60 * 24 * 7;
function createSessionToken(userId, walletAddress) {
  const now = Date.now();
  const payload = Buffer.from(
    JSON.stringify({
      uid: userId,
      addr: walletAddress ? walletAddress.toLowerCase() : "",
      iat: now,
      exp: now + TOKEN_TTL_MS
    })
  ).toString("base64url");
  const sig = crypto2.createHmac("sha256", getSessionSecret()).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}
function verifySessionToken(token) {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = crypto2.createHmac("sha256", getSessionSecret()).update(payload).digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto2.timingSafeEqual(sigBuf, expectedBuf)) return null;
  try {
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (typeof decoded.uid !== "string" || typeof decoded.addr !== "string" || typeof decoded.exp !== "number") {
      return null;
    }
    if (Date.now() > decoded.exp) return null;
    return { uid: decoded.uid, addr: decoded.addr };
  } catch {
    return null;
  }
}
function mapUserRow(row) {
  return {
    id: row.id,
    username: row.username ?? null,
    walletAddress: row.wallet_address ?? null,
    hasWallet: Boolean(row.wallet_address),
    displayName: row.display_name,
    honestDealsCount: Number(row.honest_deals_count) || 0,
    createdAt: row.created_at
  };
}
async function resolveUserFromRequest(req) {
  await ensureDbReady();
  await ensureSessionSecret();
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  const claims = verifySessionToken(token);
  if (!claims) return null;
  const row = await queryOne(
    "SELECT id, username, wallet_address, display_name, honest_deals_count, created_at FROM users WHERE id = $1",
    [claims.uid]
  );
  if (!row) return null;
  if (claims.addr && row.wallet_address?.toLowerCase() !== claims.addr) return null;
  return mapUserRow(row);
}
function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}
var optionalAuth = asyncHandler(async (req, _res, next) => {
  const user = await resolveUserFromRequest(req);
  if (user) req.user = user;
  next();
});
var requireAuth = asyncHandler(async (req, res, next) => {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    res.status(401).json({
      error: "MetaMask sign-in required. Connect your wallet and sign the login message.",
      code: "AUTH_REQUIRED"
    });
    return;
  }
  req.user = user;
  next();
});

// backend/middleware/rateLimit.ts
var buckets = /* @__PURE__ */ new Map();
setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of buckets.entries()) {
    if (now > bucket.resetAt) buckets.delete(key);
  }
}, 6e4).unref();
function createRateLimiter(options) {
  return (req, res, next) => {
    if (process.env.DISABLE_RATE_LIMIT === "true" && process.env.NODE_ENV !== "production") {
      next();
      return;
    }
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const key = `${options.prefix}:${ip}`;
    const now = Date.now();
    const existing = buckets.get(key);
    if (!existing || now > existing.resetAt) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }
    if (existing.count >= options.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1e3));
      res.setHeader("Retry-After", String(retryAfterSec));
      res.status(429).json({
        error: `Too many requests. Please wait ${retryAfterSec}s before trying again.`
      });
      return;
    }
    existing.count += 1;
    next();
  };
}

// backend/routes/authRoutes.ts
import { Router } from "express";

// backend/controllers/authController.ts
import crypto3 from "crypto";
import { ethers as ethers2 } from "ethers";

// backend/services/blockchain.ts
import { ethers } from "ethers";
import fs2 from "fs";
import path2 from "path";
var deploymentPath = path2.resolve(process.cwd(), "frontend/src/contracts/deployment.json");
var abiPath = path2.resolve(process.cwd(), "frontend/src/contracts/FairLock.json");
function readJsonSafe(filePath, fallback) {
  try {
    return JSON.parse(fs2.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}
var deploymentFile = readJsonSafe(deploymentPath, {
  networkName: "Ethereum Sepolia Testnet",
  chainId: 11155111,
  contractAddress: "",
  deploymentTxHash: "",
  deployedAtBlock: 0,
  adminAddress: "",
  allowSelfLock: true,
  charityAddress: "0x71C7656EC7ab88b098defB751B7401B5f6d8976F",
  explorerUrl: "https://sepolia.etherscan.io",
  deployedAt: ""
});
var abiArtifact = readJsonSafe(abiPath, {
  contractName: "FairLock",
  abi: []
});
var persistedOverride = null;
var overrideLoaded = false;
async function hydrateContractConfigFromDb() {
  if (overrideLoaded) return;
  await ensureDbReady();
  const row = await queryOne(
    "SELECT value FROM app_settings WHERE key = $1",
    ["active_contract"]
  );
  if (row?.value) {
    try {
      const parsed = JSON.parse(row.value);
      if (ethers.isAddress(parsed.contractAddress)) {
        persistedOverride = parsed;
      }
    } catch {
    }
  }
  overrideLoaded = true;
}
function getBlockchainConfig() {
  const envAddress = (process.env.FAIRLOCK_CONTRACT_ADDRESS || process.env.VITE_FAIRLOCK_CONTRACT_ADDRESS || "").trim();
  const contractAddress = (persistedOverride?.contractAddress || envAddress || deploymentFile.contractAddress || "").trim();
  const deploymentTxHash = (persistedOverride?.deploymentTxHash || process.env.FAIRLOCK_DEPLOY_TX_HASH || deploymentFile.deploymentTxHash || "").trim();
  const deployedAtBlock = Number(
    persistedOverride?.deployedAtBlock || process.env.FAIRLOCK_DEPLOY_BLOCK || deploymentFile.deployedAtBlock || 0
  );
  const charityAddress = (persistedOverride?.charityAddress || process.env.CHARITY_ADDRESS || deploymentFile.charityAddress || "0x71C7656EC7ab88b098defB751B7401B5f6d8976F").trim();
  return {
    networkName: process.env.NETWORK_NAME || deploymentFile.networkName || "Ethereum Sepolia Testnet",
    chainId: Number(process.env.SEPOLIA_CHAIN_ID || deploymentFile.chainId || 11155111),
    rpcUrl: process.env.SEPOLIA_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com",
    contractAddress,
    deploymentTxHash,
    deployedAtBlock,
    adminAddress: (persistedOverride?.adminAddress || deploymentFile.adminAddress || "").trim(),
    allowSelfLock: persistedOverride?.allowSelfLock !== void 0 ? persistedOverride.allowSelfLock : Boolean(deploymentFile.allowSelfLock ?? false),
    charityAddress,
    explorerUrl: (process.env.ETHERSCAN_URL || deploymentFile.explorerUrl || "https://sepolia.etherscan.io").replace(/\/$/, ""),
    abi: abiArtifact.abi
  };
}
var BLOCKCHAIN_CONFIG = getBlockchainConfig();
var cachedProvider = null;
var contractInterface = new ethers.Interface(abiArtifact.abi);
function getProvider() {
  const cfg = getBlockchainConfig();
  if (!cachedProvider || cachedProvider.rpcUrl !== cfg.rpcUrl || cachedProvider.chainId !== cfg.chainId) {
    cachedProvider = {
      rpcUrl: cfg.rpcUrl,
      chainId: cfg.chainId,
      provider: new ethers.JsonRpcProvider(cfg.rpcUrl, cfg.chainId, { staticNetwork: true })
    };
  }
  return cachedProvider.provider;
}
var TX_HASH_REGEX = /^0x[0-9a-fA-F]{64}$/;
async function verifyAndSaveActiveContract(params) {
  await hydrateContractConfigFromDb();
  if (!ethers.isAddress(params.contractAddress)) {
    throw new Error("Please provide a valid Ethereum contract address.");
  }
  const checksumAddr = ethers.getAddress(params.contractAddress);
  const current = getBlockchainConfig();
  if (ethers.isAddress(current.adminAddress) && current.adminAddress.toLowerCase() !== params.requesterWallet.toLowerCase()) {
    throw new Error("Only the current contract admin wallet can replace the active contract.");
  }
  const provider = getProvider();
  const code = await provider.getCode(checksumAddr);
  if (!code || code === "0x") {
    throw new Error(
      "No smart contract bytecode found at this address on Ethereum Sepolia yet. Wait a few seconds and retry."
    );
  }
  const contract = new ethers.Contract(checksumAddr, current.abi, provider);
  let onChainAdmin = "";
  let onChainSelfLock = false;
  let onChainCharity = current.charityAddress;
  try {
    const [adminAddr, selfLockVal, charityAddr] = await Promise.all([
      contract.admin(),
      contract.allowSelfLock(),
      contract.charityAddress()
    ]);
    onChainAdmin = ethers.getAddress(adminAddr);
    onChainSelfLock = Boolean(selfLockVal);
    onChainCharity = ethers.getAddress(charityAddr);
  } catch {
    throw new Error(
      "This address does not match the FairLock contract interface (missing admin/allowSelfLock)."
    );
  }
  if (onChainAdmin.toLowerCase() !== params.requesterWallet.toLowerCase()) {
    throw new Error(
      "Your connected MetaMask wallet is not the admin of this smart contract."
    );
  }
  let verifiedDeployTx = "";
  let deployedAtBlock = 0;
  if (params.deploymentTxHash && params.deploymentTxHash.trim()) {
    const txHash = params.deploymentTxHash.trim();
    if (!TX_HASH_REGEX.test(txHash)) {
      throw new Error("Invalid deployment transaction hash format.");
    }
    let receipt = await provider.getTransactionReceipt(txHash);
    if (!receipt) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      receipt = await provider.getTransactionReceipt(txHash);
    }
    if (!receipt) {
      throw new Error(
        "Deployment transaction not confirmed on Sepolia RPC yet. Wait a few seconds and retry."
      );
    }
    if (receipt.status !== 1) {
      throw new Error("Deployment transaction reverted on Ethereum Sepolia.");
    }
    if (receipt.contractAddress && receipt.contractAddress.toLowerCase() !== checksumAddr.toLowerCase()) {
      throw new Error("Deployment transaction hash does not match this contract address.");
    }
    verifiedDeployTx = txHash;
    deployedAtBlock = receipt.blockNumber;
  }
  const record = {
    contractAddress: checksumAddr,
    deploymentTxHash: verifiedDeployTx,
    deployedAtBlock,
    adminAddress: onChainAdmin,
    allowSelfLock: onChainSelfLock,
    charityAddress: onChainCharity,
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  const existing = await queryOne(
    "SELECT key FROM app_settings WHERE key = $1",
    ["active_contract"]
  );
  if (existing) {
    await execute(
      "UPDATE app_settings SET value = $1, updated_at = $2 WHERE key = $3",
      [JSON.stringify(record), record.updatedAt, "active_contract"]
    );
  } else {
    await execute(
      "INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, $3)",
      ["active_contract", JSON.stringify(record), record.updatedAt]
    );
  }
  persistedOverride = record;
  overrideLoaded = true;
  return record;
}
async function getOnChainAdminAddress() {
  await hydrateContractConfigFromDb();
  const cfg = getBlockchainConfig();
  if (ethers.isAddress(cfg.adminAddress)) return cfg.adminAddress;
  if (!ethers.isAddress(cfg.contractAddress)) return "";
  try {
    const provider = getProvider();
    const contract = new ethers.Contract(cfg.contractAddress, cfg.abi, provider);
    const addr = await contract.admin();
    return ethers.isAddress(addr) ? ethers.getAddress(addr) : "";
  } catch {
    return "";
  }
}
async function fetchVerifiedReceipt(txHash) {
  await hydrateContractConfigFromDb();
  const cfg = getBlockchainConfig();
  if (!ethers.isAddress(cfg.contractAddress)) {
    throw new Error("Escrow contract is not deployed on Ethereum Sepolia yet.");
  }
  if (!TX_HASH_REGEX.test(txHash)) {
    throw new Error("Invalid Ethereum transaction hash format.");
  }
  const provider = getProvider();
  let receipt = await provider.getTransactionReceipt(txHash);
  if (!receipt) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    receipt = await provider.getTransactionReceipt(txHash);
  }
  if (!receipt) {
    throw new Error(
      "Transaction not confirmed on Ethereum Sepolia yet. Wait a few seconds and retry sync."
    );
  }
  if (receipt.status !== 1) {
    throw new Error("This Ethereum transaction reverted on-chain.");
  }
  const targetAddr = cfg.contractAddress.toLowerCase();
  const directlyTargeted = Boolean(receipt.to && receipt.to.toLowerCase() === targetAddr);
  const emittedFromContract = receipt.logs.some(
    (log) => log.address.toLowerCase() === targetAddr
  );
  if (!directlyTargeted && !emittedFromContract) {
    throw new Error("Transaction did not interact with the verified FairLock smart contract.");
  }
  return receipt;
}
function findContractEvent(receipt, eventName) {
  const target = getBlockchainConfig().contractAddress.toLowerCase();
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== target) continue;
    try {
      const parsed = contractInterface.parseLog(log);
      if (parsed && parsed.name === eventName) {
        return parsed;
      }
    } catch {
    }
  }
  return null;
}
async function verifyDealCreatedTx(txHash, expectedClient) {
  const receipt = await fetchVerifiedReceipt(txHash);
  const event = findContractEvent(receipt, "DealCreated");
  if (!event) {
    throw new Error("Transaction receipt does not contain a valid DealCreated event.");
  }
  const client = String(event.args.client);
  if (client.toLowerCase() !== expectedClient.toLowerCase()) {
    throw new Error("On-chain deal creator does not match your signed-in wallet.");
  }
  const onChainDealId = Number(event.args.dealId);
  const amountWei = BigInt(event.args.amountWei).toString();
  const amountEth = ethers.formatEther(amountWei);
  const durationSeconds = Number(event.args.durationSeconds);
  const metadataHash = String(event.args.metadataHash);
  return {
    onChainDealId,
    amountWei,
    amountEth,
    durationSeconds,
    metadataHash,
    blockNumber: receipt.blockNumber
  };
}
async function verifyDealJoinedTx(txHash, expectedDealId, expectedWorker) {
  const receipt = await fetchVerifiedReceipt(txHash);
  const event = findContractEvent(receipt, "DealJoined");
  if (!event) {
    throw new Error("Transaction receipt does not contain a valid DealJoined event.");
  }
  if (Number(event.args.dealId) !== expectedDealId) {
    throw new Error("On-chain deal ID does not match this deal.");
  }
  if (String(event.args.worker).toLowerCase() !== expectedWorker.toLowerCase()) {
    throw new Error("On-chain worker address does not match your signed-in wallet.");
  }
  const deadlineUnix = Number(event.args.deadline);
  return {
    deadlineIso: new Date(deadlineUnix * 1e3).toISOString(),
    depositWei: BigInt(event.args.depositWei).toString()
  };
}
async function verifyWorkSubmittedTx(txHash, expectedDealId, expectedWorker) {
  const receipt = await fetchVerifiedReceipt(txHash);
  const event = findContractEvent(receipt, "WorkSubmitted");
  if (!event) {
    throw new Error("Transaction receipt does not contain a valid WorkSubmitted event.");
  }
  if (Number(event.args.dealId) !== expectedDealId) {
    throw new Error("On-chain deal ID does not match this deal.");
  }
  if (String(event.args.worker).toLowerCase() !== expectedWorker.toLowerCase()) {
    throw new Error("On-chain submitter does not match the assigned worker.");
  }
  return {
    deliverableHash: String(event.args.deliverableHash)
  };
}
async function verifyDealCompletedTx(txHash, expectedDealId, expectedClient, expectedActor) {
  const receipt = await fetchVerifiedReceipt(txHash);
  const event = findContractEvent(receipt, "DealCompleted");
  if (!event) {
    throw new Error("Transaction receipt does not contain a valid DealCompleted event.");
  }
  if (Number(event.args.dealId) !== expectedDealId) {
    throw new Error("On-chain deal ID does not match this deal.");
  }
  const adminEvent = findContractEvent(receipt, "DealApprovedByAdmin");
  if (adminEvent) {
    const adminAddr = String(adminEvent.args.admin);
    if (adminAddr.toLowerCase() !== expectedActor.toLowerCase()) {
      throw new Error("On-chain admin approver does not match your signed-in wallet.");
    }
    return { approvedByAdmin: true, adminAddress: adminAddr };
  }
  if (String(event.args.client).toLowerCase() !== expectedClient.toLowerCase()) {
    throw new Error("On-chain approver does not match the deal client or contract admin.");
  }
  if (expectedActor.toLowerCase() !== expectedClient.toLowerCase()) {
    throw new Error("Only the deal client or contract admin can approve this deal.");
  }
  return { approvedByAdmin: false, adminAddress: "" };
}
async function verifyDealCancelledTx(txHash, expectedDealId, expectedClient, expectedActor) {
  const receipt = await fetchVerifiedReceipt(txHash);
  const event = findContractEvent(receipt, "DealCancelled");
  if (!event) {
    throw new Error("Transaction receipt does not contain a valid DealCancelled event.");
  }
  if (Number(event.args.dealId) !== expectedDealId) {
    throw new Error("On-chain deal ID does not match this deal.");
  }
  const onChainAdmin = await getOnChainAdminAddress();
  const isActorClient = expectedActor.toLowerCase() === expectedClient.toLowerCase();
  const isActorAdmin = Boolean(onChainAdmin) && expectedActor.toLowerCase() === onChainAdmin.toLowerCase();
  if (String(event.args.client).toLowerCase() !== expectedClient.toLowerCase()) {
    throw new Error("On-chain cancelled deal client does not match this deal.");
  }
  if (!isActorClient && !isActorAdmin) {
    throw new Error("Only the deal creator or contract admin can cancel this deal.");
  }
}
async function verifyDealDonatedTx(txHash, expectedDealId) {
  const receipt = await fetchVerifiedReceipt(txHash);
  const event = findContractEvent(receipt, "DealDonatedToCharity");
  if (!event) {
    throw new Error("Transaction receipt does not contain a valid DealDonatedToCharity event.");
  }
  if (Number(event.args.dealId) !== expectedDealId) {
    throw new Error("On-chain deal ID does not match this deal.");
  }
}
async function verifyAdminVerifyDealTx(txHash, expectedDealRefHash, expectedMetadataHash, expectedAdmin) {
  const receipt = await fetchVerifiedReceipt(txHash);
  const event = findContractEvent(receipt, "DealVerifiedByAdmin");
  if (!event) {
    throw new Error("Transaction receipt does not contain a valid DealVerifiedByAdmin event.");
  }
  const eventAdmin = String(event.args.admin);
  if (eventAdmin.toLowerCase() !== expectedAdmin.toLowerCase()) {
    throw new Error("On-chain verifying admin wallet does not match your signed-in wallet.");
  }
  const onChainAdmin = await getOnChainAdminAddress();
  if (onChainAdmin && eventAdmin.toLowerCase() !== onChainAdmin.toLowerCase()) {
    throw new Error("Only the contract admin wallet can verify deals on-chain.");
  }
  const eventRefHash = String(event.args.dealRefHash);
  if (eventRefHash.toLowerCase() !== expectedDealRefHash.toLowerCase()) {
    throw new Error("On-chain deal reference hash does not match this deal.");
  }
  const eventMetaHash = String(event.args.metadataHash);
  if (eventMetaHash.toLowerCase() !== expectedMetadataHash.toLowerCase()) {
    throw new Error("On-chain metadata hash does not match this deal.");
  }
  const verifiedAtUnix = Number(event.args.verifiedAt);
  const cfg = getBlockchainConfig();
  return {
    verificationId: Number(event.args.verificationId),
    adminAddress: ethers.getAddress(eventAdmin),
    contractAddress: ethers.getAddress(cfg.contractAddress),
    verifiedAtIso: new Date(verifiedAtUnix * 1e3).toISOString(),
    blockNumber: receipt.blockNumber
  };
}
async function getOnChainContractSnapshot() {
  await hydrateContractConfigFromDb();
  const cfg = getBlockchainConfig();
  const deployed = ethers.isAddress(cfg.contractAddress);
  const base = cfg.explorerUrl;
  const addr = cfg.contractAddress;
  let liveDealCount = null;
  let contractBalanceEth = null;
  let adminAddress = cfg.adminAddress;
  let allowSelfLock = cfg.allowSelfLock;
  let recentEvents = [];
  let rpcNotice = null;
  if (deployed) {
    try {
      const provider = getProvider();
      const contract = new ethers.Contract(addr, cfg.abi, provider);
      const [countBn, balanceWei, latestBlock] = await Promise.all([
        contract.dealCount(),
        provider.getBalance(addr),
        provider.getBlockNumber()
      ]);
      try {
        const [onChainAdmin, onChainSelfLock] = await Promise.all([
          contract.admin(),
          contract.allowSelfLock()
        ]);
        adminAddress = ethers.getAddress(onChainAdmin);
        allowSelfLock = Boolean(onChainSelfLock);
      } catch {
      }
      liveDealCount = Number(countBn);
      contractBalanceEth = ethers.formatEther(balanceWei);
      const fromBlock = cfg.deployedAtBlock > 0 ? Math.max(cfg.deployedAtBlock, latestBlock - 2e4) : Math.max(0, latestBlock - 2e4);
      const logs = await provider.getLogs({
        address: addr,
        fromBlock,
        toBlock: latestBlock
      });
      recentEvents = logs.slice(-25).reverse().map((log) => {
        let eventName = "ContractEvent";
        let dealId = null;
        let actor = null;
        let amountEth = null;
        try {
          const parsed = contractInterface.parseLog(log);
          if (parsed) {
            eventName = parsed.name;
            if (parsed.args.dealId !== void 0) dealId = Number(parsed.args.dealId);
            if (parsed.args.admin) actor = String(parsed.args.admin);
            else if (parsed.args.client) actor = String(parsed.args.client);
            else if (parsed.args.worker) actor = String(parsed.args.worker);
            else if (parsed.args.triggeredBy) actor = String(parsed.args.triggeredBy);
            const rawWei = parsed.args.amountWei ?? parsed.args.depositWei ?? parsed.args.workerPayoutWei ?? parsed.args.refundedWei ?? parsed.args.donatedWei;
            if (rawWei !== void 0) {
              amountEth = ethers.formatEther(BigInt(rawWei));
            }
          }
        } catch {
        }
        return {
          eventName,
          txHash: log.transactionHash,
          blockNumber: log.blockNumber,
          dealId,
          actor,
          amountEth,
          explorerTxUrl: `${base}/tx/${log.transactionHash}`
        };
      });
    } catch {
      rpcNotice = "Live Sepolia network telemetry is temporarily unavailable. Use Etherscan to inspect on-chain state directly.";
    }
  } else {
    rpcNotice = "No smart contract is deployed yet. Connect your MetaMask wallet on Ethereum Sepolia and click Deploy Contract.";
  }
  return {
    isDeployed: deployed,
    networkName: cfg.networkName,
    chainId: cfg.chainId,
    contractAddress: addr,
    deploymentTxHash: cfg.deploymentTxHash,
    deployedAtBlock: cfg.deployedAtBlock,
    adminAddress,
    allowSelfLock,
    explorerUrl: base,
    contractExplorerUrl: deployed ? `${base}/address/${addr}` : null,
    verifiedCodeUrl: deployed ? `${base}/address/${addr}#code` : null,
    deploymentTxUrl: cfg.deploymentTxHash ? `${base}/tx/${cfg.deploymentTxHash}` : null,
    liveDealCount,
    contractBalanceEth,
    recentEvents,
    rpcNotice
  };
}

// backend/controllers/authController.ts
var NONCE_TTL_MS = 1e3 * 60 * 5;
var USERNAME_REGEX = /^[a-zA-Z0-9._-]{3,24}$/;
function formatUser(row) {
  return {
    id: row.id,
    username: row.username ?? null,
    walletAddress: row.wallet_address ?? null,
    hasWallet: Boolean(row.wallet_address),
    displayName: row.display_name,
    honestDealsCount: Number(row.honest_deals_count) || 0,
    createdAt: row.created_at
  };
}
function hashPassword(password) {
  const salt = crypto3.randomBytes(16).toString("hex");
  const derived = crypto3.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}
function verifyPassword(password, storedHash) {
  if (!storedHash) return false;
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto3.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(keyHex, "hex");
  if (derived.length !== storedBuf.length) return false;
  return crypto3.timingSafeEqual(derived, storedBuf);
}
async function registerAccount(req, res) {
  await ensureDbReady();
  const rawUsername = typeof req.body?.username === "string" ? req.body.username.trim() : "";
  const rawName = typeof req.body?.displayName === "string" ? req.body.displayName.trim() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!USERNAME_REGEX.test(rawUsername)) {
    res.status(400).json({
      error: "Username must be 3\u201324 characters using only letters, numbers, dots, underscores, or hyphens."
    });
    return;
  }
  if (password.length < 8 || password.length > 128) {
    res.status(400).json({ error: "Password must be between 8 and 128 characters." });
    return;
  }
  const normalizedUsername = rawUsername.toLowerCase();
  const displayName = (rawName || rawUsername).replace(/[<>]/g, "").trim().slice(0, 40);
  if (displayName.length < 2) {
    res.status(400).json({ error: "Display name must be at least 2 characters." });
    return;
  }
  const existing = await queryOne(
    "SELECT id FROM users WHERE lower(username) = $1",
    [normalizedUsername]
  );
  if (existing) {
    res.status(409).json({ error: "That username is already taken. Choose another username or sign in." });
    return;
  }
  const id = generateId("usr");
  const createdAt = (/* @__PURE__ */ new Date()).toISOString();
  const passwordHash = hashPassword(password);
  await execute(
    `INSERT INTO users (id, username, password_hash, wallet_address, display_name, honest_deals_count, created_at)
     VALUES ($1, $2, $3, NULL, $4, 0, $5)`,
    [id, normalizedUsername, passwordHash, displayName, createdAt]
  );
  const created = await queryOne(
    "SELECT id, username, wallet_address, display_name, honest_deals_count, created_at FROM users WHERE id = $1",
    [id]
  );
  await ensureSessionSecret();
  const token = createSessionToken(created.id, null);
  res.status(201).json({ token, user: formatUser(created) });
}
async function loginAccount(req, res) {
  await ensureDbReady();
  const rawUsername = typeof req.body?.username === "string" ? req.body.username.trim() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!rawUsername || !password) {
    res.status(400).json({ error: "Username and password are required." });
    return;
  }
  const row = await queryOne(
    "SELECT id, username, password_hash, wallet_address, display_name, honest_deals_count, created_at FROM users WHERE lower(username) = $1",
    [rawUsername.toLowerCase()]
  );
  if (!row || !verifyPassword(password, row.password_hash)) {
    res.status(401).json({ error: "Invalid username or password." });
    return;
  }
  await ensureSessionSecret();
  const token = createSessionToken(row.id, row.wallet_address);
  res.json({ token, user: formatUser(row) });
}
async function requestAuthNonce(req, res) {
  await ensureDbReady();
  const rawAddress = typeof req.query.address === "string" ? req.query.address.trim() : "";
  if (!ethers2.isAddress(rawAddress)) {
    res.status(400).json({ error: "Please provide a valid Ethereum wallet address." });
    return;
  }
  const checksumAddress = ethers2.getAddress(rawAddress);
  const nonce = crypto3.randomBytes(16).toString("hex");
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const expiresAt = new Date(Date.now() + NONCE_TTL_MS).toISOString();
  const domain = (req.get("host") || "fairlock").replace(/[\r\n]/g, "");
  const { networkName, chainId } = getBlockchainConfig();
  const message = [
    `${domain} wants you to sign in with your Ethereum account:`,
    checksumAddress,
    "",
    "Sign in to FairLock \u2014 this signature only proves wallet ownership.",
    "It does NOT spend gas or move any ETH.",
    "",
    `Network: ${networkName}`,
    `Chain ID: ${chainId}`,
    `Nonce: ${nonce}`,
    `Issued At: ${nowIso}`,
    `Expiration Time: ${expiresAt}`
  ].join("\n");
  await execute("DELETE FROM auth_nonces WHERE expires_at < $1 OR used = 1", [nowIso]);
  await execute(
    `INSERT INTO auth_nonces (nonce, wallet_address, message, expires_at, used)
     VALUES ($1, $2, $3, $4, 0)`,
    [nonce, checksumAddress.toLowerCase(), message, expiresAt]
  );
  res.json({ nonce, message, expiresAt });
}
async function verifySignedNonce(rawAddress, nonce, signature) {
  if (!ethers2.isAddress(rawAddress) || !nonce || !signature) {
    return { error: "Wallet address, nonce, and MetaMask signature are required.", status: 400 };
  }
  const checksumAddress = ethers2.getAddress(rawAddress);
  const normalizedAddr = checksumAddress.toLowerCase();
  const nonceRow = await queryOne(
    "SELECT nonce, wallet_address, message, expires_at, used FROM auth_nonces WHERE nonce = $1",
    [nonce]
  );
  if (!nonceRow || Number(nonceRow.used) !== 0) {
    return { error: "Sign-in challenge is invalid or already used. Please try again.", status: 401 };
  }
  if (nonceRow.wallet_address.toLowerCase() !== normalizedAddr) {
    return { error: "Sign-in challenge does not match this wallet address.", status: 401 };
  }
  if (Date.now() > new Date(nonceRow.expires_at).getTime()) {
    await execute("UPDATE auth_nonces SET used = 1 WHERE nonce = $1", [nonce]);
    return { error: "Sign-in challenge expired. Please reconnect MetaMask.", status: 401 };
  }
  let recoveredAddress;
  try {
    recoveredAddress = ethers2.verifyMessage(nonceRow.message, signature);
  } catch {
    return { error: "Invalid MetaMask signature.", status: 401 };
  }
  if (recoveredAddress.toLowerCase() !== normalizedAddr) {
    return {
      error: "Signature verification failed: signer address does not match wallet address.",
      status: 401
    };
  }
  return { checksumAddress, normalizedAddr };
}
async function verifyWalletSignature(req, res) {
  await ensureDbReady();
  const rawAddress = typeof req.body?.walletAddress === "string" ? req.body.walletAddress.trim() : "";
  const nonce = typeof req.body?.nonce === "string" ? req.body.nonce.trim() : "";
  const signature = typeof req.body?.signature === "string" ? req.body.signature.trim() : "";
  const check = await verifySignedNonce(rawAddress, nonce, signature);
  if ("error" in check) {
    res.status(check.status).json({ error: check.error });
    return;
  }
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const userRow = await withTransaction(async (tx) => {
    const consumed = await tx.execute(
      `UPDATE auth_nonces
       SET used = 1
       WHERE nonce = $1 AND wallet_address = $2 AND used = 0 AND expires_at > $3`,
      [nonce, check.normalizedAddr, nowIso]
    );
    if (consumed !== 1) return null;
    let user = await tx.queryOne(
      "SELECT id, username, wallet_address, display_name, honest_deals_count, created_at FROM users WHERE lower(wallet_address) = $1",
      [check.normalizedAddr]
    );
    if (!user) {
      const id = generateId("usr");
      const createdAt = (/* @__PURE__ */ new Date()).toISOString();
      const defaultName = `${check.checksumAddress.slice(0, 6)}...${check.checksumAddress.slice(-4)}`;
      await tx.execute(
        `INSERT INTO users (id, username, password_hash, wallet_address, display_name, honest_deals_count, created_at)
         VALUES ($1, NULL, NULL, $2, $3, 0, $4)`,
        [id, check.checksumAddress, defaultName, createdAt]
      );
      user = await tx.queryOne(
        "SELECT id, username, wallet_address, display_name, honest_deals_count, created_at FROM users WHERE id = $1",
        [id]
      );
    }
    return user;
  });
  if (!userRow) {
    res.status(401).json({ error: "Sign-in challenge was already consumed. Please sign in again." });
    return;
  }
  await ensureSessionSecret();
  const token = createSessionToken(userRow.id, userRow.wallet_address);
  res.json({ token, user: formatUser(userRow) });
}
async function linkWalletToAccount(req, res) {
  await ensureDbReady();
  const currentUser = req.user;
  const rawAddress = typeof req.body?.walletAddress === "string" ? req.body.walletAddress.trim() : "";
  const nonce = typeof req.body?.nonce === "string" ? req.body.nonce.trim() : "";
  const signature = typeof req.body?.signature === "string" ? req.body.signature.trim() : "";
  const check = await verifySignedNonce(rawAddress, nonce, signature);
  if ("error" in check) {
    res.status(check.status).json({ error: check.error });
    return;
  }
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const result = await withTransaction(async (tx) => {
    const consumed = await tx.execute(
      `UPDATE auth_nonces
       SET used = 1
       WHERE nonce = $1 AND wallet_address = $2 AND used = 0 AND expires_at > $3`,
      [nonce, check.normalizedAddr, nowIso]
    );
    if (consumed !== 1) {
      return { status: 401, error: "Sign-in challenge was already consumed. Please try again." };
    }
    const walletOwner = await tx.queryOne(
      "SELECT id FROM users WHERE lower(wallet_address) = $1",
      [check.normalizedAddr]
    );
    if (walletOwner && walletOwner.id !== currentUser.id) {
      return {
        status: 409,
        error: "This MetaMask wallet is already linked to another FairLock account."
      };
    }
    await tx.execute("UPDATE users SET wallet_address = $1 WHERE id = $2", [
      check.checksumAddress,
      currentUser.id
    ]);
    const updated = await tx.queryOne(
      "SELECT id, username, wallet_address, display_name, honest_deals_count, created_at FROM users WHERE id = $1",
      [currentUser.id]
    );
    return { status: 200, user: updated };
  });
  if ("error" in result) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  await ensureSessionSecret();
  const token = createSessionToken(result.user.id, result.user.wallet_address);
  res.json({ token, user: formatUser(result.user) });
}
async function getCurrentUser(req, res) {
  res.json({ user: req.user });
}
async function updateProfile(req, res) {
  await ensureDbReady();
  const user = req.user;
  const rawName = typeof req.body?.displayName === "string" ? req.body.displayName.trim() : "";
  const sanitized = rawName.replace(/[<>]/g, "").slice(0, 40);
  if (sanitized.length < 2) {
    res.status(400).json({ error: "Display name must be between 2 and 40 characters." });
    return;
  }
  await execute("UPDATE users SET display_name = $1 WHERE id = $2", [sanitized, user.id]);
  const updated = await queryOne(
    "SELECT id, username, wallet_address, display_name, honest_deals_count, created_at FROM users WHERE id = $1",
    [user.id]
  );
  res.json({ user: formatUser(updated) });
}

// backend/routes/authRoutes.ts
var router = Router();
var authLimiter = createRateLimiter({
  windowMs: 6e4,
  maxRequests: 25,
  prefix: "auth"
});
router.post("/register", authLimiter, asyncHandler(registerAccount));
router.post("/login", authLimiter, asyncHandler(loginAccount));
router.get("/nonce", authLimiter, asyncHandler(requestAuthNonce));
router.post("/verify", authLimiter, asyncHandler(verifyWalletSignature));
router.post("/link-wallet", authLimiter, requireAuth, asyncHandler(linkWalletToAccount));
router.get("/me", requireAuth, asyncHandler(getCurrentUser));
router.patch("/profile", requireAuth, asyncHandler(updateProfile));
var authRoutes_default = router;

// backend/routes/dealRoutes.ts
import { Router as Router2 } from "express";

// backend/controllers/dealController.ts
import { ethers as ethers3 } from "ethers";
var VALID_STATUSES = /* @__PURE__ */ new Set([
  "OPEN",
  "ACTIVE",
  "SUBMITTED",
  "COMPLETED",
  "CANCELLED",
  "DONATED_TO_CHARITY"
]);
function isSafeHttpUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}
function getActorHandle(user) {
  if (user.walletAddress) return user.walletAddress;
  if (user.username) return `@${user.username}`;
  return user.id;
}
function getDealSettlementMode(deal) {
  if (deal.settlement_mode === "STANDARD") return "STANDARD";
  if (deal.settlement_mode === "ON_CHAIN") return "ON_CHAIN";
  return deal.on_chain_deal_id !== null && deal.on_chain_deal_id !== void 0 ? "ON_CHAIN" : "STANDARD";
}
function isClientUser(deal, user) {
  if (!user) return false;
  if (deal.client_user_id && deal.client_user_id === user.id) return true;
  if (user.walletAddress && deal.client_address.toLowerCase() === user.walletAddress.toLowerCase()) {
    return true;
  }
  return false;
}
function isWorkerUser(deal, user) {
  if (!user) return false;
  if (deal.worker_user_id && deal.worker_user_id === user.id) return true;
  if (user.walletAddress && deal.worker_address && deal.worker_address.toLowerCase() === user.walletAddress.toLowerCase()) {
    return true;
  }
  return false;
}
function isParticipant(deal, user) {
  return isClientUser(deal, user) || isWorkerUser(deal, user);
}
function fallbackDisplayName(addressOrHandle) {
  if (addressOrHandle.startsWith("0x") && addressOrHandle.length === 42) {
    return `${addressOrHandle.slice(0, 6)}...${addressOrHandle.slice(-4)}`;
  }
  return addressOrHandle;
}
async function resolveProfile(userId, addressOrHandle) {
  if (userId) {
    const byId = await queryOne(
      "SELECT id, username, wallet_address, display_name, honest_deals_count FROM users WHERE id = $1",
      [userId]
    );
    if (byId) return byId;
  }
  if (addressOrHandle && addressOrHandle.startsWith("0x")) {
    return queryOne(
      "SELECT id, username, wallet_address, display_name, honest_deals_count FROM users WHERE lower(wallet_address) = $1",
      [addressOrHandle.toLowerCase()]
    );
  }
  return null;
}
async function formatDeal(deal, viewer, isAdminViewer = false) {
  const client = await resolveProfile(deal.client_user_id, deal.client_address);
  const worker = deal.worker_user_id || deal.worker_address ? await resolveProfile(deal.worker_user_id, deal.worker_address) : null;
  const canSeePrivate = isParticipant(deal, viewer);
  const canSeeOpenDetails = deal.status === "OPEN" || canSeePrivate;
  const settlementMode = getDealSettlementMode(deal);
  return {
    id: deal.id,
    onChainDealId: deal.on_chain_deal_id !== null && deal.on_chain_deal_id !== void 0 ? Number(deal.on_chain_deal_id) : null,
    settlementMode,
    title: deal.title,
    description: canSeeOpenDetails ? deal.description : "Private deal scope \u2014 visible only to the client and assigned worker.",
    category: deal.category,
    amountWei: deal.amount_wei,
    amountEth: Number(deal.amount_eth),
    durationSeconds: Number(deal.duration_seconds),
    deadlineAt: deal.deadline_at,
    clientUserId: deal.client_user_id || client?.id || null,
    workerUserId: deal.worker_user_id || worker?.id || null,
    clientAddress: deal.client_address,
    workerAddress: deal.worker_address,
    metadataHash: canSeePrivate || isAdminViewer ? deal.metadata_hash : "",
    dealRefHash: ethers3.keccak256(ethers3.toUtf8Bytes(deal.id)),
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
      walletAddress: client?.wallet_address || (deal.client_address.startsWith("0x") ? deal.client_address : null),
      hasWallet: Boolean(client?.wallet_address || deal.client_address.startsWith("0x")),
      displayName: client?.display_name || fallbackDisplayName(deal.client_address),
      honestDealsCount: Number(client?.honest_deals_count) || 0
    },
    workerProfile: deal.worker_address || deal.worker_user_id ? {
      userId: worker?.id || deal.worker_user_id || null,
      username: worker?.username || null,
      walletAddress: worker?.wallet_address || (deal.worker_address?.startsWith("0x") ? deal.worker_address : null),
      hasWallet: Boolean(
        worker?.wallet_address || deal.worker_address?.startsWith("0x")
      ),
      displayName: worker?.display_name || fallbackDisplayName(deal.worker_address || deal.worker_user_id || "Worker"),
      honestDealsCount: Number(worker?.honest_deals_count) || 0
    } : null
  };
}
async function listDeals(req, res) {
  await ensureDbReady();
  const statusFilter = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "";
  const filter = typeof req.query.filter === "string" ? req.query.filter.toLowerCase() : "";
  const mineOnly = req.query.mine === "true";
  let rows;
  if (filter === "pending_verification") {
    rows = await query(
      `SELECT * FROM deals
       WHERE status IN ('ACTIVE', 'SUBMITTED') AND (tx_hash_verify IS NULL OR tx_hash_verify = '')
       ORDER BY updated_at DESC`
    );
  } else if (filter === "verified") {
    rows = await query(
      `SELECT * FROM deals
       WHERE tx_hash_verify IS NOT NULL AND tx_hash_verify != ''
       ORDER BY verified_at DESC, updated_at DESC`
    );
  } else if (statusFilter && VALID_STATUSES.has(statusFilter)) {
    rows = await query(
      "SELECT * FROM deals WHERE status = $1 ORDER BY created_at DESC",
      [statusFilter]
    );
  } else {
    rows = await query("SELECT * FROM deals ORDER BY created_at DESC");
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
    onChainAdmin && req.user?.walletAddress && req.user.walletAddress.toLowerCase() === onChainAdmin.toLowerCase()
  );
  const deals = await Promise.all(rows.map((r) => formatDeal(r, req.user, isAdminViewer)));
  res.json({ deals });
}
async function getDealById(req, res) {
  await ensureDbReady();
  const deal = await queryOne("SELECT * FROM deals WHERE id = $1", [req.params.id]);
  if (!deal) {
    res.status(404).json({ error: "Deal not found." });
    return;
  }
  const canSeePrivate = isParticipant(deal, req.user);
  const messages = canSeePrivate ? await query(
    `SELECT id, deal_id AS "dealId", sender_address AS "senderAddress",
                sender_name AS "senderName", content, created_at AS "createdAt"
         FROM messages WHERE deal_id = $1 ORDER BY created_at ASC`,
    [deal.id]
  ) : [];
  const activityLogs = canSeePrivate ? await query(
    `SELECT id, deal_id AS "dealId", actor_address AS "actorAddress",
                action, tx_hash AS "txHash", created_at AS "createdAt"
         FROM activity_logs WHERE deal_id = $1 ORDER BY created_at ASC`,
    [deal.id]
  ) : [];
  await hydrateContractConfigFromDb();
  const cfg = getBlockchainConfig();
  const isOnChain = getDealSettlementMode(deal) === "ON_CHAIN";
  const adminAddress = isOnChain || Boolean(cfg.contractAddress) ? await getOnChainAdminAddress() : "";
  const isAdminViewer = Boolean(
    adminAddress && req.user?.walletAddress && req.user.walletAddress.toLowerCase() === adminAddress.toLowerCase()
  );
  res.json({
    deal: await formatDeal(deal, req.user, isAdminViewer),
    messages,
    activityLogs,
    charityAddress: deal.status === "DONATED_TO_CHARITY" && isOnChain ? cfg.charityAddress : "",
    contractAddress: deal.contract_address || cfg.contractAddress || "",
    adminAddress,
    allowSelfLock: isOnChain ? cfg.allowSelfLock : true,
    explorerUrl: cfg.explorerUrl
  });
}
async function createDeal(req, res) {
  await ensureDbReady();
  const user = req.user;
  const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
  const rawDescription = typeof req.body?.description === "string" ? req.body.description.trim() : "";
  const category = typeof req.body?.category === "string" && req.body.category.trim() ? req.body.category.trim().slice(0, 48) : "Engineering";
  if (title.length < 3 || title.length > 120) {
    res.status(400).json({ error: "Title must be between 3 and 120 characters." });
    return;
  }
  const requestedMode = req.body?.settlementMode === "STANDARD" ? "STANDARD" : req.body?.settlementMode === "ON_CHAIN" ? "ON_CHAIN" : typeof req.body?.txHashCreate === "string" && req.body.txHashCreate.trim() ? "ON_CHAIN" : user.hasWallet ? "ON_CHAIN" : "STANDARD";
  const fallbackDesc = `Deliverable scope for "${title}" protected by FairLock Double-Deposit Escrow.`;
  const safeDesc = (rawDescription || fallbackDesc).slice(0, 1500);
  if (requestedMode === "STANDARD") {
    const rawAmount = Number(req.body?.amountEth);
    const rawDuration = Number(req.body?.durationSeconds);
    if (!Number.isFinite(rawAmount) || rawAmount < 1e-4 || rawAmount > 100) {
      res.status(400).json({ error: "Deal value must be between 0.0001 and 100 ETH." });
      return;
    }
    if (!Number.isInteger(rawDuration) || rawDuration < 60 || rawDuration > 7776e3) {
      res.status(400).json({
        error: "Deadline duration must be between 1 minute and 90 days."
      });
      return;
    }
    const amountStr = rawAmount.toFixed(6).replace(/\.?0+$/, "");
    const amountWei = ethers3.parseEther(amountStr).toString();
    const metadataHash = ethers3.keccak256(ethers3.toUtf8Bytes(`${title}|${safeDesc}`));
    const id2 = generateId("fl");
    const now2 = (/* @__PURE__ */ new Date()).toISOString();
    const actorHandle = getActorHandle(user);
    const clientLockEth2 = (rawAmount * 2).toFixed(4);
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
          id2,
          title,
          safeDesc,
          category,
          amountWei,
          amountStr,
          rawDuration,
          user.id,
          actorHandle,
          metadataHash,
          now2,
          now2
        ]
      );
      await tx.execute(
        `INSERT INTO activity_logs (id, deal_id, actor_address, action, tx_hash, created_at)
         VALUES ($1, $2, $3, $4, NULL, $5)`,
        [
          generateId("log"),
          id2,
          actorHandle,
          `Created Standard Escrow Deal & committed ${clientLockEth2} ETH (2x client deposit)`,
          now2
        ]
      );
    });
    const created2 = await queryOne("SELECT * FROM deals WHERE id = $1", [id2]);
    res.status(201).json({ deal: await formatDeal(created2, user) });
    return;
  }
  if (!user.hasWallet || !user.walletAddress) {
    res.status(400).json({
      error: "Connect and link a MetaMask wallet to create an Ethereum on-chain deal, or choose Standard Escrow."
    });
    return;
  }
  const txHashCreate = typeof req.body?.txHashCreate === "string" ? req.body.txHashCreate.trim() : "";
  if (!txHashCreate) {
    res.status(400).json({ error: "A confirmed Ethereum transaction hash is required." });
    return;
  }
  const existing = await queryOne(
    "SELECT * FROM deals WHERE lower(tx_hash_create) = $1",
    [txHashCreate.toLowerCase()]
  );
  if (existing) {
    if (isClientUser(existing, user)) {
      res.status(200).json({ deal: await formatDeal(existing, user) });
      return;
    }
    res.status(409).json({ error: "This Ethereum transaction is already recorded." });
    return;
  }
  let verified;
  try {
    verified = await verifyDealCreatedTx(txHashCreate, user.walletAddress);
  } catch (err) {
    res.status(400).json({ error: err.message });
    return;
  }
  const expectedHashDirect = ethers3.keccak256(
    ethers3.toUtf8Bytes(`${title}|${rawDescription}`)
  );
  const legacyFallbackDesc = `Deliverable scope for "${title}" protected by FairLock ETH Escrow.`;
  const expectedHashFallback = ethers3.keccak256(
    ethers3.toUtf8Bytes(`${title}|${legacyFallbackDesc}`)
  );
  const expectedHashNewFallback = ethers3.keccak256(
    ethers3.toUtf8Bytes(`${title}|${fallbackDesc}`)
  );
  const onChainHash = verified.metadataHash.toLowerCase();
  if (onChainHash !== expectedHashDirect.toLowerCase() && onChainHash !== expectedHashFallback.toLowerCase() && onChainHash !== expectedHashNewFallback.toLowerCase()) {
    res.status(400).json({
      error: "Off-chain deal title/scope does not match the cryptographic metadataHash committed on Ethereum."
    });
    return;
  }
  const id = generateId("fl");
  const now = (/* @__PURE__ */ new Date()).toISOString();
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
        now
      ]
    );
    await tx.execute(
      `INSERT INTO activity_logs (id, deal_id, actor_address, action, tx_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        generateId("log"),
        id,
        user.walletAddress,
        `Created on-chain Deal #${verified.onChainDealId} & locked ${clientLockEth} ETH (2x client deposit)`,
        txHashCreate,
        now
      ]
    );
  });
  const created = await queryOne("SELECT * FROM deals WHERE id = $1", [id]);
  res.status(201).json({ deal: await formatDeal(created, user) });
}
async function cancelDeal(req, res) {
  await ensureDbReady();
  const user = req.user;
  const deal = await queryOne("SELECT * FROM deals WHERE id = $1", [req.params.id]);
  if (!deal) {
    res.status(404).json({ error: "Deal not found." });
    return;
  }
  const mode = getDealSettlementMode(deal);
  const onChainAdmin = mode === "ON_CHAIN" ? await getOnChainAdminAddress() : "";
  const isAdminWallet = Boolean(
    onChainAdmin && user.walletAddress && user.walletAddress.toLowerCase() === onChainAdmin.toLowerCase()
  );
  if (!isClientUser(deal, user) && !isAdminWallet) {
    res.status(403).json({ error: "Only the deal creator or contract admin can cancel this deal." });
    return;
  }
  if (mode === "STANDARD") {
    if (deal.status === "CANCELLED") {
      res.json({ deal: await formatDeal(deal, user) });
      return;
    }
    if (deal.status !== "OPEN") {
      res.status(400).json({ error: "Only open deals without a worker can be cancelled." });
      return;
    }
    const now2 = (/* @__PURE__ */ new Date()).toISOString();
    const refundEth2 = (Number(deal.amount_eth) * 2).toFixed(4);
    const actorHandle = getActorHandle(user);
    await withTransaction(async (tx) => {
      await tx.execute(
        `UPDATE deals SET status = 'CANCELLED', updated_at = $1 WHERE id = $2 AND status = 'OPEN'`,
        [now2, deal.id]
      );
      await tx.execute(
        `INSERT INTO activity_logs (id, deal_id, actor_address, action, tx_hash, created_at)
         VALUES ($1, $2, $3, $4, NULL, $5)`,
        [
          generateId("log"),
          deal.id,
          actorHandle,
          `Cancelled open deal & released ${refundEth2} ETH client deposit`,
          now2
        ]
      );
    });
    const updated2 = await queryOne("SELECT * FROM deals WHERE id = $1", [deal.id]);
    res.json({ deal: await formatDeal(updated2, user) });
    return;
  }
  if (!user.hasWallet || !user.walletAddress) {
    res.status(400).json({ error: "A linked MetaMask wallet is required for on-chain actions." });
    return;
  }
  const txHash = typeof req.body?.txHash === "string" ? req.body.txHash.trim() : "";
  if (deal.status === "CANCELLED" && deal.tx_hash_settle?.toLowerCase() === txHash.toLowerCase()) {
    res.json({ deal: await formatDeal(deal, user) });
    return;
  }
  if (deal.status !== "OPEN") {
    res.status(400).json({ error: "Only open deals without a worker can be cancelled." });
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
    res.status(400).json({ error: err.message });
    return;
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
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
        generateId("log"),
        deal.id,
        user.walletAddress,
        `Cancelled open deal on-chain & reclaimed ${refundEth} ETH`,
        txHash,
        now
      ]
    );
  });
  const updated = await queryOne("SELECT * FROM deals WHERE id = $1", [deal.id]);
  res.json({ deal: await formatDeal(updated, user) });
}
async function joinDeal(req, res) {
  await ensureDbReady();
  const user = req.user;
  const deal = await queryOne("SELECT * FROM deals WHERE id = $1", [req.params.id]);
  if (!deal) {
    res.status(404).json({ error: "Deal not found." });
    return;
  }
  const mode = getDealSettlementMode(deal);
  if (mode === "STANDARD") {
    if (deal.status === "ACTIVE" && isWorkerUser(deal, user)) {
      res.json({ deal: await formatDeal(deal, user) });
      return;
    }
    if (deal.status !== "OPEN") {
      res.status(400).json({ error: "This deal is no longer open." });
      return;
    }
    if (isClientUser(deal, user)) {
      res.status(400).json({ error: "Client cannot join their own deal." });
      return;
    }
    const now2 = (/* @__PURE__ */ new Date()).toISOString();
    const deadlineIso = new Date(Date.now() + Number(deal.duration_seconds) * 1e3).toISOString();
    const totalEth2 = (Number(deal.amount_eth) * 3).toFixed(4);
    const actorHandle = getActorHandle(user);
    await withTransaction(async (tx) => {
      const updatedRows = await tx.execute(
        `UPDATE deals
         SET worker_user_id = $1, worker_address = $2, status = 'ACTIVE', deadline_at = $3, updated_at = $4
         WHERE id = $5 AND status = 'OPEN'`,
        [user.id, actorHandle, deadlineIso, now2, deal.id]
      );
      if (updatedRows !== 1) return;
      await tx.execute(
        `INSERT INTO activity_logs (id, deal_id, actor_address, action, tx_hash, created_at)
         VALUES ($1, $2, $3, $4, NULL, $5)`,
        [
          generateId("log"),
          deal.id,
          actorHandle,
          `Joined deal & committed ${Number(deal.amount_eth).toFixed(4)} ETH worker bond (Total Vault: ${totalEth2} ETH)`,
          now2
        ]
      );
    });
    const updated2 = await queryOne("SELECT * FROM deals WHERE id = $1", [deal.id]);
    res.json({ deal: await formatDeal(updated2, user) });
    return;
  }
  if (!user.hasWallet || !user.walletAddress) {
    res.status(400).json({
      error: "Link a MetaMask wallet to join an Ethereum on-chain deal."
    });
    return;
  }
  const txHashJoin = typeof req.body?.txHashJoin === "string" ? req.body.txHashJoin.trim() : "";
  if (deal.status === "ACTIVE" && isWorkerUser(deal, user) && deal.tx_hash_join?.toLowerCase() === txHashJoin.toLowerCase()) {
    res.json({ deal: await formatDeal(deal, user) });
    return;
  }
  if (deal.status !== "OPEN") {
    res.status(400).json({ error: "This deal is no longer open." });
    return;
  }
  await hydrateContractConfigFromDb();
  const cfg = getBlockchainConfig();
  if (isClientUser(deal, user) && !cfg.allowSelfLock) {
    res.status(400).json({
      error: "Client cannot lock their own deal in multi-user mode. Switch to another wallet or deploy with single-wallet mode enabled."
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
    res.status(400).json({ error: err.message });
    return;
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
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
        generateId("log"),
        deal.id,
        user.walletAddress,
        `Joined deal on-chain & locked ${Number(deal.amount_eth).toFixed(4)} ETH (Total Vault: ${totalEth} ETH)`,
        txHashJoin,
        now
      ]
    );
  });
  const updated = await queryOne("SELECT * FROM deals WHERE id = $1", [deal.id]);
  res.json({ deal: await formatDeal(updated, user) });
}
async function submitWork(req, res) {
  await ensureDbReady();
  const user = req.user;
  const deal = await queryOne("SELECT * FROM deals WHERE id = $1", [req.params.id]);
  if (!deal) {
    res.status(404).json({ error: "Deal not found." });
    return;
  }
  if (deal.status !== "ACTIVE" && deal.status !== "SUBMITTED") {
    res.status(400).json({ error: "Work can only be submitted on an active deal." });
    return;
  }
  if (!isWorkerUser(deal, user)) {
    res.status(403).json({ error: "Only the assigned worker can submit deliverables." });
    return;
  }
  const deliverableUrl = typeof req.body?.deliverableUrl === "string" ? req.body.deliverableUrl.trim() : "";
  const deliverableNotes = typeof req.body?.deliverableNotes === "string" ? req.body.deliverableNotes.trim() : "";
  if (!deliverableUrl || !isSafeHttpUrl(deliverableUrl)) {
    res.status(400).json({
      error: "Please enter a valid deliverable link starting with https:// or http://."
    });
    return;
  }
  const expectedHash = ethers3.keccak256(ethers3.toUtf8Bytes(deliverableUrl));
  const mode = getDealSettlementMode(deal);
  if (mode === "STANDARD") {
    if (deal.deadline_at && Date.now() >= new Date(deal.deadline_at).getTime()) {
      res.status(400).json({ error: "Deal deadline has already passed." });
      return;
    }
    const now2 = (/* @__PURE__ */ new Date()).toISOString();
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
          deliverableNotes.slice(0, 1e3),
          now2,
          deal.id
        ]
      );
      await tx.execute(
        `INSERT INTO activity_logs (id, deal_id, actor_address, action, tx_hash, created_at)
         VALUES ($1, $2, $3, $4, NULL, $5)`,
        [
          generateId("log"),
          deal.id,
          actorHandle,
          "Submitted private deliverable proof for client review",
          now2
        ]
      );
    });
    const updated2 = await queryOne("SELECT * FROM deals WHERE id = $1", [deal.id]);
    res.json({ deal: await formatDeal(updated2, user) });
    return;
  }
  if (!user.hasWallet || !user.walletAddress) {
    res.status(400).json({ error: "A linked MetaMask wallet is required for on-chain actions." });
    return;
  }
  const txHash = typeof req.body?.txHash === "string" ? req.body.txHash.trim() : "";
  let verified;
  try {
    verified = await verifyWorkSubmittedTx(
      txHash,
      Number(deal.on_chain_deal_id),
      user.walletAddress
    );
  } catch (err) {
    res.status(400).json({ error: err.message });
    return;
  }
  if (expectedHash.toLowerCase() !== verified.deliverableHash.toLowerCase()) {
    res.status(400).json({
      error: "Deliverable link does not match the cryptographic hash committed on-chain."
    });
    return;
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  await withTransaction(async (tx) => {
    await tx.execute(
      `UPDATE deals
       SET deliverable_url = $1, deliverable_hash = $2, deliverable_notes = $3,
           status = 'SUBMITTED', tx_hash_submit = $4, updated_at = $5
       WHERE id = $6`,
      [
        deliverableUrl.slice(0, 500),
        verified.deliverableHash,
        deliverableNotes.slice(0, 1e3),
        txHash,
        now,
        deal.id
      ]
    );
    await tx.execute(
      `INSERT INTO activity_logs (id, deal_id, actor_address, action, tx_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        generateId("log"),
        deal.id,
        user.walletAddress,
        "Committed deliverable proof hash on-chain (link kept private off-chain)",
        txHash,
        now
      ]
    );
  });
  const updated = await queryOne("SELECT * FROM deals WHERE id = $1", [deal.id]);
  res.json({ deal: await formatDeal(updated, user) });
}
async function approveWork(req, res) {
  await ensureDbReady();
  const user = req.user;
  const deal = await queryOne("SELECT * FROM deals WHERE id = $1", [req.params.id]);
  if (!deal) {
    res.status(404).json({ error: "Deal not found." });
    return;
  }
  const mode = getDealSettlementMode(deal);
  const onChainAdmin = mode === "ON_CHAIN" ? await getOnChainAdminAddress() : "";
  const isAdminWallet = Boolean(
    onChainAdmin && user.walletAddress && user.walletAddress.toLowerCase() === onChainAdmin.toLowerCase()
  );
  if (!isClientUser(deal, user) && !isAdminWallet) {
    res.status(403).json({ error: "Only the client or contract admin can approve and release funds." });
    return;
  }
  const workerPayoutEth = (Number(deal.amount_eth) * 2).toFixed(4);
  const clientRefundEth = Number(deal.amount_eth).toFixed(4);
  if (mode === "STANDARD") {
    if (deal.status === "COMPLETED") {
      res.json({ deal: await formatDeal(deal, user) });
      return;
    }
    if (deal.status !== "ACTIVE" && deal.status !== "SUBMITTED") {
      res.status(400).json({ error: "Deal must be active or submitted to approve." });
      return;
    }
    if (!deal.worker_address && !deal.worker_user_id) {
      res.status(400).json({ error: "No worker has joined this deal." });
      return;
    }
    const now2 = (/* @__PURE__ */ new Date()).toISOString();
    const actorHandle = getActorHandle(user);
    await withTransaction(async (tx) => {
      const updatedRows = await tx.execute(
        `UPDATE deals
         SET status = 'COMPLETED', updated_at = $1
         WHERE id = $2 AND status IN ('ACTIVE', 'SUBMITTED')`,
        [now2, deal.id]
      );
      if (updatedRows !== 1) return;
      if (deal.client_user_id) {
        await tx.execute(
          "UPDATE users SET honest_deals_count = honest_deals_count + 1 WHERE id = $1",
          [deal.client_user_id]
        );
      } else {
        await tx.execute(
          "UPDATE users SET honest_deals_count = honest_deals_count + 1 WHERE lower(wallet_address) = $1",
          [deal.client_address.toLowerCase()]
        );
      }
      if (deal.worker_user_id && deal.worker_user_id !== deal.client_user_id) {
        await tx.execute(
          "UPDATE users SET honest_deals_count = honest_deals_count + 1 WHERE id = $1",
          [deal.worker_user_id]
        );
      } else if (deal.worker_address && deal.worker_address.toLowerCase() !== deal.client_address.toLowerCase()) {
        await tx.execute(
          "UPDATE users SET honest_deals_count = honest_deals_count + 1 WHERE lower(wallet_address) = $1",
          [deal.worker_address.toLowerCase()]
        );
      }
      await tx.execute(
        `INSERT INTO activity_logs (id, deal_id, actor_address, action, tx_hash, created_at)
         VALUES ($1, $2, $3, $4, NULL, $5)`,
        [
          generateId("log"),
          deal.id,
          actorHandle,
          `Approved work & settled \u2014 Worker credited ${workerPayoutEth} ETH, Client refunded ${clientRefundEth} ETH (0% fee)`,
          now2
        ]
      );
    });
    const updated2 = await queryOne("SELECT * FROM deals WHERE id = $1", [deal.id]);
    res.json({ deal: await formatDeal(updated2, user) });
    return;
  }
  if (!user.hasWallet || !user.walletAddress) {
    res.status(400).json({ error: "A linked MetaMask wallet is required for on-chain actions." });
    return;
  }
  const txHashSettle = typeof req.body?.txHashSettle === "string" ? req.body.txHashSettle.trim() : "";
  if (deal.status === "COMPLETED" && deal.tx_hash_settle?.toLowerCase() === txHashSettle.toLowerCase()) {
    res.json({ deal: await formatDeal(deal, user) });
    return;
  }
  if (deal.status !== "ACTIVE" && deal.status !== "SUBMITTED") {
    res.status(400).json({ error: "Deal must be active or submitted to approve." });
    return;
  }
  if (!deal.worker_address) {
    res.status(400).json({ error: "No worker has joined this deal." });
    return;
  }
  let approvalResult;
  try {
    approvalResult = await verifyDealCompletedTx(
      txHashSettle,
      Number(deal.on_chain_deal_id),
      deal.client_address,
      user.walletAddress
    );
  } catch (err) {
    res.status(400).json({ error: err.message });
    return;
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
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
        "UPDATE users SET honest_deals_count = honest_deals_count + 1 WHERE id = $1",
        [deal.client_user_id]
      );
    } else {
      await tx.execute(
        "UPDATE users SET honest_deals_count = honest_deals_count + 1 WHERE lower(wallet_address) = $1",
        [deal.client_address.toLowerCase()]
      );
    }
    const sameAccount = deal.worker_user_id && deal.worker_user_id === deal.client_user_id || deal.worker_address.toLowerCase() === deal.client_address.toLowerCase();
    if (!sameAccount) {
      if (deal.worker_user_id) {
        await tx.execute(
          "UPDATE users SET honest_deals_count = honest_deals_count + 1 WHERE id = $1",
          [deal.worker_user_id]
        );
      } else {
        await tx.execute(
          "UPDATE users SET honest_deals_count = honest_deals_count + 1 WHERE lower(wallet_address) = $1",
          [deal.worker_address.toLowerCase()]
        );
      }
    }
    const logAction = approvalResult.approvedByAdmin ? `Admin approved deal on-chain \u2014 Worker paid ${workerPayoutEth} ETH, Client refunded ${clientRefundEth} ETH (0% fee)` : `Approved work on-chain \u2014 Worker paid ${workerPayoutEth} ETH, Client refunded ${clientRefundEth} ETH (0% fee)`;
    await tx.execute(
      `INSERT INTO activity_logs (id, deal_id, actor_address, action, tx_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [generateId("log"), deal.id, user.walletAddress, logAction, txHashSettle, now]
    );
  });
  const updated = await queryOne("SELECT * FROM deals WHERE id = $1", [deal.id]);
  res.json({ deal: await formatDeal(updated, user) });
}
async function triggerCharityTimeout(req, res) {
  await ensureDbReady();
  const user = req.user;
  const deal = await queryOne("SELECT * FROM deals WHERE id = $1", [req.params.id]);
  if (!deal) {
    res.status(404).json({ error: "Deal not found." });
    return;
  }
  const mode = getDealSettlementMode(deal);
  const donatedEth = (Number(deal.amount_eth) * 3).toFixed(4);
  if (mode === "STANDARD") {
    if (deal.status === "DONATED_TO_CHARITY") {
      res.json({ deal: await formatDeal(deal, user) });
      return;
    }
    if (deal.status !== "ACTIVE" && deal.status !== "SUBMITTED") {
      res.status(400).json({ error: "Only active or submitted deals can trigger charity timeout." });
      return;
    }
    if (!deal.deadline_at || Date.now() < new Date(deal.deadline_at).getTime()) {
      res.status(400).json({ error: "Cannot trigger timeout before the deal deadline expires." });
      return;
    }
    const now2 = (/* @__PURE__ */ new Date()).toISOString();
    const actorHandle = getActorHandle(user);
    await withTransaction(async (tx) => {
      const updatedRows = await tx.execute(
        `UPDATE deals
         SET status = 'DONATED_TO_CHARITY', updated_at = $1
         WHERE id = $2 AND status IN ('ACTIVE', 'SUBMITTED')`,
        [now2, deal.id]
      );
      if (updatedRows !== 1) return;
      await tx.execute(
        `INSERT INTO activity_logs (id, deal_id, actor_address, action, tx_hash, created_at)
         VALUES ($1, $2, $3, $4, NULL, $5)`,
        [
          generateId("log"),
          deal.id,
          actorHandle,
          `Deadline expired \u2014 ${donatedEth} ETH escrow pool permanently routed to Public Charity`,
          now2
        ]
      );
    });
    const updated2 = await queryOne("SELECT * FROM deals WHERE id = $1", [deal.id]);
    res.json({ deal: await formatDeal(updated2, user) });
    return;
  }
  if (!user.hasWallet || !user.walletAddress) {
    res.status(400).json({ error: "A linked MetaMask wallet is required for on-chain actions." });
    return;
  }
  const txHashSettle = typeof req.body?.txHashSettle === "string" ? req.body.txHashSettle.trim() : "";
  if (deal.status === "DONATED_TO_CHARITY" && deal.tx_hash_settle?.toLowerCase() === txHashSettle.toLowerCase()) {
    res.json({ deal: await formatDeal(deal, user) });
    return;
  }
  if (deal.status !== "ACTIVE" && deal.status !== "SUBMITTED") {
    res.status(400).json({ error: "Only active or submitted deals can trigger charity timeout." });
    return;
  }
  try {
    await verifyDealDonatedTx(txHashSettle, Number(deal.on_chain_deal_id));
  } catch (err) {
    res.status(400).json({ error: err.message });
    return;
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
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
        generateId("log"),
        deal.id,
        user.walletAddress,
        `Charity Timeout triggered on-chain \u2014 ${donatedEth} ETH permanently routed to Public Charity`,
        txHashSettle,
        now
      ]
    );
  });
  const updated = await queryOne("SELECT * FROM deals WHERE id = $1", [deal.id]);
  res.json({ deal: await formatDeal(updated, user) });
}
async function lockDeal(req, res) {
  await ensureDbReady();
  const user = req.user;
  const deal = await queryOne("SELECT * FROM deals WHERE id = $1", [req.params.id]);
  if (!deal) {
    res.status(404).json({ error: "Deal not found." });
    return;
  }
  if (getDealSettlementMode(deal) !== "STANDARD") {
    res.status(400).json({ error: "Use the on-chain join action for direct Ethereum deals." });
    return;
  }
  if (deal.status === "ACTIVE" && isParticipant(deal, user)) {
    res.json({ deal: await formatDeal(deal, user) });
    return;
  }
  if (deal.status !== "OPEN") {
    res.status(400).json({ error: "Only open deals can be locked for verification." });
    return;
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const deadlineIso = new Date(Date.now() + Number(deal.duration_seconds) * 1e3).toISOString();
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
        generateId("log"),
        deal.id,
        actorHandle,
        "Locked deal ($0 gas) \u2014 sent to Admin for Ethereum Sepolia verification",
        now
      ]
    );
  });
  const updated = await queryOne("SELECT * FROM deals WHERE id = $1", [deal.id]);
  res.json({ deal: await formatDeal(updated, user) });
}
async function adminVerifyDeal(req, res) {
  await ensureDbReady();
  const user = req.user;
  const deal = await queryOne("SELECT * FROM deals WHERE id = $1", [req.params.id]);
  if (!deal) {
    res.status(404).json({ error: "Deal not found." });
    return;
  }
  if (!user.hasWallet || !user.walletAddress) {
    res.status(400).json({
      error: "Connect the Admin MetaMask wallet to verify deals on Ethereum Sepolia."
    });
    return;
  }
  await hydrateContractConfigFromDb();
  const onChainAdmin = await getOnChainAdminAddress();
  if (!onChainAdmin || user.walletAddress.toLowerCase() !== onChainAdmin.toLowerCase()) {
    res.status(403).json({
      error: "Only the contract admin wallet can verify locked deals on Ethereum Sepolia."
    });
    return;
  }
  const txHashVerify = typeof req.body?.txHashVerify === "string" ? req.body.txHashVerify.trim() : "";
  if (!txHashVerify) {
    res.status(400).json({ error: "A confirmed Ethereum verification transaction hash is required." });
    return;
  }
  if (deal.tx_hash_verify?.toLowerCase() === txHashVerify.toLowerCase()) {
    res.json({ deal: await formatDeal(deal, user) });
    return;
  }
  if (deal.status !== "ACTIVE" && deal.status !== "SUBMITTED") {
    res.status(400).json({
      error: "Deal must be locked by the user before Admin can verify it on Sepolia."
    });
    return;
  }
  if (deal.tx_hash_verify) {
    res.status(409).json({ error: "This deal has already been verified on Ethereum Sepolia." });
    return;
  }
  const dealRefHash = ethers3.keccak256(ethers3.toUtf8Bytes(deal.id));
  let verified;
  try {
    verified = await verifyAdminVerifyDealTx(
      txHashVerify,
      dealRefHash,
      deal.metadata_hash,
      user.walletAddress
    );
  } catch (err) {
    res.status(400).json({ error: err.message });
    return;
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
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
        deal.id
      ]
    );
    if (updatedRows !== 1) return;
    if (deal.client_user_id) {
      await tx.execute(
        "UPDATE users SET honest_deals_count = honest_deals_count + 1 WHERE id = $1",
        [deal.client_user_id]
      );
    } else {
      await tx.execute(
        "UPDATE users SET honest_deals_count = honest_deals_count + 1 WHERE lower(wallet_address) = $1",
        [deal.client_address.toLowerCase()]
      );
    }
    const sameAccount = deal.worker_user_id && deal.worker_user_id === deal.client_user_id || deal.worker_address && deal.worker_address.toLowerCase() === deal.client_address.toLowerCase();
    if (!sameAccount) {
      if (deal.worker_user_id) {
        await tx.execute(
          "UPDATE users SET honest_deals_count = honest_deals_count + 1 WHERE id = $1",
          [deal.worker_user_id]
        );
      } else if (deal.worker_address) {
        await tx.execute(
          "UPDATE users SET honest_deals_count = honest_deals_count + 1 WHERE lower(wallet_address) = $1",
          [deal.worker_address.toLowerCase()]
        );
      }
    }
    await tx.execute(
      `INSERT INTO activity_logs (id, deal_id, actor_address, action, tx_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        generateId("log"),
        deal.id,
        verified.adminAddress,
        `Admin verified locked deal #${verified.verificationId} on Ethereum Sepolia (zero ETH locked)`,
        txHashVerify,
        now
      ]
    );
  });
  const updated = await queryOne("SELECT * FROM deals WHERE id = $1", [deal.id]);
  res.json({ deal: await formatDeal(updated, user) });
}
async function getDealMessages(req, res) {
  await ensureDbReady();
  const deal = await queryOne("SELECT * FROM deals WHERE id = $1", [req.params.id]);
  if (!deal) {
    res.status(404).json({ error: "Deal not found." });
    return;
  }
  if (!isParticipant(deal, req.user)) {
    res.status(403).json({
      error: "Deal chat is private. Only the client and assigned worker can view messages."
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
async function postDealMessage(req, res) {
  await ensureDbReady();
  const user = req.user;
  const deal = await queryOne("SELECT * FROM deals WHERE id = $1", [req.params.id]);
  if (!deal) {
    res.status(404).json({ error: "Deal not found." });
    return;
  }
  if (!isParticipant(deal, user)) {
    res.status(403).json({
      error: "Only the client and assigned worker can send messages in this deal room."
    });
    return;
  }
  const content = typeof req.body?.content === "string" ? req.body.content.trim() : "";
  if (!content || content.length > 1e3) {
    res.status(400).json({ error: "Message must be between 1 and 1,000 characters." });
    return;
  }
  const id = generateId("msg");
  const createdAt = (/* @__PURE__ */ new Date()).toISOString();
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
      createdAt
    }
  });
}

// backend/routes/dealRoutes.ts
var router2 = Router2();
router2.get("/", optionalAuth, asyncHandler(listDeals));
router2.post("/", requireAuth, asyncHandler(createDeal));
router2.get("/:id", optionalAuth, asyncHandler(getDealById));
router2.patch("/:id/cancel", requireAuth, asyncHandler(cancelDeal));
router2.patch("/:id/lock", requireAuth, asyncHandler(lockDeal));
router2.patch("/:id/admin-verify", requireAuth, asyncHandler(adminVerifyDeal));
router2.patch("/:id/join", requireAuth, asyncHandler(joinDeal));
router2.patch("/:id/submit", requireAuth, asyncHandler(submitWork));
router2.patch("/:id/approve", requireAuth, asyncHandler(approveWork));
router2.patch("/:id/charity", requireAuth, asyncHandler(triggerCharityTimeout));
router2.get("/:id/messages", requireAuth, asyncHandler(getDealMessages));
router2.post("/:id/messages", requireAuth, asyncHandler(postDealMessage));
var dealRoutes_default = router2;

// backend/routes/statsRoutes.ts
import { Router as Router3 } from "express";

// backend/controllers/statsController.ts
async function getBlockchainDetails(req, res) {
  await ensureDbReady();
  await hydrateContractConfigFromDb();
  const cfg = getBlockchainConfig();
  const userAddress = req.user?.walletAddress?.toLowerCase() || null;
  const [snapshot, dealRows, userLogs] = await Promise.all([
    getOnChainContractSnapshot(),
    query("SELECT status, amount_eth FROM deals"),
    userAddress ? query(
      `SELECT id, deal_id, action, tx_hash, created_at
           FROM activity_logs
           WHERE tx_hash IS NOT NULL AND lower(actor_address) = $1
           ORDER BY created_at DESC
           LIMIT 30`,
      [userAddress]
    ) : Promise.resolve([])
  ]);
  let lockedEth = 0;
  let settledEth = 0;
  let donatedEth = 0;
  let completedCount = 0;
  let activeCount = 0;
  for (const row of dealRows) {
    const amt = Number(row.amount_eth) || 0;
    if (row.status === "OPEN") {
      lockedEth += amt * 2;
      activeCount += 1;
    } else if (row.status === "ACTIVE" || row.status === "SUBMITTED") {
      lockedEth += amt * 3;
      activeCount += 1;
    } else if (row.status === "COMPLETED") {
      settledEth += amt;
      completedCount += 1;
    } else if (row.status === "DONATED_TO_CHARITY") {
      donatedEth += amt * 3;
    }
  }
  const userTransactions = userLogs.map((l) => ({
    id: l.id,
    dealId: l.deal_id,
    action: l.action,
    txHash: l.tx_hash,
    explorerTxUrl: `${cfg.explorerUrl}/tx/${l.tx_hash}`,
    createdAt: l.created_at
  }));
  res.json({
    ...snapshot,
    summary: {
      totalDeals: dealRows.length,
      activeDeals: activeCount,
      completedDeals: completedCount,
      lockedEth: Number(lockedEth.toFixed(6)),
      settledEth: Number(settledEth.toFixed(6)),
      donatedEth: Number(donatedEth.toFixed(6))
    },
    userTransactions
  });
}
async function registerActiveContract(req, res) {
  await ensureDbReady();
  const user = req.user;
  if (!user.hasWallet || !user.walletAddress) {
    res.status(400).json({
      error: "Connect and sign in with MetaMask to deploy or attach a Sepolia smart contract."
    });
    return;
  }
  const contractAddress = typeof req.body?.contractAddress === "string" ? req.body.contractAddress.trim() : "";
  const deploymentTxHash = typeof req.body?.deploymentTxHash === "string" ? req.body.deploymentTxHash.trim() : "";
  try {
    const saved = await verifyAndSaveActiveContract({
      contractAddress,
      deploymentTxHash: deploymentTxHash || void 0,
      requesterWallet: user.walletAddress
    });
    const snapshot = await getOnChainContractSnapshot();
    res.status(200).json({ contract: saved, snapshot });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
}
async function getPublicSummary(_req, res) {
  await ensureDbReady();
  await hydrateContractConfigFromDb();
  const cfg = getBlockchainConfig();
  const rows = await query("SELECT status, amount_eth FROM deals");
  let lockedEth = 0;
  let settledEth = 0;
  let completedDeals = 0;
  let openDeals = 0;
  for (const row of rows) {
    const amt = Number(row.amount_eth) || 0;
    if (row.status === "OPEN") {
      lockedEth += amt * 2;
      openDeals += 1;
    } else if (row.status === "ACTIVE" || row.status === "SUBMITTED") {
      lockedEth += amt * 3;
    } else if (row.status === "COMPLETED") {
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
    explorerUrl: cfg.explorerUrl
  });
}

// backend/routes/statsRoutes.ts
var router3 = Router3();
router3.get("/blockchain", optionalAuth, asyncHandler(getBlockchainDetails));
router3.get("/summary", asyncHandler(getPublicSummary));
router3.post("/contract", requireAuth, asyncHandler(registerActiveContract));
var statsRoutes_default = router3;

// backend/app.ts
function createApiApp() {
  const app2 = express();
  app2.set("trust proxy", 1);
  app2.disable("x-powered-by");
  app2.use(express.json({ limit: "100kb" }));
  const configuredOrigins = (process.env.ALLOWED_ORIGINS || process.env.ALLOWED_ORIGIN || "").split(",").map((o) => o.trim()).filter(Boolean);
  app2.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      const host = req.get("x-forwarded-host") || req.get("host") || "";
      const isSameHost = Boolean(host) && (origin === `https://${host}` || origin === `http://${host}`);
      const isLocal = origin.startsWith("http://localhost:") || origin.startsWith("http://127.0.0.1:");
      const isAllowed = configuredOrigins.includes(origin) || isSameHost || process.env.NODE_ENV !== "production" && isLocal;
      if (isAllowed) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");
      }
    }
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    if (process.env.NODE_ENV === "production") {
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });
  if (process.env.DISABLE_RATE_LIMIT !== "true") {
    const readLimiter = createRateLimiter({
      windowMs: 6e4,
      maxRequests: 150,
      prefix: "read"
    });
    const writeLimiter = createRateLimiter({
      windowMs: 6e4,
      maxRequests: 40,
      prefix: "write"
    });
    app2.use("/api", (req, res, next) => {
      if (req.method === "GET" || req.method === "HEAD") {
        readLimiter(req, res, next);
      } else {
        writeLimiter(req, res, next);
      }
    });
  }
  app2.get(
    "/api/health",
    asyncHandler(async (_req, res) => {
      await ensureDbReady();
      const cfg = getBlockchainConfig();
      res.json({
        status: "ok",
        network: cfg.networkName,
        chainId: cfg.chainId,
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    })
  );
  app2.use("/api/auth", authRoutes_default);
  app2.use("/api/deals", dealRoutes_default);
  app2.use("/api/stats", statsRoutes_default);
  app2.use("/api", (_req, res) => {
    res.status(404).json({ error: "API endpoint not found." });
  });
  app2.use(
    (err, _req, res, _next) => {
      if (err.type === "entity.parse.failed" || err.status === 400) {
        res.status(400).json({ error: "Invalid JSON request body." });
        return;
      }
      if (err.type === "entity.too.large" || err.status === 413) {
        res.status(413).json({ error: "Request payload is too large." });
        return;
      }
      console.error("[FairLock API Error]", err.message);
      res.status(500).json({ error: "Unexpected server error. Please try again." });
    }
  );
  return app2;
}

// backend/vercelHandler.ts
var app = createApiApp();
async function handler(req, res) {
  try {
    await ensureDbReady();
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeMsg = rawMsg.replace(/postgres(?:ql)?:\/\/\S+/gi, "[database-url]");
    console.error("[FairLock Vercel DB Error]", safeMsg);
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(
      JSON.stringify({
        error: `Database initialization failed (${safeMsg}). Check DATABASE_URL in Vercel Settings.`
      })
    );
    return;
  }
  return new Promise((resolve) => {
    const done = () => resolve();
    res.once("finish", done);
    res.once("close", done);
    try {
      app(req, res);
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const safeMsg = rawMsg.replace(/postgres(?:ql)?:\/\/\S+/gi, "[database-url]");
      console.error("[FairLock Vercel Handler Error]", safeMsg);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ error: `Server handler error (${safeMsg}).` }));
      }
      resolve();
    }
  });
}
export {
  handler as default
};
