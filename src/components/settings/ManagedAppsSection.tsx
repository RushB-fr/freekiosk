/**
 * FreeKiosk - Managed Apps Settings Section
 * 
 * UI component for managing multiple apps in External App mode.
 * Supports features: #66 (Accessibility whitelist), #67 (Multi-App mode), #37 (Background apps)
 */

import React, { useState, useCallback, useEffect } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  FlatList,
  Modal,
  Switch,
  StyleSheet,
  Alert,
  ActivityIndicator,
  Image,
  ScrollView,
} from 'react-native';
import {
  ManagedApp,
  MANAGED_APP_ICON_MAX_BYTES,
  MANAGED_APP_LABEL_MAX,
  createManagedApp,
  isValidPackageName,
  moveManagedApp,
  normalizeCustomIcon,
  withCustomization,
} from '../../types/managedApps';
import AppLauncherModule, { AppInfoAll } from '../../utils/AppLauncherModule';
import { Spacing, useTheme, useThemedStyles, type ThemeTokens } from '../../theme';
import FilePickerModule from '../../utils/FilePickerModule';
import SettingsInput from './SettingsInput';
import SettingsButton from './SettingsButton';
import Icon from '../Icon';
import { useTranslation } from 'react-i18next';

interface ManagedAppsSectionProps {
  managedApps: ManagedApp[];
  onManagedAppsChange: (apps: ManagedApp[]) => void;
  isDeviceOwner: boolean;
  showHomeScreenToggle?: boolean;
  /** Move up / down buttons: the multi-app grid shows the apps in list order. */
  showReorder?: boolean;
  /** Edit button for the name and icon shown on the multi-app grid (#343). */
  showCustomize?: boolean;
}

/** The app being edited in the name and icon dialog. */
interface CustomizeDraft {
  packageName: string;
  displayName: string;
  label: string;
  icon: string;
}

const ManagedAppsSection: React.FC<ManagedAppsSectionProps> = ({
  managedApps,
  onManagedAppsChange,
  isDeviceOwner,
  showHomeScreenToggle = true,
  showReorder = false,
  showCustomize = false,
}) => {
  const { Colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();
  const [draft, setDraft] = useState<CustomizeDraft | null>(null);
  const [draftIconError, setDraftIconError] = useState<string | undefined>(undefined);
  const [draftPreviewFailed, setDraftPreviewFailed] = useState(false);
  // Custom icon URLs that failed to load: their card falls back to the initials, like the grid.
  const [brokenIcons, setBrokenIcons] = useState<ReadonlySet<string>>(() => new Set());
  const [pickingIcon, setPickingIcon] = useState(false);
  const [canPickIcon, setCanPickIcon] = useState(false);

  // No document picker on most Android TV images: only the address field is offered there.
  useEffect(() => {
    if (!showCustomize) return;
    let alive = true;
    Promise.resolve(FilePickerModule?.isAvailable?.())
      .then(available => { if (alive) setCanPickIcon(available === true); })
      .catch(() => {});
    return () => { alive = false; };
  }, [showCustomize]);

  const [showAppPicker, setShowAppPicker] = useState(false);
  const [allApps, setAllApps] = useState<AppInfoAll[]>([]);
  const [showAllPackages, setShowAllPackages] = useState(false);
  const [loadingApps, setLoadingApps] = useState(false);

  const loadInstalledApps = useCallback(async () => {
    try {
      setLoadingApps(true);
      // Use getAllInstalledApps to include non-UI packages (fixes #112)
      const apps = await AppLauncherModule.getAllInstalledApps();
      // Filter out apps already in managed list
      const existingPackages = new Set(managedApps.map(a => a.packageName));
      const filtered = apps.filter(a => !existingPackages.has(a.packageName));
      setAllApps(filtered);
      setShowAppPicker(true);
    } catch (error) {
      Alert.alert(t('components.managedApps.error'), t('components.managedApps.unableToLoadApps', { error }));
    } finally {
      setLoadingApps(false);
    }
  }, [managedApps, t]);

  // Derived list: filter by showAllPackages toggle
  const installedApps = showAllPackages
    ? allApps
    : allApps.filter(a => a.hasLauncherActivity);

  const handleAddApp = useCallback((app: AppInfoAll) => {
    const newApp = createManagedApp(app.packageName, app.appName);
    onManagedAppsChange([...managedApps, newApp]);
    setShowAppPicker(false);
  }, [managedApps, onManagedAppsChange]);

  const handleRemoveApp = useCallback((packageName: string) => {
    const app = managedApps.find(a => a.packageName === packageName);
    Alert.alert(
      t('components.managedApps.removeAppTitle'),
      t('components.managedApps.removeAppMessage', { name: app?.displayName || packageName }),
      [
        { text: t('components.managedApps.cancel'), style: 'cancel' },
        {
          text: t('components.managedApps.remove'),
          style: 'destructive',
          onPress: () => {
            onManagedAppsChange(managedApps.filter(a => a.packageName !== packageName));
          },
        },
      ],
    );
  }, [managedApps, onManagedAppsChange, t]);

  const handleToggle = useCallback((packageName: string, field: keyof ManagedApp) => {
    onManagedAppsChange(
      managedApps.map(app =>
        app.packageName === packageName
          ? { ...app, [field]: !app[field] }
          : app,
      ),
    );
  }, [managedApps, onManagedAppsChange]);

  const handleMove = useCallback((index: number, delta: number) => {
    onManagedAppsChange(moveManagedApp(managedApps, index, delta));
  }, [managedApps, onManagedAppsChange]);

  const openCustomize = (app: ManagedApp) => {
    setDraft({
      packageName: app.packageName,
      displayName: app.displayName,
      label: app.customLabel ?? '',
      icon: app.customIcon ?? '',
    });
    setDraftIconError(undefined);
    setDraftPreviewFailed(false);
  };

  const updateDraftIcon = (icon: string) => {
    setDraft(current => (current ? { ...current, icon } : current));
    setDraftIconError(undefined);
    setDraftPreviewFailed(false);
  };

  const pickIcon = async () => {
    if (pickingIcon) return;
    setPickingIcon(true);
    try {
      const file = await FilePickerModule.pickMedia('image');
      if (file.size > MANAGED_APP_ICON_MAX_BYTES) {
        FilePickerModule.deleteMediaFile(file.path).catch(() => {});
        Alert.alert(
          t('components.managedApps.iconErrorTitle'),
          t('components.managedApps.iconTooLarge', { size: MANAGED_APP_ICON_MAX_BYTES / (1024 * 1024) }),
        );
        return;
      }
      updateDraftIcon(file.path);
    } catch (error: any) {
      if (error?.code !== 'PICKER_CANCELLED') {
        Alert.alert(t('components.managedApps.iconErrorTitle'), t('components.managedApps.iconPickError'));
      }
    } finally {
      setPickingIcon(false);
    }
  };

  const saveCustomize = () => {
    if (!draft) return;
    const icon = draft.icon.trim();
    if (icon && !normalizeCustomIcon(icon)) {
      setDraftIconError(t('components.managedApps.iconUrlInvalid'));
      return;
    }
    onManagedAppsChange(
      managedApps.map(app =>
        app.packageName === draft.packageName
          ? withCustomization(app, { customLabel: draft.label, customIcon: icon })
          : app,
      ),
    );
    setDraft(null);
  };

  const draftIcon = draft ? normalizeCustomIcon(draft.icon) : undefined;
  const draftIconIsFile = !!draftIcon && draftIcon.toLowerCase().startsWith('file://');

  const renderManagedApp = (app: ManagedApp, index: number) => {
    const isFirst = index === 0;
    const isLast = index === managedApps.length - 1;
    const shownName = (showCustomize && app.customLabel) || app.displayName;
    const normalizedIcon = showCustomize ? normalizeCustomIcon(app.customIcon) : undefined;
    const customIcon = normalizedIcon && !brokenIcons.has(normalizedIcon) ? normalizedIcon : undefined;
    const initials = shownName
      .split(/[\s.]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map(w => w[0].toUpperCase())
      .join('');

    return (
      <View key={app.packageName} style={styles.appCard}>
        {/* App header */}
        <View style={styles.appHeader}>
          {customIcon ? (
            <Image
              source={{ uri: customIcon }}
              style={styles.appIconImage}
              resizeMode="contain"
              onError={() => setBrokenIcons(prev => new Set(prev).add(customIcon))}
            />
          ) : (
            <View style={styles.appIconCircle}>
              <Text style={styles.appIconText}>{initials || '?'}</Text>
            </View>
          )}
          <View style={styles.appInfo}>
            <Text style={styles.appName} numberOfLines={1}>{shownName}</Text>
            <Text style={styles.appPackage} numberOfLines={1}>{app.packageName}</Text>
          </View>
          {showCustomize && (
            <TouchableOpacity
              style={styles.moveButton}
              onPress={() => openCustomize(app)}
              accessibilityRole="button"
              accessibilityLabel={t('components.managedApps.customize')}
            >
              <Icon name="pencil" size={20} color={Colors.textSecondary} />
            </TouchableOpacity>
          )}
          {showReorder && managedApps.length > 1 && (
            <>
              <TouchableOpacity
                style={styles.moveButton}
                onPress={() => handleMove(index, -1)}
                disabled={isFirst}
                accessibilityLabel={t('components.managedApps.moveUp')}
              >
                <Icon name="arrow-up" size={20} color={isFirst ? Colors.textDisabled : Colors.textSecondary} />
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.moveButton}
                onPress={() => handleMove(index, 1)}
                disabled={isLast}
                accessibilityLabel={t('components.managedApps.moveDown')}
              >
                <Icon name="arrow-down" size={20} color={isLast ? Colors.textDisabled : Colors.textSecondary} />
              </TouchableOpacity>
            </>
          )}
          <TouchableOpacity
            style={styles.removeButton}
            onPress={() => handleRemoveApp(app.packageName)}
          >
            <Icon name="delete-outline" size={22} color={Colors.error} />
          </TouchableOpacity>
        </View>

        {/* Toggle options */}
        <View style={styles.togglesContainer}>
          {showHomeScreenToggle && (
            <ToggleRow
              label={t('components.managedApps.showOnHomeScreen')}
              hint={t('components.managedApps.showOnHomeScreenHint')}
              icon="monitor"
              value={app.showOnHomeScreen}
              onToggle={() => handleToggle(app.packageName, 'showOnHomeScreen')}
            />
          )}
          <ToggleRow
            label={t('components.managedApps.launchOnBoot')}
            hint={t('components.managedApps.launchOnBootHint')}
            icon="power"
            value={app.launchOnBoot}
            onToggle={() => handleToggle(app.packageName, 'launchOnBoot')}
          />
          <ToggleRow
            label={t('components.managedApps.keepAlive')}
            hint={t('components.managedApps.keepAliveHint')}
            icon="shield-check"
            value={app.keepAlive}
            onToggle={() => handleToggle(app.packageName, 'keepAlive')}
          />
          {isDeviceOwner && (
            <ToggleRow
              label={t('components.managedApps.allowAccessibility')}
              hint={t('components.managedApps.allowAccessibilityHint')}
              icon="keyboard-outline"
              value={app.allowAccessibility}
              onToggle={() => handleToggle(app.packageName, 'allowAccessibility')}
            />
          )}
        </View>
      </View>
    );
  };

  return (
    <View>
      {/* Header info */}
      <View style={styles.sectionInfo}>
        <Icon name="information-outline" size={16} color={Colors.info} style={{ marginRight: 6 }} />
        <Text style={styles.sectionInfoText}>
          {t('components.managedApps.headerInfo')}
        </Text>
      </View>

      {/* Managed apps list */}
      {managedApps.length === 0 ? (
        <View style={styles.emptyState}>
          <Icon name="apps" size={40} color={Colors.textDisabled} />
          <Text style={styles.emptyText}>{t('components.managedApps.noAppsAdded')}</Text>
          <Text style={styles.emptyHint}>
            {t('components.managedApps.noAppsHint')}
          </Text>
        </View>
      ) : (
        managedApps.map(renderManagedApp)
      )}

      {/* Add app button */}
      <TouchableOpacity
        style={styles.addButton}
        onPress={loadInstalledApps}
        disabled={loadingApps}
      >
        {loadingApps ? (
          <ActivityIndicator color={Colors.textOnPrimary} size="small" />
        ) : (
          <>
            <Icon name="plus-circle-outline" size={20} color={Colors.textOnPrimary} style={{ marginRight: 8 }} />
            <Text style={styles.addButtonText}>{t('components.managedApps.addManagedApp')}</Text>
          </>
        )}
      </TouchableOpacity>

      {/* Name and icon on the home grid (#343) */}
      <Modal
        visible={draft !== null}
        transparent
        animationType="slide"
        onRequestClose={() => setDraft(null)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle} numberOfLines={1}>{t('components.managedApps.customizeTitle')}</Text>
              <TouchableOpacity
                onPress={() => setDraft(null)}
                accessibilityRole="button"
                accessibilityLabel={t('components.managedApps.cancel')}
              >
                <Icon name="close" size={24} color={Colors.textPrimary} />
              </TouchableOpacity>
            </View>
            {draft && (
              <ScrollView contentContainerStyle={styles.customizeBody} keyboardShouldPersistTaps="handled">
                <Text style={styles.appPackage}>{draft.packageName}</Text>
                <SettingsInput
                  label={t('components.managedApps.customLabel')}
                  value={draft.label}
                  onChangeText={label => setDraft(current => (current ? { ...current, label } : current))}
                  placeholder={draft.displayName}
                  maxLength={MANAGED_APP_LABEL_MAX}
                  hint={t('components.managedApps.customLabelHint', { max: MANAGED_APP_LABEL_MAX })}
                />
                <Text style={styles.customizeLabel}>{t('components.managedApps.customIcon')}</Text>
                <View style={styles.customizeIconRow}>
                  {draftIcon && !draftPreviewFailed ? (
                    <Image
                      source={{ uri: draftIcon }}
                      style={styles.customizePreview}
                      resizeMode="contain"
                      onError={() => setDraftPreviewFailed(true)}
                    />
                  ) : (
                    <View style={[styles.customizePreview, styles.customizePreviewEmpty]}>
                      <Icon name="android" size={28} color={Colors.textOnPrimary} />
                    </View>
                  )}
                  <Text style={styles.customizeIconStatus}>
                    {!draftIcon
                      ? t('components.managedApps.iconDefault')
                      : draftPreviewFailed
                        ? t('components.managedApps.iconLoadFailed')
                        : draftIconIsFile
                          ? t('components.managedApps.iconFromDevice')
                          : t('components.managedApps.iconFromUrl')}
                  </Text>
                </View>
                {canPickIcon && (
                  <SettingsButton
                    title={t('components.managedApps.chooseIcon')}
                    icon="image-outline"
                    onPress={pickIcon}
                    loading={pickingIcon}
                    disabled={pickingIcon}
                  />
                )}
                <SettingsInput
                  label={t('components.managedApps.iconUrl')}
                  value={draftIconIsFile ? '' : draft.icon}
                  onChangeText={updateDraftIcon}
                  placeholder="https://"
                  keyboardType="url"
                  autoCapitalize="none"
                  error={draftIconError}
                  hint={t('components.managedApps.iconHint', { size: MANAGED_APP_ICON_MAX_BYTES / (1024 * 1024) })}
                />
                {!!draft.icon && (
                  <SettingsButton
                    title={t('components.managedApps.iconReset')}
                    icon="restore"
                    variant="outline"
                    onPress={() => updateDraftIcon('')}
                  />
                )}
                <View style={styles.customizeActions}>
                  <SettingsButton
                    title={t('components.managedApps.cancel')}
                    variant="outline"
                    onPress={() => setDraft(null)}
                    style={styles.customizeAction}
                  />
                  <SettingsButton
                    title={t('components.managedApps.save')}
                    icon="check"
                    onPress={saveCustomize}
                    disabled={pickingIcon}
                    hasTVPreferredFocus
                    style={styles.customizeAction}
                  />
                </View>
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>

      {/* App picker modal */}
      <Modal
        visible={showAppPicker}
        transparent
        animationType="slide"
        onRequestClose={() => setShowAppPicker(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{t('components.managedApps.selectApplication')}</Text>
              <TouchableOpacity onPress={() => setShowAppPicker(false)}>
                <Icon name="close" size={24} color={Colors.textPrimary} />
              </TouchableOpacity>
            </View>
            <View style={styles.showAllToggle}>
              <Icon name="package-variant" size={16} color={Colors.textSecondary} style={{ marginRight: 6 }} />
              <Text style={styles.showAllLabel}>{t('components.managedApps.showAllPackages')}</Text>
              <Switch
                value={showAllPackages}
                onValueChange={setShowAllPackages}
                trackColor={{ false: Colors.border, true: Colors.primary + '66' }}
                thumbColor={showAllPackages ? Colors.primary : '#ccc'}
              />
            </View>
            <FlatList
              data={installedApps}
              keyExtractor={item => item.packageName}
              renderItem={({ item }) => (
                <TouchableOpacity
                  style={styles.pickerItem}
                  onPress={() => handleAddApp(item)}
                >
                  <View style={[
                    styles.pickerIconCircle,
                    !item.hasLauncherActivity && styles.pickerIconCircleService,
                  ]}>
                    {item.hasLauncherActivity ? (
                      <Text style={styles.pickerIconText}>
                        {item.appName.charAt(0).toUpperCase()}
                      </Text>
                    ) : (
                      <Icon name="cog" size={20} color={Colors.textSecondary} />
                    )}
                  </View>
                  <View style={styles.pickerInfo}>
                    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                      <Text style={styles.pickerAppName}>{item.appName}</Text>
                      {!item.hasLauncherActivity && (
                        <View style={styles.serviceBadge}>
                          <Text style={styles.serviceBadgeText}>{t('components.managedApps.service')}</Text>
                        </View>
                      )}
                    </View>
                    <Text style={styles.pickerPackageName}>{item.packageName}</Text>
                  </View>
                </TouchableOpacity>
              )}
              ListEmptyComponent={
                <View style={styles.emptyState}>
                  <Text style={styles.emptyText}>
                    {loadingApps ? t('components.managedApps.loading') : t('components.managedApps.allAppsManaged')}
                  </Text>
                </View>
              }
            />
          </View>
        </View>
      </Modal>
    </View>
  );
};

/** Small toggle row sub-component */
interface ToggleRowProps {
  label: string;
  hint: string;
  icon: string;
  value: boolean;
  onToggle: () => void;
}

const ToggleRow: React.FC<ToggleRowProps> = ({ label, hint, icon, value, onToggle }) => {
  const { Colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  return (
    <TouchableOpacity style={styles.toggleRow} onPress={onToggle} activeOpacity={0.7}>
      <Icon name={icon as any} size={16} color={value ? Colors.primary : Colors.textDisabled} style={{ marginRight: 8 }} />
      <View style={styles.toggleTextContainer}>
        <Text style={[styles.toggleLabel, value && styles.toggleLabelActive]}>{label}</Text>
        <Text style={styles.toggleHint}>{hint}</Text>
      </View>
      <View style={[styles.toggleIndicator, value && styles.toggleIndicatorActive]}>
        <Icon name={value ? 'checkbox-marked' : 'checkbox-blank-outline'} size={20} color={value ? Colors.primary : Colors.textDisabled} />
      </View>
    </TouchableOpacity>
  );
};

const makeStyles = ({ Colors, Typography }: ThemeTokens) => StyleSheet.create({
  sectionInfo: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: Colors.cardInfo || '#EBF5FB',
    borderRadius: 8,
    padding: 10,
    marginBottom: Spacing.md,
  },
  sectionInfoText: {
    ...Typography.hint,
    flex: 1,
    color: Colors.infoDark || '#2C3E50',
  },
  emptyState: {
    alignItems: 'center',
    paddingVertical: Spacing.lg,
  },
  emptyText: {
    ...Typography.label,
    color: Colors.textDisabled,
    marginTop: Spacing.sm,
  },
  emptyHint: {
    ...Typography.hint,
    color: Colors.textDisabled,
    textAlign: 'center',
    marginTop: Spacing.xs,
    paddingHorizontal: Spacing.md,
  },
  appCard: {
    backgroundColor: Colors.background,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: Colors.border,
    marginBottom: Spacing.sm,
    overflow: 'hidden',
  },
  appHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    backgroundColor: Colors.surface,
  },
  appIconCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: Colors.primary,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 10,
  },
  appIconText: {
    color: Colors.textOnPrimary,
    fontWeight: '700',
    fontSize: 16,
  },
  appIconImage: {
    width: 40,
    height: 40,
    borderRadius: 8,
    marginRight: 10,
  },
  appInfo: {
    flex: 1,
  },
  customizeBody: {
    padding: 16,
    gap: 10,
  },
  customizeLabel: {
    ...Typography.label,
    fontWeight: '600',
  },
  customizeIconRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  customizePreview: {
    width: 60,
    height: 60,
    borderRadius: 14,
    marginRight: 12,
  },
  customizePreviewEmpty: {
    backgroundColor: Colors.primary,
    justifyContent: 'center',
    alignItems: 'center',
  },
  customizeIconStatus: {
    ...Typography.hint,
    flex: 1,
  },
  customizeActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 6,
  },
  customizeAction: {
    flex: 1,
  },
  appName: {
    ...Typography.label,
    fontWeight: '600',
  },
  appPackage: {
    ...Typography.hint,
    fontSize: 11,
  },
  removeButton: {
    padding: 8,
  },
  moveButton: {
    padding: 8,
  },
  togglesContainer: {
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: Colors.border,
  },
  toggleTextContainer: {
    flex: 1,
  },
  toggleLabel: {
    fontSize: 13,
    color: Colors.textSecondary,
  },
  toggleLabelActive: {
    color: Colors.textPrimary,
    fontWeight: '500',
  },
  toggleHint: {
    fontSize: 11,
    color: Colors.textDisabled,
    marginTop: 1,
  },
  toggleIndicator: {
    marginLeft: 8,
  },
  toggleIndicatorActive: {},
  addButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.success,
    borderRadius: 10,
    paddingVertical: 14,
    marginTop: Spacing.sm,
    shadowColor: Colors.shadow,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 3,
    elevation: 2,
  },
  addButtonText: {
    color: Colors.textOnPrimary,
    fontWeight: '600',
    fontSize: 16,
  },
  // Modal styles
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
  },
  modalContent: {
    backgroundColor: Colors.surface,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    maxHeight: '70%',
    paddingBottom: 30,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: Colors.border,
  },
  modalTitle: {
    ...Typography.sectionTitle,
    fontSize: 18,
  },
  pickerItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: Colors.border,
  },
  pickerIconCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: Colors.primary + '22',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  pickerIconText: {
    color: Colors.primary,
    fontWeight: '700',
    fontSize: 16,
  },
  pickerInfo: {
    flex: 1,
  },
  pickerAppName: {
    ...Typography.label,
    fontWeight: '500',
  },
  pickerPackageName: {
    ...Typography.hint,
    fontSize: 11,
  },
  pickerIconCircleService: {
    backgroundColor: Colors.textDisabled + '33',
  },
  pickerIconTextService: {
    color: Colors.textSecondary,
    fontSize: 18,
  },
  showAllToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: Colors.border,
    backgroundColor: Colors.cardInfo || '#EBF5FB',
  },
  showAllLabel: {
    flex: 1,
    fontSize: 13,
    color: Colors.textSecondary,
  },
  serviceBadge: {
    backgroundColor: Colors.textDisabled + '33',
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
    marginLeft: 6,
  },
  serviceBadgeText: {
    fontSize: 10,
    color: Colors.textSecondary,
    fontWeight: '600',
  },
});

export default ManagedAppsSection;
