/**
 * Wake on Touch during a scheduled sleep keeps the screen up while it is in use: it sleeps
 * again only after nobody has touched it for the wake duration. Before, the 30 s schedule
 * check put it straight back to sleep, even in the middle of use.
 */
// A module of its own so the helpers do not collide with another test file's
export {};

const React = require('react');
const TestRenderer = require('react-test-renderer');
const { act } = TestRenderer;

jest.mock('@react-navigation/native', () => {
  const actual = jest.requireActual('@react-navigation/native');
  const R = require('react');
  return {
    ...actual,
    useIsFocused: () => true,
    useNavigation: () => ({ addListener: () => () => {}, navigate: () => {} }),
    useFocusEffect: (effect: () => void | (() => void)) => { R.useEffect(effect, [effect]); },
  };
});

const AsyncStorageModule = require('@react-native-async-storage/async-storage');
const store = AsyncStorageModule.default ?? AsyncStorageModule;
const { StorageService } = require('../src/utils/storage');
const KioskScreen = require('../src/screens/KioskScreen').default;
const { markScheduleInteraction } = require('../src/utils/scheduleInteraction');
const {
  isTouchWakeActive,
  parseWakeDurationMinutes,
  DEFAULT_WAKE_DURATION_MINUTES,
} = require('../src/types/screenScheduler');

const K = StorageService.KEYS;
const MIN = 60_000;
const NIGHT = [{
  id: 'night', name: 'Night', enabled: true,
  days: [0, 1, 2, 3, 4, 5, 6], sleepTime: '23:00', wakeTime: '06:00',
}];

let listeners: Record<string, Array<() => unknown>> = {};
const navigation = {
  addListener: (event: string, cb: () => unknown) => {
    (listeners[event] ??= []).push(cb);
    return () => { listeners[event] = listeners[event].filter(l => l !== cb); };
  },
  navigate: jest.fn(),
  reset: jest.fn(),
  isFocused: () => true,
};

let renderer: any;
let log: jest.SpyInstance;

const sleeps = () =>
  log.mock.calls.filter((c: any[]) => String(c[0]).includes('Entering scheduled sleep')).length;

const settle = async () => { for (let i = 0; i < 20; i++) { await act(async () => {}); } };
const advance = async (ms: number) => {
  // In 30 s steps, so the schedule check's interval runs as it would on a device
  for (let left = ms; left > 0; left -= 30_000) {
    await act(async () => { jest.advanceTimersByTime(Math.min(30_000, left)); });
  }
  await settle();
};

// The black overlay shown during scheduled sleep: tapping it wakes the screen
const tapSleepOverlay = async () => {
  const overlay = renderer.root.findAll(
    (n: any) => n.props.activeOpacity === 1 && typeof n.props.onPress === 'function',
  ).pop();
  expect(overlay).toBeTruthy();
  await act(async () => { await overlay.props.onPress(); });
  await settle();
};

// A touch on the page, as the WebView reports it
const touchPage = async () => {
  const web = renderer.root.findAll((n: any) => typeof n.props.onUserInteraction === 'function')[0];
  expect(web).toBeTruthy();
  await act(async () => { await web.props.onUserInteraction({ isTap: false }); });
  await settle();
};

async function mount(extra: Array<[string, string]> = []) {
  await store.multiSet([
    [K.URL, 'https://example.com'],
    [K.DISPLAY_MODE, 'webview'],
    [K.PAUSE_WEB_MEDIA_WHEN_HIDDEN, 'false'], // the WebView stand-in cannot inject scripts
    [K.SCREEN_SCHEDULER_ENABLED, 'true'],
    [K.SCREEN_SCHEDULER_RULES, JSON.stringify(NIGHT)],
    ...extra,
  ]);
  act(() => { renderer = TestRenderer.create(React.createElement(KioskScreen, { navigation })); });
  for (const cb of listeners.focus ?? []) { await act(async () => { await cb(); }); }
  await settle();
}

beforeEach(async () => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date(2026, 0, 15, 23, 30)); // inside the 23:00-06:00 rule
  listeners = {};
  markScheduleInteraction(0); // nobody has used the screen yet
  await store.clear();
  log = jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  act(() => { renderer?.unmount(); });
  renderer = null;
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('Screen schedule: wake on touch', () => {
  it('stays awake for the wake duration (10 min by default), then sleeps again', async () => {
    await mount();
    expect(sleeps()).toBe(1);

    await tapSleepOverlay();
    await advance(9 * MIN);
    expect(sleeps()).toBe(1); // still awake: before the fix it slept within 30 s

    await advance(2 * MIN);
    expect(sleeps()).toBe(2);
  });

  it('every touch restarts the wake duration', async () => {
    await mount();
    await tapSleepOverlay();
    await advance(8 * MIN);
    await touchPage();
    await advance(8 * MIN); // 16 min after the wake, 8 after the last touch
    expect(sleeps()).toBe(1);

    await advance(3 * MIN);
    expect(sleeps()).toBe(2);
  });

  it('uses the configured wake duration', async () => {
    await mount([[K.SCREEN_SCHEDULER_WAKE_DURATION, '2']]);
    await tapSleepOverlay();
    await advance(1 * MIN);
    expect(sleeps()).toBe(1);

    await advance(2 * MIN);
    expect(sleeps()).toBe(2);
  });

  it('stays awake on the way back from the PIN or Settings page', async () => {
    await mount();
    await tapSleepOverlay();
    await advance(1 * MIN);

    // Leaving Settings rebuilds the kiosk screen; the page marks the visit (useScheduleInteractionWhileMounted)
    act(() => { renderer.unmount(); });
    markScheduleInteraction();
    listeners = {};
    act(() => { renderer = TestRenderer.create(React.createElement(KioskScreen, { navigation })); });
    for (const cb of listeners.focus ?? []) { await act(async () => { await cb(); }); }
    await settle();
    await advance(5 * MIN);
    expect(sleeps()).toBe(1); // before, it went dark at once on the way back

    await advance(6 * MIN);
    expect(sleeps()).toBe(2);
  });

  it('does not wake, or keep awake, with wake on touch off', async () => {
    await mount([[K.SCREEN_SCHEDULER_WAKE_ON_TOUCH, 'false']]);
    await touchPage();
    await advance(1 * MIN);
    expect(log.mock.calls.some((c: any[]) => String(c[0]).includes('Exiting scheduled sleep'))).toBe(false);
  });
});

describe('isTouchWakeActive / parseWakeDurationMinutes', () => {
  it('is active only within the duration after a real interaction', () => {
    expect(isTouchWakeActive(0, 10, 5 * MIN)).toBe(false); // never touched
    expect(isTouchWakeActive(1_000, 10, 1_000 + 10 * MIN - 1)).toBe(true);
    expect(isTouchWakeActive(1_000, 10, 1_000 + 10 * MIN)).toBe(false);
    expect(isTouchWakeActive(5 * MIN, 10, 1 * MIN)).toBe(false); // clock set back
  });

  it('accepts whole minutes from 1 to 999 and defaults anything else', () => {
    expect(parseWakeDurationMinutes('5')).toBe(5);
    expect(parseWakeDurationMinutes(2.6)).toBe(3);
    expect(parseWakeDurationMinutes(5000)).toBe(999);
    for (const bad of ['', 'abc', 0, -3, null, undefined, NaN]) {
      expect(parseWakeDurationMinutes(bad)).toBe(DEFAULT_WAKE_DURATION_MINUTES);
    }
    expect(DEFAULT_WAKE_DURATION_MINUTES).toBe(10);
  });
});
