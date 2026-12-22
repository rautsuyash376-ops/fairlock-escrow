# FairLock — Ethereum Double-Deposit ETH Escrow

**Live App:** [https://fairlock-rouge.vercel.app](https://fairlock-rouge.vercel.app)

FairLock is a zero-fee, judge-free Web3 escrow application built on **Ethereum Sepolia**. Both the client and worker lock refundable native ETH honesty deposits directly inside `FairLock.sol` via MetaMask—eliminating 20% platform fees and biased arbitrators.

## Project Structure (Clean 3-Layer Architecture)
```text
├── blockchain/
│   ├── contracts/FairLock.sol      # Native ETH Double-Deposit Escrow (Solidity ^0.8.20)
│   ├── scripts/deploy.js           # Deploys to Sepolia, exports ABI, verifies on Etherscan
│   ├── test/FairLock.test.js       # Hardhat unit & security tests
│   └── hardhat.config.js           # Ethereum Sepolia (11155111) + Etherscan verification
├── backend/
│   ├── app.ts                      # Hardened Express API (CORS, headers, rate limits)
│   ├── db.ts                       # PostgreSQL (Render) + automatic SQLite local fallback
│   ├── services/blockchain.ts      # Server-side Sepolia RPC receipt & event verification
│   ├── middleware/auth.ts          # Cryptographic HMAC Bearer session tokens
│   └── controllers/                # EIP-191 MetaMask auth, verified deals, blockchain info
├── frontend/
│   └── src/
│       ├── services/web3.ts        # Ethers.js v6 MetaMask integration + Sepolia network guard
│       ├── pages/                  # Landing, Deals, Create Deal, Deal Room, Blockchain Details
│       └── components/             # Hamburger Navbar, AuthModal, TxStatusModal, ReceiptModal
├── server.ts                       # Unified production + dev full-stack entry point
└── render.yaml                     # One-click Render Web Service + PostgreSQL blueprint
```

---

## Step 1: Deploy & Verify `FairLock.sol` on Ethereum Sepolia

1. Get free **Sepolia test ETH** for your MetaMask deployer account from a Sepolia faucet (e.g. Google Cloud Web3 Faucet or Alchemy Sepolia Faucet).
2. Create a free Etherscan API key at `https://etherscan.io/apis` (for contract source verification).
3. Create a local `/blockchain/.env` file (ignored by `.gitignore` — never commit it) and set `SEPOLIA_RPC_URL`, `DEPLOYER_PRIVATE_KEY`, `ETHERSCAN_API_KEY`, and `CHARITY_ADDRESS`.
4. Compile, test, and deploy to Sepolia:
   ```bash
   cd blockchain
   npm install
   npm test
   npm run deploy:sepolia
   ```
5. The deploy script automatically:
   - Prints your **Contract Address**, **Deployment Transaction Hash**, and **Etherscan Link**.
   - Exports the ABI and metadata into `frontend/src/contracts/`.
   - Verifies `FairLock.sol` source code on Sepolia Etherscan.

---

## Step 2: Deploy Independently to Render (Works with Laptop Off)

1. Push this repository to GitHub (make sure `.env` is ignored and no private keys are committed).
2. Go to [Render](https://render.com) → **New +** → **Blueprint** → select your GitHub repository.
3. Render automatically reads `render.yaml` and creates:
   - `fairlock-web3` (Node.js full-stack service serving both React frontend and Express API)
   - `fairlock-db` (Managed PostgreSQL database injected via `DATABASE_URL`)
4. In the Render dashboard environment variables for `fairlock-web3`, fill in the values printed by Step 1:
   - `SEPOLIA_RPC_URL` (your Alchemy/Infura/PublicNode Sepolia RPC URL)
   - `FAIRLOCK_CONTRACT_ADDRESS`
   - `FAIRLOCK_DEPLOY_TX_HASH`
   - `FAIRLOCK_DEPLOY_BLOCK`
   - `VITE_FAIRLOCK_CONTRACT_ADDRESS` (same contract address)
   - `ALLOWED_ORIGINS` (your Render URL, e.g. `https://fairlock-web3.onrender.com`)
5. Click **Apply / Deploy**. Once live, open `https://your-app.onrender.com/blockchain` to verify everything works independently of your laptop.

---

## Local Development

```bash
npm install
npm run dev
```
The app runs on `http://localhost:3000`. When `DATABASE_URL` is not set, it automatically uses local SQLite (`backend/fairlock.db`).
