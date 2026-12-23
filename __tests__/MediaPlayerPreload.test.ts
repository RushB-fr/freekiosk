/**
 * #272: no loading spinner between photos, and a crossfade without a dip.
 *
 * The next image is downloaded while the current item is on screen, decoded once it is in its slot,
 * and only then faded in. The spinner waits a second before it shows, except for the first item.
 * The logic lives in the page the player renders, so the test takes its functions out of the
 * generated page and runs them with stand-ins for the timers, the images and the page.
 */
export {};

jest.mock('react-native-webview', () => ({ WebView: 'WebView' }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const { generatePlayerHTML } = require('../src/components/MediaPlayerComponent');

type Item = { id: string; url: string; type: string; duration?: number };

const BASE = {
  autoPlay: true, loop: true, shuffle: false, imageDuration: 10, showControls: false,
  fitMode: 'contain', backgroundColor: '#123456', transitionEnabled: true, transitionDuration: 800,
  muteVideo: false, unattended: false,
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

class FakeImage {
  src = '';
  draggable = true;
  complete = false;
  naturalWidth = 0;
  dropped = false;
  listeners: Record<string, Array<() => void>> = {};
  addEventListener(type: string, fn: () => void) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  removeAttribute(name: string) { if (name === 'src') { this.src = ''; this.dropped = true; } }
  decode() { return Promise.resolve(); }
  /** The browser finishing the download */
  finish(ok = true) {
    this.complete = true;
    this.naturalWidth = ok ? 800 : 0;
    (this.listeners[ok ? 'load' : 'error'] || []).forEach((fn) => fn());
  }
}

const NAMES = [
  'makeShuffleOrder', 'getPlaylistIndex', 'upcomingIndex', 'imageSeconds', 'showLoading', 'hideLoading',
  'preloadNext', 'dropPreloaded', 'imageFor', 'whenDecoded', 'loadImage', 'advanceToNext',
];

function player(items: Item[], settings: Partial<typeof BASE> = {}) {
  const all = { ...BASE, ...settings };
  const html: string = generatePlayerHTML({ ...all, items });
  const playlistLine = (html.split('\n').find((l) => l.includes('var playlist = ')) as string).trim();
  const slowMs = Number((html.match(/var SLOW_LOAD_MS = (\d+);/) as RegExpMatchArray)[1]);
  const images: FakeImage[] = [];
  const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];
  const calls = { swap: 0, first: 0, hold: [] as number[], loaded: [] as number[], error: 0 };
  const loadingEl = { className: 'loading-overlay' };
  const slot = { children: [] as FakeImage[], appendChild(el: FakeImage) { this.children.push(el); } };
  const body = `${playlistLine}
var currentIndex = 0, isPlaying = true, shuffleOrder = [], nextShuffleOrder = null, preloaded = null;
var loadingTimer = null, loadSeq = 0, errorRetryTimer = null, SLOW_LOAD_MS = ${slowMs};
${NAMES.map((n) => extract(html, n)).join('\n')}
if (SETTINGS.shuffle) shuffleOrder = makeShuffleOrder();
return {
  upcomingIndex: upcomingIndex, preloadNext: preloadNext, imageFor: imageFor, showLoading: showLoading,
  hideLoading: hideLoading, loadImage: loadImage, advanceToNext: advanceToNext,
  shown: function() { return getPlaylistIndex(currentIndex); },
  bump: function() { loadSeq++; },
  preloaded: function() { return preloaded; },
};`;
  const fns = new Function(
    'SETTINGS', 'Image', 'setTimeout', 'clearTimeout', 'loadingEl', 'swapSlots', 'showFirst', 'holdImage',
    'guard', 'showError', 'hideError', 'loadMedia', 'updateControls', 'addBlurFill', body,
  )(
    all,
    function Image() { const img = new FakeImage(); images.push(img); return img; },
    (fn: () => void, ms: number) => { timers.push({ fn, ms, cleared: false }); return timers.length; },
    (id: number) => { if (timers[id - 1]) timers[id - 1].cleared = true; },
    loadingEl,
    () => { calls.swap++; },
    () => { calls.first++; },
    (s: number) => { calls.hold.push(s); },
    () => {},
    () => { calls.error++; },
    () => {},
    (i: number) => { calls.loaded.push(i); },
    () => {},
    () => {}, // addBlurFill (#270), off here
  );
  return { fns, html, images, timers, calls, loadingEl, slot, slowMs };
}

const img = (id: string, extra: Partial<Item> = {}): Item => ({ id, url: `https://cdn.test/${id}.jpg`, type: 'image', ...extra });
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

describe('the next item while the current one is on screen', () => {
  it('is the next one of the playlist, the first again when it loops, none at the end otherwise', () => {
    const items = [img('a'), img('b'), img('c')];
    const p = player(items);
    expect(p.fns.upcomingIndex()).toBe(1);
    p.fns.advanceToNext();
    p.fns.advanceToNext();
    expect(p.fns.upcomingIndex()).toBe(0);
    const noLoop = player(items, { loop: false });
    noLoop.fns.advanceToNext();
    noLoop.fns.advanceToNext();
    expect(noLoop.fns.upcomingIndex()).toBe(-1);
  });

  it('in a shuffled playlist that loops, is the item shown after the reshuffle', () => {
    const items = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => img(id));
    for (let round = 0; round < 20; round++) {
      const p = player(items, { shuffle: true });
      for (let i = 0; i < items.length - 1; i++) p.fns.advanceToNext();
      const predicted = p.fns.upcomingIndex();
      expect(p.fns.upcomingIndex()).toBe(predicted); // drawn once
      p.fns.advanceToNext();
      expect(p.fns.shown()).toBe(predicted);
    }
  });
});

describe('preloading the next image', () => {
  it('downloads the next image once, without decoding it yet', () => {
    const p = player([img('a'), img('b')]);
    p.fns.preloadNext();
    p.fns.preloadNext();
    expect(p.images).toHaveLength(1);
    expect(p.images[0].src).toBe('https://cdn.test/b.jpg');
    expect(p.fns.preloaded()).toMatchObject({ url: 'https://cdn.test/b.jpg' });
  });

  it('does not preload a video, a web page or a YouTube video', () => {
    for (const type of ['video', 'web', 'youtube']) {
      const p = player([img('a'), { id: 'b', url: 'https://cdn.test/b', type }]);
      p.fns.preloadNext();
      expect(p.images).toHaveLength(0);
    }
  });

  it('opens no second copy of the same address (a single image or camera stream)', () => {
    const p = player([img('a')]);
    p.fns.preloadNext();
    expect(p.images).toHaveLength(0);
  });

  it('preloads nothing behind an image that stays for good (default duration 0)', () => {
    const p = player([img('a'), img('b')], { imageDuration: 0 });
    p.fns.preloadNext();
    expect(p.images).toHaveLength(0);
    // an image with a duration of its own does move on
    const timed = player([img('a', { duration: 5 }), img('b')], { imageDuration: 0 });
    timed.fns.preloadNext();
    expect(timed.images).toHaveLength(1);
  });

  it('keeps one image at most: a preload no longer needed is stopped', () => {
    const p = player([img('a'), img('b'), { id: 'v', url: 'https://cdn.test/v.mp4', type: 'video' }]);
    p.fns.preloadNext();
    const first = p.images[0];
    p.fns.advanceToNext(); // now on b (the stand-in loadMedia does not take the preload)
    p.fns.preloadNext(); // the next is a video
    expect(first.dropped).toBe(true);
    expect(p.fns.preloaded()).toBeNull();
  });

  it('hands over the preloaded image, and tries again from scratch when it failed', () => {
    const p = player([img('a'), img('b')]);
    p.fns.preloadNext();
    const pre = p.images[0];
    expect(p.fns.imageFor('https://cdn.test/b.jpg')).toBe(pre);
    expect(p.fns.preloaded()).toBeNull();

    const failed = player([img('a'), img('b')]);
    failed.fns.preloadNext();
    failed.images[0].finish(false);
    const fresh = failed.fns.imageFor('https://cdn.test/b.jpg');
    expect(fresh).not.toBe(failed.images[0]);
    expect(failed.images[0].dropped).toBe(true);
    expect((fresh as FakeImage).src).toBe('https://cdn.test/b.jpg');
  });

  it('drops a preload made for another item (a tap on previous)', () => {
    const p = player([img('a'), img('b'), img('c')]);
    p.fns.preloadNext();
    const other = p.fns.imageFor('https://cdn.test/c.jpg') as FakeImage;
    expect(p.images[0].dropped).toBe(true);
    expect(other.src).toBe('https://cdn.test/c.jpg');
  });
});

describe('the spinner', () => {
  it('waits before it shows, and does not show if the item is ready in time', () => {
    const p = player([img('a')]);
    p.fns.showLoading(p.slowMs);
    expect(p.loadingEl.className).toBe('loading-overlay');
    expect(p.timers.map((t) => t.ms)).toEqual([p.slowMs]);
    p.fns.hideLoading();
    expect(p.timers[0].cleared).toBe(true);
    p.fns.showLoading(p.slowMs);
    p.timers[1].fn();
    expect(p.loadingEl.className).toBe('loading-overlay show');
  });

  it('shows at once without a delay (the first item, a web page)', () => {
    const p = player([img('a')]);
    p.fns.showLoading();
    expect(p.loadingEl.className).toBe('loading-overlay show');
  });

  it('waits a second or so: long enough for a photo, short enough for a slow one', () => {
    const p = player([img('a')]);
    expect(p.slowMs).toBeGreaterThanOrEqual(500);
    expect(p.slowMs).toBeLessThanOrEqual(2000);
  });
});

describe('showing the next image', () => {
  it('fades a preloaded image in with no spinner, once decoded', async () => {
    const p = player([img('a'), img('b')]);
    p.fns.preloadNext();
    p.images[0].finish();
    p.fns.advanceToNext();
    p.fns.loadImage(p.slot, { url: 'https://cdn.test/b.jpg', type: 'image', duration: 10 }, false);
    expect(p.slot.children[0]).toBe(p.images[0]);
    expect(p.timers).toHaveLength(0); // no spinner, not even a delayed one
    expect(p.calls.swap).toBe(0); // waiting for the decode
    await flush();
    expect(p.calls.swap).toBe(1);
    expect(p.calls.hold).toEqual([10]);
  });

  it('keeps the current item on screen while a slow image loads, spinner after the delay only', async () => {
    const p = player([img('a'), img('b')]);
    p.fns.loadImage(p.slot, { url: 'https://cdn.test/b.jpg', type: 'image', duration: 10 }, false);
    expect(p.loadingEl.className).toBe('loading-overlay');
    expect(p.timers.map((t) => t.ms)).toEqual([p.slowMs]);
    (p.slot.children[0] as FakeImage).finish();
    await flush();
    expect(p.calls.swap).toBe(1);
    expect(p.timers[0].cleared).toBe(true);
  });

  it('shows the spinner at once for the first item, and puts it in place without a swap', async () => {
    const p = player([img('a'), img('b')]);
    p.fns.loadImage(p.slot, { url: 'https://cdn.test/a.jpg', type: 'image', duration: 10 }, true);
    expect(p.loadingEl.className).toBe('loading-overlay show');
    (p.slot.children[0] as FakeImage).finish();
    await flush();
    expect(p.calls.first).toBe(1);
    expect(p.calls.swap).toBe(0);
    expect(p.loadingEl.className).toBe('loading-overlay');
  });

  it('does not show an image that finishes after the playlist moved on', async () => {
    const p = player([img('a'), img('b'), img('c')]);
    p.fns.loadImage(p.slot, { url: 'https://cdn.test/b.jpg', type: 'image', duration: 10 }, false);
    p.fns.bump(); // a tap on next
    (p.slot.children[0] as FakeImage).finish();
    await flush();
    expect(p.calls.swap).toBe(0);
    expect(p.calls.hold).toEqual([]);
  });
});

describe('the crossfade', () => {
  const { html } = player([img('a'), img('b')]);

  it('the script of the page compiles', () => {
    const script = html.slice(html.indexOf('<script>') + 8, html.lastIndexOf('</script>'));
    expect(() => new Function(script)).not.toThrow();
  });

  it('fades the new item in over the old one, which stays fully visible underneath', () => {
    const css = (selector: string) => {
      const start = html.indexOf(`${selector} {`);
      return html.slice(start, html.indexOf('}', start));
    };
    expect(css('.media-slot.leaving')).toMatch(/opacity: 1;/);
    expect(css('.media-slot.leaving')).toMatch(/z-index: 1;/);
    expect(css('.media-slot.active')).toMatch(/z-index: 2;/);
    // painted with the background colour, so the bars of a photo in "contain" hide the old one
    expect(css('.media-slot')).toContain('background: #123456;');
    expect(css('.media-slot')).toContain('transition: opacity 800ms ease-in-out;');
  });

  it('is a cut when the crossfade is off', () => {
    const off = player([img('a')], { transitionEnabled: false }).html;
    expect(off).not.toContain('transition: opacity 800ms');
  });
});
