'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import type { AppTheme, SystemConfigDTO } from '@clipper/shared';

const THEME_STORAGE_KEY = 'audioclip-theme';

interface SystemConfigContextValue {
  config: SystemConfigDTO;
  setConfig: (next: SystemConfigDTO) => void;
  theme: AppTheme;
  setTheme: (next: AppTheme, persist?: boolean) => void;
  toggleTheme: () => void;
}

const SystemConfigContext = createContext<SystemConfigContextValue | null>(null);

function applyThemeClass(theme: AppTheme): void {
  const root = document.documentElement;
  if (theme === 'dark') {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }
  root.dataset.theme = theme;
}

function applyDocumentMetadata(config: SystemConfigDTO): void {
  const titleText = config.siteTagline
    ? `${config.siteTitle} | ${config.siteTagline}`
    : config.siteTitle;
  document.title = titleText;

  let descMeta = document.querySelector<HTMLMetaElement>('meta[name="description"]');
  if (!descMeta) {
    descMeta = document.createElement('meta');
    descMeta.name = 'description';
    document.head.appendChild(descMeta);
  }
  descMeta.content = config.siteDescription;

  if (config.siteIconType === 'custom' && config.siteIconDataUrl) {
    let iconLink = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!iconLink) {
      iconLink = document.createElement('link');
      iconLink.rel = 'icon';
      document.head.appendChild(iconLink);
    }
    iconLink.href = config.siteIconDataUrl;
  }
}

export function SystemConfigProvider({
  initialConfig,
  children,
}: {
  initialConfig: SystemConfigDTO;
  children: React.ReactNode;
}) {
  const [config, setConfigState] = useState<SystemConfigDTO>(initialConfig);
  const [theme, setThemeState] = useState<AppTheme>(initialConfig.defaultTheme);

  // Sync user's saved theme preference (if any) or fall back to admin default theme.
  useEffect(() => {
    let resolved: AppTheme = config.defaultTheme;
    try {
      const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
      if (stored === 'light' || stored === 'dark') {
        resolved = stored;
      }
    } catch {
      // Ignore storage access errors in restricted browsing contexts
    }
    setThemeState(resolved);
    applyThemeClass(resolved);
  }, [config.defaultTheme]);

  // Keep tab title, meta description, and custom favicon live-updated when config changes.
  useEffect(() => {
    applyDocumentMetadata(config);
  }, [config]);

  const setTheme = useCallback((next: AppTheme, persist = true) => {
    setThemeState(next);
    applyThemeClass(next);
    if (persist) {
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // Ignore storage errors
      }
    }
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme(theme === 'dark' ? 'light' : 'dark', true);
  }, [theme, setTheme]);

  const setConfig = useCallback((next: SystemConfigDTO) => {
    setConfigState(next);
  }, []);

  const value = useMemo<SystemConfigContextValue>(
    () => ({
      config,
      setConfig,
      theme,
      setTheme,
      toggleTheme,
    }),
    [config, setConfig, theme, setTheme, toggleTheme],
  );

  return (
    <SystemConfigContext.Provider value={value}>
      {children}
    </SystemConfigContext.Provider>
  );
}

export function useSystemConfig(): SystemConfigContextValue {
  const ctx = useContext(SystemConfigContext);
  if (!ctx) {
    throw new Error('useSystemConfig must be used inside SystemConfigProvider.');
  }
  return ctx;
}
