/**
 * FreeKiosk v1.2 - SettingsSwitch Component
 * A toggle switch with label and hint text
 */

import React from 'react';
import { View, Text, Switch, StyleSheet, ViewStyle, Platform, TouchableOpacity } from 'react-native';
import { Spacing, useTheme, useThemedStyles, type ThemeTokens } from '../../theme';
import Icon, { IconName } from '../Icon';

interface SettingsSwitchProps {
  label: string;
  hint?: string;
  icon?: IconName;
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
  style?: ViewStyle;
}

const SettingsSwitch: React.FC<SettingsSwitchProps> = ({
  label,
  hint,
  icon,
  value,
  onValueChange,
  disabled = false,
  style,
}) => {
  const { Colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  // On a TV the whole row is the focus target: OK toggles it and the outline shows where
  // the focus is. The native switch inside would be a second, invisible focus stop.
  const Container: React.ElementType = Platform.isTV ? TouchableOpacity : View;
  const containerProps = Platform.isTV
    ? { onPress: () => onValueChange(!value), disabled, activeOpacity: 0.8 }
    : {};
  return (
    <Container style={[styles.container, Platform.isTV && styles.tvRow, style]} {...containerProps}>
      <View style={styles.textContainer}>
        <View style={styles.labelRow}>
          {icon && <Icon name={icon} size={18} color={disabled ? Colors.textDisabled : Colors.textSecondary} style={styles.icon} />}
          <Text style={[styles.label, disabled && styles.labelDisabled]}>{label}</Text>
        </View>
        {hint && <Text style={[styles.hint, disabled && styles.hintDisabled]}>{hint}</Text>}
      </View>
      <Switch
        value={value}
        onValueChange={onValueChange}
        disabled={disabled}
        focusable={!Platform.isTV}
        pointerEvents={Platform.isTV ? 'none' : 'auto'}
        trackColor={{ false: Colors.switchTrackOff, true: Colors.switchTrackOn }}
        thumbColor={value ? Colors.primary : Colors.switchThumbOff}
      />
    </Container>
  );
};

const makeStyles = ({ Colors, Typography }: ThemeTokens) => StyleSheet.create({
  // Room for the focus outline, which is drawn over the row's own edge
  tvRow: {
    paddingHorizontal: Spacing.sm,
    borderRadius: 8,
  },
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: Spacing.sm,
  },
  textContainer: {
    flex: 1,
    marginRight: Spacing.md,
  },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  icon: {
    marginRight: Spacing.sm,
  },
  label: {
    ...Typography.label,
  },
  labelDisabled: {
    color: Colors.textDisabled,
  },
  hint: {
    ...Typography.hint,
    marginTop: Spacing.xs,
  },
  hintDisabled: {
    color: Colors.textDisabled,
  },
});

export default SettingsSwitch;
