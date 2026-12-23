/**
 * FreeKiosk v1.2 - Color Palette
 * Centralized color system for consistent UI.
 * Brand-aligned with FreeKiosk Cloud: primary #2b7fff, navy content, soft blue-tinted surfaces.
 */

export const Colors = {
  // Primary brand colors (FreeKiosk Cloud blue)
  primary: '#2b7fff',
  primaryLight: '#e8f1ff',
  primaryDark: '#1e63d6',

  // Secondary accent
  secondary: '#22c55e',
  secondaryLight: '#e7f9ef',
  secondaryDark: '#15803d',

  // Status colors
  success: '#22c55e',
  successLight: '#e7f9ef',
  successDark: '#15803d',

  warning: '#f59e0b',
  warningLight: '#fff6e0',
  warningDark: '#b45309',

  error: '#ef4444',
  errorLight: '#fee2e2',
  errorDark: '#b91c1c',

  info: '#2b7fff',
  infoLight: '#e8f1ff',
  infoDark: '#1e63d6',

  // Neutral colors (soft blue-tinted, echoing cloud light theme)
  background: '#f3f6ff',
  surface: '#ffffff',
  surfaceVariant: '#f8faff',

  // Text colors (navy content, like cloud base-content)
  textPrimary: '#1b2a4d',
  textSecondary: '#5a6b8c',
  textHint: '#8b99b5',
  textDisabled: '#c2cbdd',
  textOnPrimary: '#ffffff',

  // Border colors (blue-tinted, subtle)
  border: '#e2e8f5',
  borderLight: '#eef2fb',
  divider: '#e2e8f5',

  // Specific UI elements
  switchTrackOff: '#c2cbdd',
  switchTrackOn: '#9dc2ff',
  switchThumbOff: '#ffffff',

  // Shadows
  shadow: '#0d1730',

  // Tab specific
  tabActive: '#2b7fff',
  tabInactive: '#8b99b5',
  tabIndicator: '#2b7fff',

  // Card backgrounds by type
  cardDefault: '#ffffff',
  cardInfo: '#e8f1ff',
  cardWarning: '#fff6e0',
  cardError: '#fee2e2',
  cardSuccess: '#e7f9ef',
};

export type ColorKey = keyof typeof Colors;
export type Palette = { [K in ColorKey]: string };

/**
 * Dark counterpart of Colors (Settings > General > Appearance, #164), key for key.
 * Same roles as the light palette: *Light are tinted backgrounds, *Dark the text and icons
 * drawn on them, so on a dark surface the *Light shades are dark and the *Dark shades light.
 * The brand blue and the status colours stay as they are: they carry white text on buttons.
 * All values are #RRGGBB, as some components append an alpha byte to them.
 */
export const DarkColors: Palette = {
  primary: '#2b7fff',
  primaryLight: '#1d3a6e',
  primaryDark: '#9cc2ff',

  secondary: '#22c55e',
  secondaryLight: '#123524',
  secondaryDark: '#7ee2a8',

  success: '#22c55e',
  successLight: '#123524',
  successDark: '#7ee2a8',

  warning: '#f59e0b',
  warningLight: '#3a2a0c',
  warningDark: '#fcc66b',

  error: '#ef4444',
  errorLight: '#3d1a1d',
  errorDark: '#fca5a5',

  info: '#2b7fff',
  infoLight: '#1d3a6e',
  infoDark: '#9cc2ff',

  background: '#0e1321',
  surface: '#161d31',
  surfaceVariant: '#1e2740',

  textPrimary: '#e6ebf5',
  textSecondary: '#a9b4cc',
  textHint: '#8794b0',
  textDisabled: '#56627e',
  textOnPrimary: '#ffffff',

  border: '#2c3754',
  borderLight: '#232c46',
  divider: '#2c3754',

  switchTrackOff: '#56627e',
  switchTrackOn: '#1e4f9e',
  switchThumbOff: '#c2cbdd',

  shadow: '#000000',

  tabActive: '#5b9bff',
  tabInactive: '#8794b0',
  tabIndicator: '#2b7fff',

  cardDefault: '#161d31',
  cardInfo: '#1d3a6e',
  cardWarning: '#3a2a0c',
  cardError: '#3d1a1d',
  cardSuccess: '#123524',
};

export default Colors;
