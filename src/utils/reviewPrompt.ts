/**
 * Play Store build only: when to offer "a problem? write to us", and when to show Google's own
 * rating dialog.
 *
 * Two independent counters of the same thing, the times the settings were opened (the settings
 * sit behind the PIN, so it is the person who runs the kiosk, never a visitor):
 *   - after CONTACT_AFTER_OPENS: one banner with the support address, closable for good;
 *   - after REVIEW_AFTER_OPENS and a week of use: Google's in-app review dialog.
 * Nothing here looks at what the person answered. Google's design rules forbid any question about
 * the person's opinion before or while the rating card is shown, so the banner never decides
 * whether the card appears, and the two never come in the same visit.
 *
 * The thresholds are starting values, not measured ones: there is no data yet on how often the
 * settings are opened. Google also keeps its own quota and tells the app neither whether the dialog
 * was shown nor whether a review was left, so a second and third ask are the only way to recover
 * from a dialog that was held back, spaced far apart.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { IS_PLAY_STORE_BUILD } from './InAppReview';

/**
 * Deliberately not an `@kiosk_*` key: every `@kiosk_*` key but the wizard flag and the language
 * counts as configuration in `hasConfigurationKey`, and a counter must not make a tablet look set up.
 */
export const REVIEW_PROMPT_KEY = '@review_prompt_state';

export const CONTACT_AFTER_OPENS = 5;
export const REVIEW_AFTER_OPENS = 15;
/** Use measured from the first time the settings were opened after this feature existed. */
export const REVIEW_AFTER_DAYS = 7;
/** Asks of the dialog in all, the first included, and the opens that must pass between two. */
export const MAX_REVIEW_ASKS = 3;
export const REVIEW_RETRY_AFTER_OPENS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ReviewPromptState {
  /** Times the settings were opened. */
  opens: number;
  /** When they were first opened, in ms since the epoch. */
  firstOpenAt: number;
  /** The contact banner has been shown (once, whatever was done with it). */
  contactShown: boolean;
  /** Times Google's dialog was requested. */
  reviewAsks: number;
  /** Value of `opens` at the last request, to space the next one. */
  lastReviewAskOpens: number;
}

export type ReviewPromptAction = 'none' | 'contact' | 'review';

export function initialState(now: number): ReviewPromptState {
  return { opens: 0, firstOpenAt: now, contactShown: false, reviewAsks: 0, lastReviewAskOpens: 0 };
}

/**
 * One more opening of the settings: the new state and what to do now. At most one action per
 * opening, and the contact banner wins a tie, so the two can never come together.
 */
export function registerOpen(
  previous: ReviewPromptState,
  now: number,
): { state: ReviewPromptState; action: ReviewPromptAction } {
  const state: ReviewPromptState = { ...previous, opens: previous.opens + 1 };

  if (!state.contactShown && state.opens >= CONTACT_AFTER_OPENS) {
    return { state: { ...state, contactShown: true }, action: 'contact' };
  }

  const usedLongEnough = now - state.firstOpenAt >= REVIEW_AFTER_DAYS * DAY_MS;
  const spaced =
    state.reviewAsks === 0 || state.opens - state.lastReviewAskOpens >= REVIEW_RETRY_AFTER_OPENS;
  if (
    state.opens >= REVIEW_AFTER_OPENS &&
    usedLongEnough &&
    state.reviewAsks < MAX_REVIEW_ASKS &&
    spaced
  ) {
    return {
      state: { ...state, reviewAsks: state.reviewAsks + 1, lastReviewAskOpens: state.opens },
      action: 'review',
    };
  }

  return { state, action: 'none' };
}

/** Whatever was stored, a state the rest of the code can trust. Anything odd starts over. */
export function parseState(raw: string | null, now: number): ReviewPromptState {
  if (!raw) return initialState(now);
  try {
    const value = JSON.parse(raw);
    const count = (n: unknown) => (Number.isInteger(n) && (n as number) >= 0 ? (n as number) : null);
    const opens = count(value?.opens);
    const reviewAsks = count(value?.reviewAsks);
    const lastReviewAskOpens = count(value?.lastReviewAskOpens);
    const firstOpenAt = Number.isFinite(value?.firstOpenAt) ? (value.firstOpenAt as number) : null;
    if (
      opens === null ||
      reviewAsks === null ||
      lastReviewAskOpens === null ||
      firstOpenAt === null ||
      typeof value.contactShown !== 'boolean'
    ) {
      return initialState(now);
    }
    return { opens, firstOpenAt, contactShown: value.contactShown, reviewAsks, lastReviewAskOpens };
  } catch {
    return initialState(now);
  }
}

/**
 * Called when the settings open. Nothing on a build that is not the Play Store one, and nothing
 * (rather than an error) when the storage fails: this must never get in the way of the settings.
 */
export async function registerSettingsOpen(now: number = Date.now()): Promise<ReviewPromptAction> {
  if (!IS_PLAY_STORE_BUILD) return 'none';
  try {
    const previous = parseState(await AsyncStorage.getItem(REVIEW_PROMPT_KEY), now);
    const { state, action } = registerOpen(previous, now);
    await AsyncStorage.setItem(REVIEW_PROMPT_KEY, JSON.stringify(state));
    return action;
  } catch (error) {
    console.warn('[ReviewPrompt] Could not update the counters:', error);
    return 'none';
  }
}
