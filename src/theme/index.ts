/**
 * FreeKiosk v1.2 - Theme Export
 * Central export for all theme elements
 */

export { Colors, DarkColors, type ColorKey, type Palette } from './colors';
export { Spacing, type SpacingKey } from './spacing';
export { Typography, FontSizes, FontWeights, makeTypography, type TypographySet } from './typography';
export { useTheme, useThemedStyles, useAppThemeSetting, AppThemeScope, withAppTheme, themeTokens, type ThemeTokens } from './ThemeContext';

// Re-export defaults
import Colors from './colors';
import Spacing from './spacing';
import Typography from './typography';

export const theme = {
  colors: Colors,
  spacing: Spacing,
  typography: Typography,
};

export default theme;
