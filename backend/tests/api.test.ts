import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { ethers } from 'ethers';
import fs from 'node:fs';
import path from 'node:path';

// Configure isolated in-memory database and mock Sepolia RPC before importing app
const CONTRACT_ADDRESS = '0x1111111111111111111111111111111111111111';
const WRONG_CONTRACT = '0x2222222222222222222222222222222222222222';
const NO_CODE_ADDRESS = '0x3333333333333333333333333333333333333333';
const CHARITY_ADDRESS = '0x71C7656EC7ab88b098defB751B7401B5f6d8976F';

process.env.DATABASE_PATH = ':memory:';
process.env.SESSION_SECRET = 'test-session-secret-at-least-32-characters-long';
process.env.FAIRLOCK_CONTRACT_ADDRESS = CONTRACT_ADDRESS;
process.env.SEPOLIA_CHAIN_ID = '11155111';
process.env.DISABLE_RATE_LIMIT = 'true';

const abiJson = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), 'frontend/src/contracts/FairLock.json'), 'utf8')
);
const fairLockIface = new ethers.Interface(abiJson.abi);

// Programmable Ethereum JSON-RPC test node serving real ethers.js receipt & log formats
const receipts = new Map<string, Record<string, unknown>>();
let rpcServer: http.Server;
let apiServer: http.Server;
let apiBase = '';
let mockOnChainAdmin = '';
let mockAllowSelfLock = true;

function makeTxHash(seed: string): string {
  return ethers.keccak256(ethers.toUtf8Bytes(seed));
}

function registerEventReceipt(
  txHash: string,
  eventName: string,
  args: unknown[],
  options: { status?: string; to?: string } = {}
) {
  const fragment = fairLockIface.getEvent(eventName)!;
  const encoded = fairLockIface.encodeEventLog(fragment, args);
  const to = options.to ?? CONTRACT_ADDRESS;

  receipts.set(txHash.toLowerCase(), {
    transactionHash: txHash,
    transactionIndex: '0x0',
    blockHash: makeTxHash(`block-${txHash}`),
    blockNumber: '0x100',
    from: '0x0000000000000000000000000000000000000000',
    to,
    cumulativeGasUsed: '0x5208',
    gasUsed: '0x5208',
    effectiveGasPrice: '0x3b9aca00',
    contractAddress: null,
    logs: [
      {
        blockNumber: '0x100',
        blockHash: makeTxHash(`block-${txHash}`),
        transactionIndex: '0x0',
        removed: false,
        address: to,
        data: encoded.data,
        topics: encoded.topics,
        transactionHash: txHash,
        logIndex: '0x0',
      },
    ],
    logsBloom: '0x' + '00'.repeat(256),
    status: options.status ?? '0x1',
    type: '0x2',
  });
}

function registerMultiEventReceipt(
  txHash: string,
  events: Array<{ name: string; args: unknown[] }>,
  options: { status?: string; to?: string } = {}
) {
  const to = options.to ?? CONTRACT_ADDRESS;
  const logs = events.map((ev, index) => {
    const fragment = fairLockIface.getEvent(ev.name)!;
    const encoded = fairLockIface.encodeEventLog(fragment, ev.args);
    return {
      blockNumber: '0x105',
      blockHash: makeTxHash(`block-${txHash}`),
      transactionIndex: '0x0',
      removed: false,
      address: to,
      data: encoded.data,
      topics: encoded.topics,
      transactionHash: txHash,
      logIndex: `0x${index.toString(16)}`,
    };
  });

  receipts.set(txHash.toLowerCase(), {
    transactionHash: txHash,
    transactionIndex: '0x0',
    blockHash: makeTxHash(`block-${txHash}`),
    blockNumber: '0x105',
    from: '0x0000000000000000000000000000000000000000',
    to,
    cumulativeGasUsed: '0x5208',
    gasUsed: '0x5208',
    effectiveGasPrice: '0x3b9aca00',
    contractAddress: null,
    logs,
    logsBloom: '0x' + '00'.repeat(256),
    status: options.status ?? '0x1',
    type: '0x2',
  });
}

function registerDeployReceipt(txHash: string, contractAddress: string) {
  receipts.set(txHash.toLowerCase(), {
    transactionHash: txHash,
    transactionIndex: '0x0',
    blockHash: makeTxHash(`block-${txHash}`),
    blockNumber: '0xfe',
    from: mockOnChainAdmin || '0x0000000000000000000000000000000000000000',
    to: null,
    cumulativeGasUsed: '0x10000',
    gasUsed: '0x10000',
    effectiveGasPrice: '0x3b9aca00',
    contractAddress,
    logs: [],
    logsBloom: '0x' + '00'.repeat(256),
    status: '0x1',
    type: '0x2',
  });
}

async function apiReq(
  route: string,
  options: { method?: string; token?: string; body?: unknown; rawBody?: string } = {}
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;

  const res = await fetch(`${apiBase}${route}`, {
    method: options.method || 'GET',
    headers,
    body:
      options.rawBody !== undefined
        ? options.rawBody
        : options.body !== undefined
          ? JSON.stringify(options.body)
          : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, headers: res.headers, data };
}

async function signInWallet(wallet: ethers.HDNodeWallet) {
  const nonceRes = await apiReq(`/api/auth/nonce?address=${wallet.address}`);
  assert.equal(nonceRes.status, 200);
  const signature = await wallet.signMessage(nonceRes.data.message);
  const verifyRes = await apiReq('/api/auth/verify', {
    method: 'POST',
    body: { walletAddress: wallet.address, nonce: nonceRes.data.nonce, signature },
  });
  assert.equal(verifyRes.status, 200);
  return verifyRes.data as { token: string; user: { walletAddress: string; honestDealsCount: number } };
}

before(async () => {
  rpcServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const parsed = JSON.parse(raw || '{}');
      const items = Array.isArray(parsed) ? parsed : [parsed];
      const replies = items.map((item: { id: number; method: string; params?: unknown[] }) => {
        if (item.method === 'eth_chainId') {
          return { jsonrpc: '2.0', id: item.id, result: '0xaa36a7' };
        }
        if (item.method === 'eth_blockNumber') {
          return { jsonrpc: '2.0', id: item.id, result: '0x120' };
        }
        if (item.method === 'eth_getBalance') {
          return { jsonrpc: '2.0', id: item.id, result: '0x0' };
        }
        if (item.method === 'eth_getLogs') {
          return { jsonrpc: '2.0', id: item.id, result: [] };
        }
        if (item.method === 'eth_getCode') {
          const addr = String(item.params?.[0] || '').toLowerCase();
          return {
            jsonrpc: '2.0',
            id: item.id,
            result: addr === CONTRACT_ADDRESS.toLowerCase() ? '0x6080604052' : '0x',
          };
        }
        if (item.method === 'eth_call') {
          const callObj = (item.params?.[0] || {}) as { to?: string; data?: string };
          const dataHex = String(callObj.data || '').toLowerCase();
          const selector = dataHex.slice(0, 10);
          if (selector === fairLockIface.getFunction('admin')!.selector.toLowerCase()) {
            return {
              jsonrpc: '2.0',
              id: item.id,
              result: fairLockIface.encodeFunctionResult('admin', [
                mockOnChainAdmin || ethers.ZeroAddress,
              ]),
            };
          }
          if (selector === fairLockIface.getFunction('allowSelfLock')!.selector.toLowerCase()) {
            return {
              jsonrpc: '2.0',
              id: item.id,
              result: fairLockIface.encodeFunctionResult('allowSelfLock', [mockAllowSelfLock]),
            };
          }
          if (selector === fairLockIface.getFunction('charityAddress')!.selector.toLowerCase()) {
            return {
              jsonrpc: '2.0',
              id: item.id,
              result: fairLockIface.encodeFunctionResult('charityAddress', [CHARITY_ADDRESS]),
            };
          }
          if (selector === fairLockIface.getFunction('dealCount')!.selector.toLowerCase()) {
            return {
              jsonrpc: '2.0',
              id: item.id,
              result: fairLockIface.encodeFunctionResult('dealCount', [2n]),
            };
          }
        }
        if (item.method === 'eth_getTransactionReceipt') {
          const hash = String(item.params?.[0] || '').toLowerCase();
          return { jsonrpc: '2.0', id: item.id, result: receipts.get(hash) ?? null };
        }
        return { jsonrpc: '2.0', id: item.id, result: null };
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(Array.isArray(parsed) ? replies : replies[0]));
    });
  });

  await new Promise<void>((resolve) => rpcServer.listen(0, '127.0.0.1', resolve));
  const rpcPort = (rpcServer.address() as AddressInfo).port;
  process.env.SEPOLIA_RPC_URL = `http://127.0.0.1:${rpcPort}`;

  const { createApiApp } = await import('../app.ts');
  const { dbReady } = await import('../db.ts');
  await dbReady;

  const app = createApiApp();
  apiServer = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => apiServer.once('listening', resolve));
  const apiPort = (apiServer.address() as AddressInfo).port;
  apiBase = `http://127.0.0.1:${apiPort}`;
});

after(async () => {
  await new Promise<void>((resolve) => apiServer?.close(() => resolve()));
  await new Promise<void>((resolve) => rpcServer?.close(() => resolve()));
});

describe('FairLock Backend Security, Privacy & Verified Blockchain Lifecycle', () => {
  const clientWallet = ethers.Wallet.createRandom();
  const workerWallet = ethers.Wallet.createRandom();
  const outsiderWallet = ethers.Wallet.createRandom();
  const adminWallet = ethers.Wallet.createRandom();

  it('returns healthy status, security headers, and 400 on malformed JSON', async () => {
    const health = await apiReq('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.status, 'ok');
    assert.equal(health.data.chainId, 11155111);
    assert.equal(health.data.database, undefined);
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(health.headers.get('x-powered-by'), null);

    // Untrusted cross-origin requests must not receive Access-Control-Allow-Origin
    const evilOriginRes = await fetch(`${apiBase}/api/health`, {
      headers: { Origin: 'https://untrusted.example' },
    });
    assert.equal(evilOriginRes.headers.get('access-control-allow-origin'), null);

    // Public blockchain endpoint must not leak source code, ABI JSON, charity address, or other users' logs
    const bcRes = await apiReq('/api/stats/blockchain');
    assert.equal(bcRes.status, 200);
    assert.equal(bcRes.data.sourceCode, undefined);
    assert.equal(bcRes.data.abi, undefined);
    assert.equal(bcRes.data.charityAddress, undefined);
    assert.equal(bcRes.data.recordedTransactions, undefined);
    assert.deepEqual(bcRes.data.userTransactions, []);

    const badJson = await apiReq('/api/auth/verify', { method: 'POST', rawBody: '{invalid-json' });
    assert.equal(badJson.status, 400);
    assert.match(badJson.data.error, /Invalid JSON/i);
  });

  it('blocks forged signatures, wrong-wallet nonces, and concurrent replay races', async () => {
    const nonceRes = await apiReq(`/api/auth/nonce?address=${clientWallet.address}`);
    assert.equal(nonceRes.status, 200);
    assert.match(nonceRes.data.message, /Chain ID: 11155111/);
    assert.match(nonceRes.data.message, /does NOT spend gas/i);

    // Attacker signs victim's nonce with attacker's key -> 401
    const forgedSig = await outsiderWallet.signMessage(nonceRes.data.message);
    const forged = await apiReq('/api/auth/verify', {
      method: 'POST',
      body: {
        walletAddress: clientWallet.address,
        nonce: nonceRes.data.nonce,
        signature: forgedSig,
      },
    });
    assert.equal(forged.status, 401);

    // Concurrent replay race with genuine signature -> exactly ONE succeeds, ONE fails!
    const genuineSig = await clientWallet.signMessage(nonceRes.data.message);
    const [r1, r2] = await Promise.all([
      apiReq('/api/auth/verify', {
        method: 'POST',
        body: {
          walletAddress: clientWallet.address,
          nonce: nonceRes.data.nonce,
          signature: genuineSig,
        },
      }),
      apiReq('/api/auth/verify', {
        method: 'POST',
        body: {
          walletAddress: clientWallet.address,
          nonce: nonceRes.data.nonce,
          signature: genuineSig,
        },
      }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [200, 401]);
  });

  it('rejects reverted transactions, wrong-contract receipts, and tampered metadataHash', async () => {
    const clientAuth = await signInWallet(clientWallet);

    // 1. Reverted tx receipt -> 400
    const revertedHash = makeTxHash('reverted-create');
    const title = 'Build Web3 Portfolio';
    const desc = 'Responsive design + clean React code';
    const metaHash = ethers.keccak256(ethers.toUtf8Bytes(`${title}|${desc}`));
    registerEventReceipt(
      revertedHash,
      'DealCreated',
      [99n, clientWallet.address, ethers.parseEther('0.01'), 300n, metaHash],
      { status: '0x0' }
    );
    const revRes = await apiReq('/api/deals', {
      method: 'POST',
      token: clientAuth.token,
      body: { title, description: desc, category: 'Engineering', txHashCreate: revertedHash },
    });
    assert.equal(revRes.status, 400);
    assert.match(revRes.data.error, /reverted/i);

    // 2. Wrong contract address -> 400
    const wrongContractHash = makeTxHash('wrong-contract-create');
    registerEventReceipt(
      wrongContractHash,
      'DealCreated',
      [100n, clientWallet.address, ethers.parseEther('0.01'), 300n, metaHash],
      { to: WRONG_CONTRACT }
    );
    const wrongRes = await apiReq('/api/deals', {
      method: 'POST',
      token: clientAuth.token,
      body: { title, description: desc, category: 'Engineering', txHashCreate: wrongContractHash },
    });
    assert.equal(wrongRes.status, 400);
    assert.match(wrongRes.data.error, /verified FairLock smart contract/i);

    // 3. Tampered off-chain scope not matching on-chain metadataHash -> 400
    const tamperedHash = makeTxHash('tampered-metadata');
    registerEventReceipt(tamperedHash, 'DealCreated', [
      101n,
      clientWallet.address,
      ethers.parseEther('0.01'),
      300n,
      metaHash,
    ]);
    const tamperRes = await apiReq('/api/deals', {
      method: 'POST',
      token: clientAuth.token,
      body: {
        title,
        description: 'DIFFERENT TAMPERED SCOPE',
        category: 'Engineering',
        txHashCreate: tamperedHash,
      },
    });
    assert.equal(tamperRes.status, 400);
    assert.match(tamperRes.data.error, /metadataHash/i);
  });

  it('executes full verified Create -> Join -> Submit -> Private Chat -> Approve lifecycle with idempotency & participant-only privacy', async () => {
    const clientAuth = await signInWallet(clientWallet);
    const workerAuth = await signInWallet(workerWallet);
    const outsiderAuth = await signInWallet(outsiderWallet);

    const title = 'Audit Solidity Smart Contract';
    const desc = 'Full line-by-line review of FairLock.sol';
    const metaHash = ethers.keccak256(ethers.toUtf8Bytes(`${title}|${desc}`));
    const createTx = makeTxHash('deal-1-create');

    registerEventReceipt(createTx, 'DealCreated', [
      1n,
      clientWallet.address,
      ethers.parseEther('0.05'),
      600n,
      metaHash,
    ]);

    // Create deal
    const created = await apiReq('/api/deals', {
      method: 'POST',
      token: clientAuth.token,
      body: { title, description: desc, category: 'Smart Contracts', txHashCreate: createTx },
    });
    assert.equal(created.status, 201);
    const dealId = created.data.deal.id;

    // Idempotent retry of same createTx returns 200 without duplicating
    const createRetry = await apiReq('/api/deals', {
      method: 'POST',
      token: clientAuth.token,
      body: { title, description: desc, category: 'Smart Contracts', txHashCreate: createTx },
    });
    assert.equal(createRetry.status, 200);
    assert.equal(createRetry.data.deal.id, dealId);

    // Worker joins deal
    const joinTx = makeTxHash('deal-1-join');
    const futureDeadline = BigInt(Math.floor(Date.now() / 1000) + 600);
    registerEventReceipt(joinTx, 'DealJoined', [
      1n,
      workerWallet.address,
      ethers.parseEther('0.05'),
      futureDeadline,
    ]);

    const joined = await apiReq(`/api/deals/${dealId}/join`, {
      method: 'PATCH',
      token: workerAuth.token,
      body: { txHashJoin: joinTx },
    });
    assert.equal(joined.status, 200);
    assert.equal(joined.data.deal.status, 'ACTIVE');

    // Worker submits deliverable with private URL; unsafe javascript: URL must be blocked
    const badUrl = await apiReq(`/api/deals/${dealId}/submit`, {
      method: 'PATCH',
      token: workerAuth.token,
      body: {
        deliverableUrl: 'javascript:alert(1)',
        deliverableNotes: 'xss attempt',
        txHash: makeTxHash('xss'),
      },
    });
    assert.equal(badUrl.status, 400);

    const deliverableUrl = 'https://github.com/fairlock/private-audit-report';
    const deliverableHash = ethers.keccak256(ethers.toUtf8Bytes(deliverableUrl));
    const submitTx = makeTxHash('deal-1-submit');
    registerEventReceipt(submitTx, 'WorkSubmitted', [1n, workerWallet.address, deliverableHash]);

    const submitted = await apiReq(`/api/deals/${dealId}/submit`, {
      method: 'PATCH',
      token: workerAuth.token,
      body: { deliverableUrl, deliverableNotes: 'Audit complete', txHash: submitTx },
    });
    assert.equal(submitted.status, 200);
    assert.equal(submitted.data.deal.status, 'SUBMITTED');

    // Private chat: participant can post & read; outsider gets 403 and redacted deal view!
    const msgPost = await apiReq(`/api/deals/${dealId}/messages`, {
      method: 'POST',
      token: workerAuth.token,
      body: { content: 'Private handoff credentials link is ready.' },
    });
    assert.equal(msgPost.status, 201);

    const outsiderChatRead = await apiReq(`/api/deals/${dealId}/messages`, {
      token: outsiderAuth.token,
    });
    assert.equal(outsiderChatRead.status, 403);

    const outsiderChatPost = await apiReq(`/api/deals/${dealId}/messages`, {
      method: 'POST',
      token: outsiderAuth.token,
      body: { content: 'Trying to spy' },
    });
    assert.equal(outsiderChatPost.status, 403);

    const outsiderDealView = await apiReq(`/api/deals/${dealId}`, { token: outsiderAuth.token });
    assert.equal(outsiderDealView.status, 200);
    assert.equal(outsiderDealView.data.deal.deliverableUrl, null);
    assert.equal(outsiderDealView.data.deal.deliverableNotes, null);
    assert.equal(outsiderDealView.data.deal.deliverableHash, null);
    assert.equal(outsiderDealView.data.deal.metadataHash, '');
    assert.deepEqual(outsiderDealView.data.messages, []);
    assert.deepEqual(outsiderDealView.data.activityLogs, []);

    const clientDealView = await apiReq(`/api/deals/${dealId}`, { token: clientAuth.token });
    assert.equal(clientDealView.data.deal.deliverableUrl, deliverableUrl);
    assert.equal(clientDealView.data.messages.length, 1);
    assert.ok(clientDealView.data.activityLogs.length >= 3);

    // Client approves work; idempotent retry does NOT double-increment honestDealsCount
    const approveTx = makeTxHash('deal-1-approve');
    registerEventReceipt(approveTx, 'DealCompleted', [
      1n,
      clientWallet.address,
      workerWallet.address,
      ethers.parseEther('0.10'),
      ethers.parseEther('0.05'),
    ]);

    const approved = await apiReq(`/api/deals/${dealId}/approve`, {
      method: 'PATCH',
      token: clientAuth.token,
      body: { txHashSettle: approveTx },
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.data.deal.status, 'COMPLETED');
    assert.equal(approved.data.deal.clientProfile.honestDealsCount, 1);
    assert.equal(approved.data.deal.workerProfile.honestDealsCount, 1);

    const approveRetry = await apiReq(`/api/deals/${dealId}/approve`, {
      method: 'PATCH',
      token: clientAuth.token,
      body: { txHashSettle: approveTx },
    });
    assert.equal(approveRetry.status, 200);
    assert.equal(approveRetry.data.deal.clientProfile.honestDealsCount, 1);
    assert.equal(approveRetry.data.deal.workerProfile.honestDealsCount, 1);
  });

  it('supports real non-wallet accounts, Standard Escrow multi-user lifecycle, privacy isolation, and later MetaMask wallet linking', async () => {
    // 1. Register two real accounts without any crypto wallet
    const regClient = await apiReq('/api/auth/register', {
      method: 'POST',
      body: {
        username: 'priya.client',
        displayName: 'Priya Sharma',
        password: 'StrongPassword123!',
      },
    });
    assert.equal(regClient.status, 201);
    assert.equal(regClient.data.user.hasWallet, false);
    assert.equal(regClient.data.user.walletAddress, null);
    assert.equal(regClient.data.user.username, 'priya.client');
    assert.equal(regClient.data.user.password_hash, undefined);

    const regWorker = await apiReq('/api/auth/register', {
      method: 'POST',
      body: {
        username: 'rohan.worker',
        displayName: 'Rohan Verma',
        password: 'AnotherStrongPassword123!',
      },
    });
    assert.equal(regWorker.status, 201);
    assert.equal(regWorker.data.user.hasWallet, false);

    // Wrong password rejected with 401; valid password returns 200
    const badLogin = await apiReq('/api/auth/login', {
      method: 'POST',
      body: { username: 'priya.client', password: 'WrongPassword!' },
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await apiReq('/api/auth/login', {
      method: 'POST',
      body: { username: 'priya.client', password: 'StrongPassword123!' },
    });
    assert.equal(goodLogin.status, 200);
    const clientToken = goodLogin.data.token as string;
    const workerToken = regWorker.data.token as string;

    // 2. Non-wallet user creates a real Standard Escrow deal (zero fake tx hashes)
    const created = await apiReq('/api/deals', {
      method: 'POST',
      token: clientToken,
      body: {
        settlementMode: 'STANDARD',
        title: 'Landing Page UI Polish',
        description: 'Deliver responsive React landing page components.',
        category: 'Design',
        amountEth: 0.02,
        durationSeconds: 300,
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.deal.settlementMode, 'STANDARD');
    assert.equal(created.data.deal.onChainDealId, null);
    assert.equal(created.data.deal.txHashCreate, null);
    assert.equal(created.data.deal.clientProfile.displayName, 'Priya Sharma');
    const dealId = created.data.deal.id as string;

    // Client cannot join their own deal
    const selfJoin = await apiReq(`/api/deals/${dealId}/join`, {
      method: 'PATCH',
      token: clientToken,
    });
    assert.equal(selfJoin.status, 400);

    // 3. Another real non-wallet user joins as worker
    const joined = await apiReq(`/api/deals/${dealId}/join`, {
      method: 'PATCH',
      token: workerToken,
    });
    assert.equal(joined.status, 200);
    assert.equal(joined.data.deal.status, 'ACTIVE');
    assert.equal(joined.data.deal.workerProfile.displayName, 'Rohan Verma');

    // 4. Worker submits deliverable (javascript: rejected, https:// accepted)
    const xssSubmit = await apiReq(`/api/deals/${dealId}/submit`, {
      method: 'PATCH',
      token: workerToken,
      body: { deliverableUrl: 'javascript:alert(1)', deliverableNotes: 'bad' },
    });
    assert.equal(xssSubmit.status, 400);

    const submitted = await apiReq(`/api/deals/${dealId}/submit`, {
      method: 'PATCH',
      token: workerToken,
      body: {
        deliverableUrl: 'https://figma.com/file/fairlock-landing',
        deliverableNotes: 'Ready for review',
      },
    });
    assert.equal(submitted.status, 200);
    assert.equal(submitted.data.deal.status, 'SUBMITTED');

    // 5. Private chat works for both non-wallet participants; outsider gets 403 & redacted deal view
    const chatRes = await apiReq(`/api/deals/${dealId}/messages`, {
      method: 'POST',
      token: workerToken,
      body: { content: 'Design files uploaded for review.' },
    });
    assert.equal(chatRes.status, 201);

    const outsiderAuth = await signInWallet(outsiderWallet);
    const outsiderMsgs = await apiReq(`/api/deals/${dealId}/messages`, {
      token: outsiderAuth.token,
    });
    assert.equal(outsiderMsgs.status, 403);

    const outsiderDeal = await apiReq(`/api/deals/${dealId}`, { token: outsiderAuth.token });
    assert.equal(outsiderDeal.status, 200);
    assert.equal(outsiderDeal.data.deal.deliverableUrl, null);
    assert.deepEqual(outsiderDeal.data.messages, []);

    // 6. Client approves -> increments real honestDealsCount for both accounts (idempotent)
    const approved = await apiReq(`/api/deals/${dealId}/approve`, {
      method: 'PATCH',
      token: clientToken,
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.data.deal.status, 'COMPLETED');
    assert.equal(approved.data.deal.clientProfile.honestDealsCount, 1);
    assert.equal(approved.data.deal.workerProfile.honestDealsCount, 1);

    // 7. Non-wallet account can optionally link a MetaMask wallet later via EIP-191 signature
    const linkWallet = ethers.Wallet.createRandom();
    const nonceRes = await apiReq(`/api/auth/nonce?address=${linkWallet.address}`);
    assert.equal(nonceRes.status, 200);
    const sig = await linkWallet.signMessage(nonceRes.data.message);

    const linked = await apiReq('/api/auth/link-wallet', {
      method: 'POST',
      token: clientToken,
      body: {
        walletAddress: linkWallet.address,
        nonce: nonceRes.data.nonce,
        signature: sig,
      },
    });
    assert.equal(linked.status, 200);
    assert.equal(linked.data.user.hasWallet, true);
    assert.equal(linked.data.user.walletAddress.toLowerCase(), linkWallet.address.toLowerCase());
    assert.equal(linked.data.user.honestDealsCount, 1);

    // Another user cannot steal an already-linked wallet -> 409
    const nonceRes2 = await apiReq(`/api/auth/nonce?address=${linkWallet.address}`);
    const sig2 = await linkWallet.signMessage(nonceRes2.data.message);
    const duplicateLink = await apiReq('/api/auth/link-wallet', {
      method: 'POST',
      token: workerToken,
      body: {
        walletAddress: linkWallet.address,
        nonce: nonceRes2.data.nonce,
        signature: sig2,
      },
    });
    assert.equal(duplicateLink.status, 409);
  });

  it('registers verified Sepolia contract for admin only and executes single-wallet Create -> Lock -> Admin Approve', async () => {
    mockOnChainAdmin = adminWallet.address;
    mockAllowSelfLock = true;

    const adminAuth = await signInWallet(adminWallet);
    const outsiderAuth = await signInWallet(outsiderWallet);

    const deployTx = makeTxHash('deploy-single-wallet-contract');
    registerDeployReceipt(deployTx, CONTRACT_ADDRESS);

    // 1. Address with no deployed bytecode -> 400
    const noCodeRes = await apiReq('/api/stats/contract', {
      method: 'POST',
      token: adminAuth.token,
      body: { contractAddress: NO_CODE_ADDRESS },
    });
    assert.equal(noCodeRes.status, 400);
    assert.match(noCodeRes.data.error, /No smart contract bytecode/i);

    // 2. Non-admin wallet trying to register contract -> 400
    const nonAdminRes = await apiReq('/api/stats/contract', {
      method: 'POST',
      token: outsiderAuth.token,
      body: { contractAddress: CONTRACT_ADDRESS, deploymentTxHash: deployTx },
    });
    assert.equal(nonAdminRes.status, 400);
    assert.match(nonAdminRes.data.error, /not the admin/i);

    // 3. Real on-chain admin wallet registers contract cleanly -> 200
    const regRes = await apiReq('/api/stats/contract', {
      method: 'POST',
      token: adminAuth.token,
      body: { contractAddress: CONTRACT_ADDRESS, deploymentTxHash: deployTx },
    });
    assert.equal(regRes.status, 200);
    assert.equal(regRes.data.contract.contractAddress.toLowerCase(), CONTRACT_ADDRESS.toLowerCase());
    assert.equal(regRes.data.contract.adminAddress.toLowerCase(), adminWallet.address.toLowerCase());
    assert.equal(regRes.data.contract.allowSelfLock, true);

    // Public summary now exposes deployment metadata
    const summaryRes = await apiReq('/api/stats/summary');
    assert.equal(summaryRes.status, 200);
    assert.equal(summaryRes.data.allowSelfLock, true);
    assert.equal(summaryRes.data.adminAddress.toLowerCase(), adminWallet.address.toLowerCase());
    assert.equal(summaryRes.data.deploymentTxHash, deployTx);

    // 4. Single-wallet lifecycle: same wallet creates Deal #2 -> locks Deal #2 -> Admin approves Deal #2
    const title = 'Single Wallet Sepolia Demo';
    const desc = 'Created, locked, and admin-approved with one wallet';
    const metaHash = ethers.keccak256(ethers.toUtf8Bytes(`${title}|${desc}`));
    const createTx = makeTxHash('deal-2-create');
    registerEventReceipt(createTx, 'DealCreated', [
      2n,
      adminWallet.address,
      ethers.parseEther('0.0001'),
      300n,
      metaHash,
    ]);

    const created = await apiReq('/api/deals', {
      method: 'POST',
      token: adminAuth.token,
      body: { title, description: desc, category: 'Smart Contracts', txHashCreate: createTx },
    });
    assert.equal(created.status, 201);
    const dealId = created.data.deal.id as string;

    const joinTx = makeTxHash('deal-2-self-lock');
    const futureDeadline = BigInt(Math.floor(Date.now() / 1000) + 300);
    registerEventReceipt(joinTx, 'DealJoined', [
      2n,
      adminWallet.address,
      ethers.parseEther('0.0001'),
      futureDeadline,
    ]);

    const locked = await apiReq(`/api/deals/${dealId}/join`, {
      method: 'PATCH',
      token: adminAuth.token,
      body: { txHashJoin: joinTx },
    });
    assert.equal(locked.status, 200);
    assert.equal(locked.data.deal.status, 'ACTIVE');
    assert.equal(
      locked.data.deal.workerAddress.toLowerCase(),
      adminWallet.address.toLowerCase()
    );

    const adminApproveTx = makeTxHash('deal-2-admin-approve');
    registerMultiEventReceipt(adminApproveTx, [
      { name: 'DealApprovedByAdmin', args: [2n, adminWallet.address] },
      {
        name: 'DealCompleted',
        args: [
          2n,
          adminWallet.address,
          adminWallet.address,
          ethers.parseEther('0.0002'),
          ethers.parseEther('0.0001'),
        ],
      },
    ]);

    const approved = await apiReq(`/api/deals/${dealId}/approve`, {
      method: 'PATCH',
      token: adminAuth.token,
      body: { txHashSettle: adminApproveTx },
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.data.deal.status, 'COMPLETED');
    assert.equal(approved.data.deal.txHashSettle, adminApproveTx);
    // Same wallet as both client and worker must increment honestDealsCount by 1, NOT 2
    assert.equal(approved.data.deal.clientProfile.honestDealsCount, 1);
    assert.equal(approved.data.deal.workerProfile.honestDealsCount, 1);
  });

  it('supports gas-free User Create & Lock -> Admin Pending Queue -> Admin Sepolia Verification', async () => {
    mockOnChainAdmin = adminWallet.address;
    const adminAuth = await signInWallet(adminWallet);
    const outsiderAuth = await signInWallet(outsiderWallet);

    // 1. User registers with no crypto wallet at all
    const userReg = await apiReq('/api/auth/register', {
      method: 'POST',
      body: {
        username: 'ananya.user',
        displayName: 'Ananya Patil',
        password: 'StrongUserPassword123!',
      },
    });
    assert.equal(userReg.status, 201);
    const userToken = userReg.data.token as string;

    // 2. User creates a deal at $0 gas (no Sepolia ETH / no wallet)
    const created = await apiReq('/api/deals', {
      method: 'POST',
      token: userToken,
      body: {
        settlementMode: 'STANDARD',
        title: 'Gas-Free UI Design Deal',
        description: 'Created and locked with zero Sepolia ETH.',
        category: 'Design',
        amountEth: 0.0005,
        durationSeconds: 300,
      },
    });
    assert.equal(created.status, 201);
    const dealId = created.data.deal.id as string;
    const metadataHash = created.data.deal.metadataHash as string;
    assert.equal(created.data.deal.status, 'OPEN');

    // 3. User locks the deal at $0 gas -> enters Admin pending verification queue
    const locked = await apiReq(`/api/deals/${dealId}/lock`, {
      method: 'PATCH',
      token: userToken,
    });
    assert.equal(locked.status, 200);
    assert.equal(locked.data.deal.status, 'ACTIVE');

    const pendingQueue = await apiReq('/api/deals?filter=pending_verification');
    assert.equal(pendingQueue.status, 200);
    assert.ok(pendingQueue.data.deals.some((d: { id: string }) => d.id === dealId));

    // 4. Non-admin wallet blocked from verifying -> 403
    const verifyTx = makeTxHash('admin-verify-deal-1');
    const dealRefHash = ethers.keccak256(ethers.toUtf8Bytes(dealId));
    registerEventReceipt(verifyTx, 'DealVerifiedByAdmin', [
      1n,
      adminWallet.address,
      dealRefHash,
      metadataHash,
      ethers.parseEther('0.0005'),
      300n,
      BigInt(Math.floor(Date.now() / 1000)),
    ]);

    const nonAdminVerify = await apiReq(`/api/deals/${dealId}/admin-verify`, {
      method: 'PATCH',
      token: outsiderAuth.token,
      body: { txHashVerify: verifyTx },
    });
    assert.equal(nonAdminVerify.status, 403);

    // 5. Admin verifies locked deal on Sepolia (zero ETH locked) -> 200
    const verified = await apiReq(`/api/deals/${dealId}/admin-verify`, {
      method: 'PATCH',
      token: adminAuth.token,
      body: { txHashVerify: verifyTx },
    });
    assert.equal(verified.status, 200);
    assert.equal(verified.data.deal.status, 'COMPLETED');
    assert.equal(verified.data.deal.txHashVerify, verifyTx);
    assert.equal(
      verified.data.deal.contractAddress.toLowerCase(),
      CONTRACT_ADDRESS.toLowerCase()
    );
    assert.equal(verified.data.deal.clientProfile.honestDealsCount, 1);

    // 6. Deal leaves pending queue and appears in verified list
    const pendingAfter = await apiReq('/api/deals?filter=pending_verification');
    assert.ok(!pendingAfter.data.deals.some((d: { id: string }) => d.id === dealId));

    const verifiedList = await apiReq('/api/deals?filter=verified');
    assert.ok(verifiedList.data.deals.some((d: { id: string }) => d.id === dealId));
  });
});

