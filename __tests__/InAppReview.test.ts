/**
 * The Play Store build's link buttons and the in-app review call.
 *
 * In Lock Mode Android refuses any activity outside the lock task whitelist (seen on a Device
 * Owner tablet: "Attempted Lock Task Mode violation" for the mail app), so a button that opens
 * another app would do nothing. These prove the text is copied then, and that a button opens the
 * app when it can.
 */
const mockOpenURL = jest.fn();
const mockSetString = jest.fn();
const mockIsInLockTaskMode = jest.fn();
const mockRequestReview = jest.fn();
let mockPlayBuild = true;

jest.mock('react-native', () => ({
  Linking: { openURL: (url: string) => mockOpenURL(url) },
  Clipboard: { setString: (text: string) => mockSetString(text) },
  NativeModules: {
    get InAppReviewModule() {
      return { PLAY_STORE_BUILD: mockPlayBuild, requestReview: () => mockRequestReview() };
    },
  },
}));
jest.mock('../src/utils/KioskModule', () => ({
  __esModule: true,
  default: { isInLockTaskMode: () => mockIsInLockTaskMode() },
}));

import {
  PLAY_STORE_APP_URL,
  PLAY_STORE_WEB_URL,
  SUPPORT_ADDRESS,
  SUPPORT_MAIL_URL,
  contactSupport,
  openStoreListing,
} from '../src/utils/InAppReview';

beforeEach(() => {
  jest.clearAllMocks();
  mockPlayBuild = true;
  mockIsInLockTaskMode.mockResolvedValue(false);
  mockOpenURL.mockResolvedValue(undefined);
  mockRequestReview.mockResolvedValue(undefined);
});

describe('contactSupport', () => {
  it('opens the mail app when the tablet is not locked', async () => {
    await expect(contactSupport()).resolves.toBe('opened');
    expect(mockOpenURL).toHaveBeenCalledWith(SUPPORT_MAIL_URL);
    expect(mockSetString).not.toHaveBeenCalled();
  });

  it('copies the address and opens nothing in Lock Mode', async () => {
    mockIsInLockTaskMode.mockResolvedValue(true);
    await expect(contactSupport()).resolves.toBe('copied');
    expect(mockOpenURL).not.toHaveBeenCalled();
    expect(mockSetString).toHaveBeenCalledWith(SUPPORT_ADDRESS);
  });

  it('copies the address when there is no mail app', async () => {
    mockOpenURL.mockRejectedValue(new Error('No Activity found'));
    await expect(contactSupport()).resolves.toBe('copied');
    expect(mockSetString).toHaveBeenCalledWith(SUPPORT_ADDRESS);
  });

  it('still tries the mail app when the lock state cannot be read', async () => {
    mockIsInLockTaskMode.mockRejectedValue(new Error('module missing'));
    await expect(contactSupport()).resolves.toBe('opened');
  });
});

describe('openStoreListing', () => {
  it('opens the Play Store app first', async () => {
    await expect(openStoreListing()).resolves.toBe('opened');
    expect(mockOpenURL).toHaveBeenCalledTimes(1);
    expect(mockOpenURL).toHaveBeenCalledWith(PLAY_STORE_APP_URL);
  });

  it('falls back to the web page when the store app does not take the link', async () => {
    mockOpenURL.mockRejectedValueOnce(new Error('No Activity found'));
    await expect(openStoreListing()).resolves.toBe('opened');
    expect(mockOpenURL).toHaveBeenNthCalledWith(2, PLAY_STORE_WEB_URL);
  });

  it('copies the web link when neither opens', async () => {
    mockOpenURL.mockRejectedValue(new Error('No Activity found'));
    await expect(openStoreListing()).resolves.toBe('copied');
    expect(mockSetString).toHaveBeenCalledWith(PLAY_STORE_WEB_URL);
  });

  it('copies the web link and opens nothing in Lock Mode', async () => {
    mockIsInLockTaskMode.mockResolvedValue(true);
    await expect(openStoreListing()).resolves.toBe('copied');
    expect(mockOpenURL).not.toHaveBeenCalled();
    expect(mockSetString).toHaveBeenCalledWith(PLAY_STORE_WEB_URL);
  });

  it('points at the app of the Play Store listing', () => {
    expect(PLAY_STORE_APP_URL).toBe('market://details?id=com.freekiosk');
    expect(PLAY_STORE_WEB_URL).toBe('https://play.google.com/store/apps/details?id=com.freekiosk');
  });
});

// IS_PLAY_STORE_BUILD is read when the module loads, so each case loads it with the build it wants.
const load = (playBuild: boolean) => {
  jest.resetModules();
  mockPlayBuild = playBuild;
  return require('../src/utils/InAppReview');
};

describe('requestInAppReview', () => {
  it('runs the native flow on the Play Store build', async () => {
    const play = load(true);
    expect(play.IS_PLAY_STORE_BUILD).toBe(true);
    await expect(play.requestInAppReview()).resolves.toBe(true);
    expect(mockRequestReview).toHaveBeenCalledTimes(1);
  });

  it('says nothing and carries on when the flow cannot run', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockRequestReview.mockRejectedValue(new Error('Failed to bind to the service.'));
    await expect(load(true).requestInAppReview()).resolves.toBe(false);
    warn.mockRestore();
  });

  it('is not offered by a build that is not the Play Store one', async () => {
    const other = load(false);
    expect(other.IS_PLAY_STORE_BUILD).toBe(false);
    await expect(other.requestInAppReview()).resolves.toBe(false);
    expect(mockRequestReview).not.toHaveBeenCalled();
  });
});
