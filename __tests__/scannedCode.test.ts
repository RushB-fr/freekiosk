/**
 * The first launch reads two kinds of QR code with one scanner: a setup code from the website and
 * a FreeKiosk Cloud enrollment code. They must never be mistaken for each other.
 */
import { classifyScannedCode, parseCloudEnrollmentQr } from '../src/utils/scannedCode';

describe('parseCloudEnrollmentQr', () => {
  it('reads the bare token the cloud dashboard encodes', () => {
    expect(parseCloudEnrollmentQr('A1B2C3')).toEqual({ token: 'A1B2C3' });
    expect(parseCloudEnrollmentQr('  a1b2c3\n')).toEqual({ token: 'a1b2c3' });
  });

  it('reads a structured code with the server address', () => {
    expect(parseCloudEnrollmentQr('{"url":"https://cloud.example.com","token":"A1B2C3"}')).toEqual({
      token: 'A1B2C3',
      url: 'https://cloud.example.com',
    });
    expect(parseCloudEnrollmentQr('https://cloud.example.com|A1B2C3')).toEqual({
      token: 'A1B2C3',
      url: 'https://cloud.example.com',
    });
  });

  it('drops a server address that is not http(s)', () => {
    expect(parseCloudEnrollmentQr('{"url":"javascript:alert(1)","token":"A1B2C3"}')).toEqual({ token: 'A1B2C3' });
    expect(parseCloudEnrollmentQr('ftp://x|A1B2C3')).toBeNull();
  });

  it('refuses anything else', () => {
    for (const raw of ['', 'abc', 'hello world', 'https://example.com', 'A'.repeat(33), '{"token":"a b"}', '[1,2]', '{"url":"https://x"}']) {
      expect(parseCloudEnrollmentQr(raw)).toBeNull();
    }
  });

  it('never takes a setup code for a cloud code', () => {
    expect(parseCloudEnrollmentQr('{"freekiosk":1,"url":"https://example.com","token":"A1B2C3"}')).toBeNull();
  });
});

describe('classifyScannedCode', () => {
  it('sorts a cloud code, a setup code and anything else', () => {
    expect(classifyScannedCode('A1B2C3')).toEqual({ kind: 'cloud', code: { token: 'A1B2C3' } });

    const setup = classifyScannedCode('{"freekiosk":1,"url":"https://example.com"}');
    expect(setup.kind).toBe('setup');
    expect(setup.kind === 'setup' && setup.result.ok).toBe(true);

    expect(classifyScannedCode('hello world')).toEqual({ kind: 'unknown' });
    expect(classifyScannedCode('{"some":"json"}')).toEqual({ kind: 'unknown' });
  });

  it('keeps a broken setup code a setup code, so its own error is shown', () => {
    const newer = classifyScannedCode('{"freekiosk":99,"url":"https://example.com"}');
    expect(newer).toEqual({ kind: 'setup', result: { ok: false, error: 'version' } });
  });
});
