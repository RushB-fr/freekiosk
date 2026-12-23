/**
 * #230: a default image duration of 0 means "no end": a single image, or a live MJPEG stream, stays
 * on screen. Before, the duration was capped at 3600 s and at least 1, and after it the player
 * loaded the item again, so a stream that never ends showed its loading spinner every hour.
 *
 * The timing lives in the page the player renders, so the test takes the two functions that decide
 * it out of the generated page and runs them with stand-ins for the timer and the progress bar.
 */
jest.mock('react-native-webview', () => ({ WebView: 'WebView' }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const { generatePlayerHTML } = require('../src/components/MediaPlayerComponent');

const BASE = {
  autoPlay: true, loop: true, shuffle: false, imageDuration: 10, showControls: false,
  fitMode: 'contain', backgroundColor: '#000000', transitionEnabled: false, transitionDuration: 300,
  muteVideo: false, unattended: false,
  items: [{ id: 'a', url: 'https://cdn.test/a.png', type: 'image' }],
};

/** The source of `function name(...) { ... }` in the page, by matching braces. */
function extract(html: string, name: string): string {
  const start = html.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`function ${name} is not in the player page`);
  let depth = 0;
  for (let i = html.indexOf('{', start); i < html.length; i++) {
    if (html[i] === '{') depth++;
    else if (html[i] === '}' && --depth === 0) return html.slice(start, i + 1);
  }
  throw new Error(`function ${name} is not closed`);
}

function player(imageDuration: number | undefined, showControls = false) {
  const html: string = generatePlayerHTML({ ...BASE, imageDuration: imageDuration as number, showControls });
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const calls = { progress: [] as number[], advance: 0 };
  const settings = { imageDuration, showControls };
  const body = `var imageTimer = null;
${extract(html, 'imageSeconds')}
${extract(html, 'holdImage')}
return { imageSeconds: imageSeconds, holdImage: holdImage };`;
  const fns = new Function('SETTINGS', 'startProgress', 'advanceToNext', 'setTimeout', body)(
    settings,
    (seconds: number) => calls.progress.push(seconds),
    () => { calls.advance++; },
    (fn: () => void, ms: number) => { timers.push({ fn, ms }); return timers.length; },
  ) as { imageSeconds: (i?: unknown) => number; holdImage: (s: number) => void };
  return {
    html,
    timers,
    calls,
    seconds: (item?: { duration?: number }) => fns.imageSeconds(item),
    hold: (seconds: number) => fns.holdImage(seconds),
  };
}

describe('how long an image stays on screen', () => {
  it('uses the default of the settings, in seconds', () => {
    const p = player(10);
    expect(p.seconds({})).toBe(10);
    p.hold(p.seconds({}));
    expect(p.timers.map((t) => t.ms)).toEqual([10000]);
  });

  it('moves on to the next item when the time is up', () => {
    const p = player(10);
    p.hold(10);
    expect(p.calls.advance).toBe(0);
    p.timers[0].fn();
    expect(p.calls.advance).toBe(1);
  });

  it('lets an image have its own duration, over the default', () => {
    const p = player(3600);
    expect(p.seconds({ duration: 5 })).toBe(5);
    const forever = player(0);
    expect(forever.seconds({ duration: 25 })).toBe(25);
  });

  it('keeps the image on screen when the default is 0: no timer, no progress bar, no next item', () => {
    const p = player(0, true);
    expect(p.seconds({})).toBe(0);
    p.hold(p.seconds({}));
    expect(p.timers).toEqual([]);
    expect(p.calls.progress).toEqual([]);
    expect(p.calls.advance).toBe(0);
  });

  it('shows the progress bar for the time an image stays, only when the controls are shown', () => {
    const withBar = player(8, true);
    withBar.hold(8);
    expect(withBar.calls.progress).toEqual([8]);
    const withoutBar = player(8, false);
    withoutBar.hold(8);
    expect(withoutBar.calls.progress).toEqual([]);
    expect(withoutBar.timers).toHaveLength(1);
  });

  it('does not turn something that is not a duration into a zero-length slide or an endless one', () => {
    for (const bad of [-5, NaN, undefined]) {
      const p = player(bad as number | undefined);
      expect([bad, p.seconds({})]).toEqual([bad, 10]);
    }
    const p = player(10);
    p.hold(NaN);
    p.hold(-1);
    expect(p.timers).toEqual([]);
  });

  it('decides the time of every image in one place', () => {
    const { html } = player(10);
    // showing an image (first or next, both through loadImage) and resuming all go through it
    expect(html.match(/holdImage\(/g)?.length).toBe(3); // the definition and the two calls
    // the same two, and the preload that skips an image with no end
    expect(html.match(/imageSeconds\(/g)?.length).toBe(4);
    // and the default duration of the settings is read only there (web pages have their own 30 s)
    expect(html.match(/SETTINGS\.imageDuration/g)).toHaveLength(1);
  });
});
