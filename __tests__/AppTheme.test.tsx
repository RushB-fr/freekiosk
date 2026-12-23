/**
 * Settings > General > Appearance (#164): light, dark or the device's theme, for the settings
 * and PIN screens. Light stays the default, so nothing changes until someone picks another one.
 */
import React from 'react';
import { Text, View } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import {
  DEFAULT_APP_THEME,
  getAppThemeSetting,
  normalizeAppTheme,
  publishAppThemeSetting,
  resolveAppTheme,
  subscribeAppThemeSetting,
} from '../src/theme/appTheme';
import Colors, { DarkColors } from '../src/theme/colors';
import { AppThemeScope, useTheme, useThemedStyles, type ThemeTokens } from '../src/theme/ThemeContext';

const mockColorScheme = jest.fn<string | null, []>(() => 'light');
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({
  __esModule: true,
  default: () => mockColorScheme(),
}));

describe('resolving the theme', () => {
  it('is light by default, and for any value it does not know', () => {
    expect(DEFAULT_APP_THEME).toBe('light');
    expect(normalizeAppTheme(null)).toBe('light');
    expect(normalizeAppTheme(undefined)).toBe('light');
    expect(normalizeAppTheme('')).toBe('light');
    expect(normalizeAppTheme('night')).toBe('light');
    expect(normalizeAppTheme(true)).toBe('light');
    expect(resolveAppTheme('purple', 'dark')).toBe('light');
  });

  it('reads the values ADB, a backup or the cloud may write', () => {
    expect(normalizeAppTheme('dark')).toBe('dark');
    expect(normalizeAppTheme(' DARK ')).toBe('dark');
    expect(normalizeAppTheme('System')).toBe('system');
    expect(normalizeAppTheme('light')).toBe('light');
  });

  it('keeps light and dark whatever the device says', () => {
    for (const system of ['light', 'dark', null, undefined]) {
      expect(resolveAppTheme('light', system)).toBe('light');
      expect(resolveAppTheme('dark', system)).toBe('dark');
    }
  });

  it('follows the device with system, and counts an unknown device theme as light', () => {
    expect(resolveAppTheme('system', 'dark')).toBe('dark');
    expect(resolveAppTheme('system', 'light')).toBe('light');
    expect(resolveAppTheme('system', null)).toBe('light');
    expect(resolveAppTheme('system', undefined)).toBe('light');
  });
});

describe('the setting in memory', () => {
  afterEach(() => publishAppThemeSetting('light'));

  it('tells the screens when it changes, once, and not when it stays the same', () => {
    const listener = jest.fn();
    const unsubscribe = subscribeAppThemeSetting(listener);
    publishAppThemeSetting('dark');
    publishAppThemeSetting('dark');
    expect(getAppThemeSetting()).toBe('dark');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith('dark');
    publishAppThemeSetting('bogus');
    expect(getAppThemeSetting()).toBe('light');
    unsubscribe();
    publishAppThemeSetting('system');
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe('the dark palette', () => {
  const hex = /^#[0-9a-f]{6}$/i;

  it('has every key of the light one, as #RRGGBB (some components append an alpha byte)', () => {
    expect(Object.keys(DarkColors).sort()).toEqual(Object.keys(Colors).sort());
    expect(Object.entries(DarkColors).filter(([, value]) => !hex.test(value))).toEqual([]);
  });

  // WCAG relative luminance and contrast ratio
  const luminance = (color: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = parseInt(color.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };

  it('keeps the text readable on the surfaces it is drawn on', () => {
    const D = DarkColors;
    const pairs: Array<[string, string, string, string, number]> = [
      ['textPrimary', D.textPrimary, 'surface', D.surface, 4.5],
      ['textPrimary', D.textPrimary, 'background', D.background, 4.5],
      ['textSecondary', D.textSecondary, 'surface', D.surface, 4.5],
      ['textSecondary', D.textSecondary, 'surfaceVariant', D.surfaceVariant, 4.5],
      ['textHint', D.textHint, 'surface', D.surface, 4.5],
      ['tabActive', D.tabActive, 'surface', D.surface, 4.5],
      ['tabInactive', D.tabInactive, 'surface', D.surface, 4.5],
      ['primary', D.primary, 'surface', D.surface, 4.4],
      ['primaryDark', D.primaryDark, 'primaryLight', D.primaryLight, 4.5],
      ['infoDark', D.infoDark, 'infoLight', D.infoLight, 4.5],
      ['successDark', D.successDark, 'successLight', D.successLight, 4.5],
      ['warningDark', D.warningDark, 'warningLight', D.warningLight, 4.5],
      ['errorDark', D.errorDark, 'errorLight', D.errorLight, 4.5],
      ['textOnPrimary', D.textOnPrimary, 'border (secondary button)', D.border, 4.5],
      ['textOnPrimary', D.textOnPrimary, 'textDisabled (disabled button)', D.textDisabled, 4.5],
      // The brand blue carries white labels in both themes, at the same contrast as before
      ['textOnPrimary', D.textOnPrimary, 'primary', D.primary, 3],
    ];
    const tooLow = pairs
      .map(([fg, f, bg, b, min]) => ({ pair: `${fg} on ${bg}`, ratio: Number(contrast(f, b).toFixed(2)), min }))
      .filter(({ ratio, min }) => ratio < min);
    expect(tooLow).toEqual([]);
  });
});

describe('the theme scope', () => {
  let seen: ThemeTokens | null = null;
  const makeStyles = ({ Colors: c }: ThemeTokens) => ({ box: { backgroundColor: c.surface } });
  const Probe: React.FC = () => {
    seen = useTheme();
    const styles = useThemedStyles(makeStyles);
    return (
      <View testID="box" style={styles.box}>
        <Text>probe</Text>
      </View>
    );
  };
  const mounted: ReactTestRenderer.ReactTestRenderer[] = [];
  const render = async (element: React.ReactElement) => {
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(element);
    });
    mounted.push(renderer);
    return renderer;
  };
  const boxColor = (renderer: ReactTestRenderer.ReactTestRenderer) =>
    renderer.root.findByProps({ testID: 'box' }).props.style.backgroundColor;

  afterEach(async () => {
    await act(async () => {
      mounted.splice(0).forEach((renderer) => renderer.unmount());
    });
    publishAppThemeSetting('light');
    mockColorScheme.mockReturnValue('light');
  });

  it('gives the light theme outside a scope, whatever the setting (setup wizard, kiosk dialogs)', async () => {
    publishAppThemeSetting('dark');
    const renderer = await render(<Probe />);
    expect(seen?.scheme).toBe('light');
    expect(boxColor(renderer)).toBe(Colors.surface);
  });

  it('draws in light by default, as before', async () => {
    mockColorScheme.mockReturnValue('dark');
    const renderer = await render(<AppThemeScope><Probe /></AppThemeScope>);
    expect(seen?.scheme).toBe('light');
    expect(boxColor(renderer)).toBe(Colors.surface);
  });

  it('switches at once when the setting changes', async () => {
    const renderer = await render(<AppThemeScope><Probe /></AppThemeScope>);
    await act(async () => publishAppThemeSetting('dark'));
    expect(seen?.scheme).toBe('dark');
    expect(seen?.pick('a', 'b')).toBe('b');
    expect(boxColor(renderer)).toBe(DarkColors.surface);
    await act(async () => publishAppThemeSetting('light'));
    expect(boxColor(renderer)).toBe(Colors.surface);
  });

  it('follows the device with system', async () => {
    publishAppThemeSetting('system');
    mockColorScheme.mockReturnValue('dark');
    const renderer = await render(<AppThemeScope><Probe /></AppThemeScope>);
    expect(boxColor(renderer)).toBe(DarkColors.surface);
  });
});
