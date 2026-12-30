import React, { useState, useEffect, useRef, useCallback } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Image, ScrollView, FlatList, useWindowDimensions } from 'react-native';
import StatusBar from './StatusBar';
import MultiAppHeader from './MultiAppHeader';
import LauncherAppIcon from './LauncherAppIcon';
import { DEFAULT_MULTI_APP_APPEARANCE, MultiAppAppearance, getMultiAppForeground } from '../types/multiAppAppearance';
import Icon from './Icon';
import AppLauncherModule, { AppInfo } from '../utils/AppLauncherModule';
import { ManagedApp, gridAppLabel, normalizeCustomIcon } from '../types/managedApps';
import { useTranslation } from 'react-i18next';
import { formatBadgeCount, useNotificationBadges } from '../utils/NotificationBadges';

interface ExternalAppOverlayProps {
  /** Legacy single-app package (backward compat) */
  externalAppPackage: string | null;
  /** Managed apps list for multi-app home screen */
  managedApps?: ManagedApp[];
  /** External app sub-mode: single (classic) or multi (grid) */
  externalAppMode?: 'single' | 'multi';
  multiAppAppearance?: MultiAppAppearance;
  /** Notification count badges on the grid tiles (#428), needs notification access */
  notificationBadgesEnabled?: boolean;
  isAppLaunched: boolean;
  backButtonMode: string;
  /** Number of taps to return to settings (default 5) */
  returnTapCount?: number;
  /** Return mode: 'tap_anywhere' or 'button' (same as webview) */
  returnMode?: string;
  /** Detection timeout in ms for all taps (same as webview) */
  returnTapTimeout?: number;
  /** Whether the return button is visible (button mode only) */
  returnButtonVisible?: boolean;
  /** Button position: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' */
  returnButtonPosition?: string;
  showStatusBar?: boolean;
  showBattery?: boolean;
  showWifi?: boolean;
  showBluetooth?: boolean;
  showVolume?: boolean;
  showTime?: boolean;
  statusBarTheme?: 'dark' | 'light';
  onReturnToApp: () => void;
  onGoToSettings: () => void;
  /** Called when user taps an app in the multi-app grid */
  onLaunchApp?: (packageName: string) => void;
}

/** Where the return button sits (same positions in WebView, media player and OverlayService) */
export const returnButtonPositionStyle = (position: string) => {
  switch (position) {
    case 'top-left': return { top: 20, left: 20 };
    case 'top-right': return { top: 20, right: 20 };
    case 'bottom-left': return { bottom: 20, left: 20 };
    case 'bottom-right':
    default: return { bottom: 20, right: 20 };
  }
};

const ExternalAppOverlay: React.FC<ExternalAppOverlayProps> = ({
  externalAppPackage,
  managedApps = [],
  externalAppMode = 'single',
  multiAppAppearance = DEFAULT_MULTI_APP_APPEARANCE,
  notificationBadgesEnabled = false,
  isAppLaunched,
  backButtonMode,
  returnTapCount = 5,
  returnMode = 'tap_anywhere',
  returnTapTimeout = 1500,
  returnButtonVisible = false,
  returnButtonPosition = 'bottom-right',
  showStatusBar = false,
  showBattery = true,
  showWifi = true,
  showBluetooth = true,
  showVolume = true,
  showTime = true,
  statusBarTheme = 'dark',
  onReturnToApp,
  onGoToSettings,
  onLaunchApp,
}) => {
  const { t } = useTranslation();
  const foregroundColor = getMultiAppForeground(multiAppAppearance.backgroundColor);
  const fallbackIconStyle = foregroundColor === '#000000'
    ? { backgroundColor: 'rgba(0, 0, 0, 0.08)', borderColor: 'rgba(0, 0, 0, 0.2)' }
    : {};
  const multiAppContainerStyle = [styles.container, { backgroundColor: multiAppAppearance.backgroundColor }];
  // Window dimensions must be reactive — `Dimensions.get('window')` is evaluated once
  // at module load, so tile widths captured in landscape stay wrong after rotation to portrait.
  const { width: windowWidth } = useWindowDimensions();
  const APP_GRID_NUM_COLUMNS = 4;
  const APP_GRID_HORIZONTAL_PADDING = 16;
  const APP_GRID_GAP = 8;
  const appTileWidth =
    (windowWidth - APP_GRID_HORIZONTAL_PADDING * 2 - APP_GRID_GAP * (APP_GRID_NUM_COLUMNS - 1)) /
    APP_GRID_NUM_COLUMNS;

  const [appLabels, setAppLabels] = useState<Record<string, string>>({});
  const [appIcons, setAppIcons] = useState<Record<string, string>>({});
  // Custom icons (#343) that failed to load: the tile falls back to the Android icon.
  const [failedCustomIcons, setFailedCustomIcons] = useState<Record<string, true>>({});

  // Return to settings — same mechanism as WebView (tap_anywhere / button)
  const gridTapCountRef = useRef<number>(0);
  const gridTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const firstTapXRef = useRef<number>(0);
  const firstTapYRef = useRef<number>(0);
  const TAP_PROXIMITY_RADIUS = 80;

  // tap_anywhere mode: N-tap with spatial proximity check (identical to WebView).
  // corner_sequence is WebView/media only: here it falls back to N taps, never to no way back.
  const handleGridTouch = useCallback((event: any) => {
    if (returnMode === 'button') return;

    const tapX = event.nativeEvent.pageX ?? 0;
    const tapY = event.nativeEvent.pageY ?? 0;

    if (gridTapCountRef.current === 0) {
      firstTapXRef.current = tapX;
      firstTapYRef.current = tapY;
      gridTapCountRef.current = 1;
    } else {
      const dx = tapX - firstTapXRef.current;
      const dy = tapY - firstTapYRef.current;
      const distance = Math.sqrt(dx * dx + dy * dy);

      if (distance <= TAP_PROXIMITY_RADIUS) {
        gridTapCountRef.current += 1;
      } else {
        // Too far — reset and start new sequence from this tap
        firstTapXRef.current = tapX;
        firstTapYRef.current = tapY;
        gridTapCountRef.current = 1;
      }
    }

    if (gridTapCountRef.current >= returnTapCount) {
      gridTapCountRef.current = 0;
      if (gridTapTimerRef.current) clearTimeout(gridTapTimerRef.current);
      onGoToSettings();
      return;
    }

    if (gridTapTimerRef.current) clearTimeout(gridTapTimerRef.current);
    gridTapTimerRef.current = setTimeout(() => {
      gridTapCountRef.current = 0;
    }, returnTapTimeout);
  }, [returnMode, returnTapCount, returnTapTimeout, onGoToSettings]);

  // button mode: N-tap on fixed corner button (identical to WebView)
  const handleGridButtonTap = useCallback(() => {
    gridTapCountRef.current++;

    if (gridTapCountRef.current >= returnTapCount) {
      gridTapCountRef.current = 0;
      if (gridTapTimerRef.current) clearTimeout(gridTapTimerRef.current);
      onGoToSettings();
      return;
    }

    if (gridTapTimerRef.current) clearTimeout(gridTapTimerRef.current);
    gridTapTimerRef.current = setTimeout(() => {
      gridTapCountRef.current = 0;
    }, returnTapTimeout);
  }, [returnTapCount, returnTapTimeout, onGoToSettings]);

  const buttonPositionStyle = returnButtonPositionStyle(returnButtonPosition);

  // Only show multi-app grid when explicitly in multi mode
  const homeScreenApps = externalAppMode === 'multi' ? managedApps.filter(app => app.showOnHomeScreen) : [];
  // #428: counts re-read each time the grid comes back (an app was closed)
  const badgeCounts = useNotificationBadges(notificationBadgesEnabled && externalAppMode === 'multi', isAppLaunched);
  const isMultiAppMode = externalAppMode === 'multi' && homeScreenApps.length > 0;

  // Resolve app labels and icons for display
  useEffect(() => {
    const resolveLabelsAndIcons = async () => {
      const labels: Record<string, string> = {};
      const icons: Record<string, string> = {};
      const appsToResolve = isMultiAppMode ? homeScreenApps :
        (externalAppPackage ? [{ packageName: externalAppPackage, displayName: '' }] : []);

      await Promise.all(appsToResolve.map(async (app) => {
        try {
          const label = await AppLauncherModule.getPackageLabel(app.packageName);
          labels[app.packageName] = label;
        } catch {
          labels[app.packageName] = ('displayName' in app && app.displayName) || app.packageName;
        }
        try {
          const icon = await AppLauncherModule.getAppIcon(app.packageName, 128);
          icons[app.packageName] = icon;
        } catch {
          // No icon available — fallback to initials
        }
      }));
      setAppLabels(labels);
      setAppIcons(icons);
    };
    resolveLabelsAndIcons();
  }, [homeScreenApps.length, externalAppPackage]);

  const handleAppPress = (packageName: string) => {
    if (onLaunchApp) {
      onLaunchApp(packageName);
    }
  };

  const renderAppIcon = ({ item }: { item: ManagedApp }) => {
    const label = gridAppLabel(item, appLabels[item.packageName]);
    const initials = label.substring(0, 2).toUpperCase();
    const iconUri = appIcons[item.packageName];
    const customIcon = normalizeCustomIcon(item.customIcon);
    const showCustomIcon = !!customIcon && !failedCustomIcons[customIcon];
    const badgeText = formatBadgeCount(badgeCounts[item.packageName]);

    return (
      <TouchableOpacity
        style={[styles.appIconContainer, { width: appTileWidth }]}
        onPress={() => handleAppPress(item.packageName)}
        activeOpacity={0.7}
      >
        <View>
          {showCustomIcon ? (
            <Image
              source={{ uri: customIcon }}
              style={styles.appIconImage}
              resizeMode="contain"
              onError={() => setFailedCustomIcons(prev => ({ ...prev, [customIcon!]: true }))}
            />
          ) : iconUri ? (
            <LauncherAppIcon
              packageName={item.packageName}
              iconUri={iconUri}
              style={styles.appIconImage}
            />
          ) : (
            <View style={[styles.appIconCircle, fallbackIconStyle]}>
              <Text style={[styles.appIconText, { color: foregroundColor }]}>{initials}</Text>
            </View>
          )}
          {!!badgeText && (
            <View style={styles.notificationBadge} accessibilityLabel={badgeText}>
              <Text style={styles.notificationBadgeText} numberOfLines={1}>{badgeText}</Text>
            </View>
          )}
        </View>
        <Text style={[styles.appIconLabel, { color: foregroundColor }]} numberOfLines={2}>
          {label}
        </Text>
      </TouchableOpacity>
    );
  };

  // Multi-app mode: app is currently running — show empty view (Android shows the app)
  if (isMultiAppMode && isAppLaunched) {
    return <View style={multiAppContainerStyle} />;
  }

  // Multi-app mode: show app grid (home screen)
  if (isMultiAppMode && !isAppLaunched) {
    return (
      <View style={multiAppContainerStyle} onTouchStart={handleGridTouch}>
        {showStatusBar && (
          <StatusBar
            showBattery={showBattery}
            showWifi={showWifi}
            showBluetooth={showBluetooth}
            showVolume={showVolume}
            showTime={showTime}
            theme={statusBarTheme}
          />
        )}
        <MultiAppHeader appearance={multiAppAppearance} />
        <FlatList
          data={homeScreenApps}
          renderItem={renderAppIcon}
          keyExtractor={item => item.packageName}
          numColumns={APP_GRID_NUM_COLUMNS}
          contentContainerStyle={styles.appGrid}
          columnWrapperStyle={styles.appGridRow}
        />

        {/* Test mode warning */}
        {backButtonMode === 'test' && (
          <View style={styles.testModeBar}>
            <Text style={styles.testModeText}>{t('components.externalAppOverlay.testModeWarning')}</Text>
          </View>
        )}

        {/* Fixed button mode: floating return button (same as WebView) */}
        {returnMode === 'button' && (
          <TouchableOpacity
            style={[
              styles.floatingReturnButton,
              buttonPositionStyle,
              {
                opacity: returnButtonVisible ? 1 : 0,
                backgroundColor: returnButtonVisible ? '#2b7fff' : 'transparent',
              },
            ]}
            activeOpacity={1}
            onPress={handleGridButtonTap}
          >
            <Icon name="arrow-u-left-top" size={28} color="#fff" style={{ opacity: returnButtonVisible ? 1 : 0 }} />
          </TouchableOpacity>
        )}
      </View>
    );
  }

  // Single-app mode or app is running: show original overlay
  return (
    <View style={styles.container}>
      {showStatusBar && (
        <StatusBar
          showBattery={showBattery}
          showWifi={showWifi}
          showBluetooth={showBluetooth}
          showVolume={showVolume}
          showTime={showTime}
          theme={statusBarTheme}
        />
      )}
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.content}>
          {/* Logo/Icon Area */}
          <View style={styles.logoContainer}>
            <View style={styles.logoCircle}>
              <Image
                source={require('../assets/images/logo_circle.png')}
                style={styles.logoImage}
                resizeMode="contain"
              />
            </View>
          </View>

          {/* Title */}
          <Text style={styles.title}>FreeKiosk</Text>
          <Text style={styles.subtitle}>{t('components.externalAppOverlay.subtitle')}</Text>

          {/* Status Message */}
          <View style={styles.statusContainer}>
            <View style={styles.statusCard}>
              <Icon
                name={isAppLaunched ? 'cellphone' : 'timer-sand'}
                size={32}
                color="#2b7fff"
                style={styles.statusIcon}
              />
              <Text style={styles.statusText}>
                {isAppLaunched
                  ? t('components.externalAppOverlay.running')
                  : t('components.externalAppOverlay.waiting')}
              </Text>
              {externalAppPackage && (
                <Text style={styles.packageName}>{appLabels[externalAppPackage] || externalAppPackage}</Text>
              )}
            </View>
          </View>

          {/* Mode Info - Only show in test mode */}
          {backButtonMode === 'test' && (
            <View style={styles.warningContainer}>
              <View style={styles.warningCard}>
                <Icon name="test-tube" size={28} color="#f59e0b" style={styles.warningIcon} />
                <Text style={styles.warningTitle}>{t('components.externalAppOverlay.testModeTitle')}</Text>
                <Text style={styles.warningText}>
                  {t('components.externalAppOverlay.testModeText')}
                </Text>
              </View>
            </View>
          )}

          {/* Action Buttons */}
          <View style={styles.buttonContainer}>
            <TouchableOpacity
              style={styles.primaryButton}
              onPress={onReturnToApp}
              activeOpacity={0.8}
            >
              <Text style={styles.primaryButtonText}>
                {t('components.externalAppOverlay.returnToApp')}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.secondaryButton}
              onPress={onGoToSettings}
              activeOpacity={0.8}
            >
              <Text style={styles.secondaryButtonText}>{t('components.externalAppOverlay.settings')}</Text>
            </TouchableOpacity>
          </View>

          {/* Hint */}
          <View style={styles.hintContainer}>
            <Text style={styles.hintText}>
              {t('components.externalAppOverlay.hint')}
            </Text>
          </View>
        </View>
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#2b7fff',
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingVertical: 24,
    paddingHorizontal: 24,
  },
  content: {
    width: '100%',
    maxWidth: 500,
    alignSelf: 'center',
    alignItems: 'center',
  },
  logoContainer: {
    marginBottom: 32,
  },
  logoCircle: {
    width: 120,
    height: 120,
    borderRadius: 60,
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 3,
    borderColor: 'rgba(255, 255, 255, 0.4)',
  },
  logoImage: {
    width: 80,
    height: 80,
  },
  title: {
    fontSize: 42,
    fontWeight: 'bold',
    color: '#fff',
    marginBottom: 8,
    textAlign: 'center',
  },
  subtitle: {
    fontSize: 18,
    color: 'rgba(255, 255, 255, 0.9)',
    marginBottom: 40,
    textAlign: 'center',
  },
  statusContainer: {
    width: '100%',
    marginBottom: 32,
  },
  statusCard: {
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
    paddingVertical: 20,
    paddingHorizontal: 20,
    borderRadius: 12,
    alignItems: 'center',
  },
  statusIcon: {
    fontSize: 32,
    marginBottom: 12,
  },
  statusText: {
    fontSize: 16,
    color: '#fff',
    textAlign: 'center',
    marginBottom: 8,
    fontWeight: '500',
  },
  packageName: {
    fontSize: 13,
    color: 'rgba(255, 255, 255, 0.8)',
    fontFamily: 'monospace',
    textAlign: 'center',
    marginTop: 4,
  },
  warningContainer: {
    width: '100%',
    marginBottom: 24,
  },
  warningCard: {
    backgroundColor: '#FFA726',
    paddingVertical: 16,
    paddingHorizontal: 20,
    borderRadius: 12,
    alignItems: 'center',
  },
  warningIcon: {
    fontSize: 28,
    marginBottom: 8,
  },
  warningTitle: {
    fontSize: 16,
    color: '#fff',
    fontWeight: 'bold',
    marginBottom: 8,
  },
  warningText: {
    fontSize: 14,
    color: '#fff',
    textAlign: 'center',
    lineHeight: 20,
  },
  buttonContainer: {
    width: '100%',
    gap: 12,
  },
  primaryButton: {
    backgroundColor: '#fff',
    paddingVertical: 18,
    paddingHorizontal: 40,
    borderRadius: 12,
    width: '100%',
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 8,
  },
  primaryButtonText: {
    color: '#2b7fff',
    fontSize: 18,
    fontWeight: 'bold',
  },
  secondaryButton: {
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
    paddingVertical: 18,
    paddingHorizontal: 40,
    borderRadius: 12,
    width: '100%',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: 'rgba(255, 255, 255, 0.3)',
  },
  secondaryButtonText: {
    fontSize: 18,
    fontWeight: 'bold',
    color: '#fff',
  },
  hintContainer: {
    marginTop: 24,
    padding: 16,
    backgroundColor: 'rgba(255, 255, 255, 0.1)',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.2)',
  },
  hintText: {
    fontSize: 13,
    color: 'rgba(255, 255, 255, 0.9)',
    textAlign: 'center',
    lineHeight: 18,
  },
  // Multi-app home screen styles
  appGrid: {
    paddingHorizontal: 16,
    paddingTop: 20,
  },
  appGridRow: {
    justifyContent: 'flex-start',
    gap: 8,
    marginBottom: 16,
  },
  appIconContainer: {
    alignItems: 'center',
    paddingVertical: 8,
  },
  appIconImage: {
    width: 60,
    height: 60,
    borderRadius: 14,
    marginBottom: 6,
  },
  // #428: red count at the top-right corner of the icon, like the stock launchers
  notificationBadge: {
    position: 'absolute',
    top: -6,
    right: -8,
    minWidth: 22,
    height: 22,
    paddingHorizontal: 5,
    borderRadius: 11,
    backgroundColor: '#e53935',
    borderWidth: 2,
    borderColor: '#ffffff',
    justifyContent: 'center',
    alignItems: 'center',
  },
  notificationBadgeText: {
    color: '#ffffff',
    fontSize: 11,
    fontWeight: '700',
    includeFontPadding: false,
  },
  appIconCircle: {
    width: 60,
    height: 60,
    borderRadius: 16,
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: 'rgba(255, 255, 255, 0.3)',
    marginBottom: 6,
  },
  appIconText: {
    fontSize: 22,
    fontWeight: 'bold',
    color: '#fff',
  },
  appIconLabel: {
    fontSize: 11,
    color: 'rgba(255, 255, 255, 0.9)',
    textAlign: 'center',
    lineHeight: 14,
  },
  testModeBar: {
    backgroundColor: '#FFA726',
    paddingVertical: 8,
    paddingHorizontal: 16,
    alignItems: 'center',
  },
  testModeText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '500',
  },
  floatingReturnButton: {
    position: 'absolute',
    width: 50,
    height: 50,
    borderRadius: 25,
    justifyContent: 'center',
    alignItems: 'center',
    elevation: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    zIndex: 1000,
  },
  floatingReturnButtonText: {
    color: '#FFFFFF',
    fontSize: 20,
    fontWeight: 'bold',
  },
});

export default ExternalAppOverlay;
