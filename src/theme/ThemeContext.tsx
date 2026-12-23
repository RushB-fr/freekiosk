/**
 * Theme of FreeKiosk's own screens (#164). Components read their colours from useTheme()
 * instead of importing Colors, and build their styles with useThemedStyles(makeStyles).
 *
 * Outside an AppThemeScope the context gives the light theme, so a component shared with an
 * unthemed screen (the setup wizard, the kiosk's own dialogs) keeps its look there.
 */
import React, { useContext, useSyncExternalStore } from 'react';
import { useColorScheme } from 'react-native';
import Colors, { DarkColors, type Palette } from './colors';
import { makeTypography, type TypographySet } from './typography';
import {
  getAppThemeSetting,
  resolveAppTheme,
  subscribeAppThemeSetting,
  type AppThemeSetting,
  type ResolvedAppTheme,
} from './appTheme';

export interface ThemeTokens {
  scheme: ResolvedAppTheme;
  isDark: boolean;
  Colors: Palette;
  Typography: TypographySet;
  /**
   * For a colour that has no palette entry: the first value in the light theme, the second in
   * the dark one. Keeps the light theme exactly as it was.
   */
  pick: <T>(light: T, dark: T) => T;
}

const LIGHT_TOKENS: ThemeTokens = {
  scheme: 'light',
  isDark: false,
  Colors,
  Typography: makeTypography(Colors),
  pick: (light) => light,
};

const DARK_TOKENS: ThemeTokens = {
  scheme: 'dark',
  isDark: true,
  Colors: DarkColors,
  Typography: makeTypography(DarkColors),
  pick: (_light, dark) => dark,
};

export const themeTokens = (scheme: ResolvedAppTheme): ThemeTokens =>
  scheme === 'dark' ? DARK_TOKENS : LIGHT_TOKENS;

const ThemeContext = React.createContext<ThemeTokens>(LIGHT_TOKENS);

export const useTheme = (): ThemeTokens => useContext(ThemeContext);

// One style sheet per factory and theme, built the first time a screen needs it.
const styleCache = new WeakMap<object, Partial<Record<ResolvedAppTheme, unknown>>>();

export function useThemedStyles<T>(factory: (tokens: ThemeTokens) => T): T {
  const tokens = useTheme();
  let entry = styleCache.get(factory);
  if (!entry) {
    entry = {};
    styleCache.set(factory, entry);
  }
  if (!(tokens.scheme in entry)) {
    entry[tokens.scheme] = factory(tokens);
  }
  return entry[tokens.scheme] as T;
}

/** The stored Appearance setting, updated live when it changes. */
export function useAppThemeSetting(): AppThemeSetting {
  return useSyncExternalStore(subscribeAppThemeSetting, getAppThemeSetting);
}

/** Draws its children with the theme the Appearance setting asks for. */
export const AppThemeScope: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const setting = useAppThemeSetting();
  const systemScheme = useColorScheme();
  const tokens = themeTokens(resolveAppTheme(setting, systemScheme));
  return <ThemeContext.Provider value={tokens}>{children}</ThemeContext.Provider>;
};

/** A navigator screen drawn inside an AppThemeScope. */
export function withAppTheme<P extends object>(Screen: React.ComponentType<P>): React.FC<P> {
  const Themed: React.FC<P> = (props) => (
    <AppThemeScope>
      <Screen {...props} />
    </AppThemeScope>
  );
  Themed.displayName = `withAppTheme(${Screen.displayName || Screen.name || 'Screen'})`;
  return Themed;
}
