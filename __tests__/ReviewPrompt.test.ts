/**
 * Play Store build: when the support banner and Google's rating dialog are offered.
 *
 * The scenarios replay many openings of the settings against a storage that survives between
 * "runs" (the way AsyncStorage survives a restart of the app), to prove the contact banner comes
 * once, the dialog comes late and rarely, and the two never come in the same visit.
 */
const mockStore = new Map<string, string>();
let mockFailStorage = false;

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async (key: string) => {
    if (mockFailStorage) throw new Error('storage down');
    return mockStore.has(key) ? (mockStore.get(key) as string) : null;
  }),
  setItem: jest.fn(async (key: string, value: string) => {
    if (mockFailStorage) throw new Error('storage down');
    mockStore.set(key, value);
  }),
}));

let mockPlay = true;
jest.mock('../src/utils/InAppReview', () => ({
  get IS_PLAY_STORE_BUILD() {
    return mockPlay;
  },
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  CONTACT_AFTER_OPENS,
  MAX_REVIEW_ASKS,
  REVIEW_AFTER_DAYS,
  REVIEW_AFTER_OPENS,
  REVIEW_PROMPT_KEY,
  REVIEW_RETRY_AFTER_OPENS,
  initialState,
  parseState,
  registerOpen,
  registerSettingsOpen,
  ReviewPromptAction,
} from '../src/utils/reviewPrompt';
import { decideFreshInstall, hasConfigurationKey } from '../src/utils/setupWizard';

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 10, 30, 9, 0, 0);

beforeEach(() => {
  mockStore.clear();
  mockFailStorage = false;
  mockPlay = true;
  jest.clearAllMocks();
});

/** `count` openings, `everyDays` days apart, each one a fresh run through the persisted storage. */
async function openSettings(count: number, everyDays: number, startOpen = 0): Promise<ReviewPromptAction[]> {
  const actions: ReviewPromptAction[] = [];
  for (let i = 0; i < count; i++) {
    actions.push(await registerSettingsOpen(T0 + (startOpen + i) * everyDays * DAY));
  }
  return actions;
}

const indexesOf = (actions: ReviewPromptAction[], wanted: ReviewPromptAction) =>
  actions.flatMap((a, i) => (a === wanted ? [i + 1] : []));

describe('registerOpen (the decision)', () => {
  it('does nothing for the first openings', () => {
    let state = initialState(T0);
    for (let i = 1; i < CONTACT_AFTER_OPENS; i++) {
      const next = registerOpen(state, T0);
      expect(next.action).toBe('none');
      state = next.state;
    }
    expect(state.opens).toBe(CONTACT_AFTER_OPENS - 1);
  });

  it('offers the contact banner at the threshold, once', () => {
    let state = { ...initialState(T0), opens: CONTACT_AFTER_OPENS - 1 };
    const first = registerOpen(state, T0);
    expect(first.action).toBe('contact');
    expect(first.state.contactShown).toBe(true);
    const second = registerOpen(first.state, T0);
    expect(second.action).toBe('none');
  });

  it('never asks for a rating before the days of use have passed, however many openings', () => {
    let state = initialState(T0);
    const actions: ReviewPromptAction[] = [];
    for (let i = 0; i < 200; i++) {
      const next = registerOpen(state, T0 + (REVIEW_AFTER_DAYS * DAY - 1));
      actions.push(next.action);
      state = next.state;
    }
    expect(actions).not.toContain('review');
  });

  it('asks for a rating once both the openings and the days are reached', () => {
    const state = { ...initialState(T0), opens: REVIEW_AFTER_OPENS - 1, contactShown: true };
    const result = registerOpen(state, T0 + REVIEW_AFTER_DAYS * DAY);
    expect(result.action).toBe('review');
    expect(result.state.reviewAsks).toBe(1);
    expect(result.state.lastReviewAskOpens).toBe(REVIEW_AFTER_OPENS);
  });

  it('lets the contact banner win a tie so the two never come together', () => {
    // Late in the story but the banner was never shown: the banner goes first, the dialog next time.
    const state = { ...initialState(T0), opens: REVIEW_AFTER_OPENS + 4, contactShown: false };
    const now = T0 + 30 * DAY;
    const first = registerOpen(state, now);
    expect(first.action).toBe('contact');
    expect(registerOpen(first.state, now).action).toBe('review');
  });
});

describe('scenarios through the storage, one run per opening', () => {
  it('a daily user: banner on the 5th opening, dialog on the 15th, then nothing for a long while', async () => {
    const actions = await openSettings(60, 1);
    expect(indexesOf(actions, 'contact')).toEqual([CONTACT_AFTER_OPENS]);
    // day 14 is the first opening with both 15 openings and 7 days behind it
    expect(indexesOf(actions, 'review')[0]).toBe(REVIEW_AFTER_OPENS);
    const reviews = indexesOf(actions, 'review');
    expect(reviews).toEqual([15, 45]);
    expect(reviews.length).toBeLessThanOrEqual(MAX_REVIEW_ASKS);
  });

  it('a hurried setup (30 openings in one afternoon): the banner yes, the dialog not yet', async () => {
    const actions = await openSettings(30, 0);
    expect(indexesOf(actions, 'contact')).toEqual([CONTACT_AFTER_OPENS]);
    expect(indexesOf(actions, 'review')).toEqual([]);
    // the same person comes back a week later: now the dialog
    const later = await openSettings(1, 1, REVIEW_AFTER_DAYS);
    expect(later).toEqual(['review']);
  });

  it('a rare user (one opening a week) gets the banner, then the dialog on the 15th opening', async () => {
    const actions = await openSettings(30, 7);
    expect(indexesOf(actions, 'contact')).toEqual([CONTACT_AFTER_OPENS]);
    expect(indexesOf(actions, 'review')[0]).toBe(REVIEW_AFTER_OPENS);
  });

  it('never asks more than MAX_REVIEW_ASKS times, whatever the number of openings', async () => {
    const actions = await openSettings(1000, 1);
    expect(indexesOf(actions, 'review').length).toBe(MAX_REVIEW_ASKS);
    expect(indexesOf(actions, 'contact').length).toBe(1);
  });

  it('spaces the asks by at least REVIEW_RETRY_AFTER_OPENS openings', async () => {
    const reviews = indexesOf(await openSettings(300, 1), 'review');
    for (let i = 1; i < reviews.length; i++) {
      expect(reviews[i] - reviews[i - 1]).toBeGreaterThanOrEqual(REVIEW_RETRY_AFTER_OPENS);
    }
  });

  it.each([0, 0.1, 0.5, 1, 3, 10])(
    'never shows the banner and the dialog in the same opening (one opening every %s days)',
    async (everyDays) => {
      const actions = await openSettings(300, everyDays);
      // one action per opening by construction: count them against the number of openings
      expect(indexesOf(actions, 'contact').length).toBeLessThanOrEqual(1);
      const contactAt = indexesOf(actions, 'contact')[0];
      expect(indexesOf(actions, 'review')).not.toContain(contactAt);
    },
  );

  it('counts every opening, run after run, in the storage', async () => {
    await openSettings(7, 1);
    expect(JSON.parse(mockStore.get(REVIEW_PROMPT_KEY) as string).opens).toBe(7);
    await openSettings(3, 1, 7);
    expect(JSON.parse(mockStore.get(REVIEW_PROMPT_KEY) as string).opens).toBe(10);
  });
});

describe('what is stored and what is not', () => {
  it('does nothing and writes nothing on a build that is not the Play Store one', async () => {
    mockPlay = false;
    const actions = await openSettings(50, 1);
    expect(actions.every((a) => a === 'none')).toBe(true);
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
    expect(mockStore.size).toBe(0);
  });

  it('returns none, without throwing, when the storage fails', async () => {
    mockFailStorage = true;
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(registerSettingsOpen(T0)).resolves.toBe('none');
    warn.mockRestore();
  });

  it.each([
    ['null', null],
    ['not JSON', '{oops'],
    ['not an object', '42'],
    ['a negative count', JSON.stringify({ opens: -1, firstOpenAt: T0, contactShown: false, reviewAsks: 0, lastReviewAskOpens: 0 })],
    ['a fractional count', JSON.stringify({ opens: 1.5, firstOpenAt: T0, contactShown: false, reviewAsks: 0, lastReviewAskOpens: 0 })],
    ['a missing field', JSON.stringify({ opens: 3, firstOpenAt: T0, contactShown: false })],
    ['a wrong type', JSON.stringify({ opens: '3', firstOpenAt: T0, contactShown: false, reviewAsks: 0, lastReviewAskOpens: 0 })],
  ])('starts over from %s', (_label, raw) => {
    expect(parseState(raw as string | null, T0)).toEqual(initialState(T0));
  });

  it('reads back what it wrote', () => {
    const state = { opens: 9, firstOpenAt: T0, contactShown: true, reviewAsks: 1, lastReviewAskOpens: 6 };
    expect(parseState(JSON.stringify(state), T0 + DAY)).toEqual(state);
  });

  it('does not make a tablet look configured: the key is not an @kiosk_ key', () => {
    expect(REVIEW_PROMPT_KEY.startsWith('@kiosk_')).toBe(false);
    expect(hasConfigurationKey([REVIEW_PROMPT_KEY])).toBe(false);
    expect(
      decideFreshInstall({
        storedKeys: [REVIEW_PROMPT_KEY],
        setupDone: false,
        hasPin: false,
        enrolled: false,
        pendingEnrollment: false,
        pendingAdbConfig: false,
      }),
    ).toBe(true);
  });
});
