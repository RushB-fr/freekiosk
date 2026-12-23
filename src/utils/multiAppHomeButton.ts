/**
 * #380: on-screen Home button of the Multi-App mode.
 *
 * While a managed app is in front, a small floating button (drawn by the native OverlayService)
 * brings the user back to the Multi-App home screen, with no PIN. The native side reads the same
 * storage keys (MultiAppHomeButton.kt) and applies the same default and corner list.
 */
export const HOME_BUTTON_POSITIONS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;

export type HomeButtonPosition = (typeof HOME_BUTTON_POSITIONS)[number];

/** Bottom left: the return-to-settings button defaults to bottom right. */
export const DEFAULT_HOME_BUTTON_POSITION: HomeButtonPosition = 'bottom-left';

/** A known corner, or the default for anything else (missing, older or hand-written value). */
export const normalizeHomeButtonPosition = (value: unknown): HomeButtonPosition =>
  typeof value === 'string' && (HOME_BUTTON_POSITIONS as readonly string[]).includes(value)
    ? (value as HomeButtonPosition)
    : DEFAULT_HOME_BUTTON_POSITION;
