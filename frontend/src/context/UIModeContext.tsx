import React, { createContext, useCallback, useContext, useState } from 'react';
import type { UIMode } from '../types';

const STORAGE_KEY = 'fairlock_ui_mode';

function readInitialMode(): UIMode {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'USER' || saved === 'ADMIN') return saved;
  } catch {
    // Ignore storage errors
  }
  return 'ADMIN';
}

interface UIModeContextValue {
  mode: UIMode;
  isAdminMode: boolean;
  isUserMode: boolean;
  setMode: (next: UIMode) => void;
}

const UIModeContext = createContext<UIModeContextValue | null>(null);

export function UIModeProvider({ children }: { children: React.ReactNode }) {
  const [mode, setModeState] = useState<UIMode>(readInitialMode);

  const setMode = useCallback((next: UIMode) => {
    setModeState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage errors
    }
  }, []);

  return (
    <UIModeContext.Provider
      value={{
        mode,
        isAdminMode: mode === 'ADMIN',
        isUserMode: mode === 'USER',
        setMode,
      }}
    >
      {children}
    </UIModeContext.Provider>
  );
}

export function useUIMode(): UIModeContextValue {
  const ctx = useContext(UIModeContext);
  if (!ctx) throw new Error('useUIMode must be used inside UIModeProvider');
  return ctx;
}
