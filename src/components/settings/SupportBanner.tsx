/**
 * Banner under the Settings header that offers the support address (Play Store build only).
 *
 * It is shown once, a few openings into the settings (see src/utils/reviewPrompt.ts), and closing
 * it is final. It asks nothing about what the person thinks of the app: it only says where to
 * write when something is wrong, and it never decides whether the rating dialog comes.
 */

import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Spacing, useTheme, useThemedStyles, type ThemeTokens } from '../../theme';
import Icon from '../Icon';
import { SUPPORT_ADDRESS } from '../../utils/InAppReview';

interface SupportBannerProps {
  onContact: () => void;
  onDismiss: () => void;
}

const SupportBanner: React.FC<SupportBannerProps> = ({ onContact, onDismiss }) => {
  const { Colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();

  return (
    <View style={styles.container} testID="support-banner">
      <Icon name="help-circle-outline" size={22} color={Colors.primary} />
      <View style={styles.textBlock}>
        <Text style={styles.title}>{t('components.supportBanner.title')}</Text>
        <Text style={styles.body}>{t('components.supportBanner.body', { address: SUPPORT_ADDRESS })}</Text>
      </View>
      <TouchableOpacity style={styles.contactButton} onPress={onContact} activeOpacity={0.8} testID="support-banner-contact">
        <Text style={styles.contactText}>{t('components.supportBanner.contact')}</Text>
      </TouchableOpacity>
      <TouchableOpacity
        onPress={onDismiss}
        hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
        accessibilityLabel={t('components.supportBanner.dismiss')}
        testID="support-banner-dismiss"
      >
        <Icon name="close" size={20} color={Colors.textSecondary} />
      </TouchableOpacity>
    </View>
  );
};

const makeStyles = ({ Colors }: ThemeTokens) => StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.primaryLight,
    borderBottomWidth: 1,
    borderBottomColor: Colors.border,
    paddingHorizontal: Spacing.lg,
    paddingVertical: Spacing.sm,
  },
  textBlock: {
    flex: 1,
    marginHorizontal: Spacing.md,
  },
  title: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.primaryDark,
  },
  body: {
    fontSize: 12,
    color: Colors.textSecondary,
  },
  contactButton: {
    backgroundColor: Colors.primary,
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: Spacing.md,
    marginRight: Spacing.md,
  },
  contactText: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '600',
  },
});

export default SupportBanner;
