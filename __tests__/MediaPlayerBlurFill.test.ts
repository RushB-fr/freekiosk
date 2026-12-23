/**
 * #270: with the Contain fit mode, the bars around an image that does not match the screen can be
 * filled with a blurred, zoomed copy of the same image instead of the background colour.
 * Off by default; images only. The setting travels like the other media player settings: storage,
 * cloud config (general.mediaPlayer.blurFill), backup, ADB.
 */
export {};

jest.mock('react-native-webview', () => ({ WebView: 'WebView' }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const { NativeModules } = require('react-native');
NativeModules.HttpServerModule = {
  executeNativeCommand: jest.fn(),
  captureScreenshotBase64: jest.fn(),
};

const { generatePlayerHTML } = require('../src/components/MediaPlayerComponent');
const AsyncStorage = require('@react-native-async-storage/async-storage');
const { StorageService } = require('../src/utils/storage');
declare const __dirname: string;
const fs = require('fs');
const path = require('path');

const store = AsyncStorage.default ?? AsyncStorage;
const read = (...p: string[]) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

const BASE = {
  autoPlay: true, loop: true, shuffle: false, imageDuration: 10, showControls: false,
  fitMode: 'contain', backgroundColor: '#000000', transitionEnabled: true, transitionDuration: 500,
  muteVideo: false, unattended: false,
  items: [{ id: 'a', url: 'https://cdn.test/a.jpg', type: 'image' }],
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

function fill(opts: { blurFill?: boolean; image: [number, number]; screen: [number, number]; canFilter?: boolean }) {
  const html: string = generatePlayerHTML({ ...BASE, blurFill: opts.blurFill ?? true });
  const settingsLine = html.slice(html.indexOf('var SETTINGS = '), html.indexOf('};', html.indexOf('var SETTINGS = ')) + 2);
  const calls: Array<[string, unknown[]]> = [];
  const ctx: Record<string, unknown> = {
    fillStyle: '',
    drawImage: (...a: unknown[]) => calls.push(['drawImage', [...a, ctx.filter]]),
    fillRect: (...a: unknown[]) => calls.push(['fillRect', a]),
  };
  if (opts.canFilter !== false) ctx.filter = 'none';
  const canvas: Record<string, unknown> = { getContext: () => ctx };
  const inserted: unknown[] = [];
  const slot = {
    clientWidth: opts.screen[0], clientHeight: opts.screen[1], firstChild: 'img',
    insertBefore: (el: unknown, before: unknown) => inserted.push([el, before]),
  };
  const img = { naturalWidth: opts.image[0], naturalHeight: opts.image[1] };
  const fn = new Function('document', 'window', `${settingsLine}\n${extract(html, 'addBlurFill')}\nreturn addBlurFill;`)(
    { createElement: () => canvas },
    { innerWidth: opts.screen[0], innerHeight: opts.screen[1] },
  );
  fn(slot, img);
  return { html, calls, canvas, inserted };
}

describe('the blurred fill in the player page', () => {
  it('is off by default, and the page is then the same as before', () => {
    const without: string = generatePlayerHTML(BASE);
    const off: string = generatePlayerHTML({ ...BASE, blurFill: false });
    expect(off).toBe(without);
    expect(without).toContain('blurFill: false');
    expect(without).not.toContain('canvas.blur-fill {');
  });

  it('only applies to Contain: Cover and Fill leave no bars', () => {
    expect(generatePlayerHTML({ ...BASE, blurFill: true })).toContain('blurFill: true');
    for (const fitMode of ['cover', 'fill']) {
      const html: string = generatePlayerHTML({ ...BASE, fitMode, blurFill: true });
      expect(html).toContain('blurFill: false');
      expect(html).not.toContain('canvas.blur-fill {');
    }
  });

  it('puts a small blurred copy behind a portrait photo on a landscape screen', () => {
    const r = fill({ image: [3000, 4000], screen: [1280, 800] });
    expect(r.inserted).toHaveLength(1);
    expect(r.inserted[0]).toEqual([r.canvas, 'img']); // behind the image
    expect(r.canvas.className).toBe('blur-fill');
    // drawn small: the blur costs a few thousand pixels, not a full screen
    expect(r.canvas.width).toBe(64);
    expect(r.canvas.height).toBe(85);
    const draw = r.calls.find((c) => c[0] === 'drawImage') as [string, unknown[]];
    expect(draw[1][draw[1].length - 1]).toMatch(/^blur\(/);
    // a little larger than the canvas, so the blur does not fade out at the edges
    expect(draw[1][1]).toBeLessThan(0);
    expect(draw[1][3]).toBeGreaterThan(64);
  });

  it('draws nothing for an image that already has the shape of the screen', () => {
    expect(fill({ image: [1920, 1200], screen: [1280, 800] }).inserted).toHaveLength(0);
  });

  it('draws nothing for an image without a size (an SVG without dimensions) or when off', () => {
    expect(fill({ image: [0, 0], screen: [1280, 800] }).inserted).toHaveLength(0);
    expect(fill({ blurFill: false, image: [3000, 4000], screen: [1280, 800] }).inserted).toHaveLength(0);
  });

  it('without canvas filters (old WebView), uses an even smaller copy, still behind the image', () => {
    const r = fill({ image: [3000, 4000], screen: [1280, 800], canFilter: false });
    expect(r.inserted).toHaveLength(1);
    expect(r.canvas.width).toBe(16);
  });

  it('keeps the image above its copy, and the script of the page compiles', () => {
    const html: string = generatePlayerHTML({ ...BASE, blurFill: true });
    expect(html).toContain('.media-slot img { position: relative; }');
    expect(html.match(/addBlurFill\(/g)).toHaveLength(2); // the definition, and loadImage (first and next images alike)
    const script = html.slice(html.indexOf('<script>') + 8, html.lastIndexOf('</script>'));
    expect(() => new Function(script)).not.toThrow();
  });
});

describe('the blurred fill setting', () => {
  beforeEach(async () => {
    await store.clear();
  });

  it('is off by default, and saved like the other settings', async () => {
    expect(await StorageService.getMediaPlayerBlurFill()).toBe(false);
    await StorageService.saveMediaPlayerBlurFill(true);
    expect(await StorageService.getMediaPlayerBlurFill()).toBe(true);
    expect(await store.getItem('@kiosk_media_player_blur_fill')).toBe('true');
  });

  it('travels in the cloud config as general.mediaPlayer.blurFill', async () => {
    let config: any = await StorageService.exportConfig();
    expect(config.general.mediaPlayer.blurFill).toBe(false);

    await StorageService.importConfig({ general: { mediaPlayer: { blurFill: true } } });
    expect(await StorageService.getMediaPlayerBlurFill()).toBe(true);
    config = await StorageService.exportConfig();
    expect(config.general.mediaPlayer.blurFill).toBe(true);

    // a config without it, or with something else than a boolean, leaves the device's choice alone
    await StorageService.importConfig({ general: { mediaPlayer: { loop: true } } });
    await StorageService.importConfig({ general: { mediaPlayer: { blurFill: 'yes' } } });
    expect(await StorageService.getMediaPlayerBlurFill()).toBe(true);

    await StorageService.importConfig({ general: { mediaPlayer: { blurFill: false } } });
    expect(await StorageService.getMediaPlayerBlurFill()).toBe(false);
  });

  it('is reset by clearAll, kept by backups, and set over ADB', async () => {
    await StorageService.saveMediaPlayerBlurFill(true);
    await StorageService.clearAll();
    expect(await StorageService.getMediaPlayerBlurFill()).toBe(false);

    expect(read('src', 'utils', 'BackupService.ts')).toContain("'@kiosk_media_player_blur_fill'");
    expect(read('android', 'app', 'src', 'main', 'java', 'com', 'freekiosk', 'MainActivity.kt'))
      .toContain('"media_player_blur_fill" to "@kiosk_media_player_blur_fill"');
    expect(read('docs', 'adb-configuration.md')).toContain('`--ez media_player_blur_fill true`');
  });
});
