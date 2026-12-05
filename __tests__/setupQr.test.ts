import { carriesSecrets, parseSetupQr, SETUP_QR_MAX_LENGTH } from '../src/utils/setupQr';

const NOW = Date.parse('2026-12-03T12:00:00Z');
const qr = (extra: Record<string, unknown> = {}) => JSON.stringify({ freekiosk: 1, url: 'https://example.com', ...extra });

describe('parseSetupQr', () => {
  it('accepts the smallest code: a version and a page', () => {
    expect(parseSetupQr(qr(), NOW)).toEqual({ ok: true, config: { url: 'https://example.com' } });
  });

  it('normalises the page address like the wizard does', () => {
    const result = parseSetupQr(qr({ url: 'example.com/dashboard' }), NOW);
    expect(result.ok && result.config.url).toBe('https://example.com/dashboard');
  });

  it('reads every optional field', () => {
    const result = parseSetupQr(
      qr({
        kiosk: true,
        autoLaunch: false,
        orientation: 'reverse_landscape',
        brightness: 60.4,
        statusBar: true,
        pin: '1234',
        apiKey: 'abcdefgh12345678',
        expires: '2026-12-31T22:59:59Z',
      }),
      NOW,
    );
    expect(result).toEqual({
      ok: true,
      config: {
        url: 'https://example.com',
        kiosk: true,
        autoLaunch: false,
        orientation: 'reverse_landscape',
        brightness: 60,
        statusBar: true,
        pin: '1234',
        apiKey: 'abcdefgh12345678',
        expires: '2026-12-31T22:59:59Z',
      },
    });
  });

  it('ignores fields it does not know, so a newer website does not break this app', () => {
    const result = parseSetupQr(qr({ somethingNew: 42, nested: { a: 1 } }), NOW);
    expect(result).toEqual({ ok: true, config: { url: 'https://example.com' } });
  });

  it('refuses text that is not a FreeKiosk code', () => {
    for (const raw of ['', 'hello', '[]', 'null', '42', '{"url":"https://example.com"}', 'https://example.com']) {
      expect(parseSetupQr(raw, NOW)).toEqual({ ok: false, error: 'notQr' });
    }
  });

  it('refuses a payload larger than any real code', () => {
    expect(parseSetupQr(qr({ pad: 'x'.repeat(SETUP_QR_MAX_LENGTH) }), NOW)).toEqual({ ok: false, error: 'notQr' });
  });

  it('refuses a version it does not know, with its own reason', () => {
    expect(parseSetupQr(JSON.stringify({ freekiosk: 3, url: 'https://example.com' }), NOW)).toEqual({ ok: false, error: 'version' });
    expect(parseSetupQr(JSON.stringify({ freekiosk: '1', url: 'https://example.com' }), NOW)).toEqual({ ok: false, error: 'version' });
  });

  it('refuses an expired code and accepts one that has not expired yet', () => {
    expect(parseSetupQr(qr({ expires: '2026-12-03T11:59:59Z' }), NOW)).toEqual({ ok: false, error: 'expired' });
    expect(parseSetupQr(qr({ expires: '2026-12-03T12:00:00Z' }), NOW).ok).toBe(true);
  });

  it('refuses an expiry that is not a date', () => {
    expect(parseSetupQr(qr({ expires: 'next week' }), NOW)).toEqual({ ok: false, error: 'invalidField', field: 'expires' });
    expect(parseSetupQr(qr({ expires: 20261231 }), NOW)).toEqual({ ok: false, error: 'invalidField', field: 'expires' });
  });

  it('refuses a missing, empty or blocked page address', () => {
    expect(parseSetupQr(JSON.stringify({ freekiosk: 1 }), NOW)).toEqual({ ok: false, error: 'invalidUrl' });
    expect(parseSetupQr(qr({ url: '' }), NOW)).toEqual({ ok: false, error: 'invalidUrl' });
    // eslint-disable-next-line no-script-url
    expect(parseSetupQr(qr({ url: 'javascript:alert(1)' }), NOW)).toEqual({ ok: false, error: 'invalidUrl' });
    expect(parseSetupQr(qr({ url: 42 }), NOW)).toEqual({ ok: false, error: 'invalidUrl' });
  });

  it('refuses a field of the wrong type or outside its range, and names it', () => {
    const bad: Array<[string, unknown]> = [
      ['kiosk', 'yes'],
      ['autoLaunch', 1],
      ['statusBar', null],
      ['orientation', 'diagonal'],
      ['brightness', 101],
      ['brightness', -1],
      ['brightness', '50'],
      ['pin', '12'],
      ['pin', '1234567'],
      ['pin', 'abcd'],
      ['pin', 1234],
      ['apiKey', 'short'],
      ['apiKey', 'has a space in it'],
      ['apiKey', 'x'.repeat(129)],
    ];
    for (const [field, value] of bad) {
      expect(parseSetupQr(qr({ [field]: value }), NOW)).toEqual({ ok: false, error: 'invalidField', field });
    }
  });
});

describe('format version 2: settings', () => {
  const v2 = (settings: unknown, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ freekiosk: 2, url: 'https://example.com', settings, ...extra });

  it('still reads a version-1 code made before version 2 existed (golden)', () => {
    const golden =
      '{"freekiosk":1,"url":"https://example.com","kiosk":true,"autoLaunch":true,"orientation":"auto","brightness":60,"statusBar":false,"pin":"1234","apiKey":"abcdefgh12345678","expires":"2026-12-31T22:59:59Z"}';
    expect(parseSetupQr(golden, NOW)).toEqual({
      ok: true,
      config: {
        url: 'https://example.com',
        kiosk: true,
        autoLaunch: true,
        orientation: 'auto',
        brightness: 60,
        statusBar: false,
        pin: '1234',
        apiKey: 'abcdefgh12345678',
        expires: '2026-12-31T22:59:59Z',
      },
    });
  });

  it('reads every wave 1 setting by its dotted path', () => {
    const result = parseSetupQr(
      v2({
        general: { autoReload: true, hideErrorUrl: false, alwaysLoadFromNetwork: true, inactivityReturn: { enabled: true, delay: 120 } },
        display: { pullToRefresh: true, disableOverscroll: true, zoom: { level: 150, mode: 'fit', disableUserZoom: true } },
        security: { returnTapCount: 4, returnTapTimeout: 2000, pinMaxAttempts: 7 },
      }),
      NOW,
    );
    expect(result).toEqual({
      ok: true,
      config: {
        url: 'https://example.com',
        settings: {
          'general.autoReload': true,
          'general.hideErrorUrl': false,
          'general.alwaysLoadFromNetwork': true,
          'general.inactivityReturn.enabled': true,
          'general.inactivityReturn.delay': 120,
          'display.pullToRefresh': true,
          'display.disableOverscroll': true,
          'display.zoom.level': 150,
          'display.zoom.mode': 'fit',
          'display.zoom.disableUserZoom': true,
          'security.returnTapCount': 4,
          'security.returnTapTimeout': 2000,
          'security.pinMaxAttempts': 7,
        },
      },
    });
  });

  it('keeps the version-1 fields of a version-2 code', () => {
    const result = parseSetupQr(v2({ general: { autoReload: true } }, { pin: '1234', brightness: 50 }), NOW);
    expect(result.ok && result.config).toMatchObject({ pin: '1234', brightness: 50, settings: { 'general.autoReload': true } });
  });

  it('accepts a version-2 code without settings or with an empty object', () => {
    expect(parseSetupQr(JSON.stringify({ freekiosk: 2, url: 'https://example.com' }), NOW)).toEqual({ ok: true, config: { url: 'https://example.com' } });
    expect(parseSetupQr(v2({}), NOW)).toEqual({ ok: true, config: { url: 'https://example.com' } });
  });

  it('ignores settings in a version-1 code', () => {
    const raw = JSON.stringify({ freekiosk: 1, url: 'https://example.com', settings: { general: { autoReload: true } } });
    expect(parseSetupQr(raw, NOW)).toEqual({ ok: true, config: { url: 'https://example.com' } });
  });

  it('lists the settings it does not apply, such as the iOS-only one', () => {
    const result = parseSetupQr(v2({ general: { autoReload: true }, security: { acceptAllCertificates: true }, future: { thing: 1 } }), NOW);
    expect(result.ok && result.config.unusedSettings).toEqual(['security.acceptAllCertificates', 'future.thing']);
    expect(result.ok && result.config.settings).toEqual({ 'general.autoReload': true });
  });

  it('refuses a wrong type or a value out of range, naming the dotted path', () => {
    const bad: Array<[string, unknown]> = [
      ['general.autoReload', 'yes'],
      ['general.inactivityReturn.delay', 4],
      ['general.inactivityReturn.delay', 3601],
      ['general.inactivityReturn.delay', 60.5],
      ['display.zoom.level', 49],
      ['display.zoom.level', 201],
      ['display.zoom.mode', 'sideways'],
      ['display.zoom.mode', 1],
      ['security.returnTapCount', 2],
      ['security.returnTapCount', 11],
      ['security.returnTapTimeout', 999],
      ['security.returnTapTimeout', 5001],
      ['security.pinMaxAttempts', 2],
      ['security.pinMaxAttempts', '5'],
    ];
    for (const [path, value] of bad) {
      const settings: Record<string, unknown> = {};
      let node = settings;
      const parts = path.split('.');
      parts.slice(0, -1).forEach((part) => {
        node[part] = {};
        node = node[part] as Record<string, unknown>;
      });
      node[parts[parts.length - 1]] = value;
      expect(parseSetupQr(v2(settings), NOW)).toEqual({ ok: false, error: 'invalidField', field: path });
    }
  });

  it('refuses settings that are not an object', () => {
    for (const settings of ['x', 1, [], null]) {
      expect(parseSetupQr(v2(settings), NOW)).toEqual({ ok: false, error: 'invalidField', field: 'settings' });
    }
  });
});

describe('carriesSecrets', () => {
  it('is true when the code holds a PIN or an API key', () => {
    expect(carriesSecrets({ url: 'https://example.com', pin: '1234' })).toBe(true);
    expect(carriesSecrets({ url: 'https://example.com', apiKey: 'abcdefgh12345678' })).toBe(true);
    expect(carriesSecrets({ url: 'https://example.com', kiosk: true })).toBe(false);
  });
});
