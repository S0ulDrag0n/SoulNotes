'use client';

import { useState, useEffect, useCallback, useRef, createContext, useContext } from 'react';
import { getInitialDarkMode } from '@/utils/platform';
import { THEME, COOKIE_SETTINGS } from '@/lib/constants';

interface ThemeContextType {
  isDarkMode: boolean;
  toggleDarkMode: () => void;
}

const ThemeContext = createContext<ThemeContextType | null>(null);

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
}

interface ThemeProviderProps {
  children: React.ReactNode;
}

export function ThemeProvider({ children }: ThemeProviderProps) {
  // Start from the server/prerender value (light) so the first client render
  // matches the static HTML exactly; read the stored/system preference after
  // hydration (React #418 was caused by the initial theme flipping the header
  // icon on the first client render while the HTML had the light icon).
  const [isDarkMode, setIsDarkMode] = useState(false);
  const themeEffectReadyRef = useRef(false);

  useEffect(() => {
    setIsDarkMode(getInitialDarkMode());
  }, []);

  // Apply dark mode class on initial render and when theme changes
  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDarkMode);
  }, [isDarkMode]);

  // Save theme to cookie when it changes (skip the first mount write so the
  // pre-hydration light default never overwrites a saved dark/light cookie).
  useEffect(() => {
    if (!themeEffectReadyRef.current) {
      themeEffectReadyRef.current = true;
      return;
    }
    const value = isDarkMode ? THEME.DARK : THEME.LIGHT;
    document.cookie = `theme=${value}; path=${COOKIE_SETTINGS.path}; max-age=${COOKIE_SETTINGS.maxAge}`;
  }, [isDarkMode]);

  const toggleDarkMode = useCallback(() => {
    setIsDarkMode(prev => !prev);
  }, []);

  return (
    <ThemeContext.Provider value={{ isDarkMode, toggleDarkMode }}>
      {children}
    </ThemeContext.Provider>
  );
}