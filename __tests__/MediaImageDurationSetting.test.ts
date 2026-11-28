import { parseMediaImageDuration } from '../src/utils/mediaImageDuration';

describe('the default image duration typed in the settings (#230)', () => {
  it('keeps 0, which means "no end"', () => {
    expect(parseMediaImageDuration('0')).toBe(0);
  });

  it('keeps a duration in seconds', () => {
    expect(parseMediaImageDuration('1')).toBe(1);
    expect(parseMediaImageDuration('25')).toBe(25);
    expect(parseMediaImageDuration('3600')).toBe(3600);
  });

  it('caps it at an hour and refuses a negative number', () => {
    expect(parseMediaImageDuration('99999')).toBe(3600);
    expect(parseMediaImageDuration('-4')).toBe(0);
  });

  it('falls back to 10 seconds for what is not a number', () => {
    expect(parseMediaImageDuration('')).toBe(10);
    expect(parseMediaImageDuration('abc')).toBe(10);
    expect(parseMediaImageDuration('   ')).toBe(10);
  });

  it('reads the leading number of "12.7" and "30s" like the field always did', () => {
    expect(parseMediaImageDuration('12.7')).toBe(12);
    expect(parseMediaImageDuration('30s')).toBe(30);
  });
});
