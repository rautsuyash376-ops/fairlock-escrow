import React, { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Loader2,
  Shield,
  Shuffle,
  Wallet,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { useUIMode } from '../context/UIModeContext';
import { isRunningInIframe } from '../services/web3';

const SAMPLE_FIRST_NAMES = [
  'Aarav',
  'Priya',
  'Rohan',
  'Ananya',
  'Kabir',
  'Meera',
  'Vikram',
  'Neha',
  'Arjun',
  'Kavya',
];

const SAMPLE_LAST_NAMES = [
  'Sharma',
  'Patel',
  'Verma',
  'Nair',
  'Kulkarni',
  'Desai',
  'Joshi',
  'Mehta',
  'Reddy',
  'Iyer',
];

function generateRandomPassword(length = 12): string {
  const charset = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%';
  const bytes = new Uint32Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => charset[b % charset.length]).join('');
}

function generateRandomUserDraft() {
  const first = SAMPLE_FIRST_NAMES[Math.floor(Math.random() * SAMPLE_FIRST_NAMES.length)];
  const last = SAMPLE_LAST_NAMES[Math.floor(Math.random() * SAMPLE_LAST_NAMES.length)];
  const num = Math.floor(100 + Math.random() * 900);
  const username = `${first.toLowerCase()}.${last.toLowerCase()}${num}`.slice(0, 24);
  return {
    displayName: `${first} ${last}`,
    username,
    password: generateRandomPassword(12),
  };
}

export function AuthModal() {
  const {
    user,
    hasWallet,
    authModalOpen,
    closeAuthModal,
    connectAndSignIn,
    registerWithAccount,
    loginWithAccount,
    linkMetaMaskWallet,
    isMetaMaskInstalled,
    recheckWalletProvider,
    isBusy,
    authStepMessage,
    contractConfig,
  } = useAuth();
  const { toast } = useToast();
  const { isAdminMode } = useUIMode();

  const [accountMode, setAccountMode] = useState<'LOGIN' | 'REGISTER'>('REGISTER');
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [showGuide, setShowGuide] = useState(false);

  function fillRandomAccount() {
    const draft = generateRandomUserDraft();
    setDisplayName(draft.displayName);
    setUsername(draft.username);
    setPassword(draft.password);
    setError(null);
  }

  useEffect(() => {
    if (authModalOpen) {
      setError(null);
      if (isAdminMode) {
        recheckWalletProvider();
      } else {
        fillRandomAccount();
      }
    }
  }, [authModalOpen, isAdminMode, recheckWalletProvider]);

  if (!authModalOpen) return null;

  const isLinkingExistingAccount = Boolean(isAdminMode && user && !hasWallet);

  async function handleWalletAuth(forceDirectSignIn = false) {
    setError(null);
    try {
      if (isLinkingExistingAccount && !forceDirectSignIn) {
        await linkMetaMaskWallet();
        toast({
          variant: 'success',
          title: 'MetaMask Wallet Connected',
          description: 'Your Admin wallet is verified on Ethereum Sepolia.',
        });
      } else {
        await connectAndSignIn();
        toast({
          variant: 'success',
          title: 'Signed In with MetaMask',
          description: 'Wallet ownership verified with a gas-free signature.',
        });
      }
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function handleAccountSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      if (accountMode === 'REGISTER') {
        await registerWithAccount({
          username: username.trim(),
          displayName: displayName.trim() || username.trim(),
          password,
        });
        toast({
          variant: 'success',
          title: 'FairLock Account Created',
          description: 'You are signed in and ready to create or lock deals.',
        });
      } else {
        await loginWithAccount({ username: username.trim(), password });
        toast({
          variant: 'success',
          title: 'Welcome Back',
          description: 'Signed in to your FairLock account.',
        });
      }
      setPassword('');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl max-h-[92vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              {!isAdminMode
                ? 'Sign In to FairLock'
                : isLinkingExistingAccount
                  ? 'Connect Admin MetaMask Wallet'
                  : 'Admin Sign In'}
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              {!isAdminMode
                ? 'Sign in with your username and password to create and lock deals.'
                : isLinkingExistingAccount
                  ? `Connect MetaMask to verify locked deals on ${contractConfig.networkName}.`
                  : `Connect your Admin MetaMask wallet to verify deals on ${contractConfig.networkName}.`}
            </p>
          </div>
          <button
            type="button"
            onClick={closeAuthModal}
            disabled={isBusy}
            aria-label="Close modal"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {authStepMessage && (
          <div className="mt-4 flex items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-medium text-indigo-800">
            <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
            <span>{authStepMessage}</span>
          </div>
        )}

        {error && (
          <div className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
            {error}
          </div>
        )}

        {/* User Interface: Account Sign-In / Registration Only (No MetaMask / Wallet) */}
        {!isAdminMode ? (
          <form onSubmit={handleAccountSubmit} className="mt-5 space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-slate-900">
                  {accountMode === 'REGISTER' ? 'Create FairLock Account' : 'Sign In with Username'}
                </span>
                {accountMode === 'REGISTER' && (
                  <button
                    type="button"
                    onClick={fillRandomAccount}
                    className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] font-medium text-slate-600 hover:border-indigo-300 hover:text-indigo-700 cursor-pointer"
                  >
                    <Shuffle className="h-3 w-3" />
                    <span>Randomize</span>
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setAccountMode((prev) => (prev === 'REGISTER' ? 'LOGIN' : 'REGISTER'));
                  setError(null);
                }}
                className="font-medium text-indigo-600 hover:underline cursor-pointer"
              >
                {accountMode === 'REGISTER' ? 'Already have an account? Sign in' : 'Create new account'}
              </button>
            </div>

            {accountMode === 'REGISTER' && (
              <div>
                <label htmlFor="auth-display-name" className="block text-xs font-medium text-slate-700">
                  Full Name / Display Name
                </label>
                <input
                  id="auth-display-name"
                  type="text"
                  required
                  minLength={2}
                  maxLength={40}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="e.g. Priya Sharma"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
              </div>
            )}

            <div>
              <label htmlFor="auth-username" className="block text-xs font-medium text-slate-700">
                Username
              </label>
              <input
                id="auth-username"
                type="text"
                required
                minLength={3}
                maxLength={24}
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="e.g. priya.dev"
                className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <div>
              <label htmlFor="auth-password" className="block text-xs font-medium text-slate-700">
                Password
              </label>
              <input
                id="auth-password"
                type="password"
                required
                minLength={8}
                maxLength={128}
                autoComplete={accountMode === 'REGISTER' ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 8 characters"
                className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <button
              type="submit"
              disabled={isBusy}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-indigo-700 disabled:opacity-60 cursor-pointer"
            >
              {isBusy && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>{accountMode === 'REGISTER' ? 'Create Account' : 'Sign In'}</span>
            </button>

            <p className="text-[11px] text-slate-500">
              Create and lock deals for free — locked deals are sent to the Admin for verification
              on Ethereum Sepolia.
            </p>
          </form>
        ) : (
          /* Admin Interface: MetaMask Wallet Sign-In / Wallet Linking */
          <div className="mt-5 space-y-4">
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-slate-900">
                  {contractConfig.networkName} Wallet
                </p>
                <span className="text-[11px] font-medium text-emerald-700">$0 gas to sign in</span>
              </div>
              <p className="mt-1 text-xs text-slate-600">
                Sign a gas-free message in MetaMask to prove Admin wallet ownership and verify
                locked deals on Ethereum Sepolia.
              </p>

              <div className="mt-3.5">
                {isMetaMaskInstalled ? (
                  <div className="space-y-2">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleWalletAuth(false)}
                      className="flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-indigo-700 disabled:opacity-60 cursor-pointer"
                    >
                      {isBusy ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Wallet className="h-4 w-4" />
                      )}
                      <span>
                        {isBusy
                          ? 'Waiting for MetaMask...'
                          : isLinkingExistingAccount
                            ? 'Link MetaMask Wallet'
                            : 'Connect MetaMask Wallet'}
                      </span>
                    </button>
                    {isLinkingExistingAccount && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleWalletAuth(true)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
                      >
                        Sign in directly with MetaMask (separate Admin account)
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {isRunningInIframe() && (
                      <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
                        <p className="font-semibold">Open in a full browser tab to connect MetaMask</p>
                        <p className="mt-1 text-amber-900/90">
                          Browser extensions like MetaMask cannot inject into an embedded preview
                          frame. Open this app directly in a new tab and click Connect again.
                        </p>
                        <a
                          href={typeof window !== 'undefined' ? window.location.href : '#'}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-2.5 inline-flex items-center gap-1.5 rounded-md bg-amber-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-800"
                        >
                          <span>Open FairLock in New Tab</span>
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      </div>
                    )}

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const found = recheckWalletProvider();
                          if (!found) {
                            setError(
                              isRunningInIframe()
                                ? 'MetaMask is not available inside this preview frame. Open FairLock in a new browser tab first.'
                                : 'MetaMask was not detected yet. Make sure the extension is enabled and unlocked, then retry.'
                            );
                          } else {
                            setError(null);
                          }
                        }}
                        className="flex-1 rounded-lg bg-indigo-600 px-3.5 py-2.5 text-xs font-semibold text-white hover:bg-indigo-700 cursor-pointer"
                      >
                        Retry Detecting MetaMask
                      </button>
                      <a
                        href="https://metamask.io/download/"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-900 hover:bg-slate-50"
                      >
                        <span>Install MetaMask</span>
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Collapsible 3-step MetaMask Setup Guide */}
            <div className="border-t border-slate-100 pt-3">
              <button
                type="button"
                onClick={() => setShowGuide((prev) => !prev)}
                className="flex w-full items-center justify-between text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                <span>Need help setting up MetaMask? 3-step guide</span>
                {showGuide ? (
                  <ChevronUp className="h-4 w-4 text-slate-400" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-slate-400" />
                )}
              </button>

              {showGuide && (
                <ol className="mt-2.5 list-decimal space-y-1.5 pl-4 text-xs text-slate-600">
                  <li>
                    Install the{' '}
                    <a
                      href="https://metamask.io/download/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-medium text-indigo-600 hover:underline"
                    >
                      MetaMask browser extension
                    </a>{' '}
                    and create a wallet (keep your recovery phrase offline).
                  </li>
                  <li>
                    Switch MetaMask to <strong>Ethereum Sepolia</strong> (FairLock prompts you
                    automatically when you connect).
                  </li>
                  <li>
                    Claim Sepolia test ETH from a public faucet such as{' '}
                    <a
                      href="https://cloud.google.com/application/web3/faucet/ethereum/sepolia"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-medium text-indigo-600 hover:underline"
                    >
                      Google Cloud Sepolia Faucet
                    </a>
                    .
                  </li>
                </ol>
              )}
            </div>
          </div>
        )}

        <div className="mt-4 flex items-start gap-2 border-t border-slate-100 pt-3.5 text-xs text-slate-500">
          <Shield className="mt-0.5 h-4 w-4 text-emerald-600 shrink-0" />
          <span>
            {isAdminMode
              ? 'Privacy promise: FairLock never asks for your wallet recovery phrase, private key, or personal email address.'
              : 'Privacy promise: FairLock never asks for your personal email address or payment details.'}
          </span>
        </div>
      </div>
    </div>
  );
}
