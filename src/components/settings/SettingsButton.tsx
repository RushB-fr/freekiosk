/**
 * FreeKiosk v1.2 - SettingsButton Component
 * Styled buttons for actions
 */

import React from 'react';
import { TouchableOpacity, Text, StyleSheet, ViewStyle, ActivityIndicator, View } from 'react-native';
import { Spacing, useTheme, useThemedStyles, type ThemeTokens } from '../../theme';
import Icon, { IconName } from '../Icon';

interface SettingsButtonProps {
  title: string;
  icon?: IconName;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'success' | 'warning' | 'danger' | 'outline';
  size?: 'small' | 'medium' | 'large';
  disabled?: boolean;
  loading?: boolean;
  style?: ViewStyle;
  fullWidth?: boolean;
  /** Android TV: take the focus when the button appears, so the remote's OK has something to press. */
  hasTVPreferredFocus?: boolean;
}

const SettingsButton: React.FC<SettingsButtonProps> = ({
  title,
  icon,
  onPress,
  variant = 'primary',
  size = 'medium',
  disabled = false,
  loading = false,
  style,
  fullWidth = true,
  hasTVPreferredFocus = false,
}) => {
  const { Colors, pick } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const getBackgroundColor = () => {
    if (disabled) return Colors.textDisabled;
    switch (variant) {
      case 'primary': return Colors.primary;
      // Dark theme: the light grey-blue of the secondary text would leave the white label unreadable
      case 'secondary': return pick(Colors.textSecondary, Colors.border);
      case 'success': return Colors.success;
      case 'warning': return Colors.warning;
      case 'danger': return Colors.error;
      case 'outline': return 'transparent';
      default: return Colors.primary;
    }
  };

  const getBorderColor = () => {
    if (disabled) return Colors.textDisabled;
    switch (variant) {
      case 'outline': return Colors.border;
      case 'primary': return Colors.primaryDark;
      case 'success': return Colors.successDark;
      case 'warning': return Colors.warningDark;
      case 'danger': return Colors.errorDark;
      default: return getBackgroundColor();
    }
  };

  const getTextColor = () => {
    if (variant === 'outline') {
      return disabled ? Colors.textDisabled : Colors.textSecondary;
    }
    return Colors.textOnPrimary;
  };

  const getPadding = () => {
    switch (size) {
      case 'small': return { paddingVertical: 8, paddingHorizontal: 12 };
      case 'large': return { paddingVertical: 18, paddingHorizontal: 24 };
      default: return { paddingVertical: 15, paddingHorizontal: 20 };
    }
  };

  const getFontSize = () => {
    switch (size) {
      case 'small': return 14;
      case 'large': return 20;
      default: return 18;
    }
  };

  return (
    <TouchableOpacity
      style={[
        styles.button,
        {
          backgroundColor: getBackgroundColor(),
          borderColor: getBorderColor(),
          ...getPadding(),
        },
        fullWidth && styles.fullWidth,
        variant !== 'outline' && styles.shadow,
        style,
      ]}
      onPress={onPress}
      disabled={disabled || loading}
      activeOpacity={0.8}
      hasTVPreferredFocus={hasTVPreferredFocus}
    >
      {loading ? (
        <ActivityIndicator color={getTextColor()} size="small" />
      ) : (
        <View style={styles.content}>
          {icon && <Icon name={icon} size={getFontSize()} color={getTextColor()} style={styles.icon} />}
          <Text style={[styles.text, { color: getTextColor(), fontSize: getFontSize() }]}>
            {title}
          </Text>
        </View>
      )}
    </TouchableOpacity>
  );
};

const makeStyles = ({ Colors }: ThemeTokens) => StyleSheet.create({
  button: {
    borderRadius: Spacing.buttonRadius,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: Spacing.sm,
  },
  fullWidth: {
    width: '100%',
  },
  shadow: {
    shadowColor: Colors.shadow,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.12,
    shadowRadius: 8,
    elevation: 3,
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  icon: {
    marginRight: 8,
  },
  text: {
    fontWeight: 'bold',
    textAlign: 'center',
  },
});

export default SettingsButton;
