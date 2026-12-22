import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api, ApiError, setAuthToken } from '../services/api';
import {
  connectMetaMaskAccount,
  getConnectedChainId,
  getEthereumProvider,
  getRuntimeContractConfig,
  getWalletBalanceEth,
  isMetaMaskAvailable,
  parseWeb3Error,
  setRuntimeContractConfig,
  signLoginMessage,
  subscribeToWalletProvider,
  switchToTargetNetwork,
  type RuntimeContractConfig,
} from '../services/web3';
import type { User } from '../types';

interface AuthContextValue {
  user: User | null;
  hasWallet: boolean;
  ethBalance: string | null;
  chainId: number | null;
  isCorrectNetwork: boolean;
  isMetaMaskInstalled: boolean;
  contractConfig: RuntimeContractConfig;
  isBusy: boolean;
  authStepMessage: string | null;
  authModalOpen: boolean;
  openAuthModal: () => void;
  closeAuthModal: () => void;
  connectAndSignIn: () => Promise<void>;
  registerWithAccount: (payload: {
    username: string;
    displayName: string;
    password: string;
  }) => Promise<void>;
  loginWithAccount: (payload: { username: string; password: string }) => Promise<void>;
  linkMetaMaskWallet: () => Promise<void>;
  switchNetwork: () => Promise<void>;
  refreshBalance: () => Promise<void>;
  refreshUser: () => Promise<void>;
  refreshContractConfig: () => Promise<void>;
  recheckWalletProvider: () => boolean;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [ethBalance, setEthBalance] = useState<string | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);
  const [contractConfig, setContractConfigState] = useState<RuntimeContractConfig>(
    getRuntimeContractConfig()
  );
  const [isBusy, setIsBusy] = useState(false);
  const [authStepMessage, setAuthStepMessage] = useState<string | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const [isMetaMaskInstalled, setIsMetaMaskInstalled] = useState<boolean>(() =>
    isMetaMaskAvailable()
  );

  const recheckWalletProvider = useCallback(() => {
    const available = isMetaMaskAvailable();
    setIsMetaMaskInstalled(available);
    if (available) {
      getConnectedChainId().then((id) => {
        if (id !== null) setChainId(id);
      });
    }
    return available;
  }, []);

  const hasWallet = Boolean(user?.hasWallet && user?.walletAddress);
  const isCorrectNetwork = !hasWallet || chainId === contractConfig.chainId;

  useEffect(() => {
    const unsubscribe = subscribeToWalletProvider(() => {
      setIsMetaMaskInstalled(isMetaMaskAvailable());
    });
    // Retry detection briefly in case extension injects right after page load
    const t1 = window.setTimeout(() => recheckWalletProvider(), 350);
    const t2 = window.setTimeout(() => recheckWalletProvider(), 1200);
    return () => {
      unsubscribe();
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [recheckWalletProvider]);

  const refreshContractConfig = useCallback(async () => {
    try {
      const summary = await api.getPublicSummary();
      const next: RuntimeContractConfig = {
        networkName: summary.networkName,
        chainId: summary.chainId,
        contractAddress: summary.contractAddress,
        deploymentTxHash: summary.deploymentTxHash || '',
        adminAddress: summary.adminAddress || '',
        allowSelfLock: summary.allowSelfLock ?? true,
        explorerUrl: summary.explorerUrl,
      };
      setRuntimeContractConfig(next);
      setContractConfigState(next);
    } catch {
      // Fallback to static deployment.json defaults
    }
  }, []);

  // Hydrate runtime contract config on mount
  useEffect(() => {
    refreshContractConfig();

    getConnectedChainId().then((id) => {
      if (id !== null) setChainId(id);
    });
  }, [refreshContractConfig]);

  const refreshBalance = useCallback(async () => {
    if (!user?.walletAddress) return;
    const [bal, id] = await Promise.all([
      getWalletBalanceEth(user.walletAddress),
      getConnectedChainId(),
    ]);
    setEthBalance(bal);
    if (id !== null) setChainId(id);
  }, [user?.walletAddress]);

  const refreshUser = useCallback(async () => {
    try {
      const { user: fresh } = await api.getMe();
      setUser(fresh);
      if (fresh.walletAddress) {
        const bal = await getWalletBalanceEth(fresh.walletAddress);
        setEthBalance(bal);
      } else {
        setEthBalance(null);
      }
    } catch {
      // Session invalid or expired
    }
  }, []);

  const logout = useCallback(() => {
    setAuthToken(null);
    setUser(null);
    setEthBalance(null);
  }, []);

  // Listen to MetaMask account or network switches for wallet-linked sessions
  useEffect(() => {
    const ethereum = getEthereumProvider();
    if (!ethereum?.on) return;

    const handleAccountsChanged = (accountsRaw: unknown) => {
      if (!user?.walletAddress) return;
      const accounts = Array.isArray(accountsRaw) ? (accountsRaw as string[]) : [];
      if (accounts.length === 0) {
        logout();
        return;
      }
      if (accounts[0].toLowerCase() !== user.walletAddress.toLowerCase()) {
        logout();
      }
    };

    const handleChainChanged = (hexChainId: unknown) => {
      if (typeof hexChainId === 'string') {
        setChainId(parseInt(hexChainId, 16));
      }
      refreshBalance();
    };

    ethereum.on('accountsChanged', handleAccountsChanged);
    ethereum.on('chainChanged', handleChainChanged);

    return () => {
      ethereum.removeListener?.('accountsChanged', handleAccountsChanged);
      ethereum.removeListener?.('chainChanged', handleChainChanged);
    };
  }, [isMetaMaskInstalled, logout, refreshBalance, user?.walletAddress]);

  const connectAndSignIn = useCallback(async () => {
    setIsBusy(true);
    try {
      setAuthStepMessage('Step 1 of 2: Connecting MetaMask wallet...');
      const { address, chainId: connectedChain, balanceEth } =
        await connectMetaMaskAccount();
      setIsMetaMaskInstalled(true);
      setChainId(connectedChain || null);
      setEthBalance(balanceEth);

      // Sign login challenge BEFORE switching networks so login works on any chain
      // and avoids MetaMask network-switch race conditions
      setAuthStepMessage('Step 2 of 2: Sign login message in MetaMask (Free — $0 gas)...');
      const { nonce, message } = await api.getAuthNonce(address);
      const signature = await signLoginMessage(message, address);

      const { token, user: authedUser } = await api.verifyWalletSignature({
        walletAddress: address,
        nonce,
        signature,
      });

      setAuthToken(token);
      setUser(authedUser);
      setAuthModalOpen(false);

      if (connectedChain !== contractConfig.chainId) {
        try {
          await switchToTargetNetwork();
          const updatedChain = await getConnectedChainId();
          if (updatedChain !== null) setChainId(updatedChain);
          const updatedBal = await getWalletBalanceEth(address);
          setEthBalance(updatedBal);
        } catch {
          // User can switch networks anytime from the banner
        }
      }
    } catch (err) {
      const parsed = parseWeb3Error(err);
      throw new Error(parsed.message);
    } finally {
      setIsBusy(false);
      setAuthStepMessage(null);
    }
  }, [contractConfig.chainId]);

  const registerWithAccount = useCallback(
    async (payload: { username: string; displayName: string; password: string }) => {
      setIsBusy(true);
      try {
        const { token, user: authedUser } = await api.registerAccount(payload);
        setAuthToken(token);
        setUser(authedUser);
        setEthBalance(null);
        setAuthModalOpen(false);
      } finally {
        setIsBusy(false);
      }
    },
    []
  );

  const loginWithAccount = useCallback(
    async (payload: { username: string; password: string }) => {
      setIsBusy(true);
      try {
        const { token, user: authedUser } = await api.loginAccount(payload);
        setAuthToken(token);
        setUser(authedUser);
        if (authedUser.walletAddress) {
          const bal = await getWalletBalanceEth(authedUser.walletAddress);
          setEthBalance(bal);
        } else {
          setEthBalance(null);
        }
        setAuthModalOpen(false);
      } finally {
        setIsBusy(false);
      }
    },
    []
  );

  const linkMetaMaskWallet = useCallback(async () => {
    setIsBusy(true);
    try {
      setAuthStepMessage('Step 1 of 2: Connecting MetaMask wallet...');
      const { address, chainId: connectedChain, balanceEth } =
        await connectMetaMaskAccount();
      setIsMetaMaskInstalled(true);
      setChainId(connectedChain || null);
      setEthBalance(balanceEth);

      // Sign verification challenge BEFORE switching networks to prevent race failures
      setAuthStepMessage('Step 2 of 2: Sign verification message in MetaMask ($0 gas)...');
      const { nonce, message } = await api.getAuthNonce(address);
      const signature = await signLoginMessage(message, address);

      let token: string;
      let updatedUser: User;
      try {
        const linked = await api.linkWallet({
          walletAddress: address,
          nonce,
          signature,
        });
        token = linked.token;
        updatedUser = linked.user;
      } catch (linkErr) {
        if (
          linkErr instanceof ApiError &&
          linkErr.status === 401 &&
          linkErr.code === 'AUTH_REQUIRED'
        ) {
          // Existing session expired before linking ran (nonce is still unused);
          // complete direct wallet sign-in with the fresh signature.
          const verified = await api.verifyWalletSignature({
            walletAddress: address,
            nonce,
            signature,
          });
          token = verified.token;
          updatedUser = verified.user;
        } else {
          throw linkErr;
        }
      }

      setAuthToken(token);
      setUser(updatedUser);
      setAuthModalOpen(false);

      if (connectedChain !== contractConfig.chainId) {
        try {
          await switchToTargetNetwork();
          const updatedChain = await getConnectedChainId();
          if (updatedChain !== null) setChainId(updatedChain);
          const updatedBal = await getWalletBalanceEth(address);
          setEthBalance(updatedBal);
        } catch {
          // User can switch networks later
        }
      }
    } catch (err) {
      const parsed = parseWeb3Error(err);
      throw new Error(parsed.message);
    } finally {
      setIsBusy(false);
      setAuthStepMessage(null);
    }
  }, [contractConfig.chainId]);

  const switchNetwork = useCallback(async () => {
    setIsBusy(true);
    try {
      await switchToTargetNetwork();
      const updatedChain = await getConnectedChainId();
      if (updatedChain !== null) setChainId(updatedChain);
      await refreshBalance();
    } catch (err) {
      const parsed = parseWeb3Error(err);
      throw new Error(parsed.message);
    } finally {
      setIsBusy(false);
    }
  }, [refreshBalance]);

  return (
    <AuthContext.Provider
      value={{
        user,
        hasWallet,
        ethBalance,
        chainId,
        isCorrectNetwork,
        isMetaMaskInstalled,
        contractConfig,
        isBusy,
        authStepMessage,
        authModalOpen,
        openAuthModal: () => setAuthModalOpen(true),
        closeAuthModal: () => setAuthModalOpen(false),
        connectAndSignIn,
        registerWithAccount,
        loginWithAccount,
        linkMetaMaskWallet,
        switchNetwork,
        refreshBalance,
        refreshUser,
        refreshContractConfig,
        recheckWalletProvider,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
