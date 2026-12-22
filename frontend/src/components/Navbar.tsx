import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Blocks,
  FilePlus2,
  LayoutGrid,
  LogOut,
  Menu,
  Shield,
  ShieldCheck,
  UserRound,
  Wallet,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { useUIMode } from '../context/UIModeContext';
import { formatEth, shortAddress } from '../utils/format';

const ADMIN_NAV_ITEMS = [
  { to: '/admin', label: 'Admin Console', icon: Shield },
  { to: '/blockchain', label: 'Blockchain Details', icon: Blocks },
];

const USER_NAV_ITEMS = [
  { to: '/dashboard', label: 'Deals', icon: LayoutGrid },
  { to: '/create', label: 'Create Deal', icon: FilePlus2 },
];

export function Navbar() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { isAdminMode, setMode } = useUIMode();
  const {
    user,
    hasWallet,
    ethBalance,
    isCorrectNetwork,
    contractConfig,
    openAuthModal,
    switchNetwork,
    logout,
    isBusy,
  } = useAuth();
  const { toast } = useToast();
  const [drawerOpen, setDrawerOpen] = useState(false);

  const navItems = isAdminMode ? ADMIN_NAV_ITEMS : USER_NAV_ITEMS;

  const accountLabel = user
    ? user.username
      ? user.displayName
      : user.walletAddress
        ? shortAddress(user.walletAddress)
        : user.displayName
    : '';

  function handleSwitchMode(next: 'ADMIN' | 'USER') {
    setMode(next);
    setDrawerOpen(false);
    navigate(next === 'ADMIN' ? '/admin' : '/dashboard');
  }

  return (
    <>
      <header className="sticky top-0 z-40 border-b border-slate-200/80 bg-white/95 backdrop-blur-sm no-print">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
          {/* Left: Hamburger Button + Brand */}
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open navigation menu"
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-950 cursor-pointer"
            >
              <Menu className="h-5 w-5" />
            </button>

            <Link
              to={isAdminMode ? '/admin' : '/dashboard'}
              className="flex items-center gap-2 text-base font-semibold tracking-tight text-slate-900 whitespace-nowrap"
            >
              <svg
                width="22"
                height="22"
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden="true"
                className="shrink-0"
              >
                <rect width="24" height="24" rx="6" fill="#4F46E5" />
                <path
                  d="M8.5 11V9a3.5 3.5 0 0 1 7 0v2M7.5 11h9a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V12a1 1 0 0 1 1-1Z"
                  stroke="#FFFFFF"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span>FairLock</span>
              <span
                className={`text-[11px] font-medium px-1.5 py-0.5 rounded ${
                  isAdminMode
                    ? 'bg-indigo-50 text-indigo-700'
                    : 'bg-slate-100 text-slate-600'
                }`}
              >
                {isAdminMode ? 'Admin' : 'User'}
              </span>
            </Link>
          </div>

          {/* Center: Minimal Role-Specific Links */}
          <nav className="hidden md:flex items-center gap-7 text-sm font-medium">
            {navItems.map((item) => {
              const isActive =
                item.to === '/admin'
                  ? pathname === '/' || pathname.startsWith('/admin')
                  : item.to === '/dashboard'
                    ? pathname === '/' || pathname.startsWith('/dashboard')
                    : pathname.startsWith(item.to);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`transition-colors whitespace-nowrap ${
                    isActive
                      ? 'text-indigo-700 font-semibold'
                      : 'text-slate-600 hover:text-slate-950'
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>

          {/* Right: Role-Appropriate Auth Controls */}
          <div className="flex items-center gap-2 shrink-0">
            {!user ? (
              <button
                type="button"
                onClick={openAuthModal}
                className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-indigo-700 cursor-pointer whitespace-nowrap"
              >
                {isAdminMode ? (
                  <>
                    <Wallet className="h-4 w-4" />
                    <span>Connect Admin</span>
                  </>
                ) : (
                  <>
                    <UserRound className="h-4 w-4" />
                    <span>Sign In</span>
                  </>
                )}
              </button>
            ) : (
              <div className="flex items-center gap-2">
                {isAdminMode && hasWallet && !isCorrectNetwork && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={async () => {
                      try {
                        await switchNetwork();
                        toast({
                          variant: 'success',
                          title: 'Network Updated',
                          description: `Switched MetaMask to ${contractConfig.networkName}.`,
                        });
                      } catch (err) {
                        toast({
                          variant: 'error',
                          title: 'Switch Failed',
                          description: (err as Error).message,
                        });
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-100 cursor-pointer"
                  >
                    <AlertTriangle className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Switch to Sepolia</span>
                  </button>
                )}

                {isAdminMode && !hasWallet && (
                  <button
                    type="button"
                    onClick={openAuthModal}
                    className="hidden sm:inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                  >
                    <Wallet className="h-3.5 w-3.5" />
                    <span>Connect Wallet</span>
                  </button>
                )}

                <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-1.5 text-xs">
                  <span className="font-medium text-slate-900">{accountLabel}</span>
                  {isAdminMode && hasWallet && ethBalance !== null && (
                    <>
                      <span className="text-slate-300">·</span>
                      <span className="font-mono font-semibold text-indigo-700 tabular-nums">
                        {formatEth(ethBalance)}
                      </span>
                    </>
                  )}
                </div>

                <button
                  type="button"
                  onClick={logout}
                  title="Sign out"
                  aria-label="Sign out"
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-500 transition-colors hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 cursor-pointer"
                >
                  <LogOut className="h-4 w-4" />
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Slide-over Hamburger Menu with Admin / User Interface Switcher */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 flex no-print" role="dialog" aria-modal="true">
          <div
            className="fixed inset-0 bg-slate-900/25 backdrop-blur-[1px]"
            onClick={() => setDrawerOpen(false)}
          />
          <aside className="relative z-10 flex w-72 max-w-[85vw] flex-col bg-white shadow-xl border-r border-slate-200">
            <div className="flex h-16 items-center justify-between border-b border-slate-100 px-5">
              <span className="text-base font-semibold text-slate-900">FairLock Menu</span>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close navigation menu"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Interface Switcher */}
            <div className="border-b border-slate-100 p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Switch Interface
              </p>
              <div className="mt-2 space-y-1.5">
                <button
                  type="button"
                  onClick={() => handleSwitchMode('ADMIN')}
                  className={`flex w-full items-start gap-3 rounded-lg border p-2.5 text-left transition-colors cursor-pointer ${
                    isAdminMode
                      ? 'border-indigo-600 bg-indigo-50/60 text-indigo-900'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <Shield className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600" />
                  <div>
                    <p className="text-xs font-semibold">Admin Interface</p>
                    <p className="text-[11px] text-slate-500">
                      Verify locked deals on Ethereum Sepolia
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => handleSwitchMode('USER')}
                  className={`flex w-full items-start gap-3 rounded-lg border p-2.5 text-left transition-colors cursor-pointer ${
                    !isAdminMode
                      ? 'border-indigo-600 bg-indigo-50/60 text-indigo-900'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <UserRound className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                  <div>
                    <p className="text-xs font-semibold">User Interface</p>
                    <p className="text-[11px] text-slate-500">
                      Create &amp; lock deals ($0 gas, no Sepolia)
                    </p>
                  </div>
                </button>
              </div>
            </div>

            <nav className="flex-1 space-y-1 p-4">
              <p className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                {isAdminMode ? 'Admin Navigation' : 'User Navigation'}
              </p>
              {navItems.map((item) => {
                const Icon = item.icon;
                const isActive =
                  item.to === '/admin'
                    ? pathname === '/' || pathname.startsWith('/admin')
                    : item.to === '/dashboard'
                      ? pathname === '/' || pathname.startsWith('/dashboard')
                      : pathname.startsWith(item.to);
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    onClick={() => setDrawerOpen(false)}
                    className={`flex items-center gap-3 rounded-lg px-3.5 py-2.5 text-sm font-medium transition-colors ${
                      isActive
                        ? 'bg-indigo-50 text-indigo-700 font-semibold'
                        : 'text-slate-700 hover:bg-slate-50 hover:text-slate-950'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </nav>

            {/* Drawer Account Summary */}
            <div className="border-t border-slate-100 p-4 text-xs">
              {isAdminMode && (
                <>
                  <p className="font-medium text-slate-500">Verification Network</p>
                  <p className="mt-0.5 font-medium text-slate-900">
                    {contractConfig.networkName} (ID {contractConfig.chainId})
                  </p>
                </>
              )}

              {user ? (
                <div className={`${isAdminMode ? 'mt-3' : ''} rounded-lg border border-slate-200 bg-slate-50 p-3`}>
                  <p className="text-xs font-semibold text-slate-900">{user.displayName}</p>
                  {user.username && (
                    <p className="mt-0.5 font-mono text-[11px] text-slate-500">@{user.username}</p>
                  )}
                  {isAdminMode && hasWallet && user.walletAddress && (
                    <>
                      <p className="mt-1 font-mono text-[11px] text-slate-600">
                        Wallet: {shortAddress(user.walletAddress)}
                      </p>
                      <p className="mt-1 font-mono text-indigo-700">
                        {ethBalance !== null ? formatEth(ethBalance) : 'Loading balance...'}
                      </p>
                    </>
                  )}
                  <p className="mt-1.5 text-emerald-700">
                    {user.honestDealsCount} verified honest{' '}
                    {user.honestDealsCount === 1 ? 'deal' : 'deals'}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      logout();
                      setDrawerOpen(false);
                    }}
                    className="mt-2.5 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 cursor-pointer"
                  >
                    Sign Out
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setDrawerOpen(false);
                    openAuthModal();
                  }}
                  className={`${isAdminMode ? 'mt-3' : ''} flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-700 cursor-pointer`}
                >
                  {isAdminMode ? (
                    <Wallet className="h-3.5 w-3.5" />
                  ) : (
                    <UserRound className="h-3.5 w-3.5" />
                  )}
                  <span>{isAdminMode ? 'Connect Admin Wallet' : 'Sign In / Create Account'}</span>
                </button>
              )}
            </div>
          </aside>
        </div>
      )}
    </>
  );
}

export function HonestyInlineLabel({ count }: { count: number }) {
  return (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 tabular-nums">
      <ShieldCheck className="h-3.5 w-3.5" />
      {count} honest {count === 1 ? 'deal' : 'deals'}
    </span>
  );
}
