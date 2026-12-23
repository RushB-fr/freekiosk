/**
 * The shared settings components in the dark theme (#164): every text they draw must be light
 * enough to read on the dark cards. Dark text on a dark background is the failure to avoid.
 */
import React from 'react';
import { StyleSheet, Text, TextInput } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { publishAppThemeSetting } from '../src/theme/appTheme';
import Colors, { DarkColors } from '../src/theme/colors';
import { AppThemeScope } from '../src/theme/ThemeContext';
import SettingsSection from '../src/components/settings/SettingsSection';
import SettingsSwitch from '../src/components/settings/SettingsSwitch';
import SettingsInput from '../src/components/settings/SettingsInput';
import SettingsRadioGroup from '../src/components/settings/SettingsRadioGroup';
import SettingsButton from '../src/components/settings/SettingsButton';
import SettingsInfoBox from '../src/components/settings/SettingsInfoBox';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('../src/components/Icon', () => 'Icon');

const luminance = (color: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(color.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrastOnSurface = (color: string) =>
  (luminance(color) + 0.05) / (luminance(DarkColors.surface) + 0.05);

const Screen: React.FC = () => (
  <AppThemeScope>
    <SettingsSection title="section" icon="cog">
      <SettingsSwitch label="switch" hint="switch hint" value onValueChange={() => {}} />
      <SettingsSwitch label="disabled switch" hint="hint" value={false} disabled onValueChange={() => {}} />
      <SettingsInput label="input" hint="input hint" value="text" placeholder="placeholder" onChangeText={() => {}} />
      <SettingsInput label="input error" value="" error="error" onChangeText={() => {}} />
      <SettingsRadioGroup
        label="radio"
        hint="radio hint"
        options={[
          { value: 'a', label: 'A', hint: 'a hint' },
          { value: 'b', label: 'B' },
        ]}
        value="a"
        onValueChange={() => {}}
      />
      <SettingsButton title="primary" onPress={() => {}} />
      <SettingsButton title="secondary" variant="secondary" onPress={() => {}} />
      <SettingsButton title="outline" variant="outline" onPress={() => {}} />
    </SettingsSection>
    {(['info', 'warning', 'error', 'success'] as const).map((variant) => (
      <SettingsInfoBox key={variant} title={variant} variant={variant}>
        <Text>unused</Text>
      </SettingsInfoBox>
    ))}
    {(['info', 'warning', 'error', 'success'] as const).map((variant) => (
      <SettingsSection key={variant} title={variant} variant={variant}>
        {null}
      </SettingsSection>
    ))}
  </AppThemeScope>
);

const textColors = (renderer: ReactTestRenderer.ReactTestRenderer) =>
  [...renderer.root.findAllByType(Text), ...renderer.root.findAllByType(TextInput)]
    .map((node) => ({
      text: String(node.props.children ?? node.props.value ?? ''),
      color: StyleSheet.flatten(node.props.style)?.color as string | undefined,
    }))
    // The test's own child text has no style: it stands for content the caller styles.
    .filter((entry) => entry.text !== 'unused');

describe('settings components in the dark theme', () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | null = null;

  afterEach(async () => {
    await act(async () => renderer?.unmount());
    renderer = null;
    publishAppThemeSetting('light');
  });

  it('draw every text in a colour readable on the dark cards', async () => {
    publishAppThemeSetting('dark');
    await act(async () => {
      renderer = ReactTestRenderer.create(<Screen />);
    });
    const colors = textColors(renderer!);
    expect(colors.length).toBeGreaterThan(15);
    // No text left to the system's default colour, which does not follow this setting
    expect(colors.filter((entry) => !entry.color)).toEqual([]);
    // Disabled text may be dim; everything else must reach about 4.5:1 on the card. The brand
    // blue and the error red stay at 4.45:1: they are also the background of white button labels.
    const disabled = new Set(['disabled switch', 'hint']);
    const unreadable = colors.filter(
      (entry) => !disabled.has(entry.text) && contrastOnSurface(entry.color!) < 4.4,
    );
    expect(unreadable).toEqual([]);
  });

  it('keep the light colours by default', async () => {
    await act(async () => {
      renderer = ReactTestRenderer.create(<Screen />);
    });
    const section = renderer!.root.findAllByType(Text).find((node) => node.props.children === 'section');
    expect(StyleSheet.flatten(section!.props.style).color).toBe(Colors.textPrimary);
  });
});
