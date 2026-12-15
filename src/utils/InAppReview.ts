import { Clipboard, Linking, NativeModules } from 'react-native';
import KioskModule from './KioskModule';

const { InAppReviewModule } = NativeModules;

/**
 * True only in the Play Store build (`./gradlew bundleRelease -Pplaystore`). The other builds
 * carry no Google Play library at all, so the rating prompt, the support banner and the
 * "Rate FreeKiosk" button are all absent from them.
 */
export const IS_PLAY_STORE_BUILD: boolean = InAppReviewModule?.PLAY_STORE_BUILD === true;

const PACKAGE_NAME = 'com.freekiosk';
export const PLAY_STORE_APP_URL = `market://details?id=${PACKAGE_NAME}`;
export const PLAY_STORE_WEB_URL = `https://play.google.com/store/apps/details?id=${PACKAGE_NAME}`;
export const SUPPORT_ADDRESS = 'support@freekiosk.app';
export const SUPPORT_MAIL_URL = `mailto:${SUPPORT_ADDRESS}`;

/**
 * Asks Google Play to show its rating dialog. Google decides whether it appears (quota) and tells
 * the app neither that nor whether a review was left, so the result only says the flow ran.
 * An error is never shown to the person: Google asks for the normal flow to carry on.
 */
export async function requestInAppReview(): Promise<boolean> {
  if (!IS_PLAY_STORE_BUILD || !InAppReviewModule?.requestReview) return false;
  try {
    await InAppReviewModule.requestReview();
    return true;
  } catch (error) {
    console.warn('[InAppReview] The review flow did not run:', error);
    return false;
  }
}

/** What a link button did: opened the other app, or copied the text because it could not. */
export type LinkResult = 'opened' | 'copied';

/**
 * Opens a link in another app, or copies `copy` to the clipboard when that cannot work. In Lock Mode
 * Android refuses any activity outside the lock task whitelist ("Attempted Lock Task Mode violation"
 * for the mail app, checked on a Device Owner tablet), so the button would do nothing visible: the
 * person is told the text was copied instead. The caller shows that message.
 */
async function openOrCopy(urls: string[], copy: string): Promise<LinkResult> {
  let locked = false;
  try {
    locked = await KioskModule.isInLockTaskMode();
  } catch {
    locked = false;
  }
  if (!locked) {
    for (const url of urls) {
      try {
        await Linking.openURL(url);
        return 'opened';
      } catch {
        // no app for this link: try the next one
      }
    }
  }
  Clipboard.setString(copy);
  return 'copied';
}

/**
 * The permanent "Rate FreeKiosk" entry. Google says not to trigger the in-app dialog from a button
 * (the quota may hold it back and nothing would happen), so this opens the store page instead.
 */
export function openStoreListing(): Promise<LinkResult> {
  return openOrCopy([PLAY_STORE_APP_URL, PLAY_STORE_WEB_URL], PLAY_STORE_WEB_URL);
}

export function contactSupport(): Promise<LinkResult> {
  return openOrCopy([SUPPORT_MAIL_URL], SUPPORT_ADDRESS);
}

/** A web page in the browser, or its address copied when Lock Mode refuses the browser. */
export function openWebPage(url: string): Promise<LinkResult> {
  return openOrCopy([url], url);
}
