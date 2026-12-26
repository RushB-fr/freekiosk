/**
 * FreeKiosk v1.2 - New Settings Screen
 * Material Design tabs with organized sections
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { defaultMediaCacheEnabled, defaultMediaUnattended } from '../../utils/MediaCache';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  NativeModules,
  Alert,
  Platform,
  Linking,
  FlatList,
  Modal,
  StyleSheet,
  BackHandler,
  DeviceEventEmitter,
} from 'react-native';
import { CLOUD_ENABLED } from '../../config/features';
import { CONFIG_UPDATED_EVENT } from '../../utils/CloudSyncService';
import CookieManager from '@react-native-cookies/cookies';
import { Camera } from 'react-native-vision-camera';
import { StorageService } from '../../utils/storage';
import { formatInactivityMinutes, resolveInactivityDelayMs, StoredInactivityDelay } from '../../utils/inactivityDelay';
import i18n, { setAppLanguage, resolveSupportedLanguage, SupportedLanguage } from '../../i18n';
import { useTranslation } from 'react-i18next';
import { saveSecurePin, hasSecurePin, clearSecurePin, saveSecureBasicAuthPassword, saveBasicAuthPasswordUnprotected, getSecureBasicAuthPassword, clearSecureBasicAuthPassword } from '../../utils/secureStorage';
import CertificateModuleTyped, { CertificateInfo } from '../../utils/CertificateModule';
import { parseMediaImageDuration } from '../../utils/mediaImageDuration';
import AppLauncherModule, { AppInfo } from '../../utils/AppLauncherModule';
import OverlayPermissionModule from '../../utils/OverlayPermissionModule';
import LauncherModule from '../../utils/LauncherModule';
import UpdateModule, { ENABLE_SELF_UPDATE } from '../../utils/UpdateModule';
import AutoBrightnessModule from '../../utils/AutoBrightnessModule';
import { httpServer } from '../../utils/HttpServerModule';
import { hasSettingsAccess, revokeSettingsAccess } from '../../utils/authState';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../../navigation/AppNavigator';

import { Spacing, useTheme, useThemedStyles, type ThemeTokens } from '../../theme';
import { makeSettingsStyles } from './styles/settingsStyles';
import {
  GeneralTab,
  DisplayTab,
  SecurityTab,
  AdvancedTab,
  DashboardTab,
} from './tabs';
import { RecurringEventEditor, OneTimeEventEditor, CloudPromoBanner, SupportBanner } from '../../components/settings';
import { registerSettingsOpen } from '../../utils/reviewPrompt';
import { requestInAppReview, contactSupport, SUPPORT_ADDRESS } from '../../utils/InAppReview';
import ScreenScheduleRuleEditor from '../../components/settings/ScreenScheduleRuleEditor';
import { ScheduledEvent } from '../../types/planner';
import { ScreenScheduleRule, DEFAULT_WAKE_DURATION_MINUTES, parseWakeDurationMinutes } from '../../types/screenScheduler';
import { useScheduleInteractionWhileMounted } from '../../utils/scheduleInteraction';
import { ManagedApp } from '../../types/managedApps';
import { DEFAULT_MULTI_APP_APPEARANCE, MultiAppAppearance, isHexColor } from '../../types/multiAppAppearance';
import { DEFAULT_HOME_BUTTON_POSITION, HomeButtonPosition } from '../../utils/multiAppHomeButton';
import { MediaItem, MediaFitMode, generateMediaItemId, detectMediaType } from '../../types/mediaPlayer';
import FilePickerModule from '../../utils/FilePickerModule';
import { normalizeLocalFileInput, isLocalDocumentUrl, needsAllFilesAccess } from '../../utils/localFileUrl';
import { hasUsableHost } from '../../utils/urlInput';
import { askPermissions } from '../../utils/runtimePermissions';

const { KioskModule, RotationControlModule, AudioControlModule } = NativeModules;

type SettingsScreenNavigationProp = NativeStackNavigationProp<RootStackParamList, 'Settings'>;

interface SettingsScreenProps {
  navigation: SettingsScreenNavigationProp;
  route?: { params?: { initialTab?: string; cloudToken?: string; cloudUrl?: string } };
}

// Import Icon types
import Icon, { IconName, IconMap } from '../../components/Icon';

// Tab configuration
const TABS: { id: string; label: string; icon: IconName }[] = [
  { id: 'general', label: 'General', icon: 'home' },
  { id: 'dashboard', label: 'Dashboard', icon: 'view-dashboard' },
  { id: 'display', label: 'Display', icon: 'monitor' },
  { id: 'security', label: 'Security', icon: 'shield-lock' },
  { id: 'advanced', label: 'Advanced', icon: 'cog' },
];

const SettingsScreenNew: React.FC<SettingsScreenProps> = ({ navigation, route }) => {
  const { Colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const settingsStyles = useThemedStyles(makeSettingsStyles);
  // Keeps a scheduled-sleep screen on for the person at it (Wake on Touch)
  useScheduleInteractionWhileMounted();
  const { t } = useTranslation();
  // Active tab: the welcome screen can open Settings straight on a given tab
  const [activeTab, setActiveTab] = useState(() => {
    const requested = route?.params?.initialTab;
    return TABS.some((tab) => tab.id === requested) ? (requested as string) : 'general';
  });
  
  // All state from original SettingsScreen
  const [url, setUrl] = useState<string>('');
  const [pin, setPin] = useState<string>('');
  const [isPinConfigured, setIsPinConfigured] = useState<boolean>(false);
  const [pinMode, setPinMode] = useState<'numeric' | 'alphanumeric'>('numeric');
  const [initialPinMode, setInitialPinMode] = useState<'numeric' | 'alphanumeric'>('numeric');
  const [pinModeChanged, setPinModeChanged] = useState<boolean>(false);
  const [pinMaxAttempts, setPinMaxAttempts] = useState<number>(5);
  const [pinMaxAttemptsText, setPinMaxAttemptsText] = useState<string>('5');
  const [autoReload, setAutoReload] = useState<boolean>(false);
  const [hideErrorUrl, setHideErrorUrl] = useState<boolean>(false);
  const [alwaysLoadFromNetwork, setAlwaysLoadFromNetwork] = useState<boolean>(false);
  const [kioskEnabled, setKioskEnabled] = useState<boolean>(false);
  const [autoLaunchEnabled, setAutoLaunchEnabled] = useState<boolean>(false);
  const [screenLockCompatEnabled, setScreenLockCompatEnabled] = useState<boolean>(false);
  const [defaultLauncherEnabled, setDefaultLauncherEnabled] = useState<boolean>(false);
  const [screensaverEnabled, setScreensaverEnabled] = useState<boolean>(false);
  const [inactivityDelay, setInactivityDelay] = useState<string>('10');
  // What was stored and how the field showed it: an untouched field is saved back as it was (utils/inactivityDelay)
  const storedInactivityDelayRef = useRef<StoredInactivityDelay | null>(null);
  const [motionEnabled, setMotionEnabled] = useState<boolean>(false);
  const [motionSensitivity, setMotionSensitivity] = useState<'low' | 'medium' | 'high'>('medium');
  const [motionCameraPosition, setMotionCameraPosition] = useState<'front' | 'back'>('front');
  const [proximityEnabled, setProximityEnabled] = useState<boolean>(false);
  const [motionRequireFace, setMotionRequireFace] = useState<boolean>(false);
  const [availableCameras, setAvailableCameras] = useState<Array<{position: 'front' | 'back', id: string}>>([]);
  const [screensaverBrightness, setScreensaverBrightness] = useState<number>(0);
  const [screensaverType, setScreensaverType] = useState<'dim' | 'url' | 'video'>('dim');
  const [screensaverUrl, setScreensaverUrl] = useState<string>('');
  const [screensaverVideoItems, setScreensaverVideoItems] = useState<MediaItem[]>([]);
  const [screensaverVideoLoop, setScreensaverVideoLoop] = useState<boolean>(true);
  const [screensaverKeepExternalApp, setScreensaverKeepExternalApp] = useState<boolean>(false);
  const [screensaverDimContent, setScreensaverDimContent] = useState<boolean>(false);
  const [screensaverFadeSeconds, setScreensaverFadeSeconds] = useState<number>(0);
  const [pickingScreensaverMedia, setPickingScreensaverMedia] = useState<boolean>(false);
  const [defaultBrightness, setDefaultBrightness] = useState<number>(0.5);
  const [certificates, setCertificates] = useState<CertificateInfo[]>([]);

  // Dashboard states
  const [dashboardModeEnabled, setDashboardModeEnabled] = useState<boolean>(false);

  // External app states
  const [displayMode, setDisplayMode] = useState<'webview' | 'external_app' | 'media_player'>('webview');
  const [externalAppPackage, setExternalAppPackage] = useState<string>('');
  const [autoRelaunchApp, setAutoRelaunchApp] = useState<boolean>(true);
  const [overlayButtonVisible, setOverlayButtonVisible] = useState<boolean>(false);
  const [backButtonMode, setBackButtonMode] = useState<string>('test');
  const [backButtonTimerDelay, setBackButtonTimerDelay] = useState<string>('10');
  const [installedApps, setInstalledApps] = useState<AppInfo[]>([]);
  const [showAppPicker, setShowAppPicker] = useState<boolean>(false);
  const [loadingApps, setLoadingApps] = useState<boolean>(false);
  const [hasOverlayPermission, setHasOverlayPermission] = useState<boolean>(false);
  const [hasUsageStatsPermission, setHasUsageStatsPermission] = useState<boolean>(false);
  const [isDeviceOwner, setIsDeviceOwner] = useState<boolean>(false);
  // Full lock task allowed: Device Owner, or allowlisted by another Device Owner such as an MDM (#468).
  const [lockTaskPermitted, setLockTaskPermitted] = useState<boolean>(false);
  const [managedApps, setManagedApps] = useState<ManagedApp[]>([]);
  const [externalAppMode, setExternalAppMode] = useState<'single' | 'multi'>('single');
  const [multiAppAppearance, setMultiAppAppearance] = useState<MultiAppAppearance>({ ...DEFAULT_MULTI_APP_APPEARANCE });
  const [multiAppHomeButton, setMultiAppHomeButton] = useState<boolean>(false);
  const [multiAppHomeButtonPosition, setMultiAppHomeButtonPosition] = useState<HomeButtonPosition>(DEFAULT_HOME_BUTTON_POSITION);
  const [statusBarEnabled, setStatusBarEnabled] = useState<boolean>(false);
  const [statusBarOnOverlay, setStatusBarOnOverlay] = useState<boolean>(true);
  const [statusBarOnReturn, setStatusBarOnReturn] = useState<boolean>(true);
  const [showBattery, setShowBattery] = useState<boolean>(true);
  const [showWifi, setShowWifi] = useState<boolean>(true);
  const [showBluetooth, setShowBluetooth] = useState<boolean>(true);
  const [showVolume, setShowVolume] = useState<boolean>(true);
  const [showTime, setShowTime] = useState<boolean>(true);
  const [statusBarTheme, setStatusBarTheme] = useState<'dark' | 'light'>('dark');
  const [language, setLanguage] = useState<SupportedLanguage>('en');
  const [keyboardMode, setKeyboardMode] = useState<string>('default');
  const [screenOrientation, setScreenOrientation] = useState<string>('auto');
  const [allowPowerButton, setAllowPowerButton] = useState<boolean>(true);
  const [blockFactoryReset, setBlockFactoryReset] = useState<boolean>(false);
  const [allowRemoteScreenshot, setAllowRemoteScreenshot] = useState<boolean>(false);
  const [allowHardwareScreenshot, setAllowHardwareScreenshot] = useState<boolean>(false);
  const [allowUsbDebugDialog, setAllowUsbDebugDialog] = useState<boolean>(false);
  const [allowNfcTags, setAllowNfcTags] = useState<boolean>(false);
  const [allowOverview, setAllowOverview] = useState<boolean>(false);
  const [webNfcEnabled, setWebNfcEnabled] = useState(false);
  const [allowIntentLinks, setAllowIntentLinks] = useState(false); // #149
  const [allowNotifications, setAllowNotifications] = useState<boolean>(false);
  const [allowSystemInfo, setAllowSystemInfo] = useState<boolean>(false);
  const [returnMode, setReturnMode] = useState<string>('tap_anywhere');
  const [returnTapCount, setReturnTapCount] = useState<string>('5');
  const [returnTapTimeout, setReturnTapTimeout] = useState<string>('1500');
  const [returnButtonPosition, setReturnButtonPosition] = useState<string>('bottom-right');
  const [volumeUp5TapEnabled, setVolumeUp5TapEnabled] = useState<boolean>(true);
  const [volumeControlMode, setVolumeControlMode] = useState<string>('normal');
  const [volumeMinimumPercent, setVolumeMinimumPercent] = useState<string>('20');
  
  // URL Rotation states
  const [urlRotationEnabled, setUrlRotationEnabled] = useState<boolean>(false);
  const [urlRotationList, setUrlRotationList] = useState<string[]>([]);
  const [urlRotationInterval, setUrlRotationInterval] = useState<string>('30');
  const [urlRotationPauseOnTouch, setUrlRotationPauseOnTouch] = useState<boolean>(false);
  const [urlRotationResumeDelay, setUrlRotationResumeDelay] = useState<string>('60');
  
  // URL Planner states
  const [urlPlannerEnabled, setUrlPlannerEnabled] = useState<boolean>(false);
  const [urlPlannerEvents, setUrlPlannerEvents] = useState<any[]>([]);
  const [showRecurringEditor, setShowRecurringEditor] = useState<boolean>(false);
  const [showOneTimeEditor, setShowOneTimeEditor] = useState<boolean>(false);
  const [editingEvent, setEditingEvent] = useState<any | null>(null);
  
  // WebView Back Button states
  const [webViewBackButtonEnabled, setWebViewBackButtonEnabled] = useState<boolean>(false);
  const [webViewBackButtonXPercent, setWebViewBackButtonXPercent] = useState<string>('2');
  const [webViewBackButtonYPercent, setWebViewBackButtonYPercent] = useState<string>('10');
  const [webViewBackKeyEnabled, setWebViewBackKeyEnabled] = useState<boolean>(false);
  const [restartButtonEnabled, setRestartButtonEnabled] = useState<boolean>(false);
  const [restartButtonLongPressSeconds, setRestartButtonLongPressSeconds] = useState<number>(5);

  // Auto-Brightness states
  const [autoBrightnessEnabled, setAutoBrightnessEnabled] = useState<boolean>(false);
  const [autoBrightnessMin, setAutoBrightnessMin] = useState<number>(0.1);
  const [autoBrightnessMax, setAutoBrightnessMax] = useState<number>(1.0);
  const [autoBrightnessOffset, setAutoBrightnessOffset] = useState<number>(0.0);
  const [currentLightLevel, setCurrentLightLevel] = useState<number>(0);
  const [hasLightSensor, setHasLightSensor] = useState<boolean>(true);
  
  // Brightness Management (allow system to manage)
  const [brightnessManagementEnabled, setBrightnessManagementEnabled] = useState<boolean>(true);
  
  // Screen Sleep Scheduler states
  const [screenSchedulerEnabled, setScreenSchedulerEnabled] = useState<boolean>(false);
  const [screenSchedulerRules, setScreenSchedulerRules] = useState<ScreenScheduleRule[]>([]);
  const [screenSchedulerWakeOnTouch, setScreenSchedulerWakeOnTouch] = useState<boolean>(true);
  const [screenSchedulerWakeDuration, setScreenSchedulerWakeDuration] = useState<string>(String(DEFAULT_WAKE_DURATION_MINUTES));
  const [keepScreenOn, setKeepScreenOn] = useState<boolean>(true);
  const [autoWakeOnScreenOff, setAutoWakeOnScreenOff] = useState<boolean>(false);
  const [showScheduleRuleEditor, setShowScheduleRuleEditor] = useState<boolean>(false);
  const [editingScheduleRule, setEditingScheduleRule] = useState<ScreenScheduleRule | null>(null);
  
  // Inactivity Return to Home states
  const [inactivityReturnEnabled, setInactivityReturnEnabled] = useState<boolean>(false);
  const [inactivityReturnDelay, setInactivityReturnDelay] = useState<string>('60');
  const [inactivityReturnResetOnNav, setInactivityReturnResetOnNav] = useState<boolean>(true);
  const [inactivityReturnClearCache, setInactivityReturnClearCache] = useState<boolean>(false);
  const [inactivityReturnScrollTop, setInactivityReturnScrollTop] = useState<boolean>(true);
  
  // URL Filtering states
  const [urlFilterEnabled, setUrlFilterEnabled] = useState<boolean>(false);
  const [urlFilterMode, setUrlFilterMode] = useState<string>('blacklist');
  const [urlFilterList, setUrlFilterList] = useState<string[]>([]);
  const [urlFilterShowFeedback, setUrlFilterShowFeedback] = useState<boolean>(false);

  // Lock Screen Controls states
  const [lockscreenControlsEnabled, setLockscreenControlsEnabled] = useState<boolean>(false);
  const [lockscreenWifiEnabled, setLockscreenWifiEnabled] = useState<boolean>(false);
  const [lockscreenBluetoothEnabled, setLockscreenBluetoothEnabled] = useState<boolean>(false);
  const [lockscreenEmergencyCallEnabled, setLockscreenEmergencyCallEnabled] = useState<boolean>(false);
  const [lockscreenAudioEnabled, setLockscreenAudioEnabled] = useState<boolean>(false);
  const [lockscreenFlashlightEnabled, setLockscreenFlashlightEnabled] = useState<boolean>(false);
  const [lockscreenBrightnessEnabled, setLockscreenBrightnessEnabled] = useState<boolean>(false);
  const [lockscreenRotationLockEnabled, setLockscreenRotationLockEnabled] = useState<boolean>(false);
  const [lockscreenRotationLockAvailable, setLockscreenRotationLockAvailable] = useState<boolean>(false);

  // PDF Viewer state
  const [pdfViewerEnabled, setPdfViewerEnabled] = useState<boolean>(false);
  
  // Printing state
  const [windowPrintEnabled, setWindowPrintEnabled] = useState<boolean>(false);
  const [printPaperSize, setPrintPaperSize] = useState<string>('A4');
  const [silentPrintEnabled, setSilentPrintEnabled] = useState<boolean>(false);
  const [silentPrintWindowPrint, setSilentPrintWindowPrint] = useState<boolean>(false);
  const [escPosWidthDots, setEscPosWidthDots] = useState<number>(384);
  const [escPosCut, setEscPosCut] = useState<boolean>(false);
  const [escPosFeedLines, setEscPosFeedLines] = useState<number>(0);
  const [printOrigins, setPrintOrigins] = useState<string[] | null>(null);
  
  // WebView Zoom Level
  const [zoomLevel, setZoomLevel] = useState<number>(100);
  const [zoomMode, setZoomMode] = useState<string>('standard');
  const [disableUserZoom, setDisableUserZoom] = useState<boolean>(false);
  const [disableOverscroll, setDisableOverscroll] = useState<boolean>(false);
  const [darkWebViewBackground, setDarkWebViewBackground] = useState<boolean>(false);
  const [pullToRefresh, setPullToRefresh] = useState<boolean>(false);
  const [sessionResetButtonEnabled, setSessionResetButtonEnabled] = useState<boolean>(false);

  // Custom User Agent
  const [customUserAgent, setCustomUserAgent] = useState<string>('');
  const [pauseWebMediaWhenHidden, setPauseWebMediaWhenHidden] = useState<boolean>(true);
  const [pausePageWhenScreenOff, setPausePageWhenScreenOff] = useState<boolean>(false);
  const [intercomModeEnabled, setIntercomModeEnabled] = useState<boolean>(false);
  const [basicAuthUsername, setBasicAuthUsername] = useState<string>('');
  const [basicAuthPassword, setBasicAuthPassword] = useState<string>('');
  
  // Media Player states
  const [mediaPlayerItems, setMediaPlayerItems] = useState<MediaItem[]>([]);
  // Every copied local file the playlist held during this visit. Those no longer in the
  // playlist are deleted on Save only, so leaving without saving keeps the saved playlist whole.
  const seenLocalMediaFiles = useRef<Set<string>>(new Set());
  useEffect(() => {
    for (const item of mediaPlayerItems) {
      if (item.isLocal && item.url.startsWith('file://')) seenLocalMediaFiles.current.add(item.url);
    }
  }, [mediaPlayerItems]);
  const [mediaPlayerAutoPlay, setMediaPlayerAutoPlay] = useState<boolean>(true);
  const [mediaPlayerLoop, setMediaPlayerLoop] = useState<boolean>(true);
  const [mediaPlayerShuffle, setMediaPlayerShuffle] = useState<boolean>(false);
  const [mediaPlayerImageDuration, setMediaPlayerImageDuration] = useState<string>('10');
  const [mediaPlayerShowControls, setMediaPlayerShowControls] = useState<boolean>(false);
  const [mediaPlayerFitMode, setMediaPlayerFitMode] = useState<MediaFitMode>('contain');
  const [mediaPlayerBgColor, setMediaPlayerBgColor] = useState<string>('#000000');
  const [mediaPlayerBlurFill, setMediaPlayerBlurFill] = useState<boolean>(false);
  const [mediaPlayerTransition, setMediaPlayerTransition] = useState<boolean>(true);
  const [mediaPlayerTransitionDuration, setMediaPlayerTransitionDuration] = useState<string>('500');
  const [mediaPlayerMute, setMediaPlayerMute] = useState<boolean>(false);
  const [mediaPlayerCache, setMediaPlayerCache] = useState<boolean>(defaultMediaCacheEnabled());
  const [mediaPlayerUnattended, setMediaPlayerUnattended] = useState<boolean>(defaultMediaUnattended());
  const [pickingMedia, setPickingMedia] = useState<boolean>(false);

  // Update states
  const [checkingUpdate, setCheckingUpdate] = useState<boolean>(false);
  const [updateAvailable, setUpdateAvailable] = useState<boolean>(false);
  const [updateInfo, setUpdateInfo] = useState<any>(null);
  const [downloading, setDownloading] = useState<boolean>(false);
  // #274: live state of the update download, so the dialog shows progress or what it waits for
  const [downloadProgress, setDownloadProgress] = useState<{
    status: string;
    downloaded: number;
    total: number;
    reason?: string;
  } | null>(null);
  const [currentVersion, setCurrentVersion] = useState<string>('');
  const [betaUpdatesEnabled, setBetaUpdatesEnabled] = useState<boolean>(false);

  // Camera2 fallback — uses Camera2 API directly via HttpServerModule to enumerate cameras.
  // This is needed for devices where CameraX/ProcessCameraProvider fails entirely
  // (e.g. MediaTek LEGACY front-only cameras where CameraValidator rejects the device).
  const fetchCamera2Fallback = useCallback(async () => {
    try {
      const camera2Devices = await httpServer.getCamera2Devices();
      if (camera2Devices && camera2Devices.length > 0) {
        const cameras = camera2Devices
          .filter((d: any) => d.position === 'front' || d.position === 'back')
          .map((d: any) => ({ position: d.position as 'front' | 'back', id: d.id }));
        if (cameras.length > 0) {
          console.log('[Settings] Camera2 fallback found cameras:', cameras);
          setAvailableCameras(cameras);
          return true;
        }
      }
    } catch (error) {
      console.error('[Settings] Camera2 fallback error:', error);
    }
    return false;
  }, []);

  // Detect available cameras — extracted so it can be called by both loadSettings and the
  // CameraDevicesChanged listener (race condition fix for slow SoCs like Rockchip RK3576S:
  // ProcessCameraProvider initializes asynchronously, so getAvailableCameraDevices() may
  // return [] on the first call if the provider hasn't resolved yet).
  const detectCameras = useCallback(() => {
    try {
      const devices = Camera.getAvailableCameraDevices();
      const cameras = devices
        .filter((d: any) => d.position === 'front' || d.position === 'back')
        .map((d: any) => ({ position: d.position as 'front' | 'back', id: d.id }));
      if (cameras.length > 0) {
        setAvailableCameras(cameras);
        console.log('[Settings] Available cameras (vision-camera):', cameras);
      } else {
        // CameraX/ProcessCameraProvider returned no cameras — try Camera2 API fallback.
        // This happens on MediaTek LEGACY front-only devices where CameraValidator
        // fails LENS_FACING_BACK verification and reports "No available camera can be found".
        console.log('[Settings] vision-camera returned 0 cameras, trying Camera2 fallback...');
        fetchCamera2Fallback();
      }
    } catch (error) {
      console.error('[Settings] Error detecting cameras:', error);
      // Also try Camera2 fallback on error
      fetchCamera2Fallback();
    }
  }, [fetchCamera2Fallback]);

  // Play Store build: the support banner, then much later Google's rating dialog (reviewPrompt.ts).
  // Both are no-ops on the other builds.
  const [showSupportBanner, setShowSupportBanner] = useState<boolean>(false);
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    registerSettingsOpen().then((action) => {
      if (cancelled) return;
      if (action === 'contact') setShowSupportBanner(true);
      // A moment after the screen is up, so the dialog does not land on a half-drawn settings page.
      if (action === 'review') timer = setTimeout(() => { requestInAppReview(); }, 1500);
    });
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    loadSettings();
    loadCertificates();
    checkOverlayPermission();
    checkUsageStatsPermission();
    checkDeviceOwner();
    loadCurrentVersion();
    checkLightSensor();
  }, []);

  // A config pushed from the cloud while this screen is open used to leave it showing
  // the old values, so an operator concluded the push had failed when it had not.
  // Reloading in their back would throw away whatever they are typing, since this screen
  // does not track unsaved edits, so ask. Keeping the edits and saving them later is a
  // local edit like any other, and the regular sync takes it from there.
  useEffect(() => {
    if (!CLOUD_ENABLED) return;
    const sub = DeviceEventEmitter.addListener(CONFIG_UPDATED_EVENT, () => {
      Alert.alert(
        t('screens.settingsMain.configUpdatedTitle'),
        t('screens.settingsMain.configUpdatedMessage'),
        [
          { text: t('screens.settingsMain.keepMyEdits'), style: 'cancel' },
          { text: t('screens.settingsMain.reloadConfig'), onPress: () => { loadSettings(); } },
        ],
      );
    });
    return () => sub.remove();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Block Android back gesture/button on Settings screen to prevent PIN bypass (#93)
  useEffect(() => {
    const backHandler = BackHandler.addEventListener('hardwareBackPress', () => {
      // Prevent back navigation — user must use Save or explicit back-to-kiosk buttons.
      // On a TV the remote has no other way out, so Back offers to leave without saving.
      if (Platform.isTV) {
        Alert.alert(
          t('screens.settingsMain.exitTitle'),
          t('screens.settingsMain.exitMessage'),
          [
            { text: t('screens.settingsMain.exitStay'), style: 'cancel' },
            {
              text: t('screens.settingsMain.exitDiscard'),
              style: 'destructive',
              onPress: () => {
                revokeSettingsAccess();
                navigation.reset({ index: 0, routes: [{ name: 'Kiosk' }] });
              },
            },
          ],
        );
      }
      return true;
    });
    return () => backHandler.remove();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // AUTH GATE: Verify that PIN was actually entered before allowing access (#93).
  // If Settings is mounted/re-created by Android's native back-stack or gesture
  // navigation without going through PinScreen, redirect to Kiosk immediately.
  useEffect(() => {
    if (!hasSettingsAccess()) {
      console.warn('[Settings] Access denied — no valid PIN verification. Redirecting to Kiosk.');
      navigation.reset({ index: 0, routes: [{ name: 'Kiosk' }] });
    }
  }, [navigation]);

  // Subscribe to camera device changes — handles the race condition where
  // ProcessCameraProvider hasn't resolved yet when the settings screen first loads.
  // On unusual SoCs (Rockchip, Amlogic, etc.) this async init can take several seconds.
  // If the event fires with 0 cameras (MediaTek LEGACY front-only devices where CameraX
  // validation permanently fails), fall back to Camera2 API enumeration.
  useEffect(() => {
    const subscription = Camera.addCameraDevicesChangedListener((devices) => {
      const cameras = devices
        .filter((d: any) => d.position === 'front' || d.position === 'back')
        .map((d: any) => ({ position: d.position as 'front' | 'back', id: d.id }));
      console.log('[Settings] CameraDevicesChanged event — cameras:', cameras);
      if (cameras.length > 0) {
        setAvailableCameras(cameras);
      } else {
        // CameraX resolved but found 0 cameras — try Camera2 fallback
        console.log('[Settings] CameraDevicesChanged returned 0 cameras, trying Camera2 fallback...');
        fetchCamera2Fallback();
      }
    });
    return () => subscription.remove();
  }, [fetchCamera2Fallback]);

  // ============ LOAD FUNCTIONS ============
  
  const checkLightSensor = async () => {
    try {
      const sensorAvailable = await AutoBrightnessModule.hasLightSensor();
      setHasLightSensor(sensorAvailable);
      
      // Get current light level for display
      if (sensorAvailable) {
        const lightInfo = await AutoBrightnessModule.getCurrentLightLevel();
        setCurrentLightLevel(lightInfo.lux);
      }
    } catch (error) {
      console.error('[Settings] Error checking light sensor:', error);
      setHasLightSensor(false);
    }
  };
  
  const loadCurrentVersion = async () => {
    try {
      const versionInfo = await UpdateModule.getCurrentVersion();
      setCurrentVersion(versionInfo.versionName);
      if (ENABLE_SELF_UPDATE) {
        const savedBetaUpdates = await StorageService.getBetaUpdatesEnabled();
        setBetaUpdatesEnabled(savedBetaUpdates);
      }
    } catch (error) {
      console.error('Failed to load current version:', error);
    }
  };

  const checkDeviceOwner = async () => {
    try {
      const isOwner = await KioskModule.isDeviceOwner();
      setIsDeviceOwner(isOwner);
    } catch (error) {
      setIsDeviceOwner(false);
    }
    try {
      setLockTaskPermitted(Boolean(await KioskModule.isLockTaskPermitted?.()));
    } catch {
      setLockTaskPermitted(false);
    }
  };

  const checkOverlayPermission = async () => {
    try {
      const canDraw = await OverlayPermissionModule.canDrawOverlays();
      setHasOverlayPermission(canDraw);
    } catch (error) {
      // Silent fail
    }
  };

  const checkUsageStatsPermission = async () => {
    try {
      const hasPermission = await KioskModule.hasUsageStatsPermission();
      setHasUsageStatsPermission(hasPermission);
    } catch (error) {
      setHasUsageStatsPermission(false);
    }
  };

  const openSystemSettingsSafely = async () => {
    try {
      // Stop lock task temporarily so Android allows leaving the app
      await KioskModule.stopLockTask();
    } catch (e) {
      // Not in lock task, that's fine
    }
    Linking.openSettings();
  };

  const requestUsageStatsPermission = async () => {
    try {
      // Stop lock task temporarily so Android allows leaving the app
      try {
        await KioskModule.stopLockTask();
      } catch (e) {
        // Not in lock task, that's fine
      }
      await KioskModule.requestUsageStatsPermission();
      // Re-check after a delay (user needs to toggle in system settings)
      setTimeout(() => checkUsageStatsPermission(), 2000);
    } catch (error) {
      console.error('Error requesting usage stats permission:', error);
    }
  };

  const loadSettings = async (): Promise<void> => {
    const savedUrl = await StorageService.getUrl();
    const savedAutoReload = await StorageService.getAutoReload();
    const savedKioskEnabled = await StorageService.getKioskEnabled();
    const savedAutoLaunch = await StorageService.getAutoLaunch();
    const savedScreenLockCompat = await StorageService.getScreenLockCompat();
    const savedDefaultLauncher = await StorageService.getDefaultLauncher();
    const savedScreensaverEnabled = await StorageService.getScreensaverEnabled();
    const savedDefaultBrightness = await StorageService.getDefaultBrightness();
    const savedInactivityDelay = await StorageService.getScreensaverInactivityDelay();
    const savedMotionEnabled = await StorageService.getScreensaverMotionEnabled();
    const savedMotionSensitivity = await StorageService.getScreensaverMotionSensitivity();
    const savedMotionCameraPosition = await StorageService.getMotionCameraPosition();
    const savedProximityEnabled = await StorageService.getScreensaverProximityEnabled();
    const savedMotionRequireFace = await StorageService.getScreensaverMotionRequireFace();
    const savedScreensaverBrightness = await StorageService.getScreensaverBrightness();
    const savedScreensaverType = await StorageService.getScreensaverType();
    const savedScreensaverUrl = await StorageService.getScreensaverUrl();
    const savedScreensaverVideoItems = await StorageService.getScreensaverVideoItems<MediaItem>();
    const savedScreensaverVideoLoop = await StorageService.getScreensaverVideoLoop();
    const savedScreensaverKeepExternalApp = await StorageService.getScreensaverKeepExternalApp();
    const savedScreensaverDimContent = await StorageService.getScreensaverDimContent();
    const savedScreensaverFadeSeconds = await StorageService.getScreensaverFadeSeconds();
    const hasPinConfigured = await hasSecurePin();
    
    setIsPinConfigured(hasPinConfigured);
    if (savedUrl) setUrl(savedUrl);
    if (hasPinConfigured) setPin('');

    setAutoReload(savedAutoReload);
    setHideErrorUrl(await StorageService.getHideErrorUrl());
    setAlwaysLoadFromNetwork(await StorageService.getAlwaysLoadFromNetwork());
    setKioskEnabled(savedKioskEnabled);
    setAutoLaunchEnabled(savedAutoLaunch ?? false);
    setScreenLockCompatEnabled(savedScreenLockCompat ?? false);
    setDefaultLauncherEnabled(savedDefaultLauncher ?? false);
    // Ensure BootReceiver component state matches the setting
    // This fixes installations where the component was previously disabled
    try {
      if (savedAutoLaunch) {
        await KioskModule.enableAutoLaunch();
      }
    } catch (e) {
      // Silent fail
    }
    setScreensaverEnabled(savedScreensaverEnabled ?? false);
    setDefaultBrightness(savedDefaultBrightness ?? 0.5);
    setMotionEnabled(savedMotionEnabled ?? false);
    setMotionSensitivity((savedMotionSensitivity as 'low' | 'medium' | 'high') ?? 'medium');
    setMotionCameraPosition(savedMotionCameraPosition ?? 'front');
    setProximityEnabled(savedProximityEnabled ?? false);
    setMotionRequireFace(savedMotionRequireFace);
    setScreensaverBrightness(savedScreensaverBrightness ?? 0);
    setScreensaverType(savedScreensaverType);
    setScreensaverUrl(savedScreensaverUrl);
    setScreensaverVideoItems(savedScreensaverVideoItems);
    setScreensaverVideoLoop(savedScreensaverVideoLoop);
    setScreensaverKeepExternalApp(savedScreensaverKeepExternalApp);
    setScreensaverDimContent(savedScreensaverDimContent);
    setScreensaverFadeSeconds(savedScreensaverFadeSeconds);

    // Detect available cameras (first attempt — may return [] on slow SoCs before
    // ProcessCameraProvider resolves; the CameraDevicesChanged listener handles the retry)
    detectCameras();

    if (savedInactivityDelay && !isNaN(savedInactivityDelay)) {
      const text = formatInactivityMinutes(savedInactivityDelay);
      storedInactivityDelayRef.current = { ms: savedInactivityDelay, text };
      setInactivityDelay(text);
    } else {
      storedInactivityDelayRef.current = null;
      setInactivityDelay('10');
    }

    // External app settings
    const savedDisplayMode = await StorageService.getDisplayMode();
    const savedExternalAppPackage = await StorageService.getExternalAppPackage();
    const savedAutoRelaunchApp = await StorageService.getAutoRelaunchApp();
    const savedOverlayButtonVisible = await StorageService.getOverlayButtonVisible();
    const savedPinMaxAttempts = await StorageService.getPinMaxAttempts();
    const savedStatusBarEnabled = await StorageService.getStatusBarEnabled();
    const savedStatusBarOnOverlay = await StorageService.getStatusBarOnOverlay();
    const savedStatusBarOnReturn = await StorageService.getStatusBarOnReturn();
    const savedShowBattery = await StorageService.getStatusBarShowBattery();
    const savedShowWifi = await StorageService.getStatusBarShowWifi();
    const savedShowBluetooth = await StorageService.getStatusBarShowBluetooth();
    const savedShowVolume = await StorageService.getStatusBarShowVolume();
    const savedShowTime = await StorageService.getStatusBarShowTime();
    const savedStatusBarTheme = await StorageService.getStatusBarTheme();
    // No choice stored yet: show the language actually in use (the device's), not English
    const savedLanguage = resolveSupportedLanguage((await StorageService.getLanguage()) ?? i18n.language);
    const savedBackButtonMode = await StorageService.getBackButtonMode();
    const savedBackButtonTimerDelay = await StorageService.getBackButtonTimerDelay();
    const savedKeyboardMode = await StorageService.getKeyboardMode();
    const savedAllowPowerButton = await StorageService.getAllowPowerButton();
    const savedBlockFactoryReset = await StorageService.getBlockFactoryReset();
    const savedAllowRemoteScreenshot = await StorageService.getAllowRemoteScreenshot();
    const savedAllowHardwareScreenshot = await StorageService.getAllowHardwareScreenshot();
    const savedAllowUsbDebugDialog = await StorageService.getAllowUsbDebugDialog();
    const savedAllowNfcTags = await StorageService.getAllowNfcTags();
    const savedAllowOverview = await StorageService.getAllowOverview();
    const savedWebNfcEnabled = await StorageService.getWebNfcEnabled();
    const savedAllowIntentLinks = await StorageService.getAllowIntentLinks();
    const savedAllowNotifications = await StorageService.getAllowNotifications();
    const savedAllowSystemInfo = await StorageService.getAllowSystemInfo();
    const savedReturnMode = await StorageService.getReturnMode();
    const savedReturnTapCount = await StorageService.getReturnTapCount();
    const savedReturnTapTimeout = await StorageService.getReturnTapTimeout();
    const savedReturnButtonPosition = await StorageService.getReturnButtonPosition();
    const savedVolumeUp5TapEnabled = await StorageService.getVolumeUp5TapEnabled();
    const savedVolumeControlMode = await StorageService.getVolumeControlMode();
    const savedVolumeMinimumPercent = await StorageService.getVolumeMinimumPercent();
    
    // URL Rotation settings
    const savedUrlRotationEnabled = await StorageService.getUrlRotationEnabled();
    const savedUrlRotationList = await StorageService.getUrlRotationList();
    const savedUrlRotationInterval = await StorageService.getUrlRotationInterval();
    
    // URL Planner settings
    const savedUrlPlannerEnabled = await StorageService.getUrlPlannerEnabled();
    const savedUrlPlannerEvents = await StorageService.getUrlPlannerEvents();

    // WebView Back Button settings
    const savedWebViewBackButtonEnabled = await StorageService.getWebViewBackButtonEnabled();
    const savedWebViewBackButtonXPercent = await StorageService.getWebViewBackButtonXPercent();
    const savedWebViewBackButtonYPercent = await StorageService.getWebViewBackButtonYPercent();
    const savedWebViewBackKeyEnabled = await StorageService.getWebViewBackKeyEnabled();

    // Restart Button settings
    const savedRestartButtonEnabled = await StorageService.getRestartButtonEnabled();
    const savedRestartButtonLongPressSeconds = await StorageService.getRestartButtonLongPressSeconds();

    // Auto-Brightness settings
    const savedAutoBrightnessEnabled = await StorageService.getAutoBrightnessEnabled();
    const savedAutoBrightnessMin = await StorageService.getAutoBrightnessMin();
    const savedAutoBrightnessMax = await StorageService.getAutoBrightnessMax();
    const savedAutoBrightnessOffset = await StorageService.getAutoBrightnessOffset();

    // Brightness Management
    const savedBrightnessManagementEnabled = await StorageService.getBrightnessManagementEnabled();

    // Screen Sleep Scheduler settings
    const savedScreenSchedulerEnabled = await StorageService.getScreenSchedulerEnabled();
    const savedScreenSchedulerRules = await StorageService.getScreenSchedulerRules();
    const savedScreenSchedulerWakeOnTouch = await StorageService.getScreenSchedulerWakeOnTouch();
    const savedScreenSchedulerWakeDuration = await StorageService.getScreenSchedulerWakeDuration();
    const savedKeepScreenOn = await StorageService.getKeepScreenOn();

    setDisplayMode(savedDisplayMode);
    setExternalAppPackage(savedExternalAppPackage ?? '');
    setAutoRelaunchApp(savedAutoRelaunchApp);

    // Managed apps
    const savedManagedApps = await StorageService.getManagedApps();
    setManagedApps(savedManagedApps);
    
    // External app sub-mode
    const savedExternalAppMode = await StorageService.getExternalAppMode();
    setExternalAppMode(savedExternalAppMode);
    setMultiAppAppearance(await StorageService.getMultiAppAppearance());
    setMultiAppHomeButton(await StorageService.getMultiAppHomeButton());
    setMultiAppHomeButtonPosition(await StorageService.getMultiAppHomeButtonPosition());

    setOverlayButtonVisible(savedOverlayButtonVisible);
    setPinMaxAttempts(savedPinMaxAttempts);
    setPinMaxAttemptsText(String(savedPinMaxAttempts));
    const savedPinMode = await StorageService.getPinMode();
    setPinMode(savedPinMode);
    setInitialPinMode(savedPinMode);
    setPinModeChanged(false);
    setStatusBarEnabled(savedStatusBarEnabled);
    setStatusBarOnOverlay(savedStatusBarOnOverlay);
    setStatusBarOnReturn(savedStatusBarOnReturn);
    setShowBattery(savedShowBattery);
    setShowWifi(savedShowWifi);
    setShowBluetooth(savedShowBluetooth);
    setShowVolume(savedShowVolume);
    setShowTime(savedShowTime);
    setStatusBarTheme(savedStatusBarTheme);
    setLanguage(savedLanguage);
    setBackButtonMode(savedBackButtonMode);
    setBackButtonTimerDelay(String(savedBackButtonTimerDelay));
    setKeyboardMode(savedKeyboardMode);
    setScreenOrientation(await StorageService.getScreenOrientation());
    setAllowPowerButton(savedAllowPowerButton);
    setBlockFactoryReset(savedBlockFactoryReset);
    setAllowRemoteScreenshot(savedAllowRemoteScreenshot);
    setAllowHardwareScreenshot(savedAllowHardwareScreenshot);
    setAllowUsbDebugDialog(savedAllowUsbDebugDialog);
    setAllowNfcTags(savedAllowNfcTags);
    setAllowOverview(savedAllowOverview);
    setWebNfcEnabled(savedWebNfcEnabled);
    setAllowIntentLinks(savedAllowIntentLinks);
    setAllowNotifications(savedAllowNotifications);
    setAllowSystemInfo(savedAllowSystemInfo);
    setReturnMode(savedReturnMode);
    setReturnTapCount(String(savedReturnTapCount));
    setReturnTapTimeout(String(savedReturnTapTimeout));
    setReturnButtonPosition(savedReturnButtonPosition);
    setVolumeUp5TapEnabled(savedVolumeUp5TapEnabled);
    setVolumeControlMode(savedVolumeControlMode);
    setVolumeMinimumPercent(String(savedVolumeMinimumPercent));
    setUrlRotationEnabled(savedUrlRotationEnabled);
    setUrlRotationList(savedUrlRotationList);
    setUrlRotationInterval(String(savedUrlRotationInterval));
    setUrlRotationPauseOnTouch(await StorageService.getUrlRotationPauseOnTouch());
    setUrlRotationResumeDelay(String(await StorageService.getUrlRotationResumeDelay()));
    setUrlPlannerEnabled(savedUrlPlannerEnabled);
    setUrlPlannerEvents(savedUrlPlannerEvents);
    setWebViewBackButtonEnabled(savedWebViewBackButtonEnabled);
    setWebViewBackButtonXPercent(String(savedWebViewBackButtonXPercent));
    setWebViewBackButtonYPercent(String(savedWebViewBackButtonYPercent));
    setWebViewBackKeyEnabled(savedWebViewBackKeyEnabled);
    setRestartButtonEnabled(savedRestartButtonEnabled);
    setRestartButtonLongPressSeconds(savedRestartButtonLongPressSeconds);
    setAutoBrightnessEnabled(savedAutoBrightnessEnabled);
    setAutoBrightnessMin(savedAutoBrightnessMin);
    setAutoBrightnessMax(savedAutoBrightnessMax);
    setAutoBrightnessOffset(savedAutoBrightnessOffset);
    setBrightnessManagementEnabled(savedBrightnessManagementEnabled);
    setScreenSchedulerEnabled(savedScreenSchedulerEnabled);
    setScreenSchedulerRules(savedScreenSchedulerRules);
    setScreenSchedulerWakeOnTouch(savedScreenSchedulerWakeOnTouch);
    setScreenSchedulerWakeDuration(String(savedScreenSchedulerWakeDuration));
    setKeepScreenOn(savedKeepScreenOn);

    const savedAutoWakeOnScreenOff = await StorageService.getAutoWakeOnScreenOff();
    setAutoWakeOnScreenOff(savedAutoWakeOnScreenOff);

    // Inactivity Return to Home settings
    const savedInactivityReturnEnabled = await StorageService.getInactivityReturnEnabled();
    const savedInactivityReturnDelay = await StorageService.getInactivityReturnDelay();
    const savedInactivityReturnResetOnNav = await StorageService.getInactivityReturnResetOnNav();
    const savedInactivityReturnClearCache = await StorageService.getInactivityReturnClearCache();
    setInactivityReturnEnabled(savedInactivityReturnEnabled);
    setInactivityReturnDelay(String(savedInactivityReturnDelay));
    setInactivityReturnResetOnNav(savedInactivityReturnResetOnNav);
    const savedInactivityReturnScrollTop = await StorageService.getInactivityReturnScrollTop();
    setInactivityReturnClearCache(savedInactivityReturnClearCache);
    setInactivityReturnScrollTop(savedInactivityReturnScrollTop);

    // URL Filtering settings
    const savedUrlFilterEnabled = await StorageService.getUrlFilterEnabled();
    const savedUrlFilterMode = await StorageService.getUrlFilterMode();
    const savedUrlFilterList = await StorageService.getUrlFilterList();
    const savedUrlFilterShowFeedback = await StorageService.getUrlFilterShowFeedback();
    setUrlFilterEnabled(savedUrlFilterEnabled);
    setUrlFilterMode(savedUrlFilterMode);
    setUrlFilterList(savedUrlFilterList);
    setUrlFilterShowFeedback(savedUrlFilterShowFeedback);

    // Lock Screen Controls settings
    const savedLockscreenControls = await StorageService.getLockscreenControlsEnabled();
    const savedLockscreenWifi = await StorageService.getLockscreenWifiEnabled();
    const savedLockscreenBt = await StorageService.getLockscreenBluetoothEnabled();
    const savedLockscreenEmergency = await StorageService.getLockscreenEmergencyCallEnabled();
    const savedLockscreenAudio = await StorageService.getLockscreenAudioEnabled();
    const savedLockscreenFlashlight = await StorageService.getLockscreenFlashlightEnabled();
    const savedLockscreenBrightness = await StorageService.getLockscreenBrightnessEnabled();
    const savedLockscreenRotationLock = await StorageService.getLockscreenRotationLockEnabled();
    let rotationLockAvailable = false;
    try {
      rotationLockAvailable = Boolean(await RotationControlModule?.isAvailable?.());
    } catch (error) {
      rotationLockAvailable = false;
    }
    setLockscreenControlsEnabled(savedLockscreenControls);
    setLockscreenRotationLockAvailable(rotationLockAvailable);
    setLockscreenWifiEnabled(savedLockscreenWifi);
    setLockscreenBluetoothEnabled(savedLockscreenBt);
    setLockscreenEmergencyCallEnabled(savedLockscreenEmergency);
    setLockscreenAudioEnabled(savedLockscreenAudio);
    setLockscreenFlashlightEnabled(savedLockscreenFlashlight);
    setLockscreenBrightnessEnabled(savedLockscreenBrightness);
    setLockscreenRotationLockEnabled(rotationLockAvailable && savedLockscreenRotationLock);

    // PDF Viewer setting
    const savedPdfViewerEnabled = await StorageService.getPdfViewerEnabled();
    setPdfViewerEnabled(savedPdfViewerEnabled);

    // Printing setting
    const savedWindowPrintEnabled = await StorageService.getWindowPrintEnabled();
    setWindowPrintEnabled(savedWindowPrintEnabled);
    const savedPrintPaperSize = await StorageService.getPrintPaperSize();
    setPrintPaperSize(savedPrintPaperSize);
    setSilentPrintEnabled(await StorageService.getSilentPrintEnabled());
    setSilentPrintWindowPrint(await StorageService.getSilentPrintWindowPrint());
    setEscPosWidthDots(await StorageService.getEscPosWidthDots());
    setEscPosCut(await StorageService.getEscPosCut());
    setEscPosFeedLines(await StorageService.getEscPosFeedLines());
    setPrintOrigins(await StorageService.getPrintOrigins());

    // Dashboard settings
    const savedDashboardModeEnabled = await StorageService.getDashboardModeEnabled();
    setDashboardModeEnabled(savedDashboardModeEnabled);
    // WebView Zoom Level
    const savedZoomLevel = await StorageService.getWebViewZoomLevel();
    setZoomLevel(savedZoomLevel);
    const savedZoomMode = await StorageService.getWebViewZoomMode();
    setZoomMode(savedZoomMode);
    const savedDisableUserZoom = await StorageService.getDisableUserZoom();
    setDisableUserZoom(savedDisableUserZoom);
    setDisableOverscroll(await StorageService.getDisableOverscroll());
    setDarkWebViewBackground(await StorageService.getDarkWebViewBackground());
    setPullToRefresh(await StorageService.getPullToRefresh());
    setSessionResetButtonEnabled(await StorageService.getSessionResetButtonEnabled());

    // Custom User Agent
    const savedCustomUserAgent = await StorageService.getCustomUserAgent();
    setCustomUserAgent(savedCustomUserAgent);
    const savedPauseWebMediaWhenHidden = await StorageService.getPauseWebMediaWhenHidden();
    setPauseWebMediaWhenHidden(savedPauseWebMediaWhenHidden);
    setPausePageWhenScreenOff(await StorageService.getPausePageWhenScreenOff());
    const savedIntercomMode = await StorageService.getIntercomMode();
    setIntercomModeEnabled(savedIntercomMode ?? false);

    const savedBasicAuthUsername = await StorageService.getHttpBasicAuthUsername();
    const savedBasicAuthPassword = await getSecureBasicAuthPassword();
    setBasicAuthUsername(savedBasicAuthUsername);
    setBasicAuthPassword(savedBasicAuthPassword);

    // Media Player settings
    const savedMediaItems = await StorageService.getMediaPlayerItems();
    const savedMediaAutoPlay = await StorageService.getMediaPlayerAutoPlay();
    const savedMediaLoop = await StorageService.getMediaPlayerLoop();
    const savedMediaShuffle = await StorageService.getMediaPlayerShuffle();
    const savedMediaImageDuration = await StorageService.getMediaPlayerImageDuration();
    const savedMediaShowControls = await StorageService.getMediaPlayerShowControls();
    const savedMediaFitMode = await StorageService.getMediaPlayerFitMode();
    const savedMediaBgColor = await StorageService.getMediaPlayerBgColor();
    const savedMediaBlurFill = await StorageService.getMediaPlayerBlurFill();
    const savedMediaTransition = await StorageService.getMediaPlayerTransition();
    const savedMediaTransitionDuration = await StorageService.getMediaPlayerTransitionDuration();
    const savedMediaMute = await StorageService.getMediaPlayerMute();
    const savedMediaCache = await StorageService.getMediaPlayerCache();
    const savedMediaUnattended = await StorageService.getMediaPlayerUnattended();
    setMediaPlayerItems(savedMediaItems);
    setMediaPlayerAutoPlay(savedMediaAutoPlay);
    setMediaPlayerLoop(savedMediaLoop);
    setMediaPlayerShuffle(savedMediaShuffle);
    setMediaPlayerImageDuration(String(savedMediaImageDuration));
    setMediaPlayerShowControls(savedMediaShowControls);
    setMediaPlayerFitMode(savedMediaFitMode);
    setMediaPlayerBgColor(savedMediaBgColor);
    setMediaPlayerBlurFill(savedMediaBlurFill);
    setMediaPlayerTransition(savedMediaTransition);
    setMediaPlayerTransitionDuration(String(savedMediaTransitionDuration));
    setMediaPlayerMute(savedMediaMute);
    setMediaPlayerCache(savedMediaCache);
    setMediaPlayerUnattended(savedMediaUnattended);
  };

  const loadCertificates = async (): Promise<void> => {
    try {
      const certs = await CertificateModuleTyped.getAcceptedCertificates();
      setCertificates(certs);
    } catch (error) {
      // Silent fail
    }
  };

  // ============ HANDLER FUNCTIONS ============

  const requestOverlayPermission = async () => {
    try {
      // Stop lock task temporarily so Android allows leaving the app
      try {
        await KioskModule.stopLockTask();
      } catch (e) {
        // Not in lock task, that's fine
      }
      await OverlayPermissionModule.requestOverlayPermission();
      setTimeout(() => checkOverlayPermission(), 1000);
    } catch (error) {
      console.error('Error requesting overlay permission:', error);
    }
  };

  const handleDisplayModeChange = async (newMode: 'webview' | 'external_app' | 'media_player') => {
    try {
      setDisplayMode(newMode);
      if (newMode === 'external_app') {
        await LauncherModule.enableHomeLauncher();
      } else {
        await LauncherModule.disableHomeLauncher();
      }
    } catch (error) {
      console.error('Error changing display mode:', error);
    }
  };

  /**
   * Handle picking media files from device storage.
   * Opens the Android file picker, copies selected files to app storage,
   * and adds them to the media playlist.
   */
  const handlePickMediaFromDevice = async (type: 'video' | 'image' | 'any') => {
    try {
      setPickingMedia(true);
      const result = await FilePickerModule.pickMultipleMedia(type);

      const files = Array.isArray(result) ? result : [result];

      if (files.length === 0) {
        return;
      }

      const newItems: MediaItem[] = files.map((file: any) => ({
        id: generateMediaItemId(),
        url: file.path,
        type: (file.type === 'video' ? 'video' : 'image') as 'video' | 'image',
        title: file.name,
        isLocal: true,
        fileName: file.name,
      }));

      setMediaPlayerItems(prev => [...prev, ...newItems]);
    } catch (error: any) {
      if (error?.code !== 'PICKER_CANCELLED') {
        Alert.alert(t('screens.settingsMain.error'), t('screens.settingsMain.pickMediaError', { error: error?.message || error }));
      }
    } finally {
      setPickingMedia(false);
    }
  };

  const handlePickScreensaverMediaFromDevice = async (type: 'video' | 'image' | 'any') => {
    try {
      setPickingScreensaverMedia(true);
      const result = await FilePickerModule.pickMultipleMedia(type);
      const files = Array.isArray(result) ? result : [result];
      if (files.length === 0) return;

      const newItems: MediaItem[] = files.map((file: any) => ({
        id: generateMediaItemId(),
        url: file.path,
        type: (file.type === 'video' ? 'video' : 'image') as 'video' | 'image',
        title: file.name,
        isLocal: true,
        fileName: file.name,
      }));

      setScreensaverVideoItems(prev => [...prev, ...newItems]);
    } catch (error: any) {
      if (error?.code !== 'PICKER_CANCELLED') {
        Alert.alert(t('screens.settingsMain.error'), t('screens.settingsMain.pickMediaError', { error: error?.message || error }));
      }
    } finally {
      setPickingScreensaverMedia(false);
    }
  };

  const loadInstalledApps = async (): Promise<void> => {
    try {
      setLoadingApps(true);
      const apps = await AppLauncherModule.getInstalledApps();
      setInstalledApps(apps);
      setShowAppPicker(true);
    } catch (error) {
      Alert.alert(t('screens.settingsMain.error'), t('screens.settingsMain.unableToLoadApps', { error }));
    } finally {
      setLoadingApps(false);
    }
  };

  const selectApp = (app: AppInfo): void => {
    setExternalAppPackage(app.packageName);
    setShowAppPicker(false);
  };

  const toggleAutoLaunch = async (value: boolean) => {
    setAutoLaunchEnabled(value);
    // Save in AsyncStorage (read by BootReceiver at boot)
    await StorageService.saveAutoLaunch(value);
    // Enable/disable the BootReceiver component in PackageManager
    // This ensures Android delivers BOOT_COMPLETED broadcast to the receiver
    try {
      if (value) {
        await KioskModule.enableAutoLaunch();
      } else {
        await KioskModule.disableAutoLaunch();
      }
    } catch (error) {
      console.warn('Failed to toggle BootReceiver component:', error);
    }
  };

  // #199 — opt-in: when ON and a native screen-lock is set, FreeKiosk steps aside for the
  // secure keyguard at boot instead of fast-boot-locking over it (avoids the reboot freeze).
  const toggleScreenLockCompat = async (value: boolean) => {
    setScreenLockCompatEnabled(value);
    await StorageService.saveScreenLockCompat(value);
    // Mirror to device-encrypted storage so BootReceiver can read it at LOCKED_BOOT_COMPLETED,
    // before credential-encrypted storage (AsyncStorage) is available.
    try {
      await KioskModule.setScreenLockCompatMode(value);
    } catch (error) {
      console.warn('Failed to sync screen-lock compat mode to native:', error);
    }
  };

  // #199 — opt-in: make FreeKiosk the Home launcher so the system relaunches it after
  // reboots/OS updates without depending on OEM autostart permissions. With Device Owner the
  // policy is locked/automatic; without it we open the system Home-app picker (manual, not
  // enforced — see SecurityTab hint).
  const toggleDefaultLauncher = async (value: boolean) => {
    setDefaultLauncherEnabled(value);
    await StorageService.saveDefaultLauncher(value);
    try {
      if (isDeviceOwner) {
        // Apply/clear the persistent Device Owner launcher policy immediately.
        await KioskModule.setDefaultLauncherMode(value);
      } else if (value) {
        // No Device Owner: send the user to the system Home-app picker to choose FreeKiosk.
        await KioskModule.openAndroidSettings('home');
      }
    } catch (error) {
      console.warn('Failed to apply default launcher mode:', error);
    }
  };

  // #205 — opt-in 2-way audio: put the device in communication audio mode only while the
  // WebView is capturing the mic, so the WebRTC talk-back channel transmits.
  const toggleIntercomMode = async (value: boolean) => {
    setIntercomModeEnabled(value);
    await StorageService.saveIntercomMode(value);
    try {
      await AudioControlModule?.setIntercomMode(value);
    } catch (error) {
      console.warn('Failed to apply intercom mode:', error);
    }
  };

  const toggleMotionDetection = async (value: boolean) => {
    if (value) {
      // Check if cameras are available (use already detected list)
      if (availableCameras.length === 0) {
        Alert.alert(
          t('screens.settingsMain.noCameraTitle'),
          t('screens.settingsMain.noCameraMessage'),
          [{ text: t('screens.settingsMain.ok') }]
        );
        return;
      }

      const permission = await Camera.requestCameraPermission();
      if (permission === 'denied') {
        Alert.alert(
          t('screens.settingsMain.cameraPermissionTitle'),
          t('screens.settingsMain.cameraPermissionMessage'),
          [
            { text: t('screens.settingsMain.cancel'), style: 'cancel' },
            { text: t('screens.settingsMain.openSettings'), onPress: () => openSystemSettingsSafely() }
          ]
        );
        return;
      }
      if (permission === 'granted') {
        setMotionEnabled(true);
      }
    } else {
      setMotionEnabled(false);
    }
  };

  const handleMotionCameraPositionChange = async (value: 'front' | 'back') => {
    setMotionCameraPosition(value);
    await StorageService.saveMotionCameraPosition(value);
  };

  const handleOverlayButtonVisibleChange = async (value: boolean) => {
    setOverlayButtonVisible(value);
    if (displayMode === 'external_app') {
      const opacity = value ? 1.0 : 0.0;
      try {
        const { OverlayServiceModule } = NativeModules;
        await OverlayServiceModule.setButtonOpacity(opacity);
      } catch (error) {
        // Silent fail
      }
    }
  };

  const handleStatusBarEnabledChange = async (value: boolean) => {
    setStatusBarEnabled(value);
    if (value && showBluetooth) askPermissions('bluetooth');
    if (displayMode === 'external_app') {
      try {
        const { OverlayServiceModule } = NativeModules;
        await OverlayServiceModule.setStatusBarEnabled(value && statusBarOnOverlay);
      } catch (error) {
        // Silent fail
      }
    }
  };

  const handleStatusBarOnOverlayChange = async (value: boolean) => {
    setStatusBarOnOverlay(value);
    if (displayMode === 'external_app' && statusBarEnabled) {
      try {
        const { OverlayServiceModule } = NativeModules;
        await OverlayServiceModule.setStatusBarEnabled(value);
      } catch (error) {
        // Silent fail
      }
    }
  };

  const handleLockscreenControlsEnabledChange = (enabled: boolean) => {
    setLockscreenControlsEnabled(enabled);

    if (
      enabled &&
      !lockscreenWifiEnabled &&
      !lockscreenBluetoothEnabled &&
      !lockscreenEmergencyCallEnabled &&
      !lockscreenAudioEnabled &&
      !lockscreenFlashlightEnabled &&
      !lockscreenBrightnessEnabled
    ) {
      setLockscreenWifiEnabled(true);
      setLockscreenBluetoothEnabled(true);
      askPermissions('wifiScan', 'bluetooth');
      setLockscreenEmergencyCallEnabled(true);
      setLockscreenAudioEnabled(true);
      setLockscreenFlashlightEnabled(true);
      setLockscreenBrightnessEnabled(true);
    }
  };

  const handleLockscreenRotationLockEnabledChange = (enabled: boolean) => {
    if (enabled && !lockscreenRotationLockAvailable) {
      Alert.alert(t('screens.settingsMain.rotationLockUnavailableTitle'), t('screens.settingsMain.rotationLockUnavailableMessage'));
      setLockscreenRotationLockEnabled(false);
      return;
    }

    setLockscreenRotationLockEnabled(enabled);
  };

  const handleLockscreenEmergencyCallEnabledChange = async (enabled: boolean) => {
    if (!enabled) {
      setLockscreenEmergencyCallEnabled(false);
      return;
    }

    try {
      const safetyHubEnabled = Boolean(await KioskModule?.isSafetyHubEnabled?.());
      if (!safetyHubEnabled) {
        setLockscreenEmergencyCallEnabled(true);
        return;
      }

      Alert.alert(
        t('screens.settingsMain.disableSafetyHubTitle'),
        t('screens.settingsMain.disableSafetyHubMessage'),
        [
          {
            text: t('screens.settingsMain.keepEnabled'),
            style: 'cancel',
            onPress: () => setLockscreenEmergencyCallEnabled(true),
          },
          {
            text: t('screens.settingsMain.disable'),
            style: 'destructive',
            onPress: async () => {
              try {
                const disabled = Boolean(await KioskModule.disableSafetyHub());
                if (!disabled) {
                  Alert.alert(t('screens.settingsMain.safetyHub'), t('screens.settingsMain.safetyHubFailed'));
                }
              } catch (error) {
                Alert.alert(t('screens.settingsMain.safetyHub'), t('screens.settingsMain.safetyHubFailedDeviceOwner'));
              }
              setLockscreenEmergencyCallEnabled(true);
            },
          },
        ],
      );
    } catch (error) {
      setLockscreenEmergencyCallEnabled(true);
    }
  };

  // Handle auto-brightness toggle with save/restore of manual brightness
  const handleAutoBrightnessToggle = async (enabled: boolean) => {
    if (enabled) {
      // Save current manual brightness before enabling auto
      await StorageService.saveAutoBrightnessSavedManual(defaultBrightness);
      setAutoBrightnessEnabled(true);
    } else {
      // Restore saved manual brightness when disabling auto
      setAutoBrightnessEnabled(false);
      const savedManual = await StorageService.getAutoBrightnessSavedManual();
      if (savedManual !== null) {
        setDefaultBrightness(savedManual);
      }
    }
  };

  // Handle brightness management toggle (app control vs system control)
  const handleBrightnessManagementToggle = async (enabled: boolean) => {
    setBrightnessManagementEnabled(enabled);
    if (!enabled) {
      // Disable auto-brightness if active
      if (autoBrightnessEnabled) {
        setAutoBrightnessEnabled(false);
      }
      // Reset window brightness to system default (BRIGHTNESS_OVERRIDE_NONE)
      try {
        await AutoBrightnessModule.stopAutoBrightness();
        await AutoBrightnessModule.resetToSystemBrightness();
        console.log('[Settings] Brightness management disabled, reset to system brightness');
      } catch (error) {
        console.error('[Settings] Error resetting to system brightness:', error);
      }
    }
  };

  // ============ UPDATE FUNCTIONS ============

  /**
   * Compare semantic versions (e.g., "1.1.4" vs "1.2.2")
   * Returns: 1 if v1 > v2, -1 if v1 < v2, 0 if equal
   */
  /**
   * Semver-aware version comparison supporting pre-release suffixes.
   * Examples: 1.2.15-beta.1 < 1.2.15-beta.2 < 1.2.15 (stable)
   * Returns: 1 if v1 > v2, -1 if v1 < v2, 0 if equal
   */
  const compareVersions = (v1: string, v2: string): number => {
    // Split version and pre-release: "1.2.15-beta.1" → ["1.2.15", "beta.1"]
    const [core1, pre1] = v1.split('-', 2);
    const [core2, pre2] = v2.split('-', 2);
    
    const parts1 = core1.split('.').map(Number);
    const parts2 = core2.split('.').map(Number);
    
    // Compare numeric core first
    for (let i = 0; i < Math.max(parts1.length, parts2.length); i++) {
      const num1 = parts1[i] || 0;
      const num2 = parts2[i] || 0;
      
      if (num1 > num2) return 1;
      if (num1 < num2) return -1;
    }
    
    // Same core version — compare pre-release
    // No pre-release (stable) > any pre-release (beta)
    if (!pre1 && pre2) return 1;   // v1 is stable, v2 is beta → v1 wins
    if (pre1 && !pre2) return -1;  // v1 is beta, v2 is stable → v2 wins
    if (!pre1 && !pre2) return 0;  // both stable, same version
    
    // Both have pre-release: compare beta numbers ("beta.1" vs "beta.2")
    const betaNum1 = parseInt(pre1!.replace(/[^0-9]/g, '') || '0', 10);
    const betaNum2 = parseInt(pre2!.replace(/[^0-9]/g, '') || '0', 10);
    
    if (betaNum1 > betaNum2) return 1;
    if (betaNum1 < betaNum2) return -1;
    
    return 0;
  };

  const handleCheckForUpdates = async () => {
    if (!ENABLE_SELF_UPDATE) return;
    setCheckingUpdate(true);
    setUpdateAvailable(false);
    setUpdateInfo(null);
    
    try {
      const currentVersionInfo = await UpdateModule.getCurrentVersion();
      const latestUpdate = await UpdateModule.checkForUpdatesWithChannel(betaUpdatesEnabled);
      const currentVer = currentVersionInfo.versionName;
      const latestVer = latestUpdate.version;
      
      console.log(`Version comparison: current=${currentVer}, latest=${latestVer}, beta=${betaUpdatesEnabled}`);
      
      // Use semantic version comparison instead of simple string equality
      const versionComparison = compareVersions(latestVer, currentVer);
      
      if (versionComparison > 0) {
        // Latest version is newer than current
        setUpdateAvailable(true);
        setUpdateInfo(latestUpdate);
        const betaTag = latestUpdate.isPrerelease ? t('screens.settingsMain.beta') : '';
        Alert.alert(
          t('screens.settingsMain.updateAvailableTitle', { betaTag }),
          t('screens.settingsMain.updateAvailableMessage', {
            version: latestVer,
            prerelease: latestUpdate.isPrerelease ? t('screens.settingsMain.prereleaseSuffix') : '',
            current: currentVer,
          }),
          [
            { text: t('screens.settingsMain.later'), style: 'cancel' },
            { text: t('screens.settingsMain.update'), onPress: () => handleDownloadUpdate(latestUpdate) }
          ]
        );
      } else {
        Alert.alert(t('screens.settingsMain.upToDateTitle'), t('screens.settingsMain.upToDateMessage', { version: currentVer }));
      }
    } catch (error: any) {
      Alert.alert(t('screens.settingsMain.error'), t('screens.settingsMain.checkUpdateFailed', { error: error.message || error.toString() }));
    } finally {
      setCheckingUpdate(false);
    }
  };

  // #274: progress from the native download poll, and a silent install that failed after
  // the download (Device Owner), which used to leave no trace on screen
  useEffect(() => {
    const progressSub = DeviceEventEmitter.addListener('updateDownloadProgress', (p) => {
      setDownloadProgress(p);
    });
    const installSub = DeviceEventEmitter.addListener('updateInstallFailed', (e) => {
      Alert.alert(
        t('screens.settingsMain.installFailedTitle'),
        t('screens.settingsMain.installFailedMessage', { message: e?.message || '' }),
      );
    });
    return () => {
      progressSub.remove();
      installSub.remove();
    };
  }, [t]);

  const downloadStatusText = (): string => {
    const p = downloadProgress;
    if (!p) return t('screens.settingsMain.pleaseWaitDownloading');
    if (p.reason) return t(`screens.settingsMain.downloadWait.${p.reason}`, { defaultValue: t('screens.settingsMain.downloadWait.paused') });
    if (p.status === 'pending') return t('screens.settingsMain.downloadWait.pending');
    if (p.total > 0) {
      const percent = Math.min(100, Math.round((p.downloaded / p.total) * 100));
      return t('screens.settingsMain.downloadProgress', {
        percent,
        done: (p.downloaded / 1048576).toFixed(1),
        total: (p.total / 1048576).toFixed(1),
      });
    }
    return t('screens.settingsMain.pleaseWaitDownloading');
  };

  const handleDownloadUpdate = async (update?: any) => {
    if (!ENABLE_SELF_UPDATE) return;
    const updateData = update || updateInfo;
    
    if (!updateData || !updateData.downloadUrl) {
      Alert.alert(t('screens.settingsMain.error'), t('screens.settingsMain.downloadUrlUnavailable'));
      return;
    }

    // Check install permission before downloading
    try {
      const canInstall = await UpdateModule.checkInstallPermission();
      if (!canInstall) {
        Alert.alert(
          t('screens.settingsMain.permissionRequiredTitle'),
          t('screens.settingsMain.permissionRequiredMessage'),
          [
            { text: t('screens.settingsMain.cancel'), style: 'cancel' },
            {
              text: t('screens.settingsMain.openSettings'),
              onPress: async () => {
                try {
                  await UpdateModule.openInstallPermissionSettings();
                } catch (error: any) {
                  Alert.alert(
                    t('screens.settingsMain.settingsUnavailableTitle'),
                    t('screens.settingsMain.settingsUnavailableMessage'),
                  );
                }
              },
            },
          ],
        );
        return;
      }
    } catch (error) {
      // If check fails, continue with download anyway
      console.warn('Install permission check failed:', error);
    }
    
    setDownloadProgress(null);
    setDownloading(true);
    
    try {
      await UpdateModule.downloadAndInstall(updateData.downloadUrl, updateData.version);
      setDownloading(false);
      Alert.alert(
        t('screens.settingsMain.updateReadyTitle'),
        t('screens.settingsMain.updateReadyMessage'),
        [{ text: t('screens.settingsMain.ok') }]
      );
    } catch (error: any) {
      setDownloading(false);
      const errorMsg = error?.message || error?.toString() || 'Unknown error';

      if (error?.code === 'CANCELLED') {
        return;
      }
      if (error?.code === 'STALLED') {
        Alert.alert(
          t('screens.settingsMain.downloadStalledTitle'),
          t('screens.settingsMain.downloadStalledMessage'),
        );
        return;
      }

      // Provide helpful message for install permission errors
      if (error?.code === 'INSTALL_PERMISSION' || errorMsg.includes('unknown sources')) {
        Alert.alert(
          t('screens.settingsMain.installPermissionNeededTitle'),
          t('screens.settingsMain.installPermissionNeededMessage'),
        );
      } else {
        Alert.alert(t('screens.settingsMain.error'), t('screens.settingsMain.downloadFailed', { error: errorMsg }));
      }
    }
  };

  // ============ SAVE FUNCTION ============

  const handleSave = async (): Promise<void> => {
    if (displayMode === 'external_app' && externalAppMode === 'multi' && !isHexColor(multiAppAppearance.backgroundColor)) {
      Alert.alert(t('screens.settingsMain.error'), t('general.appearance.invalidColor'));
      return;
    }
    // Validation
    if (displayMode === 'webview' && !url && !dashboardModeEnabled) {
      Alert.alert(t('screens.settingsMain.error'), t('screens.settingsMain.enterUrl'));
      return;
    }

    if (displayMode === 'media_player') {
      if (mediaPlayerItems.length === 0) {
        Alert.alert(t('screens.settingsMain.error'), t('screens.settingsMain.addMediaItem'));
        return;
      }
      // Validate all media URLs
      for (const item of mediaPlayerItems) {
        if (!item.url || !item.url.trim()) {
          Alert.alert(t('screens.settingsMain.error'), t('screens.settingsMain.mediaItemsNeedUrl'));
          return;
        }
        const urlLower = item.url.toLowerCase();
        if (!urlLower.startsWith('http://') && !urlLower.startsWith('https://') && !urlLower.startsWith('file://')) {
          Alert.alert(t('screens.settingsMain.error'), t('screens.settingsMain.invalidMediaUrl', { url: item.url }));
          return;
        }
      }
    }

    if (displayMode === 'external_app') {
      if (externalAppMode === 'single') {
        // Single mode: require a package name (classic behavior)
        if (!externalAppPackage) {
          Alert.alert(t('screens.settingsMain.error'), t('screens.settingsMain.enterPackageName'));
          return;
        }
        // Android package names can contain uppercase letters (e.g., com.JoonAppInc.JoonKids)
        const regex = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/;
        if (!regex.test(externalAppPackage)) {
          Alert.alert(t('screens.settingsMain.error'), t('screens.settingsMain.invalidPackageFormat'));
          return;
        }
        try {
          const isInstalled = await AppLauncherModule.isAppInstalled(externalAppPackage);
          if (!isInstalled) {
            Alert.alert(t('screens.settingsMain.error'), t('screens.settingsMain.appNotInstalled', { package: externalAppPackage }));
            return;
          }
        } catch (error) {
          Alert.alert(t('screens.settingsMain.error'), t('screens.settingsMain.unableToVerifyApp', { error }));
          return;
        }
      } else {
        // Multi mode: require at least one managed app with showOnHomeScreen
        const homeScreenApps = managedApps.filter(a => a.showOnHomeScreen);
        if (homeScreenApps.length === 0) {
          Alert.alert(t('screens.settingsMain.error'), t('screens.settingsMain.multiAppNeedsHomeScreen'));
          return;
        }
      }
    }

    // URL validation for webview
    let finalUrl = url.trim();
    if (displayMode === 'webview' && !dashboardModeEnabled) {
      // #385: a local file typed as /storage/a/b.html or file://storage/a/b.html is a file:/// address.
      const normalizedFinalUrl = normalizeLocalFileInput(finalUrl);
      if (normalizedFinalUrl !== finalUrl) {
        finalUrl = normalizedFinalUrl;
        setUrl(finalUrl);
      }
      const urlLower = finalUrl.toLowerCase();
      if (urlLower.startsWith('javascript:') || urlLower.startsWith('data:')) {
        Alert.alert(t('screens.settingsMain.securityErrorTitle'), t('screens.settingsMain.urlNotAllowed'));
        return;
      }
      // #239: local files are supported, but only the PDF Viewer setting gives the WebView
      // file access. This check predates that and refused every file:// URL, so a local
      // page could only be set over ADB.
      if (isLocalDocumentUrl(finalUrl) && !pdfViewerEnabled) {
        Alert.alert(
          t('screens.settingsMain.fileAccessOffTitle'),
          t('screens.settingsMain.fileAccessOffMessage'),
        );
        return;
      }
      // #385: a file outside FreeKiosk's own folder is refused (ERR_ACCESS_DENIED) until Android's
      // "All files access" is on. Say so here, rather than leave a loading error to explain it.
      if (needsAllFilesAccess(finalUrl)) {
        const access = await FilePickerModule?.getAllFilesAccess?.().catch(() => null);
        if (access && !access.granted) {
          if (access.available) {
            Alert.alert(
              t('screens.settingsMain.allFilesNeededTitle'),
              t('screens.settingsMain.allFilesNeededMessage'),
              [
                { text: t('screens.settingsMain.allFilesCancel'), style: 'cancel' },
                {
                  text: t('screens.settingsMain.allFilesOpenSettings'),
                  onPress: () => { FilePickerModule.openAllFilesAccessSettings().catch(() => {}); },
                },
              ],
            );
          } else {
            Alert.alert(
              t('screens.settingsMain.allFilesUnavailableTitle'),
              t('screens.settingsMain.allFilesUnavailableMessage'),
            );
          }
          return;
        }
      }
      if (!urlLower.startsWith('http://') && !urlLower.startsWith('https://') && !urlLower.startsWith('file://') && !urlLower.startsWith('content://')) {
        if (hasUsableHost(finalUrl)) {
          finalUrl = 'https://' + finalUrl;
          setUrl(finalUrl);
          Alert.alert(t('screens.settingsMain.urlUpdatedTitle'), t('screens.settingsMain.urlUpdatedMessage', { url: finalUrl }));
          return;
        } else {
          Alert.alert(t('screens.settingsMain.invalidUrlTitle'), t('screens.settingsMain.invalidUrlMessage'));
          return;
        }
      }
    }

    // PIN validation
    // If mode changed, a new password is REQUIRED
    if (pinModeChanged && !pin) {
      Alert.alert(t('screens.settingsMain.error'), t('screens.settingsMain.passwordModeChanged'));
      return;
    }

    if (pin && pin.length > 0) {
      if (pin.length < 4) {
        Alert.alert(t('screens.settingsMain.error'), t('screens.settingsMain.passwordMinLength'));
        return;
      }
      if (pinMode === 'numeric' && !/^\d+$/.test(pin)) {
        Alert.alert(t('screens.settingsMain.error'), t('screens.settingsMain.numericPinDigitsOnly'));
        return;
      }
      if (pinMode === 'numeric' && pin.length > 6) {
        Alert.alert(t('screens.settingsMain.error'), t('screens.settingsMain.numericPinLength'));
        return;
      }
    } else if (!isPinConfigured && !pin) {
      // Save can be pressed from any tab, and the PIN lives on General. "Please enter a
      // password" named neither, so an operator saving from Display had nothing to go
      // on. Say where, and take them there.
      Alert.alert(
        t('screens.settingsMain.pinRequiredTitle'),
        t('screens.settingsMain.pinRequiredMessage'),
        [{ text: t('screens.settingsMain.goToGeneral'), onPress: () => setActiveTab('general') }],
      );
      return;
    }

    // Inactivity delay validation: a delay set by ADB or the cloud that the minutes field cannot
    // show (10 s) is kept as it is when the field was not touched, not refused or rounded
    const inactivityDelayMs = resolveInactivityDelayMs(inactivityDelay, storedInactivityDelayRef.current);
    if (inactivityDelayMs === null) {
      Alert.alert(t('screens.settingsMain.error'), t('screens.settingsMain.enterValidInactivityDelay'));
      return;
    }

    // PIN max attempts validation
    const pinMaxAttemptsNumber = parseInt(pinMaxAttemptsText, 10);
    if (isNaN(pinMaxAttemptsNumber) || pinMaxAttemptsNumber < 1 || pinMaxAttemptsNumber > 100) {
      Alert.alert(t('screens.settingsMain.error'), t('screens.settingsMain.pinAttemptsRange'));
      return;
    }
    setPinMaxAttempts(pinMaxAttemptsNumber);

    // Save all settings
    if (displayMode === 'webview') {
      await StorageService.saveUrl(finalUrl);
    }

    if (pin && pin.length >= 4) {
      await saveSecurePin(pin);
      await StorageService.savePin('');
      setIsPinConfigured(true);
      // Reset mode change tracking after successful password save
      setInitialPinMode(pinMode);
      setPinModeChanged(false);
    }

    await StorageService.savePinMaxAttempts(pinMaxAttemptsNumber);
    await StorageService.savePinMode(pinMode);

    // Save brightness management setting (applies to ALL modes)
    await StorageService.saveBrightnessManagementEnabled(brightnessManagementEnabled);

    // Screen Sleep Scheduler settings (applies to ALL modes)
    await StorageService.saveScreenSchedulerEnabled(screenSchedulerEnabled);
    await StorageService.saveScreenSchedulerRules(screenSchedulerRules);
    await StorageService.saveScreenSchedulerWakeOnTouch(screenSchedulerWakeOnTouch);
    await StorageService.saveScreenSchedulerWakeDuration(parseWakeDurationMinutes(screenSchedulerWakeDuration));

    // Screensaver settings apply to all display modes (external_app now supports screensaver)
    await StorageService.saveScreensaverEnabled(screensaverEnabled);
    await StorageService.saveScreensaverInactivityEnabled(true);
    await StorageService.saveScreensaverInactivityDelay(inactivityDelayMs);
    storedInactivityDelayRef.current = { ms: inactivityDelayMs, text: inactivityDelay };
    await StorageService.saveScreensaverMotionEnabled(motionEnabled);
    await StorageService.saveScreensaverMotionSensitivity(motionSensitivity);
    await StorageService.saveScreensaverProximityEnabled(proximityEnabled);
    await StorageService.saveScreensaverMotionRequireFace(motionRequireFace);
    await StorageService.saveScreensaverBrightness(screensaverBrightness);
    await StorageService.saveScreensaverType(screensaverType);
    await StorageService.saveScreensaverUrl(screensaverUrl);
    await StorageService.saveScreensaverVideoItems(screensaverVideoItems);
    await StorageService.saveScreensaverVideoLoop(screensaverVideoLoop);
    await StorageService.saveScreensaverKeepExternalApp(screensaverKeepExternalApp);
    await StorageService.saveScreensaverDimContent(screensaverDimContent);
    await StorageService.saveScreensaverFadeSeconds(screensaverFadeSeconds);

    if (displayMode === 'webview' || displayMode === 'media_player') {
      await StorageService.saveAutoReload(displayMode === 'webview' ? autoReload : false);
      await StorageService.saveHideErrorUrl(hideErrorUrl);
      await StorageService.saveAlwaysLoadFromNetwork(alwaysLoadFromNetwork);
      await StorageService.saveKioskEnabled(kioskEnabled);
      await StorageService.saveDefaultBrightness(defaultBrightness);
      // #242: also mirror it natively, so the wake paths and a reboot keep it.
      try {
        await AutoBrightnessModule.setDefaultBrightness(defaultBrightness);
      } catch (error) {
        console.warn('[Settings] Could not persist brightness natively:', error);
      }
      
      // Auto-brightness settings
      await StorageService.saveAutoBrightnessEnabled(autoBrightnessEnabled);
      await StorageService.saveAutoBrightnessMin(autoBrightnessMin);
      await StorageService.saveAutoBrightnessMax(autoBrightnessMax);
      await StorageService.saveAutoBrightnessOffset(autoBrightnessOffset);

      // Inactivity Return to Home settings (webview only)
      if (displayMode === 'webview') {
        await StorageService.saveInactivityReturnEnabled(inactivityReturnEnabled);
        const returnDelay = parseInt(inactivityReturnDelay, 10);
        await StorageService.saveInactivityReturnDelay(isNaN(returnDelay) ? 60 : Math.max(5, Math.min(3600, returnDelay)));
        await StorageService.saveInactivityReturnResetOnNav(inactivityReturnResetOnNav);
        await StorageService.saveInactivityReturnClearCache(inactivityReturnClearCache);
        await StorageService.saveInactivityReturnScrollTop(inactivityReturnScrollTop);
      } else {
        await StorageService.saveInactivityReturnEnabled(false);
      }
    } else {
      await StorageService.saveAutoReload(false);
      await StorageService.saveKioskEnabled(kioskEnabled);
      await StorageService.saveAutoBrightnessEnabled(false);
      await StorageService.saveInactivityReturnEnabled(false);
    }

    await StorageService.saveAutoLaunch(autoLaunchEnabled);
    await StorageService.saveDisplayMode(displayMode);
    await StorageService.saveExternalAppPackage(externalAppPackage);
    await StorageService.saveExternalAppMode(externalAppMode);
    await StorageService.saveMultiAppAppearance(multiAppAppearance);
    await StorageService.saveMultiAppHomeButton(multiAppHomeButton);
    await StorageService.saveMultiAppHomeButtonPosition(multiAppHomeButtonPosition);
    await StorageService.saveAutoRelaunchApp(autoRelaunchApp);
    await StorageService.saveManagedApps(managedApps);
    await StorageService.saveOverlayButtonVisible(overlayButtonVisible);
    await StorageService.saveKeepScreenOn(keepScreenOn);
    await StorageService.saveAutoWakeOnScreenOff(autoWakeOnScreenOff);
    await StorageService.saveStatusBarEnabled(statusBarEnabled);
    await StorageService.saveStatusBarOnOverlay(statusBarOnOverlay);
    await StorageService.saveStatusBarOnReturn(statusBarOnReturn);
    await StorageService.saveStatusBarShowBattery(showBattery);
    await StorageService.saveStatusBarShowWifi(showWifi);
    await StorageService.saveStatusBarShowBluetooth(showBluetooth);
    await StorageService.saveStatusBarShowVolume(showVolume);
    await StorageService.saveStatusBarShowTime(showTime);
    await StorageService.saveStatusBarTheme(statusBarTheme);
    await StorageService.saveBackButtonMode(backButtonMode);
    const timerDelay = parseInt(backButtonTimerDelay, 10);
    await StorageService.saveBackButtonTimerDelay(isNaN(timerDelay) ? 10 : Math.max(1, Math.min(3600, timerDelay)));
    await StorageService.saveKeyboardMode(keyboardMode);
    await StorageService.saveScreenOrientation(screenOrientation);
    await StorageService.saveWebViewZoomLevel(zoomLevel);
    await StorageService.saveWebViewZoomMode(zoomMode);
    await StorageService.saveDisableUserZoom(disableUserZoom);
    await StorageService.saveDisableOverscroll(disableOverscroll);
    await StorageService.saveDarkWebViewBackground(darkWebViewBackground);
    await StorageService.savePullToRefresh(pullToRefresh);
    await StorageService.saveSessionResetButtonEnabled(sessionResetButtonEnabled);
    await StorageService.saveCustomUserAgent(customUserAgent);
    await StorageService.savePauseWebMediaWhenHidden(pauseWebMediaWhenHidden);
    await StorageService.savePausePageWhenScreenOff(pausePageWhenScreenOff);
    await StorageService.saveHttpBasicAuthUsername(basicAuthUsername);
    // Checked rather than discarded: on a device whose Keystore is broken (#258) this
    // returns false, and saving the whole settings screen used to report success while
    // the password had gone nowhere.
    const basicAuthSaved = await saveSecureBasicAuthPassword(basicAuthPassword);
    if (!basicAuthSaved && basicAuthPassword) {
      // The password has to be readable to be sent, so storing it anywhere else is weaker.
      // That is the user's decision, and saving waits for it.
      const storeUnprotected = await new Promise<boolean>(resolve => {
        Alert.alert(
          t('screens.settingsMain.passwordNotSavedTitle'),
          `${t('screens.settingsMain.basicAuthNotSavedMessage')}\n\n${t('screens.settingsMain.basicAuthUnprotectedMessage')}`,
          [
            { text: t('screens.settingsMain.basicAuthUnprotectedDecline'), style: 'cancel', onPress: () => resolve(false) },
            { text: t('screens.settingsMain.basicAuthUnprotectedAccept'), onPress: () => resolve(true) },
          ],
          { cancelable: false },
        );
      });
      if (storeUnprotected) {
        await saveBasicAuthPasswordUnprotected(basicAuthPassword);
      }
    }
    await StorageService.saveAllowPowerButton(allowPowerButton);
    await StorageService.saveBlockFactoryReset(blockFactoryReset);
    await StorageService.saveAllowRemoteScreenshot(allowRemoteScreenshot);
    await StorageService.saveAllowHardwareScreenshot(allowHardwareScreenshot);
    await StorageService.saveAllowUsbDebugDialog(allowUsbDebugDialog);
    await StorageService.saveAllowNfcTags(allowNfcTags);
    await StorageService.saveAllowOverview(allowOverview);
    await StorageService.saveWebNfcEnabled(webNfcEnabled);
    await StorageService.saveAllowIntentLinks(allowIntentLinks);
    await StorageService.saveAllowNotifications(allowNotifications);
    await StorageService.saveAllowSystemInfo(allowSystemInfo);
    await StorageService.saveReturnMode(returnMode);
    const tapCount = parseInt(returnTapCount, 10);
    await StorageService.saveReturnTapCount(isNaN(tapCount) ? 5 : Math.max(2, Math.min(20, tapCount)));
    const tapTimeout = parseInt(returnTapTimeout, 10);
    await StorageService.saveReturnTapTimeout(isNaN(tapTimeout) ? 1500 : Math.max(500, Math.min(5000, tapTimeout)));
    await StorageService.saveReturnButtonPosition(returnButtonPosition);
    await StorageService.saveVolumeUp5TapEnabled(volumeUp5TapEnabled);
    await StorageService.saveVolumeControlMode(volumeControlMode);

    const minimumPercent = parseInt(volumeMinimumPercent, 10);
    await StorageService.saveVolumeMinimumPercent(
      Number.isNaN(minimumPercent) ? 20 : Math.max(0, Math.min(100, minimumPercent))
    );
    
    // Save Dashboard settings
    await StorageService.saveDashboardModeEnabled(dashboardModeEnabled);

    // Save URL Rotation settings (webview only)
    if (displayMode === 'webview') {
      await StorageService.saveUrlRotationEnabled(urlRotationEnabled);
      await StorageService.saveUrlRotationList(urlRotationList);
      const rotationInterval = parseInt(urlRotationInterval, 10);
      await StorageService.saveUrlRotationInterval(isNaN(rotationInterval) ? 30 : Math.max(5, rotationInterval));
      await StorageService.saveUrlRotationPauseOnTouch(urlRotationPauseOnTouch);
      const resumeDelay = parseInt(urlRotationResumeDelay, 10);
      await StorageService.saveUrlRotationResumeDelay(isNaN(resumeDelay) ? 60 : Math.max(5, resumeDelay));
      
      // Save URL Planner settings
      await StorageService.saveUrlPlannerEnabled(urlPlannerEnabled);
      await StorageService.saveUrlPlannerEvents(urlPlannerEvents);
      
      // Save WebView Back Button settings
      await StorageService.saveWebViewBackButtonEnabled(webViewBackButtonEnabled);
      const xPercent = parseFloat(webViewBackButtonXPercent);
      const yPercent = parseFloat(webViewBackButtonYPercent);
      await StorageService.saveWebViewBackButtonXPercent(isNaN(xPercent) ? 2 : Math.max(0, Math.min(100, xPercent)));
      await StorageService.saveWebViewBackButtonYPercent(isNaN(yPercent) ? 10 : Math.max(0, Math.min(100, yPercent)));
      await StorageService.saveWebViewBackKeyEnabled(webViewBackKeyEnabled);

      // Save Restart Button settings
      await StorageService.saveRestartButtonEnabled(restartButtonEnabled);
      await StorageService.saveRestartButtonLongPressSeconds(Math.max(1, Math.min(10, restartButtonLongPressSeconds)));
    } else {
      await StorageService.saveUrlRotationEnabled(false);
      await StorageService.saveUrlPlannerEnabled(false);
      await StorageService.saveWebViewBackButtonEnabled(false);
    }

    // Save URL Filtering settings
    await StorageService.saveUrlFilterEnabled(urlFilterEnabled);
    await StorageService.saveUrlFilterMode(urlFilterMode);
    await StorageService.saveUrlFilterList(urlFilterList);
    await StorageService.saveUrlFilterShowFeedback(urlFilterShowFeedback);

    // Save Lock Screen Controls settings
    await StorageService.saveLockscreenControlsEnabled(lockscreenControlsEnabled);
    await StorageService.saveLockscreenWifiEnabled(lockscreenWifiEnabled);
    await StorageService.saveLockscreenBluetoothEnabled(lockscreenBluetoothEnabled);
    await StorageService.saveLockscreenEmergencyCallEnabled(lockscreenEmergencyCallEnabled);
    await StorageService.saveLockscreenAudioEnabled(lockscreenAudioEnabled);
    await StorageService.saveLockscreenFlashlightEnabled(lockscreenFlashlightEnabled);
    await StorageService.saveLockscreenBrightnessEnabled(lockscreenBrightnessEnabled);
    await StorageService.saveLockscreenRotationLockEnabled(lockscreenRotationLockAvailable && lockscreenRotationLockEnabled);

    // Save PDF Viewer setting
    await StorageService.savePdfViewerEnabled(pdfViewerEnabled);

    // Save Printing setting
    await StorageService.saveWindowPrintEnabled(windowPrintEnabled);
    await StorageService.savePrintPaperSize(printPaperSize);
    await StorageService.saveSilentPrintEnabled(silentPrintEnabled);
    await StorageService.saveSilentPrintWindowPrint(silentPrintWindowPrint);
    await StorageService.saveEscPosWidthDots(escPosWidthDots);
    await StorageService.saveEscPosCut(escPosCut);
    await StorageService.saveEscPosFeedLines(escPosFeedLines);
    await StorageService.savePrintOrigins(printOrigins);

    // Save Media Player settings
    if (displayMode === 'media_player') {
      await StorageService.saveMediaPlayerItems(mediaPlayerItems);
      const kept = new Set(mediaPlayerItems.map(i => i.url));
      for (const fileUrl of seenLocalMediaFiles.current) {
        if (!kept.has(fileUrl)) FilePickerModule.deleteMediaFile(fileUrl).catch(() => {});
      }
      seenLocalMediaFiles.current = new Set([...kept].filter(u => u.startsWith('file://')));
      await StorageService.saveMediaPlayerAutoPlay(mediaPlayerAutoPlay);
      await StorageService.saveMediaPlayerLoop(mediaPlayerLoop);
      await StorageService.saveMediaPlayerShuffle(mediaPlayerShuffle);
      await StorageService.saveMediaPlayerImageDuration(parseMediaImageDuration(mediaPlayerImageDuration));
      await StorageService.saveMediaPlayerShowControls(mediaPlayerShowControls);
      await StorageService.saveMediaPlayerFitMode(mediaPlayerFitMode);
      await StorageService.saveMediaPlayerBgColor(mediaPlayerBgColor);
      await StorageService.saveMediaPlayerBlurFill(mediaPlayerBlurFill);
      await StorageService.saveMediaPlayerTransition(mediaPlayerTransition);
      const transDur = parseInt(mediaPlayerTransitionDuration, 10);
      await StorageService.saveMediaPlayerTransitionDuration(isNaN(transDur) ? 500 : Math.max(0, Math.min(3000, transDur)));
      await StorageService.saveMediaPlayerMute(mediaPlayerMute);
      await StorageService.saveMediaPlayerCache(mediaPlayerCache);
      await StorageService.saveMediaPlayerUnattended(mediaPlayerUnattended);
    }

    // Update accessibility whitelist if device owner
    if (isDeviceOwner && displayMode === 'external_app') {
      try {
        const AccessibilityModule = require('../../utils/AccessibilityModule').default;
        const accessibilityPackages = managedApps
          .filter(app => app.allowAccessibility)
          .map(app => app.packageName);
        await AccessibilityModule.setPermittedAccessibilityPackages(accessibilityPackages);
      } catch (error) {
        console.warn('[Settings] setPermittedAccessibilityPackages error:', error);
      }
    }

    // Update overlay settings
    if (displayMode === 'external_app') {
      const opacity = overlayButtonVisible ? 1.0 : 0.0;
      try {
        const { OverlayServiceModule } = NativeModules;
        await OverlayServiceModule.setButtonOpacity(opacity);
        await OverlayServiceModule.setTestMode(backButtonMode === 'test');
        await OverlayServiceModule.setStatusBarEnabled(statusBarEnabled && statusBarOnOverlay);
        await OverlayServiceModule.setStatusBarItems(showBattery, showWifi, showBluetooth, showVolume, showTime);
        
        // Restart OverlayService with new settings
        const finalTapCount = isNaN(tapCount) ? 5 : Math.max(2, Math.min(20, tapCount));
        const finalTapTimeout = isNaN(tapTimeout) ? 1500 : Math.max(500, Math.min(5000, tapTimeout));
        await OverlayServiceModule.stopOverlayService();
        await OverlayServiceModule.startOverlayService(
          finalTapCount, 
          finalTapTimeout, 
          returnMode, 
          returnButtonPosition,
          externalAppPackage,
          autoRelaunchApp,
          allowNotifications
        );
      } catch (error) {
        // Silent fail
      }
    }

    // Apply factory-reset restriction independently of Lock Mode (#201). No-op if not Device Owner.
    try {
      await KioskModule.setFactoryResetBlocked(blockFactoryReset);
    } catch (error) {
      console.warn('[Settings] setFactoryResetBlocked error (non-blocking):', error);
    }

    // Start/stop lock task
    if (kioskEnabled) {
      try {
        const packageToWhitelist = displayMode === 'external_app' ? externalAppPackage : null;
        await KioskModule.startLockTask(packageToWhitelist, allowPowerButton, allowNotifications, allowSystemInfo, lockscreenEmergencyCallEnabled);
      } catch (error) {
        console.warn('[Settings] startLockTask error (non-blocking):', error);
      }
      const message = displayMode === 'external_app'
        ? t('screens.settingsMain.savedLockExternalApp')
        : displayMode === 'media_player'
        ? t('screens.settingsMain.savedLockMediaPlayer')
        : t('screens.settingsMain.savedLockWebview');
      Alert.alert(t('screens.settingsMain.success'), message, [
        { text: t('screens.settingsMain.ok'), onPress: () => { revokeSettingsAccess(); navigation.reset({ index: 0, routes: [{ name: 'Kiosk' }] }); } },
      ]);
    } else {
      try {
        await KioskModule.stopLockTask();
      } catch (error) {
        // Silent fail
      }
      const message = displayMode === 'external_app'
        ? t('screens.settingsMain.savedUnlockExternalApp')
        : displayMode === 'media_player'
        ? t('screens.settingsMain.savedUnlockMediaPlayer')
        : t('screens.settingsMain.savedUnlockWebview');
      Alert.alert(t('screens.settingsMain.success'), message, [
        { text: t('screens.settingsMain.ok'), onPress: () => { revokeSettingsAccess(); navigation.reset({ index: 0, routes: [{ name: 'Kiosk' }] }); } },
      ]);
    }
  };

  // ============ RESET / EXIT FUNCTIONS ============

  const handleResetSettings = async (): Promise<void> => {
    Alert.alert(
      t('screens.settingsMain.resetTitle'),
      t('screens.settingsMain.resetMessage'),
      [
        { text: t('screens.settingsMain.cancel'), style: 'cancel' },
        {
          text: t('screens.settingsMain.reset'),
          style: 'destructive',
          onPress: async () => {
            try {
              // Stop auto-brightness if running
              try {
                await AutoBrightnessModule.stopAutoBrightness();
              } catch {}
              
              await StorageService.clearAll();
              await CertificateModuleTyped.clearAcceptedCertificates();
              await clearSecurePin();
              await clearSecureBasicAuthPassword();
              await CookieManager.clearAll();

              // Reset all state
              setUrl('');
              setPin('');
              setIsPinConfigured(false);
              setPinMode('numeric');
              setInitialPinMode('numeric');
              setPinModeChanged(false);
              setPinMaxAttempts(5);
              setPinMaxAttemptsText('5');
              setAutoReload(false);
              setHideErrorUrl(false);
              setAlwaysLoadFromNetwork(false);
              setKioskEnabled(false);
              setAutoLaunchEnabled(false);
              setScreensaverEnabled(false);
              setInactivityDelay('10');
              storedInactivityDelayRef.current = null;
              setMotionEnabled(false);
              setScreensaverBrightness(0);
              setDefaultBrightness(0.5);
              setCertificates([]);
              setDisplayMode('webview');
              setExternalAppPackage('');
              setExternalAppMode('single');
              setMultiAppAppearance({ ...DEFAULT_MULTI_APP_APPEARANCE });
              setMultiAppHomeButton(false);
              setMultiAppHomeButtonPosition(DEFAULT_HOME_BUTTON_POSITION);
              setAutoRelaunchApp(true);
              setOverlayButtonVisible(false);
              setStatusBarEnabled(false);
              setStatusBarOnOverlay(true);
              setStatusBarOnReturn(true);
              setReturnMode('tap_anywhere');
              setReturnTapCount('5');
              setReturnTapTimeout('1500');
              setReturnButtonPosition('bottom-right');
              
              // Reset auto-brightness state
              setAutoBrightnessEnabled(false);
              setAutoBrightnessMin(0.1);
              setAutoBrightnessMax(1.0);
              setAutoBrightnessOffset(0.0);
              setBrightnessManagementEnabled(true);
              
              // Reset screen scheduler state
              setScreenSchedulerEnabled(false);
              setScreenSchedulerRules([]);
              setScreenSchedulerWakeOnTouch(true);
              setScreenSchedulerWakeDuration(String(DEFAULT_WAKE_DURATION_MINUTES));
              setKeepScreenOn(true);
              setAutoWakeOnScreenOff(false);

              // Reset inactivity return state
              setInactivityReturnEnabled(false);
              setInactivityReturnDelay('60');
              setInactivityReturnResetOnNav(true);
              setInactivityReturnClearCache(false);
              setInactivityReturnScrollTop(true);

              // Reset media player state
              setMediaPlayerItems([]);
              setMediaPlayerAutoPlay(true);
              setMediaPlayerLoop(true);
              setMediaPlayerShuffle(false);
              setMediaPlayerImageDuration('10');
              setMediaPlayerShowControls(false);
              setMediaPlayerFitMode('contain');
              setMediaPlayerBgColor('#000000');
              setMediaPlayerBlurFill(false);
              setMediaPlayerTransition(true);
              setMediaPlayerTransitionDuration('500');
              setMediaPlayerMute(false);
              setMediaPlayerCache(defaultMediaCacheEnabled());
              setMediaPlayerUnattended(defaultMediaUnattended());

              try {
                await KioskModule.stopLockTask();
              } catch {}

              Alert.alert(t('screens.settingsMain.success'), t('screens.settingsMain.resetSuccessMessage'), [
                { text: t('screens.settingsMain.ok'), onPress: () => { revokeSettingsAccess(); navigation.reset({ index: 0, routes: [{ name: 'Kiosk' }] }); } },
              ]);
            } catch (error) {
              Alert.alert(t('screens.settingsMain.error'), t('screens.settingsMain.resetFailed', { error }));
            }
          },
        },
      ],
    );
  };

  const handleExitKioskMode = async (): Promise<void> => {
    Alert.alert(
      t('screens.settingsMain.exitKioskModeTitle'),
      t('screens.settingsMain.exitKioskModeMessage'),
      [
        { text: t('screens.settingsMain.cancel'), style: 'cancel' },
        {
          text: t('screens.settingsMain.exit'),
          style: 'destructive',
          onPress: async () => {
            try {
              const result = await KioskModule.exitKioskMode();
              if (!result) {
                Alert.alert(t('screens.settingsMain.info'), t('screens.settingsMain.kioskModeDisabled'));
              }
            } catch (error) {
              Alert.alert(t('screens.settingsMain.error'), t('screens.settingsMain.unableToExit', { error }));
            }
          },
        },
      ],
    );
  };

  const handleRemoveDeviceOwner = async (): Promise<void> => {
    Alert.alert(
      t('screens.settingsMain.removeDeviceOwnerTitle'),
      t('screens.settingsMain.removeDeviceOwnerMessage'),
      [
        { text: t('screens.settingsMain.cancel'), style: 'cancel' },
        {
          text: t('screens.settingsMain.remove'),
          style: 'destructive',
          onPress: async () => {
            try {
              try {
                await KioskModule.stopLockTask();
              } catch {}

              await KioskModule.removeDeviceOwner();
              await StorageService.clearAll();
              await CertificateModuleTyped.clearAcceptedCertificates();
              await clearSecurePin();
              await clearSecureBasicAuthPassword();
              await CookieManager.clearAll();

              setIsDeviceOwner(false);
              // Reset all state...
              
              Alert.alert(
                t('screens.settingsMain.success'),
                t('screens.settingsMain.deviceOwnerRemovedMessage'),
                [{ text: t('screens.settingsMain.ok'), onPress: () => { revokeSettingsAccess(); navigation.reset({ index: 0, routes: [{ name: 'Kiosk' }] }); } }]
              );
            } catch (error: any) {
              Alert.alert(t('screens.settingsMain.error'), t('screens.settingsMain.failedMessage', { error: error.message || error }));
            }
          },
        },
      ],
    );
  };

  const handleRemoveCertificate = async (fingerprint: string, url: string): Promise<void> => {
    Alert.alert(
      t('screens.settingsMain.removeCertificateTitle'),
      t('screens.settingsMain.removeCertificateMessage', { url }),
      [
        { text: t('screens.settingsMain.cancel'), style: 'cancel' },
        {
          text: t('screens.settingsMain.remove'),
          style: 'destructive',
          onPress: async () => {
            try {
              await CertificateModuleTyped.removeCertificate(fingerprint);
              await loadCertificates();
              Alert.alert(t('screens.settingsMain.success'), t('screens.settingsMain.certificateRemoved'));
            } catch (error) {
              Alert.alert(t('screens.settingsMain.error'), t('screens.settingsMain.failedMessage', { error }));
            }
          },
        },
      ],
    );
  };

  // ============ RENDER ============

  const renderTab = () => {
    switch (activeTab) {
      case 'general':
        return (
          <GeneralTab
            language={language}
            onLanguageChange={(value) => {
              setLanguage(value);
              setAppLanguage(value);
            }}
            displayMode={displayMode}
            onDisplayModeChange={handleDisplayModeChange}
            url={url}
            onUrlChange={setUrl}
            dashboardModeEnabled={dashboardModeEnabled}
            onDashboardModeEnabledChange={setDashboardModeEnabled}
            externalAppPackage={externalAppPackage}
            onExternalAppPackageChange={setExternalAppPackage}
            onPickApp={loadInstalledApps}
            loadingApps={loadingApps}
            managedApps={managedApps}
            onManagedAppsChange={setManagedApps}
            multiAppAppearance={multiAppAppearance}
            onMultiAppAppearanceChange={setMultiAppAppearance}
            multiAppHomeButton={multiAppHomeButton}
            onMultiAppHomeButtonChange={setMultiAppHomeButton}
            multiAppHomeButtonPosition={multiAppHomeButtonPosition}
            onMultiAppHomeButtonPositionChange={setMultiAppHomeButtonPosition}
            externalAppMode={externalAppMode}
            onExternalAppModeChange={setExternalAppMode}
            hasOverlayPermission={hasOverlayPermission}
            onRequestOverlayPermission={requestOverlayPermission}
            hasUsageStatsPermission={hasUsageStatsPermission}
            onRequestUsageStatsPermission={requestUsageStatsPermission}
            isDeviceOwner={isDeviceOwner}
            pin={pin}
            onPinChange={setPin}
            isPinConfigured={isPinConfigured}
            pinModeChanged={pinModeChanged}
            pinMode={pinMode}
            onPinModeChange={(newMode) => {
              setPinMode(newMode);
              // Track if mode changed from initial
              setPinModeChanged(newMode !== initialPinMode);
              // Clear password when mode changes
              setPin('');
            }}
            pinMaxAttemptsText={pinMaxAttemptsText}
            onPinMaxAttemptsChange={setPinMaxAttemptsText}
            onPinMaxAttemptsBlur={() => {
              const num = parseInt(pinMaxAttemptsText, 10);
              if (!isNaN(num) && num >= 1 && num <= 100) {
                setPinMaxAttempts(num);
              } else {
                setPinMaxAttemptsText(String(pinMaxAttempts));
              }
            }}
            autoReload={autoReload}
            onAutoReloadChange={setAutoReload}
            hideErrorUrl={hideErrorUrl}
            onHideErrorUrlChange={setHideErrorUrl}
            alwaysLoadFromNetwork={alwaysLoadFromNetwork}
            onAlwaysLoadFromNetworkChange={setAlwaysLoadFromNetwork}
            pdfViewerEnabled={pdfViewerEnabled}
            onPdfViewerEnabledChange={setPdfViewerEnabled}
            windowPrintEnabled={windowPrintEnabled}
            onWindowPrintEnabledChange={setWindowPrintEnabled}
            printPaperSize={printPaperSize}
            onPrintPaperSizeChange={setPrintPaperSize}
            silentPrintEnabled={silentPrintEnabled}
            onSilentPrintEnabledChange={setSilentPrintEnabled}
            silentPrintWindowPrint={silentPrintWindowPrint}
            onSilentPrintWindowPrintChange={setSilentPrintWindowPrint}
            escPosWidthDots={escPosWidthDots}
            onEscPosWidthDotsChange={setEscPosWidthDots}
            escPosCut={escPosCut}
            onEscPosCutChange={setEscPosCut}
            escPosFeedLines={escPosFeedLines}
            onEscPosFeedLinesChange={setEscPosFeedLines}
            printOrigins={printOrigins}
            onPrintOriginsChange={setPrintOrigins}
            urlRotationEnabled={urlRotationEnabled}
            onUrlRotationEnabledChange={setUrlRotationEnabled}
            urlRotationList={urlRotationList}
            onUrlRotationListChange={setUrlRotationList}
            urlRotationInterval={urlRotationInterval}
            onUrlRotationIntervalChange={setUrlRotationInterval}
            urlRotationPauseOnTouch={urlRotationPauseOnTouch}
            onUrlRotationPauseOnTouchChange={setUrlRotationPauseOnTouch}
            urlRotationResumeDelay={urlRotationResumeDelay}
            onUrlRotationResumeDelayChange={setUrlRotationResumeDelay}
            urlPlannerEnabled={urlPlannerEnabled}
            onUrlPlannerEnabledChange={setUrlPlannerEnabled}
            urlPlannerEvents={urlPlannerEvents}
            onUrlPlannerEventsChange={setUrlPlannerEvents}
            onAddRecurringEvent={() => {
              setEditingEvent(null);
              setShowRecurringEditor(true);
            }}
            onAddOneTimeEvent={() => {
              setEditingEvent(null);
              setShowOneTimeEditor(true);
            }}
            onEditEvent={(event: ScheduledEvent) => {
              setEditingEvent(event);
              if (event.type === 'recurring') {
                setShowRecurringEditor(true);
              } else {
                setShowOneTimeEditor(true);
              }
            }}
            webViewBackButtonEnabled={webViewBackButtonEnabled}
            onWebViewBackButtonEnabledChange={setWebViewBackButtonEnabled}
            webViewBackButtonXPercent={webViewBackButtonXPercent}
            onWebViewBackButtonXPercentChange={setWebViewBackButtonXPercent}
            webViewBackButtonYPercent={webViewBackButtonYPercent}
            onWebViewBackButtonYPercentChange={setWebViewBackButtonYPercent}
            onResetWebViewBackButtonPosition={() => {
              setWebViewBackButtonXPercent('2');
              setWebViewBackButtonYPercent('10');
            }}
            webViewBackKeyEnabled={webViewBackKeyEnabled}
            onWebViewBackKeyEnabledChange={setWebViewBackKeyEnabled}
            restartButtonEnabled={restartButtonEnabled}
            onRestartButtonEnabledChange={setRestartButtonEnabled}
            sessionResetButtonEnabled={sessionResetButtonEnabled}
            onSessionResetButtonEnabledChange={setSessionResetButtonEnabled}
            restartButtonLongPressSeconds={restartButtonLongPressSeconds}
            onRestartButtonLongPressSecondsChange={setRestartButtonLongPressSeconds}
            inactivityReturnEnabled={inactivityReturnEnabled}
            onInactivityReturnEnabledChange={setInactivityReturnEnabled}
            inactivityReturnDelay={inactivityReturnDelay}
            onInactivityReturnDelayChange={setInactivityReturnDelay}
            inactivityReturnResetOnNav={inactivityReturnResetOnNav}
            onInactivityReturnResetOnNavChange={setInactivityReturnResetOnNav}
            inactivityReturnClearCache={inactivityReturnClearCache}
            onInactivityReturnClearCacheChange={setInactivityReturnClearCache}
            inactivityReturnScrollTop={inactivityReturnScrollTop}
            onInactivityReturnScrollTopChange={setInactivityReturnScrollTop}
            // Media Player props
            mediaPlayerItems={mediaPlayerItems}
            onMediaPlayerItemsChange={setMediaPlayerItems}
            mediaPlayerAutoPlay={mediaPlayerAutoPlay}
            onMediaPlayerAutoPlayChange={setMediaPlayerAutoPlay}
            mediaPlayerLoop={mediaPlayerLoop}
            onMediaPlayerLoopChange={setMediaPlayerLoop}
            mediaPlayerShuffle={mediaPlayerShuffle}
            onMediaPlayerShuffleChange={setMediaPlayerShuffle}
            mediaPlayerImageDuration={mediaPlayerImageDuration}
            onMediaPlayerImageDurationChange={setMediaPlayerImageDuration}
            mediaPlayerShowControls={mediaPlayerShowControls}
            onMediaPlayerShowControlsChange={setMediaPlayerShowControls}
            mediaPlayerFitMode={mediaPlayerFitMode}
            onMediaPlayerFitModeChange={setMediaPlayerFitMode}
            mediaPlayerBgColor={mediaPlayerBgColor}
            onMediaPlayerBgColorChange={setMediaPlayerBgColor}
            mediaPlayerBlurFill={mediaPlayerBlurFill}
            onMediaPlayerBlurFillChange={setMediaPlayerBlurFill}
            mediaPlayerTransition={mediaPlayerTransition}
            onMediaPlayerTransitionChange={setMediaPlayerTransition}
            mediaPlayerTransitionDuration={mediaPlayerTransitionDuration}
            onMediaPlayerTransitionDurationChange={setMediaPlayerTransitionDuration}
            mediaPlayerMute={mediaPlayerMute}
            onMediaPlayerMuteChange={setMediaPlayerMute}
            mediaPlayerCache={mediaPlayerCache}
            onMediaPlayerCacheChange={setMediaPlayerCache}
            mediaPlayerUnattended={mediaPlayerUnattended}
            onMediaPlayerUnattendedChange={setMediaPlayerUnattended}
            onPickMediaFromDevice={handlePickMediaFromDevice}
            pickingMedia={pickingMedia}
            basicAuthUsername={basicAuthUsername}
            onBasicAuthUsernameChange={setBasicAuthUsername}
            basicAuthPassword={basicAuthPassword}
            onBasicAuthPasswordChange={setBasicAuthPassword}
            onBackToKiosk={() => { revokeSettingsAccess(); navigation.reset({ index: 0, routes: [{ name: 'Kiosk' }] }); }}
          />
        );
      
      case 'dashboard':
        return (
          <DashboardTab
            dashboardModeEnabled={dashboardModeEnabled}
          />
        );

      case 'display':
        return (
          <DisplayTab
            displayMode={displayMode}
            brightnessManagementEnabled={brightnessManagementEnabled}
            onBrightnessManagementEnabledChange={handleBrightnessManagementToggle}
            defaultBrightness={defaultBrightness}
            onDefaultBrightnessChange={setDefaultBrightness}
            autoBrightnessEnabled={autoBrightnessEnabled}
            onAutoBrightnessEnabledChange={handleAutoBrightnessToggle}
            autoBrightnessMin={autoBrightnessMin}
            onAutoBrightnessMinChange={setAutoBrightnessMin}
            autoBrightnessMax={autoBrightnessMax}
            onAutoBrightnessMaxChange={setAutoBrightnessMax}
            autoBrightnessOffset={autoBrightnessOffset}
            onAutoBrightnessOffsetChange={setAutoBrightnessOffset}
            currentLightLevel={currentLightLevel}
            hasLightSensor={hasLightSensor}
            statusBarEnabled={statusBarEnabled}
            onStatusBarEnabledChange={handleStatusBarEnabledChange}
            statusBarOnOverlay={statusBarOnOverlay}
            onStatusBarOnOverlayChange={handleStatusBarOnOverlayChange}
            statusBarOnReturn={statusBarOnReturn}
            onStatusBarOnReturnChange={setStatusBarOnReturn}
            showBattery={showBattery}
            onShowBatteryChange={setShowBattery}
            showWifi={showWifi}
            onShowWifiChange={setShowWifi}
            showBluetooth={showBluetooth}
            onShowBluetoothChange={(value: boolean) => {
              setShowBluetooth(value);
              if (value && statusBarEnabled) askPermissions('bluetooth');
            }}
            showVolume={showVolume}
            onShowVolumeChange={setShowVolume}
            showTime={showTime}
            onShowTimeChange={setShowTime}
            statusBarTheme={statusBarTheme}
            onStatusBarThemeChange={(value) => {
              if (value === 'dark' || value === 'light') {
                setStatusBarTheme(value);
              }
            }}
            keyboardMode={keyboardMode}
            onKeyboardModeChange={setKeyboardMode}
            screenOrientation={screenOrientation}
            onScreenOrientationChange={setScreenOrientation}
            zoomLevel={zoomLevel}
            onZoomLevelChange={setZoomLevel}
            zoomMode={zoomMode}
            onZoomModeChange={setZoomMode}
            disableUserZoom={disableUserZoom}
            onDisableUserZoomChange={setDisableUserZoom}
            disableOverscroll={disableOverscroll}
            onDisableOverscrollChange={setDisableOverscroll}
            darkWebViewBackground={darkWebViewBackground}
            onDarkWebViewBackgroundChange={setDarkWebViewBackground}
            pullToRefresh={pullToRefresh}
            onPullToRefreshChange={setPullToRefresh}
            customUserAgent={customUserAgent}
            onCustomUserAgentChange={setCustomUserAgent}
            pauseWebMediaWhenHidden={pauseWebMediaWhenHidden}
            onPauseWebMediaWhenHiddenChange={setPauseWebMediaWhenHidden}
            pausePageWhenScreenOff={pausePageWhenScreenOff}
            onPausePageWhenScreenOffChange={setPausePageWhenScreenOff}
            intercomModeEnabled={intercomModeEnabled}
            onIntercomModeChange={toggleIntercomMode}
            screensaverEnabled={screensaverEnabled}
            onScreensaverEnabledChange={setScreensaverEnabled}
            screensaverBrightness={screensaverBrightness}
            onScreensaverBrightnessChange={setScreensaverBrightness}
            screensaverType={screensaverType}
            onScreensaverTypeChange={setScreensaverType}
            screensaverUrl={screensaverUrl}
            onScreensaverUrlChange={setScreensaverUrl}
            screensaverVideoItems={screensaverVideoItems}
            onScreensaverVideoItemsChange={setScreensaverVideoItems}
            screensaverVideoLoop={screensaverVideoLoop}
            onScreensaverVideoLoopChange={setScreensaverVideoLoop}
            screensaverKeepExternalApp={screensaverKeepExternalApp}
            onScreensaverKeepExternalAppChange={setScreensaverKeepExternalApp}
            screensaverDimContent={screensaverDimContent}
            onScreensaverDimContentChange={setScreensaverDimContent}
            screensaverFadeSeconds={screensaverFadeSeconds}
            onScreensaverFadeSecondsChange={setScreensaverFadeSeconds}
            onPickScreensaverMedia={handlePickScreensaverMediaFromDevice}
            pickingScreensaverMedia={pickingScreensaverMedia}
            inactivityDelay={inactivityDelay}
            onInactivityDelayChange={setInactivityDelay}
            motionEnabled={motionEnabled}
            onMotionEnabledChange={toggleMotionDetection}
            motionSensitivity={motionSensitivity}
            onMotionSensitivityChange={setMotionSensitivity}
            motionCameraPosition={motionCameraPosition}
            onMotionCameraPositionChange={handleMotionCameraPositionChange}
            motionRequireFace={motionRequireFace}
            onMotionRequireFaceChange={setMotionRequireFace}
            proximityEnabled={proximityEnabled}
            onProximityEnabledChange={setProximityEnabled}
            availableCameras={availableCameras}
            screenSchedulerEnabled={screenSchedulerEnabled}
            onScreenSchedulerEnabledChange={setScreenSchedulerEnabled}
            screenSchedulerRules={screenSchedulerRules}
            onScreenSchedulerRulesChange={setScreenSchedulerRules}
            screenSchedulerWakeOnTouch={screenSchedulerWakeOnTouch}
            onScreenSchedulerWakeOnTouchChange={setScreenSchedulerWakeOnTouch}
            screenSchedulerWakeDuration={screenSchedulerWakeDuration}
            onScreenSchedulerWakeDurationChange={setScreenSchedulerWakeDuration}
            keepScreenOn={keepScreenOn}
            onKeepScreenOnChange={(value) => {
              setKeepScreenOn(value);
              // When disabling keep screen on, screensaver makes no sense (system manages sleep)
              if (!value && screensaverEnabled) {
                setScreensaverEnabled(false);
              }
            }}
            autoWakeOnScreenOff={autoWakeOnScreenOff}
            onAutoWakeOnScreenOffChange={(value: boolean) => {
              setAutoWakeOnScreenOff(value);
              if (value) askPermissions('notifications');
            }}
            onAddScheduleRule={() => {
              setEditingScheduleRule(null);
              setShowScheduleRuleEditor(true);
            }}
            onEditScheduleRule={(rule: ScreenScheduleRule) => {
              setEditingScheduleRule(rule);
              setShowScheduleRuleEditor(true);
            }}
          />
        );
      
      case 'security':
        return (
          <SecurityTab
            displayMode={displayMode}
            isDeviceOwner={isDeviceOwner}
            lockTaskPermitted={lockTaskPermitted}
            navigation={navigation}
            kioskEnabled={kioskEnabled}
            onKioskEnabledChange={setKioskEnabled}
            allowPowerButton={allowPowerButton}
            onAllowPowerButtonChange={setAllowPowerButton}
            blockFactoryReset={blockFactoryReset}
            onBlockFactoryResetChange={setBlockFactoryReset}
            allowRemoteScreenshot={allowRemoteScreenshot}
            onAllowRemoteScreenshotChange={setAllowRemoteScreenshot}
            allowHardwareScreenshot={allowHardwareScreenshot}
            onAllowHardwareScreenshotChange={setAllowHardwareScreenshot}
            allowUsbDebugDialog={allowUsbDebugDialog}
            onAllowUsbDebugDialogChange={setAllowUsbDebugDialog}
            allowNfcTags={allowNfcTags}
            onAllowNfcTagsChange={setAllowNfcTags}
            externalAppMode={externalAppMode}
            allowOverview={allowOverview}
            onAllowOverviewChange={setAllowOverview}
            webNfcEnabled={webNfcEnabled}
            onWebNfcEnabledChange={setWebNfcEnabled}
            allowIntentLinks={allowIntentLinks}
            onAllowIntentLinksChange={setAllowIntentLinks}
            allowNotifications={allowNotifications}
            onAllowNotificationsChange={setAllowNotifications}
            allowSystemInfo={allowSystemInfo}
            onAllowSystemInfoChange={setAllowSystemInfo}
            returnMode={returnMode}
            onReturnModeChange={setReturnMode}
            returnTapCount={returnTapCount}
            onReturnTapCountChange={setReturnTapCount}
            returnTapTimeout={returnTapTimeout}
            onReturnTapTimeoutChange={setReturnTapTimeout}
            returnButtonPosition={returnButtonPosition}
            onReturnButtonPositionChange={setReturnButtonPosition}
            overlayButtonVisible={overlayButtonVisible}
            onOverlayButtonVisibleChange={handleOverlayButtonVisibleChange}
            volumeUp5TapEnabled={volumeUp5TapEnabled}
            onVolumeUp5TapEnabledChange={setVolumeUp5TapEnabled}
            volumeControlMode={volumeControlMode}
            onVolumeControlModeChange={setVolumeControlMode}
            volumeMinimumPercent={volumeMinimumPercent}
            onVolumeMinimumPercentChange={setVolumeMinimumPercent}
            autoLaunchEnabled={autoLaunchEnabled}
            onAutoLaunchChange={toggleAutoLaunch}
            onOpenSystemSettings={openSystemSettingsSafely}
            screenLockCompatEnabled={screenLockCompatEnabled}
            onScreenLockCompatChange={toggleScreenLockCompat}
            defaultLauncherEnabled={defaultLauncherEnabled}
            onDefaultLauncherChange={toggleDefaultLauncher}
            autoRelaunchApp={autoRelaunchApp}
            onAutoRelaunchAppChange={setAutoRelaunchApp}
            backButtonMode={backButtonMode}
            onBackButtonModeChange={setBackButtonMode}
            backButtonTimerDelay={backButtonTimerDelay}
            onBackButtonTimerDelayChange={setBackButtonTimerDelay}
            urlFilterEnabled={urlFilterEnabled}
            onUrlFilterEnabledChange={setUrlFilterEnabled}
            urlFilterMode={urlFilterMode}
            onUrlFilterModeChange={setUrlFilterMode}
            urlFilterList={urlFilterList}
            onUrlFilterListChange={setUrlFilterList}
            urlFilterShowFeedback={urlFilterShowFeedback}
            onUrlFilterShowFeedbackChange={setUrlFilterShowFeedback}
            lockscreenControlsEnabled={lockscreenControlsEnabled}
            onLockscreenControlsEnabledChange={handleLockscreenControlsEnabledChange}
            lockscreenWifiEnabled={lockscreenWifiEnabled}
            onLockscreenWifiEnabledChange={(value: boolean) => {
              setLockscreenWifiEnabled(value);
              if (value) askPermissions('wifiScan');
            }}
            lockscreenBluetoothEnabled={lockscreenBluetoothEnabled}
            onLockscreenBluetoothEnabledChange={(value: boolean) => {
              setLockscreenBluetoothEnabled(value);
              if (value) askPermissions('bluetooth');
            }}
            lockscreenEmergencyCallEnabled={lockscreenEmergencyCallEnabled}
            onLockscreenEmergencyCallEnabledChange={handleLockscreenEmergencyCallEnabledChange}
            lockscreenAudioEnabled={lockscreenAudioEnabled}
            onLockscreenAudioEnabledChange={(value: boolean) => {
              setLockscreenAudioEnabled(value);
              if (value) askPermissions('bluetooth');
            }}
            lockscreenFlashlightEnabled={lockscreenFlashlightEnabled}
            onLockscreenFlashlightEnabledChange={setLockscreenFlashlightEnabled}
            lockscreenBrightnessEnabled={lockscreenBrightnessEnabled}
            onLockscreenBrightnessEnabledChange={setLockscreenBrightnessEnabled}
            lockscreenRotationLockEnabled={lockscreenRotationLockEnabled}
            onLockscreenRotationLockEnabledChange={handleLockscreenRotationLockEnabledChange}
            lockscreenRotationLockAvailable={lockscreenRotationLockAvailable}
          />
        );
      
      case 'advanced':
        return (
          <AdvancedTab
            displayMode={displayMode}
            isDeviceOwner={isDeviceOwner}
            enableSelfUpdate={ENABLE_SELF_UPDATE}
            currentVersion={currentVersion}
            checkingUpdate={checkingUpdate}
            downloading={downloading}
            updateAvailable={updateAvailable}
            updateInfo={updateInfo}
            betaUpdatesEnabled={betaUpdatesEnabled}
            onBetaUpdatesChange={async (value: boolean) => {
              setBetaUpdatesEnabled(value);
              await StorageService.saveBetaUpdatesEnabled(value);
            }}
            onCheckForUpdates={handleCheckForUpdates}
            onDownloadUpdate={() => handleDownloadUpdate()}
            certificates={certificates}
            onRemoveCertificate={handleRemoveCertificate}
            onResetSettings={handleResetSettings}
            onExitKioskMode={handleExitKioskMode}
            onRemoveDeviceOwner={handleRemoveDeviceOwner}
            kioskEnabled={kioskEnabled}
            onRestoreComplete={loadSettings}
            cloudPrefill={route?.params?.cloudToken ? { token: route.params.cloudToken, url: route.params.cloudUrl } : undefined}
          />
        );
      
      default:
        return null;
    }
  };

  return (
    <View style={settingsStyles.container}>
      {/* Download Progress Modal */}
      <Modal visible={downloading} transparent animationType="fade" onRequestClose={() => {}}>
        <View style={settingsStyles.modalOverlay}>
          <View style={settingsStyles.modalContent}>
            <Text style={settingsStyles.modalTitle}>{t('screens.settingsMain.downloading')}</Text>
            <Text style={settingsStyles.modalText}>
              {downloadStatusText()}
            </Text>
            <Text style={settingsStyles.modalHint}>
              {t('screens.settingsMain.doNotCloseApp')}
            </Text>
            {/* #274: the dialog could not be closed, so a stalled download trapped the screen */}
            <TouchableOpacity
              style={settingsStyles.modalCancelButton}
              onPress={() => { UpdateModule.cancelDownload().catch(() => {}); }}
            >
              <Text style={settingsStyles.modalCancelText}>{t('screens.settingsMain.cancel')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Header */}
      <View style={settingsStyles.header}>
        <Text style={settingsStyles.headerTitle}>{t('screens.settingsMain.title')}</Text>
        
        {/* Device Owner Badge */}
        <View style={[
          settingsStyles.deviceOwnerBadge,
          settingsStyles.deviceOwnerBadgeRow,
          isDeviceOwner ? settingsStyles.deviceOwnerBadgeActive : settingsStyles.deviceOwnerBadgeInactive
        ]}>
          <Icon
            name={isDeviceOwner ? 'shield-check' : 'shield-off'}
            size={16}
            color={isDeviceOwner ? Colors.successDark : Colors.warningDark}
            style={settingsStyles.deviceOwnerBadgeIcon}
          />
          <Text style={[
            settingsStyles.deviceOwnerBadgeText,
            isDeviceOwner ? settingsStyles.deviceOwnerBadgeTextActive : settingsStyles.deviceOwnerBadgeTextInactive
          ]}>
            {isDeviceOwner ? t('screens.settingsMain.deviceOwnerActive') : t('screens.settingsMain.deviceOwnerInactive')}
          </Text>
        </View>
        
        {/* Tab Bar */}
        <View style={settingsStyles.tabBar}>
          {TABS.map((tab) => (
            <TouchableOpacity
              key={tab.id}
              style={[settingsStyles.tab, activeTab === tab.id && settingsStyles.tabActive]}
              onPress={() => setActiveTab(tab.id)}
            >
              <View style={settingsStyles.tabContent}>
                <Icon 
                  name={tab.icon} 
                  size={20} 
                  color={activeTab === tab.id ? Colors.primary : Colors.textSecondary} 
                />
                <Text style={[
                  settingsStyles.tabLabel,
                  activeTab === tab.id && settingsStyles.tabLabelActive
                ]}>
                  {t(`screens.settingsMain.tabs.${tab.id}`)}
                </Text>
              </View>
            </TouchableOpacity>
          ))}
        </View>
      </View>

      {/* Cloud banner: hidden once the tablet is enrolled or the banner is closed, and on the Advanced tab, where the Cloud section already is */}
      {activeTab !== 'advanced' && <CloudPromoBanner onConnect={() => setActiveTab('advanced')} refreshKey={activeTab} />}

      {/* Support banner: Play Store build only, shown once after a few openings */}
      {showSupportBanner && (
        <SupportBanner
          onContact={async () => {
            // Locked, the mail app is refused by Android: the address is copied and the banner stays up, so it can be read.
            if ((await contactSupport()) === 'copied') {
              Alert.alert(t('components.apiSettings.copied'), t('components.apiSettings.copiedMessage', { label: SUPPORT_ADDRESS }));
            } else {
              setShowSupportBanner(false);
            }
          }}
          onDismiss={() => setShowSupportBanner(false)}
        />
      )}

      {/* Tab Content */}
      <ScrollView 
        style={{ flex: 1 }} 
        contentContainerStyle={settingsStyles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        {renderTab()}
        
        {/* Save Button - Always visible */}
        {activeTab !== 'advanced' && (
          <TouchableOpacity style={[styles.saveButton, styles.saveButtonRow]} onPress={handleSave}>
            <Icon name="content-save" size={20} color={Colors.textOnPrimary} style={styles.saveButtonIcon} />
            <Text style={styles.saveButtonText}>{t('screens.settingsMain.save')}</Text>
          </TouchableOpacity>
        )}
      </ScrollView>

      {/* App Picker Modal */}
      <Modal visible={showAppPicker} animationType="slide" onRequestClose={() => setShowAppPicker(false)}>
        <View style={settingsStyles.appPickerContainer}>
          <View style={settingsStyles.appPickerHeader}>
            <Text style={settingsStyles.appPickerTitle}>{t('screens.settingsMain.selectAnApp')}</Text>
            <TouchableOpacity
              style={settingsStyles.appPickerCloseButton}
              onPress={() => setShowAppPicker(false)}
            >
              <Icon name="close" size={24} color={Colors.textOnPrimary} />
            </TouchableOpacity>
          </View>
          <FlatList
            data={installedApps}
            keyExtractor={(item) => item.packageName}
            renderItem={({ item }) => (
              <TouchableOpacity style={settingsStyles.appItem} onPress={() => selectApp(item)}>
                <Text style={settingsStyles.appName}>{item.appName}</Text>
                <Text style={settingsStyles.appPackage}>{item.packageName}</Text>
              </TouchableOpacity>
            )}
          />
        </View>
      </Modal>

      {/* Recurring Event Editor Modal */}
      <RecurringEventEditor
        visible={showRecurringEditor}
        event={editingEvent?.type === 'recurring' ? editingEvent : null}
        existingEvents={urlPlannerEvents}
        onSave={(event: ScheduledEvent) => {
          if (editingEvent) {
            // Update existing event
            setUrlPlannerEvents(urlPlannerEvents.map(e => e.id === event.id ? event : e));
          } else {
            // Add new event
            setUrlPlannerEvents([...urlPlannerEvents, event]);
          }
          setShowRecurringEditor(false);
          setEditingEvent(null);
        }}
        onCancel={() => {
          setShowRecurringEditor(false);
          setEditingEvent(null);
        }}
      />

      {/* One-Time Event Editor Modal */}
      <OneTimeEventEditor
        visible={showOneTimeEditor}
        event={editingEvent?.type === 'oneTime' ? editingEvent : null}
        existingEvents={urlPlannerEvents}
        onSave={(event: ScheduledEvent) => {
          if (editingEvent) {
            // Update existing event
            setUrlPlannerEvents(urlPlannerEvents.map(e => e.id === event.id ? event : e));
          } else {
            // Add new event
            setUrlPlannerEvents([...urlPlannerEvents, event]);
          }
          setShowOneTimeEditor(false);
          setEditingEvent(null);
        }}
        onCancel={() => {
          setShowOneTimeEditor(false);
          setEditingEvent(null);
        }}
      />

      {/* Screen Schedule Rule Editor Modal */}
      <ScreenScheduleRuleEditor
        visible={showScheduleRuleEditor}
        rule={editingScheduleRule}
        onSave={(rule: ScreenScheduleRule) => {
          if (editingScheduleRule) {
            // Update existing rule
            setScreenSchedulerRules(screenSchedulerRules.map(r => r.id === rule.id ? rule : r));
          } else {
            // Add new rule
            setScreenSchedulerRules([...screenSchedulerRules, rule]);
          }
          setShowScheduleRuleEditor(false);
          setEditingScheduleRule(null);
        }}
        onCancel={() => {
          setShowScheduleRuleEditor(false);
          setEditingScheduleRule(null);
        }}
      />
    </View>
  );
};

const makeStyles = ({ Colors }: ThemeTokens) => StyleSheet.create({
  saveButton: {
    backgroundColor: Colors.primary,
    paddingVertical: 16,
    borderRadius: Spacing.buttonRadius,
    marginTop: Spacing.xl,
    shadowColor: Colors.primary,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 5,
    elevation: 5,
  },
  saveButtonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveButtonIcon: {
    marginRight: 8,
  },
  saveButtonText: {
    color: Colors.textOnPrimary,
    fontSize: 18,
    fontWeight: 'bold',
    textAlign: 'center',
  },
});

export default SettingsScreenNew;
