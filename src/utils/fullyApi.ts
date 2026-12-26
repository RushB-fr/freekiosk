/**
 * A small part of Fully Kiosk Browser's JavaScript interface (`window.fully`), so pages written
 * for it, such as Immich Kiosk's sleep mode, can control the screensaver, the screen and the
 * brightness. Opt-in.
 *
 * Fully's methods return their value at once, which a message to React Native cannot do, so the
 * getters answer from the page itself and only the commands are posted. FreeKiosk pushes the
 * screen state and the brightness into the page when they change (fullyStateScript). The settings methods
 * are there because pages call them around startScreensaver(), but FreeKiosk's settings
 * are not the page's to change: reads come back empty and writes are ignored.
 *
 * Runs at document start, since pages look for `window.fully` while they load. The script reaches
 * every frame but only the main one gets the object, and with it the token that commands need: any
 * frame can post a message, and all of them arrive under the main frame's URL.
 */
export type FullyCommand =
  | { command: 'startScreensaver' | 'stopScreensaver' | 'turnScreenOn' | 'turnScreenOff' }
  | { command: 'setScreenBrightness'; level: number } // 0..1
  | { command: 'showToast'; text: string };

export interface FullyState {
  screenOn: boolean;
  brightness: number; // 0..1, the level FreeKiosk is set to
}

const MESSAGE_TYPE = 'FULLY_API';
const MAX_TOAST_LENGTH = 200;

const stateArguments = ({ screenOn, brightness }: FullyState) => `${screenOn}, ${Math.round(brightness * 255)}`;

/** Updates what the getters of a loaded page answer. */
export function fullyStateScript(state: FullyState): string {
  return `window.__fkFullyState && window.__fkFullyState(${stateArguments(state)}); true;`;
}

export function fullyApiScript(token: string, androidVersion: string, state: FullyState): string {
  return `(function(){
if (window.top !== window || window.fully) return;
var screenOn, brightness;
window.__fkFullyState = function (on, level) { screenOn = on; brightness = level; };
window.__fkFullyState(${stateArguments(state)});
function post(command, value) {
  window.ReactNativeWebView.postMessage(JSON.stringify({
    type: '${MESSAGE_TYPE}', token: ${JSON.stringify(token)}, command: command, value: value
  }));
}
function pixels(size) { return Math.round(size * (window.devicePixelRatio || 1)); }
window.fully = {
  getFullyVersion: function () { return 'FreeKiosk'; },
  getAndroidVersion: function () { return ${JSON.stringify(androidVersion)}; },
  getWebviewVersion: function () {
    var match = /Chrome\\/([\\d.]+)/.exec(navigator.userAgent);
    return match ? match[1] : '';
  },
  getDisplayWidth: function () { return pixels(window.screen.width); },
  getDisplayHeight: function () { return pixels(window.screen.height); },
  getScreenOrientation: function () { return (window.screen.orientation || {}).angle || 0; },
  getScreenBrightness: function () { return brightness; },
  setScreenBrightness: function (level) { post('setScreenBrightness', Number(level)); },
  getScreenOn: function () { return screenOn; },
  turnScreenOn: function () { post('turnScreenOn'); },
  turnScreenOff: function () { post('turnScreenOff'); },
  startScreensaver: function () { post('startScreensaver'); },
  stopScreensaver: function () { post('stopScreensaver'); },
  showToast: function (text) { post('showToast', String(text)); },
  getStringSetting: function () { return ''; },
  getBooleanSetting: function () { return 'false'; },
  setStringSetting: function () {},
  setBooleanSetting: function () {}
};
})();`;
}

/** The command in a message from the page, or null when it is not one or has the wrong token. */
export function parseFullyCommand(data: any, token: string): FullyCommand | null {
  if (data?.type !== MESSAGE_TYPE || data.token !== token) return null;
  switch (data.command) {
    case 'startScreensaver':
    case 'stopScreensaver':
    case 'turnScreenOn':
    case 'turnScreenOff':
      return { command: data.command };
    case 'setScreenBrightness':
      return typeof data.value === 'number' && Number.isFinite(data.value)
        ? { command: 'setScreenBrightness', level: Math.max(0, Math.min(255, data.value)) / 255 }
        : null;
    case 'showToast':
      return typeof data.value === 'string' && data.value
        ? { command: 'showToast', text: data.value.slice(0, MAX_TOAST_LENGTH) }
        : null;
    default:
      return null;
  }
}
