import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { View, StyleSheet, TouchableOpacity, TouchableWithoutFeedback, NativeEventEmitter, NativeModules, AppState, DeviceEventEmitter, Dimensions, Pressable, BackHandler, Keyboard, Animated, findNodeHandle } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import RNBrightness from '../utils/BrightnessModule';
import { rampBrightness, cancelBrightnessRamp } from '../utils/brightnessRamp';
import { useIsFocused, useFocusEffect } from '@react-navigation/native';
import WebViewComponent, { WebViewComponentRef } from '../components/WebViewComponent';
import { isNavGestureDirection, navAutoHideSeconds, nextTileIndex, NavGestureDirection } from '../utils/dashboardNavigation';
import { WebView } from 'react-native-webview';
import MediaPlayerComponent from '../components/MediaPlayerComponent';
import { defaultMediaCacheEnabled, defaultMediaUnattended, DEFAULT_MEDIA_CACHE_LIMIT_MB } from '../utils/MediaCache';
import { SignagePlaylist } from '../utils/SignagePlaylist';
import StatusBar from '../components/StatusBar';
import MotionDetector from '../components/MotionDetector';
import ProximityDetectionModule, { onProximityNear as onProximityNearEvent } from '../utils/ProximityDetectionModule';
import ExternalAppOverlay, { returnButtonPositionStyle } from '../components/ExternalAppOverlay';
import { DEFAULT_MULTI_APP_APPEARANCE, MultiAppAppearance, parseMultiAppAppearance } from '../types/multiAppAppearance';
import type { FullyCommand } from '../utils/fullyApi';
import { StorageService, toPrintOrigins, clampScreensaverFadeSeconds } from '../utils/storage';
import { saveSecurePin, saveSecureMqttPassword, saveSecureApiKey, getSecureBasicAuthPassword } from '../utils/secureStorage';
import KioskModule from '../utils/KioskModule';
import AppLauncherModule from '../utils/AppLauncherModule';
import OverlayServiceModule from '../utils/OverlayServiceModule';
import BlockingOverlayModule from '../utils/BlockingOverlayModule';
import AutoBrightnessModule from '../utils/AutoBrightnessModule';
import { ApiService, MqttImageStream } from '../utils/ApiService';
import { mqttClient } from '../utils/MqttModule';
import DeviceControlService from '../services/DeviceControlService';
import { ScheduledEvent, getActiveEvent } from '../types/planner';
import {
  DashboardTile,
  DashboardIconSize,
  DEFAULT_DASHBOARD_ICON_SIZE,
  parseDashboardIconSize,
} from '../types/dashboard';
import DashboardGrid from '../components/DashboardGrid';
import type { MediaItem, MediaFitMode } from '../types/mediaPlayer';
import { getLastScheduleInteraction, markScheduleInteraction } from '../utils/scheduleInteraction';
import { ScreenScheduleRule, getNextWakeTime, getActiveSleepRule, getNextSleepTime, DEFAULT_WAKE_DURATION_MINUTES, isTouchWakeActive, parseWakeDurationMinutes } from '../types/screenScheduler';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../navigation/AppNavigator';
import Icon from '../components/Icon';
import RestartButton from '../components/RestartButton';
import SessionResetButton from '../components/SessionResetButton';
import { revokeSettingsAccess } from '../utils/authState';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { CloudSyncService, CONFIG_UPDATED_EVENT, FORCE_UNENROLL_EVENT } from '../utils/CloudSyncService';
import { CLOUD_ENABLED } from '../config/features';
import { armScheduledReboot } from '../utils/scheduledReboot';

const { HttpServerModule } = NativeModules;

type KioskScreenNavigationProp = NativeStackNavigationProp<RootStackParamList, 'Kiosk'>;

interface KioskScreenProps {
  navigation: KioskScreenNavigationProp;
}

/** Duration (ms) the motion pre-check window runs before activating the screensaver. */
const MOTION_PRE_CHECK_DELAY_MS = 10_000;

// NOTE: fixed settle time for the camera's auto-exposure after the fade (about two
// Camera2 frames); make it depend on the capture interval if 4 s proves too short.
const FADE_MOTION_SETTLE_MS = 4000;

// Delay of the second brightness read after a screensaver change (see the read-back effect).
const BRIGHTNESS_READ_BACK_SETTLE_MS = 800;

/** Every direct brightness write goes through here: it supersedes a running screensaver fade. */
const setBrightnessLevel = (level: number) => {
  cancelBrightnessRamp();
  return RNBrightness.setBrightnessLevel(level);
};

const KioskScreen: React.FC<KioskScreenProps> = ({ navigation }) => {
  const isFocused = useIsFocused();
  const [url, setUrl] = useState<string>('');
  // False until the first loadSettings() has read the URL and display mode. Until then
  // `url` is still '' and WebViewComponent would show its "Start Configuration" welcome
  // screen, which flashed on every cold start of a configured kiosk (#507).
  const [settingsLoaded, setSettingsLoaded] = useState<boolean>(false);
  const [autoReload, setAutoReload] = useState<boolean>(false);
  const [hideErrorUrl, setHideErrorUrl] = useState<boolean>(false);
  const [alwaysLoadFromNetwork, setAlwaysLoadFromNetwork] = useState<boolean>(false);
  // #177 — Pause WebView audio/video when the page is hidden (screensaver / screen off / background)
  const [pauseWebMediaWhenHidden, setPauseWebMediaWhenHidden] = useState<boolean>(true);
  const [screensaverEnabled, setScreensaverEnabled] = useState(false);
  const [isScreensaverActive, setIsScreensaverActive] = useState(false);
  const [defaultBrightness, setDefaultBrightness] = useState<number>(0.5);
  // #242: what the panel is actually running at, as opposed to what we asked for.
  // Status and MQTT used to report the target, which is exactly what hid the mismatch
  // the reporter saw (status said 100 while the panel sat at 14/255).
  const [effectiveBrightness, setEffectiveBrightness] = useState<number>(0.5);
  const [screensaverBrightness, setScreensaverBrightness] = useState<number>(0);
  const [screensaverType, setScreensaverType] = useState<'dim' | 'url' | 'video'>('dim');
  const [screensaverUrl, setScreensaverUrl] = useState<string>('');
  const [screensaverVideoItems, setScreensaverVideoItems] = useState<MediaItem[]>([]);
  const [screensaverVideoLoop, setScreensaverVideoLoop] = useState<boolean>(true);
  const [screensaverKeepExternalApp, setScreensaverKeepExternalApp] = useState<boolean>(false);
  const [screensaverDimContent, setScreensaverDimContent] = useState<boolean>(false);
  const [screensaverFadeSeconds, setScreensaverFadeSeconds] = useState<number>(0);
  // Opacity of the black dim layer while it fades in; reset to 0 on every wake
  const screensaverFadeOpacity = useRef(new Animated.Value(0)).current;
  // Until then camera motion must not wake the screensaver: the fading screen lights the
  // room, so the front camera sees the fade itself as motion (0 = no fade running)
  const ignoreCameraMotionUntilRef = useRef(0);
  const [inactivityEnabled, setInactivityEnabled] = useState(true);
  const [inactivityDelay, setInactivityDelay] = useState(600000);
  const [motionEnabled, setMotionEnabled] = useState(false);
  const [motionAlwaysOn, setMotionAlwaysOn] = useState(false);
  // A live MJPEG stream holds the camera: motion detection must stand down while it runs
  const [cameraStreamActive, setCameraStreamActive] = useState(false);
  // onMotionDetected is defined further down; the API callbacks are registered on mount and
  // would otherwise capture a stale closure.
  const onMotionDetectedRef = useRef<(() => void) | null>(null);
  // Same for resetTimer: the API callbacks and the screen-state listener are registered on
  // mount, when the screensaver still reads as off, so their own copy cleared the timer and
  // armed none.
  const resetTimerRef = useRef<() => void>(() => {});
  // Mirrors MotionDetector's own enabled condition, so movement coming from the camera stream
  // wakes the screen in the same situations, except that it is also false while "Only wake for
  // a face" is on: stream frames get no face check, so they must not wake the screen.
  const streamMotionAllowedRef = useRef(false);
  const [motionCameraPosition, setMotionCameraPosition] = useState<'front' | 'back'>('front');
  const [motionSensitivity, setMotionSensitivity] = useState<'low' | 'medium' | 'high'>('medium');
  const [motionRequireFace, setMotionRequireFace] = useState(false);
  const [proximityEnabled, setProximityEnabled] = useState(false);
  const [isPreCheckingMotion, setIsPreCheckingMotion] = useState(false); // Pre-check phase: motion is being monitored before activating the screensaver
  const preCheckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [statusBarEnabled, setStatusBarEnabled] = useState(false);
  const [statusBarOnOverlay, setStatusBarOnOverlay] = useState(true);
  const [statusBarOnReturn, setStatusBarOnReturn] = useState(true);
  const [showBattery, setShowBattery] = useState(true);
  const [showWifi, setShowWifi] = useState(true);
  const [showBluetooth, setShowBluetooth] = useState(true);
  const [showVolume, setShowVolume] = useState(true);
  const [showTime, setShowTime] = useState(true);
  const [statusBarTheme, setStatusBarTheme] = useState<'dark' | 'light'>('dark');
  const [dashboardNavButtonSize, setDashboardNavButtonSize] = useState(18);
  const timerRef = useRef<any>(null);

  // External app states
  const [displayMode, setDisplayMode] = useState<'webview' | 'external_app' | 'media_player'>('webview');
  const [externalAppPackage, setExternalAppPackage] = useState<string | null>(null);
  const [autoRelaunchApp, setAutoRelaunchApp] = useState<boolean>(true);
  const [appCrashCount, setAppCrashCount] = useState<number>(0);
  const relaunchTimerRef = useRef<any>(null);
  const [isAppLaunched, setIsAppLaunched] = useState<boolean>(false);
  const [backButtonMode, setBackButtonMode] = useState<string>('test');
  const [backButtonTimerDelay, setBackButtonTimerDelay] = useState<number>(10);
  const [countdownActive, setCountdownActive] = useState<boolean>(false);
  const [countdownSeconds, setCountdownSeconds] = useState<number>(0);
  const countdownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [keyboardMode, setKeyboardMode] = useState<string>('default');
  const [allowPowerButton, setAllowPowerButton] = useState<boolean>(false);
  const [allowNotifications, setAllowNotifications] = useState<boolean>(false);
  const appStateRef = useRef(AppState.currentState);
  const appLaunchTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isNavigatingToPinRef = useRef<boolean>(false); // Guard to prevent relaunch during 5-tap→PIN navigation
  const bootAppsLaunchedRef = useRef<boolean>(false); // Boot apps launched once per app session (never on Settings/PIN return)
  const tapCountRef = useRef<number>(0);
  const tapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  
  // Managed Apps (multi-app mode, background apps, accessibility whitelist)
  const [managedApps, setManagedApps] = useState<import('../types/managedApps').ManagedApp[]>([]);
  const [externalAppMode, setExternalAppMode] = useState<'single' | 'multi'>('single');
  const [multiAppAppearance, setMultiAppAppearance] = useState<MultiAppAppearance>({ ...DEFAULT_MULTI_APP_APPEARANCE });
  const externalAppModeRef = useRef<'single' | 'multi'>('single');
  
  // Spatial proximity detection for N-tap (WebView mode)
  const firstTapXRef = useRef<number>(0);
  const firstTapYRef = useRef<number>(0);
  const TAP_PROXIMITY_RADIUS = 80; // Taps must be within 80px of first tap
  
  // Return button settings (WebView + Multi-app grid mode)
  // WebView: N-tap detection via onUserInteraction callback
  // Multi-app grid: N-tap detection handled directly by ExternalAppOverlay
  const [returnButtonVisible, setReturnButtonVisible] = useState<boolean>(false);
  const [returnTapCount, setReturnTapCount] = useState<number>(5);
  const [returnTapTimeout, setReturnTapTimeout] = useState<number>(1500);
  const [returnMode, setReturnMode] = useState<string>('tap_anywhere');
  const [returnButtonPosition, setReturnButtonPosition] = useState<string>('bottom-right');
  
  // URL Rotation states
  const [urlRotationEnabled, setUrlRotationEnabled] = useState<boolean>(false);
  const [urlRotationList, setUrlRotationList] = useState<string[]>([]);
  
  // Auto-brightness states
  const [autoBrightnessEnabled, setAutoBrightnessEnabled] = useState<boolean>(false);
  const [autoBrightnessMin, setAutoBrightnessMin] = useState<number>(0.1);
  const [autoBrightnessMax, setAutoBrightnessMax] = useState<number>(1.0);
  const [autoBrightnessOffset, setAutoBrightnessOffset] = useState<number>(0.0);
  const [autoBrightnessInterval, setAutoBrightnessInterval] = useState<number>(1000);
  // The REST/MQTT handlers are registered once on mount: they read these through the ref,
  // or they would see the first render's values
  const brightnessStateRef = useRef({ defaultBrightness, autoBrightnessEnabled, autoBrightnessOffset, autoBrightnessInterval });
  brightnessStateRef.current = { defaultBrightness, autoBrightnessEnabled, autoBrightnessOffset, autoBrightnessInterval };

  // Brightness management (allow system to manage)
  const [brightnessManagementEnabled, setBrightnessManagementEnabled] = useState<boolean>(true);
  const brightnessManagementRef = useRef<boolean>(true);

  // Fade-out of the dim screensaver, clamped since a cloud config or backup can carry any
  // number. None with "Keep the app in front": FreeKiosk stays in the background there,
  // where its JS timers stall a ramp halfway, and the overlay dims at once anyway.
  const screensaverFadeMs = displayMode === 'external_app' && screensaverKeepExternalApp
    ? 0
    : clampScreensaverFadeSeconds(screensaverFadeSeconds) * 1000;
  // The black layer: brightness 0, or FreeKiosk does not manage brightness
  const dimIsBlack = screensaverType === 'dim' && (screensaverBrightness === 0 || !brightnessManagementEnabled);

  const [urlRotationInterval, setUrlRotationInterval] = useState<number>(30000);
  const [currentUrlIndex, setCurrentUrlIndex] = useState<number>(0);
  const urlRotationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // #235: hold the rotation while someone touches the page. Its own signal, not the inactivity
  // one: markUserInteraction() also fires on every navigation, rotation changes included.
  const [urlRotationPauseOnTouch, setUrlRotationPauseOnTouch] = useState<boolean>(false);
  const [urlRotationResumeDelay, setUrlRotationResumeDelay] = useState<number>(60000);
  const lastPageTouchRef = useRef<number>(0);
  
  // URL Planner states
  const [urlPlannerEnabled, setUrlPlannerEnabled] = useState<boolean>(false);
  const [urlPlannerEvents, setUrlPlannerEvents] = useState<ScheduledEvent[]>([]);
  const [activeScheduledEvent, setActiveScheduledEvent] = useState<ScheduledEvent | null>(null);
  const activeScheduledEventRef = useRef<ScheduledEvent | null>(null);
  const urlPlannerTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [baseUrl, setBaseUrl] = useState<string>(''); // Original URL before planner/rotation
  
  // Screen Sleep Scheduler states
  const [screenSchedulerEnabled, setScreenSchedulerEnabled] = useState<boolean>(false);
  const [screenSchedulerRules, setScreenSchedulerRules] = useState<ScreenScheduleRule[]>([]);
  const [screenSchedulerWakeOnTouch, setScreenSchedulerWakeOnTouch] = useState<boolean>(true);
  const [isScheduledSleep, setIsScheduledSleep] = useState<boolean>(false); // true when screen is OFF due to scheduler
  const screenSchedulerTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // Wake on touch keeps the screen up while it is in use: the scheduler does not (re-)enter
  // sleep until nobody has touched it for this many minutes.
  const screenSchedulerWakeDurationRef = useRef<number>(DEFAULT_WAKE_DURATION_MINUTES);
  const checkScreenScheduleRef = useRef<() => void>(() => {});
  const touchWakeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  
  // Keep Screen On setting
  const [keepScreenOn, setKeepScreenOn] = useState<boolean>(true);
  
  // Inactivity Return to Home states
  const [inactivityReturnEnabled, setInactivityReturnEnabled] = useState<boolean>(false);
  const [inactivityReturnDelay, setInactivityReturnDelay] = useState<number>(60); // seconds
  const [inactivityReturnResetOnNav, setInactivityReturnResetOnNav] = useState<boolean>(true);
  const [inactivityReturnClearCache, setInactivityReturnClearCache] = useState<boolean>(false);
  const [inactivityReturnScrollTop, setInactivityReturnScrollTop] = useState<boolean>(true);
  const inactivityReturnTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentWebViewUrlRef = useRef<string>(''); // Track current WebView URL for return logic
  // Read by the cloud config-sync listener, which is registered once and would otherwise
  // close over the mode as it was at mount.
  const displayModeRef = useRef(displayMode);
  // What launchExternalApp hands to the overlay when its caller passes nothing. The AppState
  // listener that relaunches the app in "immediate" mode is registered once at mount, so the
  // launchExternalApp it calls still sees the first render's defaults: without the ref, any
  // relaunch restarted the overlay with 5 taps anywhere (#294).
  const overlaySettingsRef = useRef({
    returnTapCount, returnTapTimeout, returnMode, returnButtonPosition, autoRelaunchApp, allowNotifications,
  });
  useEffect(() => {
    overlaySettingsRef.current = {
      returnTapCount, returnTapTimeout, returnMode, returnButtonPosition, autoRelaunchApp, allowNotifications,
    };
  }, [returnTapCount, returnTapTimeout, returnMode, returnButtonPosition, autoRelaunchApp, allowNotifications]);

  // Track focus transitions (true→false) to avoid false cleanup triggers
  const prevIsFocusedRef = useRef<boolean>(true);

  // WebView reload key - increment to force reload
  const [webViewKey, setWebViewKey] = useState<number>(0);
  // #198 — guard against a renderer crash-loop: track consecutive renderer-gone
  // remounts within a short window so a WebView that dies immediately on every
  // load doesn't get hammered into an infinite tight remount loop.
  const rendererGoneRef = useRef<{ last: number; count: number }>({ last: 0, count: 0 });
  
  // JavaScript to execute in WebView (from API) - use object with counter to handle same code twice
  const [jsToExecute, setJsToExecute] = useState<string>('');
  const jsExecuteCounterRef = useRef<number>(0);

  // WebView Back Button states
  const webViewRef = useRef<WebViewComponentRef>(null);
  const [webViewBackButtonEnabled, setWebViewBackButtonEnabled] = useState<boolean>(false);
  const [webViewBackButtonXPercent, setWebViewBackButtonXPercent] = useState<number>(2);
  const [webViewBackButtonYPercent, setWebViewBackButtonYPercent] = useState<number>(10);
  const [canGoBack, setCanGoBack] = useState<boolean>(false);
  // Back key goes back in the page (#471). A ref, not state: the Back handler below is
  // registered once and must read the current value.
  const webViewBackKeyEnabledRef = useRef<boolean>(false);

  // Restart Button (top-right overlay, long-press reloads the WebView)
  const [restartButtonEnabled, setRestartButtonEnabled] = useState<boolean>(false);
  const [restartButtonLongPressSeconds, setRestartButtonLongPressSeconds] = useState<number>(5);

  // URL Filtering states
  const [urlFilterEnabled, setUrlFilterEnabled] = useState<boolean>(false);
  const [urlFilterMode, setUrlFilterMode] = useState<'blacklist' | 'whitelist'>('blacklist');
  const [urlFilterList, setUrlFilterList] = useState<string[]>([]);
  const [urlFilterShowFeedback, setUrlFilterShowFeedback] = useState<boolean>(false);

  // Dashboard states
  const [dashboardModeEnabled, setDashboardModeEnabled] = useState<boolean>(false);
  const [dashboardTiles, setDashboardTiles] = useState<DashboardTile[]>([]);
  const [dashboardIconSize, setDashboardIconSize] = useState<DashboardIconSize>(DEFAULT_DASHBOARD_ICON_SIZE);
  const [dashboardShowGrid, setDashboardShowGrid] = useState<boolean>(true);
  // Dashboard nav auto-hide: on a tile page the nav bar is hidden until a two-finger
  // swipe down, then shown as an overlay (no reflow) and hidden again after N s.
  const [dashboardNavAutoHide, setDashboardNavAutoHide] = useState<boolean>(false);
  const [dashboardNavAutoHideSeconds, setDashboardNavAutoHideSeconds] = useState<number>(4);
  const [dashboardNavRevealed, setDashboardNavRevealed] = useState<boolean>(false);
  const [dashboardNavHeight, setDashboardNavHeight] = useState<number>(0);
  const dashboardNavHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dashboardNavAnim = useRef(new Animated.Value(0)).current;
  // Two-finger swipe left/right moves to the next/previous tile (wraps around).
  const [dashboardSwipeBetweenTiles, setDashboardSwipeBetweenTiles] = useState<boolean>(false);
  const dashboardTileIndexRef = useRef<number>(-1);
  // Keep tiles loaded: every recently opened tile keeps its own WebView, hidden when not
  // shown, so switching is instant and pages keep their state. webViewRef always points at
  // the tile on screen, so everything that drives "the" WebView keeps working unchanged.
  const [dashboardKeepTilesLoaded, setDashboardKeepTilesLoaded] = useState<boolean>(false);
  const [keptTileIds, setKeptTileIds] = useState<string[]>([]); // least recently opened first
  const [activeTileId, setActiveTileId] = useState<string | null>(null);
  const tileWebViewRefs = useRef<Record<string, WebViewComponentRef | null>>({});
  const tileWrapperRefs = useRef<Record<string, View | null>>({}); // what TileSlider moves
  const tileNavStatesRef = useRef<Record<string, { canGoBack: boolean; canGoForward: boolean; title: string }>>({});
  const keptTileHandlersRef = useRef<Record<string, KeptTileHandlers>>({});
  const [navState, setNavState] = useState<{ canGoBack: boolean; canGoForward: boolean; title: string }>({ canGoBack: false, canGoForward: false, title: '' });
  const [pdfViewerEnabled, setPdfViewerEnabled] = useState<boolean>(false);
  // #239: last value applied to the WebView, to know when a remount is actually needed.
  const pdfViewerEnabledRef = useRef<boolean>(false);
  const [windowPrintEnabled, setWindowPrintEnabled] = useState<boolean>(false);
  const [printPaperSize, setPrintPaperSize] = useState<string>('A4');
  const [silentPrintEnabled, setSilentPrintEnabled] = useState<boolean>(false);
  const [silentPrintWindowPrint, setSilentPrintWindowPrint] = useState<boolean>(false);
  const [escPosWidthDots, setEscPosWidthDots] = useState<number>(384);
  const [escPosCut, setEscPosCut] = useState<boolean>(false);
  const [escPosFeedLines, setEscPosFeedLines] = useState<number>(0);
  const [printOrigins, setPrintOrigins] = useState<string[] | null>(null);
  const [zoomLevel, setZoomLevel] = useState<number>(100);
  const [zoomMode, setZoomMode] = useState<string>('standard');
  const [disableUserZoom, setDisableUserZoom] = useState<boolean>(false);
  const [webNfcEnabled, setWebNfcEnabled] = useState(false);
  const [allowIntentLinks, setAllowIntentLinks] = useState(false); // #149
  const [fullyApiEnabled, setFullyApiEnabled] = useState(false);
  const [screenOn, setScreenOn] = useState(true);
  // The page called window.fully.turnScreenOff(). Without the right to lock the screen this only
  // dims it, so until it is woken nothing else may write the brightness. The ref is for effects.
  const [pageScreenOff, setPageScreenOffState] = useState(false);
  const pageScreenOffRef = useRef(false);
  const setPageScreenOff = (off: boolean) => {
    pageScreenOffRef.current = off;
    setPageScreenOffState(off);
  };
  // The page set the brightness: it is not stored, so a native wake does not bring it back
  const pageBrightnessRef = useRef(false);
  const endPageScreenOffRef = useRef<() => Promise<void>>(async () => {});
  const [disableOverscroll, setDisableOverscroll] = useState<boolean>(false);
  const [darkWebViewBackground, setDarkWebViewBackground] = useState<boolean>(false);
  const [pullToRefresh, setPullToRefresh] = useState<boolean>(false);
  const [sessionResetButtonEnabled, setSessionResetButtonEnabled] = useState<boolean>(false);
  const [customUserAgent, setCustomUserAgent] = useState<string>('');
  const [basicAuthUsername, setBasicAuthUsername] = useState<string>('');
  const [basicAuthPassword, setBasicAuthPassword] = useState<string>('');

  // Lock screen quick controls
  const [lockscreenEmergencyEnabled, setLockscreenEmergencyEnabled] = useState<boolean>(false);

  // Media Player states
  const [mediaPlayerItems, setMediaPlayerItems] = useState<MediaItem[]>([]);
  const [mediaPlayerAutoPlay, setMediaPlayerAutoPlay] = useState<boolean>(true);
  const [mediaPlayerLoop, setMediaPlayerLoop] = useState<boolean>(true);
  const [mediaPlayerShuffle, setMediaPlayerShuffle] = useState<boolean>(false);
  const [mediaPlayerImageDuration, setMediaPlayerImageDuration] = useState<number>(10);
  const [mediaPlayerShowControls, setMediaPlayerShowControls] = useState<boolean>(false);
  const [mediaPlayerFitMode, setMediaPlayerFitMode] = useState<MediaFitMode>('contain');
  const [mediaPlayerBgColor, setMediaPlayerBgColor] = useState<string>('#000000');
  const [mediaPlayerBlurFill, setMediaPlayerBlurFill] = useState<boolean>(false);
  const [mediaPlayerTransition, setMediaPlayerTransition] = useState<boolean>(true);
  const [mediaPlayerTransitionDuration, setMediaPlayerTransitionDuration] = useState<number>(500);
  const [mediaPlayerMute, setMediaPlayerMute] = useState<boolean>(false);
  const [mediaPlayerCache, setMediaPlayerCache] = useState<boolean>(defaultMediaCacheEnabled());
  const [mediaPlayerUnattended, setMediaPlayerUnattended] = useState<boolean>(defaultMediaUnattended());
  const [mediaPlayerCacheLimitMb, setMediaPlayerCacheLimitMb] = useState<number>(DEFAULT_MEDIA_CACHE_LIMIT_MB);
  // Digital signage: the other playlists of a schedule (kept in the cache ahead of their time),
  // whether the cloud gave a schedule, and which playlist plays now
  const [signagePrefetch, setSignagePrefetch] = useState<MediaItem[]>([]);
  const [signageScheduled, setSignageScheduled] = useState<boolean>(false);
  const signageActiveIdRef = useRef<string | null>(null);
  // True while the screen plays a playlist FreeKiosk Cloud gave it. Nobody touches such a screen, so
  // "no touch for a while" says nothing about it: the screensaver must not cover the playlist.
  const [signageManaged, setSignageManaged] = useState(false);

  // AppState listener - detects when the app returns to the foreground
  useEffect(() => {
    const subscription = AppState.addEventListener('change', async nextAppState => {
      // App returned to foreground (from background or inactive state)
      if (appStateRef.current.match(/inactive|background/) && nextAppState === 'active') {
        // CRITICAL: Update appStateRef IMMEDIATELY before any async work
        // This prevents duplicate AppState fires (Android can fire multiple
        // background→active transitions) from all entering this block.
        // Without this, the first call clears blockAutoRelaunch, and the
        // second call sees it as false → triggers unwanted relaunch.
        appStateRef.current = nextAppState;

        // If navigateToPin is in progress, skip all relaunch logic
        if (isNavigatingToPinRef.current) {
          console.log('[KioskScreen] AppState: skipping relaunch (navigateToPin in progress)');
          return;
        }

        // Screensaver brought FreeKiosk to foreground — don't relaunch the external app yet
        if (isScreensaverActiveRef.current) {
          console.log('[KioskScreen] AppState: skipping relaunch (screensaver active)');
          return;
        }
        
        try {
          // CRITICAL: Read current mode from storage to avoid stale closure values
          // (user may have just switched from single→multi in settings)
          const currentExternalAppMode = await StorageService.getExternalAppMode();
          const currentDisplayMode = await StorageService.getDisplayMode();
          
          // Multi-app mode: ALWAYS return to grid, never relaunch any specific app
          if (currentExternalAppMode === 'multi' && currentDisplayMode === 'external_app') {
            // Still clear voluntary return flag if set
            const shouldBlock = await KioskModule.shouldBlockAutoRelaunch();
            if (shouldBlock) {
              await KioskModule.clearBlockAutoRelaunch();
            }
            console.log('[KioskScreen] Multi-app: returning to app grid');
            setIsAppLaunched(false);
            setCountdownActive(false); // Cancel any active countdown
            return;
          }
          
          // === Single app mode logic below ===
          
          // 1. First check the native flag (5-tap voluntary return)
          const shouldBlock = await KioskModule.shouldBlockAutoRelaunch();
          
          if (shouldBlock) {
            // Clear the flag after reading it
            await KioskModule.clearBlockAutoRelaunch();
            setIsAppLaunched(false);
            return;
          }
          
          // 2. Then check the back button mode
          // IMPORTANT: Read directly from storage to get the current value
          const currentBackButtonMode = await StorageService.getBackButtonMode();
          
          if (currentBackButtonMode === 'test') {
            // Mode test: pas de relance auto
            setIsAppLaunched(false);
            return;
          }
          
          if (currentBackButtonMode === 'timer') {
            // Mode timer: afficher countdown puis relancer
            const timerDelay = await StorageService.getBackButtonTimerDelay();
            setCountdownSeconds(timerDelay);
            setCountdownActive(true);
            setIsAppLaunched(false);
            return;
          }
          
          // Mode immediate: relancer directement
          const currentPackage = await StorageService.getExternalAppPackage();
          if (currentDisplayMode === 'external_app' && currentPackage) {
            console.log('[KioskScreen] Immediate mode: relaunching', currentPackage);
            appLaunchTimeoutRef.current = setTimeout(() => {
              launchExternalApp(currentPackage);
            }, 300);
          }
        } catch (error) {
          console.error('[KioskScreen] Error checking block flag:', error);
        }
      } else {
        appStateRef.current = nextAppState;
      }
    });

    return () => {
      subscription.remove();
      if (appLaunchTimeoutRef.current) {
        clearTimeout(appLaunchTimeoutRef.current);
      }
    };
  }, []);  // No dependencies — reads fresh values from storage every time

  // Block Android back gesture on Kiosk screen & ensure settings access is revoked (#93).
  // When the user returns to Kiosk (after save or navigation.reset), the back gesture
  // should NOT navigate to Settings/Pin. Also revoke any lingering auth token.
  useEffect(() => {
    revokeSettingsAccess();
    const backHandler = BackHandler.addEventListener('hardwareBackPress', () => {
      // Opt-in (#471): in WebView mode, Back steps back in the page history, so a page can
      // close a dialog on Back (history.pushState + popstate). Android's WebView never hands
      // Back to the page as a key event, so this is the only way it can see it. With no
      // history, goBack() does nothing, which is the default behaviour below.
      if (webViewBackKeyEnabledRef.current && displayModeRef.current === 'webview') {
        webViewRef.current?.goBack();
      }
      // Consume the back gesture: it never leaves the kiosk screen
      return true;
    });
    return () => backHandler.remove();
  }, []);

  // Keep the ref above in step with the state it mirrors.
  useEffect(() => { displayModeRef.current = displayMode; }, [displayMode]);

  // Digital signage: with a schedule the clock decides which playlist plays. Look again every
  // 30 seconds and swap the list only when the playlist changed (the player restarts from the
  // first item on a new list). A new version from the cloud takes the reload path instead.
  useEffect(() => {
    if (displayMode !== 'media_player') return undefined;
    const timer = setInterval(async () => {
      const active = await SignagePlaylist.getActive();
      if (!active || !active.scheduled || active.id === signageActiveIdRef.current) return;
      signageActiveIdRef.current = active.id;
      setMediaPlayerItems(active.items);
    }, 30_000);
    return () => clearInterval(timer);
  }, [displayMode]);

  /**
   * The settings that only exist inside the WebView's injectedJavaScript.
   *
   * React Native runs injectedJavaScript once per page load, not when the prop
   * changes, so a config pushed from the cloud updated storage and state while the
   * rendered page kept the old zoom, the old pinch-to-zoom rule and the old keyboard
   * mode. Everything handled natively or through a React prop applied immediately,
   * which is why only *some* settings looked ignored. Reported by a beta tester who
   * applied a profile to a second tablet and found the zoom and the numeric keyboard
   * untouched.
   *
   * Remounting the WebView re-runs the script. It also reloads the page, so it is done
   * only when one of these four actually changed rather than on every config push,
   * which would reload the kiosk every time the cloud syncs.
   */
  const injectedWebViewSettingsRef = useRef<string>('');

  const readInjectedWebViewSettings = useCallback(async (): Promise<string> => {
    const [level, mode, disableZoom, keyboard] = await Promise.all([
      StorageService.getWebViewZoomLevel(),
      StorageService.getWebViewZoomMode(),
      StorageService.getDisableUserZoom(),
      StorageService.getKeyboardMode(),
    ]);
    return JSON.stringify([level, mode, disableZoom, keyboard]);
  }, []);

  // #156: end the current visitor's session. The native call wipes the WebView cache,
  // cookies and web storage and resolves once the cookies are really gone; only then does
  // the remount load the start URL, so the new page cannot read the old session.
  // Also used by the inactivity return when "Clear Cache on Return" is on (#475).
  const wipeWebViewSession = useCallback(async (): Promise<void> => {
    try {
      await HttpServerModule?.clearWebViewSession?.();
    } catch (error) {
      console.error('[KioskScreen] Session reset: native clear failed:', error);
    }
    // The HTTP cache is wiped on a background thread that the native call does not wait
    // for. A page requested during that window fails with ERR_CONTENT_LENGTH_MISMATCH.
    await new Promise<void>(resolve => setTimeout(resolve, 3000));
  }, []);

  const handleResetSession = useCallback(async (): Promise<void> => {
    await wipeWebViewSession();
    setUrl(baseUrl);
    setWebViewKey(prev => prev + 1);
  }, [baseUrl, wipeWebViewSession]);

  // Cloud sync: start heartbeat loop on mount, reload settings on config push
  useEffect(() => {
    DeviceControlService.registerWebViewCallbacks(
      () => webViewRef.current?.reload(),
      (_u: string) => {},
      () => currentWebViewUrlRef.current || url,
    );
    if (CLOUD_ENABLED) {
      CloudSyncService.retain();
      // Auto-enroll first if a Device Owner provisioning QR left us a token,
      // then start the heartbeat loop.
      (async () => {
        await CloudSyncService.consumePendingProvisioningEnrollment();
        CloudSyncService.start();
      })();
    }

    // Seed the signature so the first push compares against what is on screen now,
    // not against an empty string that would remount for nothing.
    readInjectedWebViewSettings()
      .then(value => { injectedWebViewSettingsRef.current = value; })
      .catch(() => {});

    const onConfigUpdated = CLOUD_ENABLED
      ? DeviceEventEmitter.addListener(CONFIG_UPDATED_EVENT, async () => {
          const previousMode = displayModeRef.current;
          const previousInjected = injectedWebViewSettingsRef.current;
          await loadSettings();

          // Storage already holds the pushed values by the time this event fires, so
          // this reads the new ones and compares them with what the mounted page was
          // built from. See injectedWebViewSettingsRef.
          const nextInjected = await readInjectedWebViewSettings();
          injectedWebViewSettingsRef.current = nextInjected;
          if (previousInjected && previousInjected !== nextInjected) {
            console.log('[KioskScreen] Injected WebView settings changed, remounting');
            setWebViewKey(k => k + 1);
          }

          // A pushed config that leaves external_app mode needs us back in front. The
          // launched app owns the screen and lives in its own task, so loadSettings()
          // alone only moves our state: the device then reports the new mode to the
          // cloud while still showing the other app, i.e. the dashboard is told
          // something that is not true. Same treatment the REST/MQTT setMode path got
          // in #209, including the guard so onResume does not relaunch what we just left.
          const nextMode = await StorageService.getDisplayMode();
          if (previousMode === 'external_app' && nextMode !== 'external_app') {
            await KioskModule.setBlockAutoRelaunch(true).catch(() => {});
            await KioskModule.bringToFront().catch(() => {});
          }
        })
      : null;

    const onForceUnenroll = CLOUD_ENABLED
      ? DeviceEventEmitter.addListener(FORCE_UNENROLL_EVENT, () => { loadSettings(); })
      : null;

    return () => {
      onConfigUpdated?.remove();
      onForceUnenroll?.remove();
      if (CLOUD_ENABLED) {
        CloudSyncService.release();
      }
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-brightness: pause when screensaver activates, resume when it deactivates
  useEffect(() => {
    const handleAutoBrightnessForScreensaver = async () => {
      // Skip if brightness management is disabled
      if (!brightnessManagementRef.current) return;
      // Skip if scheduled sleep is active (handled separately)
      if (isScheduledSleep || pageScreenOffRef.current) return;
      if (!autoBrightnessEnabled) return;
      // Skip when screensaver shows content (URL/video) unless user opted in to dim it
      if (isScreensaverActive && screensaverType !== 'dim' && !screensaverDimContent) return;
      // In external_app mode, bringToFront() brings FreeKiosk to the foreground before
      // the screensaver renders, so auto-brightness management applies normally.

      if (isScreensaverActive) {
        // Screensaver active: pause auto-brightness and apply screensaver brightness
        try {
          await AutoBrightnessModule.stopAutoBrightness();
          await applyScreensaverBrightness();
          console.log('[KioskScreen] Auto-brightness paused for screensaver');
        } catch (error) {
          console.error('[KioskScreen] Error pausing auto-brightness:', error);
        }
      } else {
        // Screensaver deactivated: the dim screensaver forced the brightness to
        // screensaverBrightness (often 0), which otherwise stays and leaves the
        // screen dark after the overlay is gone. Restore a visible level first,
        // then resume auto-brightness so it takes over from there.
        try {
          await setBrightnessLevel(defaultBrightness);
        } catch (error) {
          console.error('[KioskScreen] Error restoring brightness after screensaver:', error);
        }
        try {
          await AutoBrightnessModule.startAutoBrightness(
            autoBrightnessMin,
            autoBrightnessMax,
            autoBrightnessInterval,
            autoBrightnessOffset
          );
          console.log('[KioskScreen] Auto-brightness resumed after screensaver');
        } catch (error) {
          console.error('[KioskScreen] Error resuming auto-brightness:', error);
        }
      }
    };
    
    handleAutoBrightnessForScreensaver();
    // applyScreensaverBrightness is recreated every render; screensaverBrightness and
    // screensaverFadeMs cover what it reads
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isScreensaverActive, autoBrightnessEnabled, autoBrightnessMin, autoBrightnessMax, autoBrightnessOffset, autoBrightnessInterval, screensaverBrightness, screensaverFadeMs, isScheduledSleep, screensaverType, screensaverDimContent, displayMode, defaultBrightness]);

  // #135 — Dismiss the soft keyboard whenever the screensaver activates.
  // Keyboard.dismiss() (RN) only closes keyboards owned by RN TextInputs; a keyboard
  // raised by an <input> inside the WebView (e.g. a web login field in Force Numeric
  // mode) stays up because the screen never physically turns off in "Keep Screen On"
  // mode, so ACTION_SCREEN_OFF never fires. The native hideKeyboard() acts on the
  // activity window and closes it regardless of origin. Covers every activation path
  // (inactivity timer, motion pre-check, MQTT/REST screen off, scheduled sleep).
  useEffect(() => {
    if (isScreensaverActive) {
      Keyboard.dismiss();
      KioskModule.hideKeyboard?.().catch(() => {});
    }
  }, [isScreensaverActive]);

  // #177 — Pause WebView audio/video while the screensaver overlay is shown (the page keeps
  // running underneath, so a web radio would otherwise stay audible and uncontrollable), and
  // resume the renderer when it's dismissed. Opt-in (default on); WebView mode only.
  // webMediaPausedRef: the last call, handed to a WebView remounted meanwhile (webViewKey:
  // reload, REST/MQTT setUrl, URL planner) so its first page already starts paused.
  const webMediaPausedRef = useRef(false);
  const setWebMediaPaused = (paused: boolean) => {
    webMediaPausedRef.current = paused;
    if (paused) webViewRef.current?.pauseMedia();
    else webViewRef.current?.resumeMedia();
  };
  useEffect(() => {
    if (!pauseWebMediaWhenHidden || displayMode !== 'webview') return;
    setWebMediaPaused(isScreensaverActive);
  }, [isScreensaverActive, pauseWebMediaWhenHidden, displayMode]);

  // #177 — Pause WebView audio/video when the whole app is backgrounded (e.g. system screen
  // off when "Keep Screen On" is disabled — react-native-webview's onHostPause() is a no-op,
  // so media would keep playing). Resume on return, unless the screensaver is still showing.
  useEffect(() => {
    if (!pauseWebMediaWhenHidden || displayMode !== 'webview') return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        setWebMediaPaused(true);
      } else if (state === 'active' && !isScreensaverActiveRef.current) {
        setWebMediaPaused(false);
      }
    });
    return () => sub.remove();
  }, [pauseWebMediaWhenHidden, displayMode]);

  // Deactivate screensaver when the screen loses focus (navigating to Settings)
  // Only triggers cleanup on actual focus→blur transition (not when other deps change)
  useEffect(() => {
    const wasFocused = prevIsFocusedRef.current;
    prevIsFocusedRef.current = isFocused;

    // Only run cleanup when transitioning from focused → unfocused
    if (wasFocused && !isFocused) {
      if (isScreensaverActive) {
        console.log('[KioskScreen] Screen lost focus, disabling screensaver');
        setIsScreensaverActive(false);
      }
      if (isPreCheckingMotion) {
        console.log('[KioskScreen] Screen lost focus, stopping motion surveillance');
        setIsPreCheckingMotion(false);
      }
      clearTimer();
      setPageScreenOff(false);
      // Restore normal brightness (or restart auto-brightness)
      if (brightnessManagementRef.current) {
        (async () => {
          try {
            if (autoBrightnessEnabled) {
              await AutoBrightnessModule.startAutoBrightness(
                autoBrightnessMin,
                autoBrightnessMax,
                autoBrightnessInterval,
                autoBrightnessOffset
              );
            } else {
              await setBrightnessLevel(defaultBrightness);
            }
          } catch (error) {
            console.error('[KioskScreen] Error restoring brightness:', error);
          }
        })();
      }
    }
  }, [isFocused, isScreensaverActive, isPreCheckingMotion, defaultBrightness, autoBrightnessEnabled, autoBrightnessMin, autoBrightnessMax, autoBrightnessOffset, autoBrightnessInterval]);

  // API Service initialization - connect REST API to app controls
  useEffect(() => {
    ApiService.retain();
    const initApiService = async () => {
      await ApiService.initialize({
        onSetBrightness: async (value: number) => {
          try {
            // Skip if brightness management is disabled
            if (!brightnessManagementRef.current) {
              console.log('[API] Brightness management disabled, ignoring setBrightness');
              return;
            }
            // If auto-brightness is enabled, disable it first
            if (brightnessStateRef.current.autoBrightnessEnabled) {
              await AutoBrightnessModule.stopAutoBrightness();
              setAutoBrightnessEnabled(false);
              await StorageService.saveAutoBrightnessEnabled(false);
              console.log('[API] Auto-brightness disabled (manual brightness set)');
            }
            
            // API sends 0-100, RNBrightness needs 0-1
            const normalizedValue = value / 100;
            // #242: setDefaultBrightness, not setBrightnessLevel. This is a lasting
            // choice, so it has to reach the SharedPreferences mirror the wake paths
            // read and, where possible, Settings.System, or the next wake loses it.
            const systemWrite = await RNBrightness.setDefaultBrightness(normalizedValue);
            setDefaultBrightness(normalizedValue);
            setEffectiveBrightness(normalizedValue);
            // Persist to storage so Settings shows updated value
            await StorageService.saveDefaultBrightness(normalizedValue);
            console.log('[API] Brightness set to', value, systemWrite ? '(persisted system-wide)' : '(window override only)');
          } catch (error) {
            console.error('[API] Error setting brightness:', error);
          }
        },
        onScreensaverOn: async () => {
          setScreensaverEnabled(true);
          await StorageService.saveScreensaverEnabled(true);
          // #232: the Home Assistant switch mirrors screen.screensaverActive, and
          // screensaverOff deactivates a running screensaver, so ON has to show it now.
          // Enabling the setting alone only re-armed the inactivity timer, so the screen
          // went dark after the configured timeout instead of immediately, and the HA
          // toggle snapped back to OFF in the meantime.
          // Honoured even when keepScreenOn is off: an explicit remote command is not the
          // automatic inactivity path that the system's own sleep timer supersedes.
          Keyboard.dismiss();
          setIsScreensaverActive(true);
          console.log('[API] Screensaver ACTIVATED');
        },
        onScreensaverOff: async () => {
          setScreensaverEnabled(false);
          await StorageService.saveScreensaverEnabled(false);
          // If screensaver is currently active, deactivate it too
          setIsScreensaverActive(false);
          resetTimerRef.current();
          console.log('[API] Screensaver setting DISABLED');
        },
        onScreenOn: () => {
          console.log('[API] Screen ON');
          // Deactivate screensaver overlay immediately — covers both the case where the
          // screen was physically locked (onScreenStateChanged will also fire) and the case
          // where only the screensaver overlay was active (screen physically on, no lock event).
          setIsScreensaverActive(false);
          resetTimerRef.current();
          KioskModule.turnScreenOn()
            .then(() => endPageScreenOffRef.current())
            .catch((e: any) => console.warn('[API] turnScreenOn failed:', e));
        },
        onScreenOff: () => {
          console.log('[API] Screen OFF');
          KioskModule.turnScreenOff()
            .catch((e: any) => console.warn('[API] turnScreenOff failed:', e));
        },
        onWake: () => {
          setIsScreensaverActive(false);
          resetTimerRef.current();
          endPageScreenOffRef.current();
          console.log('[API] Wake');
        },
        onReload: () => {
          setWebViewKey(prev => prev + 1);
          console.log('[API] Reload triggered');
        },
        onSetUrl: async (newUrl: string) => {
          setUrl(newUrl);
          setBaseUrl(newUrl); // Update baseUrl so InactivityReturn uses the new URL as home
          // #231: in dashboard mode the grid is rendered INSTEAD of the WebView, and
          // loadSettings() forces the grid back on every focus, including the return from
          // the PIN screen. A remote URL then updated the state, and Home Assistant showed
          // it, while nothing on screen could display it: the WebView was not mounted at
          // all. Leaving the grid is part of honouring the command.
          setDashboardShowGrid(false);
          setWebViewKey(prev => prev + 1);
          // Persist to storage so Settings shows updated value
          await StorageService.saveUrl(newUrl);
          console.log('[API] URL set to', newUrl);
        },
        onTts: (text: string) => {
          // TTS is handled natively by HttpServerModule TextToSpeech
          console.log('[API] TTS request (handled natively):', text);
        },
        onSetVolume: async (value: number): Promise<boolean> => {
          try {
            if (!HttpServerModule?.setVolume) {
              return false;
            }

            const applied = await HttpServerModule.setVolume(value);

            if (applied !== true) {
              console.warn('[API] Volume change blocked by volume policy');
              return false;
            }

            console.log('[API] Volume set to', value);
            return true;
          } catch (error) {
            console.error('[API] Error setting volume:', error);
            return false;
          }
        },
        onRotationStart: () => {
          setUrlRotationEnabled(true);
          StorageService.saveUrlRotationEnabled(true);
          console.log('[API] URL Rotation started');
        },
        onRotationStop: () => {
          setUrlRotationEnabled(false);
          StorageService.saveUrlRotationEnabled(false);
          console.log('[API] URL Rotation stopped');
        },
        onToast: async (text: string) => {
          try {
            if (HttpServerModule?.showToast) {
              await HttpServerModule.showToast(text);
            }
            console.log('[API] Toast:', text);
          } catch (error) {
            console.error('[API] Error showing toast:', error);
          }
        },
        onLaunchApp: async (packageName: string) => {
          try {
            await AppLauncherModule.launchExternalApp(packageName);
            console.log('[API] Launched app:', packageName);
          } catch (error) {
            console.error('[API] Error launching app:', error);
          }
        },
        onExecuteJs: (code: string) => {
          // Append a unique comment to ensure React state change even if same code is sent twice
          jsExecuteCounterRef.current += 1;
          const uniqueCode = `${code}\n/* __fk_exec_${jsExecuteCounterRef.current}__ */`;
          setJsToExecute(uniqueCode);
          console.log('[API] Execute JS:', code.substring(0, 50));
        },
        onReboot: async () => {
          try {
            await KioskModule.reboot();
            console.log('[API] Reboot requested');
          } catch (error) {
            console.error('[API] Error rebooting:', error);
          }
        },
        onClearCache: () => {
          // Native side clears WebView cache/cookies/storage
          // JS side forces a full WebView reload by remounting
          if (webViewRef.current) {
            webViewRef.current.clearCache();
          }
          setWebViewKey(prev => prev + 1);
          console.log('[API] Cache cleared (native + WebView remount)');
        },
        onOpenSettings: () => {
          // Already on the PIN or settings screen: navigate() would pull a person in the
          // settings back to the PIN
          if (!navigation.isFocused()) return;
          console.log('[API] Open settings');
          // Same steps as the native navigateToPin event (5 taps over an external app)
          isNavigatingToPinRef.current = true;
          if (appLaunchTimeoutRef.current) {
            clearTimeout(appLaunchTimeoutRef.current);
            appLaunchTimeoutRef.current = null;
          }
          setIsScreensaverActive(false);
          OverlayServiceModule.stopOverlayService().catch(() => {});
          navigation.navigate('Pin');
        },
        onRemoteKey: async (key: string) => {
          try {
            await KioskModule.sendRemoteKey(key);
            console.log('[API] Remote key:', key);
          } catch (error) {
            console.error('[API] Error sending remote key:', error);
          }
        },
        onAutoBrightnessEnable: async (min: number, max: number, offset?: number) => {
          try {
            // Skip if brightness management is disabled
            if (!brightnessManagementRef.current) {
              console.log('[API] Brightness management disabled, ignoring autoBrightnessEnable');
              return;
            }
            // Convert from API 0-100 to internal 0-1
            const minNormalized = min / 100;
            const maxNormalized = max / 100;
            // Use API offset if provided, otherwise keep current setting
            const current = brightnessStateRef.current;
            const offsetNormalized = offset !== undefined ? offset / 100 : current.autoBrightnessOffset;
            
            setAutoBrightnessMin(minNormalized);
            setAutoBrightnessMax(maxNormalized);
            if (offset !== undefined) {
              setAutoBrightnessOffset(offsetNormalized);
            }
            setAutoBrightnessEnabled(true);
            
            // Save current manual brightness before enabling
            await StorageService.saveAutoBrightnessSavedManual(current.defaultBrightness);
            
            // Start auto-brightness
            await AutoBrightnessModule.startAutoBrightness(
              minNormalized,
              maxNormalized,
              current.autoBrightnessInterval,
              offsetNormalized
            );
            
            // Save settings
            await StorageService.saveAutoBrightnessEnabled(true);
            await StorageService.saveAutoBrightnessMin(minNormalized);
            await StorageService.saveAutoBrightnessMax(maxNormalized);
            if (offset !== undefined) {
              await StorageService.saveAutoBrightnessOffset(offsetNormalized);
            }
            
            console.log('[API] Auto-brightness enabled (min:', min, '%, max:', max, '%, offset:', offset !== undefined ? offset : 'unchanged', '%)');
          } catch (error) {
            console.error('[API] Error enabling auto-brightness:', error);
          }
        },
        onAutoBrightnessDisable: async () => {
          try {
            // Skip if brightness management is disabled
            if (!brightnessManagementRef.current) {
              console.log('[API] Brightness management disabled, ignoring autoBrightnessDisable');
              return;
            }
            await AutoBrightnessModule.stopAutoBrightness();
            setAutoBrightnessEnabled(false);

            // Restore saved manual brightness
            const savedBrightness = await StorageService.getAutoBrightnessSavedManual();
            if (savedBrightness !== null) {
              await setBrightnessLevel(savedBrightness);
              setDefaultBrightness(savedBrightness);
            }

            await StorageService.saveAutoBrightnessEnabled(false);
            console.log('[API] Auto-brightness disabled');
          } catch (error) {
            console.error('[API] Error disabling auto-brightness:', error);
          }
        },
        onCameraStreamStateChanged: (streaming: boolean) => {
          // Releases the camera for the stream, and picks detection back up afterwards
          console.log('[API] Camera stream active:', streaming);
          setCameraStreamActive(streaming);
        },
        onCameraStreamMotion: () => {
          // Same wake path as the regular detector: while a stream holds the camera, movement
          // is measured on its frames instead.
          if (!streamMotionAllowedRef.current) return;
          console.log('[API] Motion detected in camera stream');
          onMotionDetectedRef.current?.();
        },
        onSetMotionAlwaysOn: async (value: boolean) => {
          try {
            setMotionAlwaysOn(value);
            await StorageService.saveMqttMotionAlwaysOn(value);
            console.log('[API] Motion always-on set to', value);
          } catch (error) {
            console.error('[API] Error setting motion always-on:', error);
          }
        },
        // MQTT image publishing: the capture itself is done natively, we only persist the
        // setting changed from Home Assistant so it survives an app restart.
        onSetMqttImageAuto: async (stream: MqttImageStream, value: boolean) => {
          try {
            if (stream === 'screenshot') {
              await StorageService.saveMqttScreenshotAuto(value);
            } else {
              await StorageService.saveMqttCameraAuto(value);
            }
            console.log(`[API] MQTT ${stream} auto-publish set to`, value);
          } catch (error) {
            console.error('[API] Error setting MQTT image auto-publish:', error);
          }
        },
        onSetMqttImageInterval: async (stream: MqttImageStream, seconds: number) => {
          try {
            if (stream === 'screenshot') {
              await StorageService.saveMqttScreenshotInterval(seconds);
            } else {
              await StorageService.saveMqttCameraInterval(seconds);
            }
            console.log(`[API] MQTT ${stream} publish interval set to`, seconds);
          } catch (error) {
            console.error('[API] Error setting MQTT image interval:', error);
          }
        },
        onSetMode: async (mode: 'webview' | 'external_app' | 'media_player', target?: string) => {
          if (isNavigatingToPinRef.current) {
            console.log('[API] setMode ignored: navigateToPin in progress');
            return;
          }

          // Persist the requested mode (and its target), then re-run loadSettings(): the
          // same canonical setup path the app runs on every focus / return-from-settings.
          // Delegating here means every transition between ANY modes (webview, external_app,
          // media_player, including the dashboard and multi-app variants) is set up exactly
          // as a normal launch would, without duplicating the per-mode logic. Side effect:
          // the switch now persists across an app restart, like changing it in Settings.
          if (mode === 'webview') {
            await StorageService.saveDisplayMode('webview');
            if (target) {
              await StorageService.saveUrl(target);
            }
          } else if (mode === 'external_app') {
            if (target) {
              // Explicit package: single-app mode with that app.
              const isInstalled = await AppLauncherModule.isAppInstalled(target);
              if (!isInstalled) {
                console.warn('[API] setMode: app not installed:', target);
                return;
              }
              await StorageService.saveDisplayMode('external_app');
              await StorageService.saveExternalAppPackage(target);
              await StorageService.saveExternalAppMode('single');
            } else {
              // No package: restore the stored external-app config (e.g. multi-app grid).
              await StorageService.saveDisplayMode('external_app');
            }
          } else if (mode === 'media_player') {
            await StorageService.saveDisplayMode('media_player');
          } else {
            console.warn('[API] setMode: unknown mode:', mode);
            return;
          }

          // In external_app mode FreeKiosk is backgrounded behind the launched app, so bring
          // it forward first; loadSettings() then rebuilds the target mode (for external_app
          // it re-launches the app over us). No-op when already in the foreground.
          await KioskModule.bringToFront().catch(() => {});
          await loadSettings();
          console.log('[API] Switched to', mode, 'mode', target ?? '');
        },
      });
      
      // Settings sent over ADB must be in storage before the server and MQTT read them
      await applyPendingAdbConfig();

      // Auto-start the API server if enabled
      await ApiService.autoStart();

      // Auto-start MQTT client if enabled
      try {
        await ApiService.autoStartMqtt();
      } catch (e) {
        // Expected when MQTT is disabled or not configured
        console.log('ApiService: MQTT auto-start skipped:', (e as Error).message);
      }
    };

    initApiService();

    // MQTT background reconnection: check connection when app comes back to foreground
    const mqttAppStateSubscription = AppState.addEventListener('change', async (nextState) => {
      if (nextState === 'active') {
        try {
          const connected = await mqttClient.isConnected();
          if (!connected) {
            console.log('[KioskScreen] App returned to foreground, MQTT disconnected — reconnecting...');
            await ApiService.stopMqtt();
            await ApiService.autoStartMqtt();
          }
        } catch (e) {
          // MQTT not enabled or not configured, ignore
        }
      }
    });

    return () => {
      mqttAppStateSubscription.remove();
      ApiService.release();
    };
  }, []);

  // Listen for screen state changes from native (power button pressed)
  useEffect(() => {
    // Check initial screen state (only on mount)
    const checkInitialScreenState = async () => {
      try {
        if (KioskModule?.isScreenOn) {
          const isOn = await KioskModule.isScreenOn();
          console.log('[KioskScreen] Initial screen state:', isOn ? 'ON' : 'OFF');
          ApiService.updateStatus({ screenOn: isOn });
          setScreenOn(isOn);
        }
      } catch (error) {
        console.error('[KioskScreen] Error checking initial screen state:', error);
      }
    };

    checkInitialScreenState();

    const screenStateListener = DeviceEventEmitter.addListener(
      'onScreenStateChanged',
      (isScreenOn: boolean) => {
        // Defer to next tick to avoid CalledFromWrongThreadException
        // when react-native-screens manipulates views during commit on native thread
        setTimeout(() => {
          console.log('[KioskScreen] Screen state changed:', isScreenOn ? 'ON' : 'OFF');

          // Update API status with new screen state
          ApiService.updateStatus({
            screenOn: isScreenOn,
          });
          setScreenOn(isScreenOn);
          if (isScreenOn) endPageScreenOffRef.current();

          // If screen turned on, deactivate screensaver
          if (isScreenOn && isScreensaverActiveRef.current) {
            setIsScreensaverActive(false);
            resetTimerRef.current();
          }
        }, 0);
      }
    );

    return () => {
      screenStateListener.remove();
    };
  }, []);

  // Listen for volume changes from hardware buttons
  useEffect(() => {
    // Check initial volume
    const checkInitialVolume = async () => {
      try {
        if (HttpServerModule?.getVolume) {
          const currentVolume = await HttpServerModule.getVolume();
          console.log('[KioskScreen] Initial volume:', currentVolume);
          ApiService.updateStatus({ volume: currentVolume });
        }
      } catch (error) {
        console.error('[KioskScreen] Error checking initial volume:', error);
      }
    };
    
    checkInitialVolume();
    
    const volumeListener = DeviceEventEmitter.addListener(
      'onVolumeChanged',
      (volumePercent: number) => {
        console.log('[KioskScreen] Volume changed to:', volumePercent);
        
        // Update API status with new volume
        ApiService.updateStatus({
          volume: volumePercent,
        });
      }
    );

    return () => {
      volumeListener.remove();
    };
  }, []);

  // Update API status when relevant state changes
  useEffect(() => {
    ApiService.updateStatus({
      currentUrl: url,
      brightness: Math.round(effectiveBrightness * 100),
      screensaverActive: isScreensaverActive,
      kioskMode: true, // Always in kiosk mode when this screen is active
      canGoBack: false,
      loading: false,
      rotationEnabled: urlRotationEnabled,
      rotationUrls: urlRotationList,
      rotationInterval: Math.round(urlRotationInterval / 1000),
      rotationCurrentIndex: currentUrlIndex,
      autoBrightnessEnabled: autoBrightnessEnabled,
      // Stored as 0-1, reported as 0-100 like brightness (the native modules read integers)
      autoBrightnessMin: Math.round(autoBrightnessMin * 100),
      autoBrightnessMax: Math.round(autoBrightnessMax * 100),
      motionAlwaysOn: motionAlwaysOn,
      // Used by the stream-based motion detection, which takes over while a stream runs
      motionSensitivity: motionSensitivity,
    });
  }, [url, effectiveBrightness, isScreensaverActive, urlRotationEnabled, urlRotationList, urlRotationInterval, currentUrlIndex, autoBrightnessEnabled, autoBrightnessMin, autoBrightnessMax, motionAlwaysOn, motionSensitivity]);

  // #242: read back the brightness actually in effect, rather than reporting the target.
  // getBrightnessLevel() now answers with the window override when one is set and the
  // real system value otherwise. Refreshed on the transitions that used to produce the
  // mismatch: a new target, and the screensaver going on or off.
  //
  // Bounded on purpose: there is no brightness-changed broadcast on Android, so a change
  // made outside FreeKiosk between two of these transitions is still not picked up. A
  // poll would cost a wake-up every few seconds on a battery-powered kiosk for a value
  // that only moves when something asks it to.
  //
  // Read twice. When the screensaver goes off, the effect that restores the default
  // brightness runs at the same moment as this one, so the first read can still see the
  // screensaver's dim level: on a tablet /api/brightness answered 1 while the display was
  // back at 80 %. The second read, once the restore has landed, reports the real level.
  useEffect(() => {
    let cancelled = false;
    const readBack = async () => {
      try {
        const actual = await RNBrightness.getBrightnessLevel();
        if (!cancelled) {
          // Fall back to the target rather than to the 0.5 initialiser: on a device
          // where the native read fails we would otherwise report a flat 50% where the
          // old code at least reported what had been asked for.
          setEffectiveBrightness(typeof actual === 'number' ? actual : defaultBrightness);
        }
      } catch (error) {
        console.warn('[KioskScreen] Could not read effective brightness:', error);
        if (!cancelled) {
          setEffectiveBrightness(defaultBrightness);
        }
      }
    };
    readBack();
    const settled = setTimeout(readBack, BRIGHTNESS_READ_BACK_SETTLE_MS);
    return () => {
      cancelled = true;
      clearTimeout(settled);
    };
  }, [defaultBrightness, isScreensaverActive]);

  // Countdown timer effect (transparent - no UI)
  useEffect(() => {
    if (countdownActive && countdownSeconds > 0) {
      countdownTimerRef.current = setTimeout(() => {
        setCountdownSeconds(prev => prev - 1);
      }, 1000);
    } else if (countdownActive && countdownSeconds === 0) {
      // Countdown finished
      setCountdownActive(false);
      // Read fresh mode from ref (updated by loadSettings)
      if (externalAppModeRef.current === 'multi') {
        // Multi-app mode: return to grid (never relaunch a specific app)
        console.log('[KioskScreen] Countdown done (multi): returning to grid');
        setIsAppLaunched(false);
      } else {
        // Single-app mode: relaunch from storage to get current package
        StorageService.getExternalAppPackage().then(pkg => {
          if (pkg) {
            console.log('[KioskScreen] Countdown done (single): relaunching', pkg);
            launchExternalApp(pkg);
          }
        }).catch(e => console.error('[KioskScreen] Countdown relaunch error:', e));
      }
    }

    return () => {
      if (countdownTimerRef.current) {
        clearTimeout(countdownTimerRef.current);
      }
    };
  }, [countdownActive, countdownSeconds, externalAppPackage]);

  useEffect(() => {
    const unsubscribeFocus = navigation.addListener('focus', async () => {
      // HACK: Force AsyncStorage to check SharedPreferences migration
      // This triggers AsyncStorage to look for data in SharedPreferences and migrate it to SQLite
      try {
        await AsyncStorage.getItem('__force_init__');
      } catch (e) {}
      
      // Clear navigating-to-pin guard BEFORE loadSettings so that returning from
      // PIN/Settings causes loadSettings to proceed with the external app launch.
      // The guard's purpose (preventing a duplicate launch mid-5-tap-flow) is already
      // served: by the time KioskScreen gains focus again, the PIN flow is complete.
      isNavigatingToPinRef.current = false;

      await loadSettings();
      
      // Reload blocking overlays to ensure they stay active when returning from settings
      try {
        const blockingEnabled = await StorageService.getBlockingOverlaysEnabled();
        const blockingRegions = await StorageService.getBlockingOverlaysRegions();
        if (blockingEnabled) {
          await BlockingOverlayModule.applyConfiguration(true, blockingRegions);
          // Recalculate after a short delay to ensure correct dimensions
          setTimeout(async () => {
            try {
              await BlockingOverlayModule.updateOverlays();
              console.log('[KioskScreen] Blocking overlays reloaded on focus');
            } catch (e) {
              console.error('[KioskScreen] Failed to reload overlays:', e);
            }
          }, 300);
        }
      } catch (e) {
        console.error('[KioskScreen] Error reloading blocking overlays:', e);
      }
    });

    const unsubscribeBlur = navigation.addListener('blur', async () => {
      clearTimer();
      clearInactivityReturnTimer();
      setIsScreensaverActive(false);
      // Stop the scheduler interval to prevent sleep re-entry while on PIN/Settings
      if (screenSchedulerTimerRef.current) {
        clearInterval(screenSchedulerTimerRef.current);
        screenSchedulerTimerRef.current = null;
      }
      setIsScheduledSleep(false); // Reset scheduled sleep when leaving kiosk screen
      isScheduledSleepRef.current = false;
      ApiService.updateStatus({ scheduledSleep: false });
      DeviceControlService.setScheduledSleep(false);
      // Cancel any pending scheduler alarms
      KioskModule.cancelScheduledScreenAlarms().catch(() => {});
      // Brightness is intentionally not restored here

      // Disable blocking overlays when leaving the kiosk screen
      try {
        await BlockingOverlayModule.setEnabled(false);
      } catch (e) {
        // Silent fail
      }

      // Stop the native overlay service in WebView mode (if active for blocking overlays)
      try {
        await OverlayServiceModule.stopOverlayService();
      } catch (e) {
        // Silent fail - might not be running
      }
    });

    return () => {
      unsubscribeFocus();
      unsubscribeBlur();
    };
  }, [navigation]);

  // #180 — Tell native when the Kiosk screen is the active route, so the native
  // tap-to-settings fallback (MainActivity.dispatchTouchEvent) only counts taps
  // here and never while the user is inside Pin/Settings. Revert: delete this block.
  useFocusEffect(
    useCallback(() => {
      KioskModule.setKioskScreenActive?.(true).catch(() => {});
      return () => {
        KioskModule.setKioskScreenActive?.(false).catch(() => {});
      };
    }, [])
  );

  // Android TV has no touch screen: tell native when the screensaver is showing, so a remote key
  // wakes it (MainActivity.dispatchKeyEvent, which also keeps that key from reaching the page).
  // Native ignores this unless the device is a TV and this screen is in front.
  useEffect(() => {
    KioskModule.setScreensaverShowing?.(isScreensaverActive).catch(() => {});
    return () => {
      KioskModule.setScreensaverShowing?.(false).catch(() => {});
    };
  }, [isScreensaverActive]);

  useEffect(() => {
    // Don't apply manual brightness when auto-brightness is active
    if (autoBrightnessEnabled) return;
    // Don't apply if brightness management is disabled
    if (!brightnessManagementEnabled) return;
    // A screensaver stopped during scheduled sleep must not light the screen; the wake restores it
    if (isScheduledSleepRef.current || pageScreenOffRef.current) return;
    
    if (!isScreensaverActive) {
      (async () => {
        try {
          await setBrightnessLevel(defaultBrightness);
        } catch (error) {
          console.error('[KioskScreen] Error setting brightness:', error);
        }
      })();
    }
  }, [defaultBrightness, isScreensaverActive, autoBrightnessEnabled]);

  useEffect(() => {
    if (isScreensaverActive) {
      enableScreensaverEffects();
    } else {
      // Woken: stop a fade still in progress (wake paths that write a level stop it themselves)
      cancelBrightnessRamp();
    }
  }, [isScreensaverActive, screensaverBrightness, screensaverType, screensaverDimContent]);

  // Leaving the screen: no ramp may keep writing the brightness
  useEffect(() => cancelBrightnessRamp, []);

  // Fade the black dim layer in. Its cleanup resets it to transparent, so the next
  // activation starts from 0 instead of flashing black for a frame.
  // JS-driven on purpose: natively driven, the layer that has just mounted sometimes showed
  // the end value (fully black at full brightness) for a moment before fading in, and a fade
  // stopped early reported its value back after the reset, so the next one started there.
  useEffect(() => {
    if (!isScreensaverActive || screensaverType !== 'dim' || screensaverFadeMs <= 0) return;
    const fade = Animated.timing(screensaverFadeOpacity, {
      toValue: 1,
      duration: screensaverFadeMs,
      useNativeDriver: false,
    });
    fade.start();
    ignoreCameraMotionUntilRef.current = Date.now() + screensaverFadeMs + FADE_MOTION_SETTLE_MS;
    return () => {
      fade.stop();
      screensaverFadeOpacity.setValue(0);
      ignoreCameraMotionUntilRef.current = 0;
    };
  }, [isScreensaverActive, screensaverType, screensaverFadeMs, screensaverFadeOpacity]);

  // External App mode: bring FreeKiosk to foreground when screensaver activates so the full
  // screensaver (dim/URL/video) renders normally in React Native. On dismiss, re-launch the app.
  // #266: opt-in ("Keep the app in front", Dim style only). OverlayService lays a dimming
  // window over the external app instead, which stays in the foreground and does not
  // reload on wake. The first tap is absorbed by that window, so waking never presses
  // anything in the app. Falls back to bringToFront() when the overlay can't be shown
  // (service not running, no overlay permission).
  const wasExternalAppScreensaverRef = useRef(false);
  const dimOverExternalAppRef = useRef(false);
  useEffect(() => {
    if (displayMode !== 'external_app') return;
    if (!screensaverEnabled) return;
    if (isScreensaverActive) {
      if (screensaverKeepExternalApp && screensaverType === 'dim') {
        // -1 = FreeKiosk does not manage brightness: the overlay goes opaque black instead
        const level = brightnessManagementEnabled ? screensaverBrightness : -1;
        (async () => {
          const shown = await OverlayServiceModule.showDimOverlay?.(level).catch(() => false);
          if (shown) {
            dimOverExternalAppRef.current = true;
            // Woken while the call was in flight: take the overlay straight back down
            if (!isScreensaverActiveRef.current) {
              dimOverExternalAppRef.current = false;
              OverlayServiceModule.hideDimOverlay?.().catch(() => {});
            }
            return;
          }
          console.warn('[KioskScreen] Dim overlay unavailable, bringing FreeKiosk to front instead');
          if (!isScreensaverActiveRef.current) return;
          wasExternalAppScreensaverRef.current = true;
          KioskModule.bringToFront().catch(() => {});
        })();
        return;
      }
      wasExternalAppScreensaverRef.current = true;
      KioskModule.bringToFront().catch(() => {});
    } else if (dimOverExternalAppRef.current) {
      // The external app never left the foreground: nothing to relaunch
      dimOverExternalAppRef.current = false;
      OverlayServiceModule.hideDimOverlay?.().catch(() => {});
    } else if (wasExternalAppScreensaverRef.current) {
      wasExternalAppScreensaverRef.current = false;
      if (externalAppPackage) {
        launchExternalApp(externalAppPackage);
      }
    }
  }, [isScreensaverActive, screensaverEnabled, displayMode, externalAppPackage, screensaverKeepExternalApp, screensaverType, screensaverBrightness, brightnessManagementEnabled]);

  // isFocused: back from the PIN page (navigate, not reset) nothing else re-arms the timer
  useEffect(() => {
    if (screensaverEnabled && inactivityEnabled) {
      resetTimer();
    } else {
      clearTimer();
      setIsScreensaverActive(false);
    }
  }, [isFocused, screensaverEnabled, inactivityEnabled, inactivityDelay]);

  // URL Rotation effect
  useEffect(() => {
    // Clear any existing rotation timer
    if (urlRotationTimerRef.current) {
      clearTimeout(urlRotationTimerRef.current);
      urlRotationTimerRef.current = null;
    }
    
    // Only enable rotation in webview mode with valid URLs
    // AND when planner is not active (planner has priority)
    if (
      displayMode === 'webview' &&
      urlRotationEnabled &&
      !dashboardModeEnabled &&
      urlRotationList.length >= 2 &&
      urlRotationInterval >= 5000 &&
      !activeScheduledEvent // Don't rotate when planner event is active
    ) {
      // Set initial URL to first in list
      if (urlRotationList.length > 0 && currentUrlIndex === 0) {
        setUrl(urlRotationList[0]);
      }
      
      // A chain of timeouts rather than an interval: a tick that lands while someone is using
      // the page waits until the resume delay has passed, then a full interval (#235).
      const schedule = (delay: number) => {
        urlRotationTimerRef.current = setTimeout(tick, delay);
      };
      const tick = () => {
        if (urlRotationPauseOnTouch) {
          const sinceTouch = Date.now() - lastPageTouchRef.current;
          if (sinceTouch < urlRotationResumeDelay) {
            schedule(urlRotationResumeDelay - sinceTouch + urlRotationInterval);
            return;
          }
        }
        setCurrentUrlIndex(prevIndex => {
          const nextIndex = (prevIndex + 1) % urlRotationList.length;
          setUrl(urlRotationList[nextIndex]);
          return nextIndex;
        });
        schedule(urlRotationInterval);
      };
      schedule(urlRotationInterval);
    }

    return () => {
      if (urlRotationTimerRef.current) {
        clearTimeout(urlRotationTimerRef.current);
        urlRotationTimerRef.current = null;
      }
    };
  }, [displayMode, urlRotationEnabled, dashboardModeEnabled, urlRotationList, urlRotationInterval, activeScheduledEvent, urlRotationPauseOnTouch, urlRotationResumeDelay]);

  // URL Planner effect - checks every minute for scheduled events
  useEffect(() => {
    // Clear any existing planner timer
    if (urlPlannerTimerRef.current) {
      clearInterval(urlPlannerTimerRef.current);
      urlPlannerTimerRef.current = null;
    }
    
    if (displayMode !== 'webview' || !urlPlannerEnabled || urlPlannerEvents.length === 0) {
      setActiveScheduledEvent(null);
      return;
    }
    
    // Check for active event immediately
    const checkAndUpdateActiveEvent = () => {
      const activeEvent = getActiveEvent(urlPlannerEvents);
      const prevEvent = activeScheduledEventRef.current;

      if (activeEvent && activeEvent.id !== prevEvent?.id) {
        // New active event found — remount WebView to kill the previous session
        // (audio/JS from the old page would otherwise continue running in the background)
        activeScheduledEventRef.current = activeEvent;
        setActiveScheduledEvent(activeEvent);
        setUrl(activeEvent.url);
        setWebViewKey(k => k + 1);
        // In dashboard mode, switch from grid to webview for planner
        if (dashboardModeEnabled) {
          setDashboardShowGrid(false);
        }
      } else if (!activeEvent && prevEvent) {
        // No active event, but there was one before — remount WebView to kill the session
        activeScheduledEventRef.current = null;
        setActiveScheduledEvent(null);
        if (dashboardModeEnabled) {
          setDashboardShowGrid(true);
        } else if (!urlRotationEnabled || urlRotationList.length < 2) {
          // Restore base URL or let rotation take over
          setUrl(baseUrl);
          setWebViewKey(k => k + 1);
        }
      }
    };
    
    // Check immediately
    checkAndUpdateActiveEvent();
    
    // Check every minute for schedule changes
    urlPlannerTimerRef.current = setInterval(checkAndUpdateActiveEvent, 60000);
    
    return () => {
      if (urlPlannerTimerRef.current) {
        clearInterval(urlPlannerTimerRef.current);
        urlPlannerTimerRef.current = null;
      }
    };
  }, [displayMode, urlPlannerEnabled, urlPlannerEvents, baseUrl, urlRotationEnabled, urlRotationList.length, dashboardModeEnabled]);

  // ==================== Screen Sleep Scheduler ====================
  // Strategy:
  //   1. JS setInterval (30s) checks if we need to enter/exit sleep — handles ENTRY into sleep
  //   2. When entering sleep, schedule a native AlarmManager alarm for the wake time
  //   3. The AlarmManager fires a BroadcastReceiver that wakes the screen + sends JS event
  //   4. JS event listener handles restoring brightness/auto-brightness/state
  // This is necessary because lockNow() (Device Owner) suspends the JS thread,
  // so setInterval can't reliably fire for wake-up.

  // Helper: schedule the next native alarm for wake-up
  const scheduleNativeWakeAlarm = useCallback(async (activeRule: ScreenScheduleRule) => {
    const wakeDate = getNextWakeTime(activeRule, new Date());
    if (wakeDate) {
      try {
        await KioskModule.scheduleScreenWake(wakeDate.getTime());
        console.log(`[ScreenScheduler] Native wake alarm set for ${wakeDate.toLocaleTimeString()}`);
      } catch (error) {
        console.error('[ScreenScheduler] Failed to set native wake alarm:', error);
      }
    }
  }, []);

  // Helper: schedule the next native alarm for sleep
  const scheduleNativeSleepAlarm = useCallback(async (rules: ScreenScheduleRule[]) => {
    const nextSleep = getNextSleepTime(rules, new Date());
    if (nextSleep) {
      try {
        await KioskModule.scheduleScreenSleep(nextSleep.date.getTime());
        console.log(`[ScreenScheduler] Native sleep alarm set for ${nextSleep.date.toLocaleTimeString()}`);
      } catch (error) {
        console.error('[ScreenScheduler] Failed to set native sleep alarm:', error);
      }
    }
  }, []);

  // Helper: enter scheduled sleep mode
  const enterScheduledSleep = useCallback(async (activeRule: ScreenScheduleRule) => {
    console.log('[ScreenScheduler] Entering scheduled sleep');
    // Cancel any pending screensaver pre-check or inactivity timer to avoid
    // activating the screensaver on top of scheduled sleep.
    clearTimer();
    setIsScheduledSleep(true);
    isScheduledSleepRef.current = true;
    ApiService.updateStatus({ scheduledSleep: true });
    DeviceControlService.setScheduledSleep(true);

    try {
      // Stop auto-brightness if active
      if (brightnessManagementRef.current && autoBrightnessEnabled) {
        await AutoBrightnessModule.stopAutoBrightness();
      }
      // Schedule native alarm for wake-up BEFORE turning screen off
      await scheduleNativeWakeAlarm(activeRule);
      // Now turn screen off (Device Owner = lockNow, else brightness 0)
      await KioskModule.turnScreenOff();
      console.log('[ScreenScheduler] Screen turned OFF via native module');
    } catch (error) {
      console.warn('[ScreenScheduler] Native screen off failed, using brightness fallback:', error);
      if (brightnessManagementRef.current) {
        try {
          await setBrightnessLevel(0);
        } catch (e) {
          console.error('[ScreenScheduler] Brightness fallback also failed:', e);
        }
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoBrightnessEnabled, scheduleNativeWakeAlarm]);
  // Note: clearTimer is intentionally omitted — it is a stable useCallback([], []) reference
  // declared later in the file. Adding it to deps here would cause a "used before declaration" error.

  // Helper: exit scheduled sleep mode
  const exitScheduledSleep = useCallback(async () => {
    console.log('[ScreenScheduler] Exiting scheduled sleep — waking screen');
    setIsScheduledSleep(false);
    isScheduledSleepRef.current = false;
    setPageScreenOff(false);
    ApiService.updateStatus({ scheduledSleep: false });
    DeviceControlService.setScheduledSleep(false);
    resetTimer(); // Restart inactivity timer

    try {
      // Turn screen on via native (WakeLock + FLAG_KEEP_SCREEN_ON)
      await KioskModule.turnScreenOn();
      console.log('[ScreenScheduler] Screen turned ON via native module');
      // Restore brightness (only if app manages brightness)
      if (brightnessManagementRef.current) {
        if (autoBrightnessEnabled) {
          await AutoBrightnessModule.startAutoBrightness(autoBrightnessMin, autoBrightnessMax, autoBrightnessInterval, autoBrightnessOffset);
        } else {
          await setBrightnessLevel(defaultBrightness);
        }
      }
    } catch (error) {
      console.error('[ScreenScheduler] Error waking screen:', error);
      if (brightnessManagementRef.current) {
        try {
          await setBrightnessLevel(defaultBrightness);
        } catch (e) {
          console.error('[ScreenScheduler] Brightness restore also failed:', e);
        }
      }
    }

    // Schedule next sleep alarm
    if (screenSchedulerEnabled && screenSchedulerRules.length > 0) {
      await scheduleNativeSleepAlarm(screenSchedulerRules);
    }
  }, [autoBrightnessEnabled, autoBrightnessMin, autoBrightnessMax, autoBrightnessOffset, autoBrightnessInterval, defaultBrightness, screenSchedulerEnabled, screenSchedulerRules, scheduleNativeSleepAlarm]);

  // Listen for native alarm events (onScheduledWake / onScheduledSleep)
  useEffect(() => {
    if (!screenSchedulerEnabled) return;

    const wakeSubscription = DeviceEventEmitter.addListener('onScheduledWake', () => {
      // Defer to next tick to avoid CalledFromWrongThreadException
      // when react-native-screens manipulates views during commit on native thread
      setTimeout(() => {
        console.log('[ScreenScheduler] 📢 Native WAKE alarm received');
        if (isScheduledSleepRef.current) {
          exitScheduledSleep();
        }
      }, 0);
    });

    const sleepSubscription = DeviceEventEmitter.addListener('onScheduledSleep', () => {
      // Defer to next tick to avoid CalledFromWrongThreadException
      // when react-native-screens manipulates views during commit on native thread
      setTimeout(() => {
        console.log('[ScreenScheduler] 📢 Native SLEEP alarm received');
        if (!isScheduledSleepRef.current) {
          // In use when the sleep time came: the touch-wake timer puts it to sleep later
          if (screenSchedulerWakeOnTouchRef.current && isTouchWakeActive(getLastScheduleInteraction(), screenSchedulerWakeDurationRef.current, Date.now())) {
            console.log('[ScreenScheduler] Sleep deferred — the screen is in use');
            return;
          }
          const activeRule = getActiveSleepRule(screenSchedulerRules, new Date());
          if (activeRule) {
            enterScheduledSleep(activeRule);
          }
        }
      }, 0);
    });

    return () => {
      wakeSubscription.remove();
      sleepSubscription.remove();
    };
  }, [screenSchedulerEnabled, screenSchedulerRules, exitScheduledSleep, enterScheduledSleep]);

  // JS-side scheduler check (setInterval) — entry into sleep + backup for wake
  // IMPORTANT: We use isScheduledSleepRef.current (not the state variable) inside
  // checkScreenSchedule to avoid a feedback loop. If isScheduledSleep were in the
  // dependency array, every call to enterScheduledSleep/exitScheduledSleep would
  // re-trigger this effect and immediately re-evaluate, making it impossible to
  // wake the screen during a sleep window.
  useEffect(() => {
    // Clear any existing scheduler timer
    if (screenSchedulerTimerRef.current) {
      clearInterval(screenSchedulerTimerRef.current);
      screenSchedulerTimerRef.current = null;
    }

    if (!screenSchedulerEnabled || screenSchedulerRules.length === 0) {
      // Scheduler disabled — cancel any pending native alarms and wake if needed
      if (isScheduledSleepRef.current) {
        console.log('[ScreenScheduler] Scheduler disabled — waking screen');
        (async () => {
          try {
            await KioskModule.cancelScheduledScreenAlarms();
          } catch (e) { /* ignore */ }
          await exitScheduledSleep();
        })();
      } else {
        // Just cancel alarms in case any are pending
        KioskModule.cancelScheduledScreenAlarms().catch(() => {});
      }
      return;
    }

    const checkScreenSchedule = () => {
      const activeRule = getActiveSleepRule(screenSchedulerRules, new Date());
      const shouldSleep = activeRule !== null;

      if (shouldSleep && !isScheduledSleepRef.current) {
        // Someone is using the screen (a touch woke it, or the window began mid-use): stay
        // awake until it has been untouched for the wake duration
        if (screenSchedulerWakeOnTouchRef.current && isTouchWakeActive(getLastScheduleInteraction(), screenSchedulerWakeDurationRef.current, Date.now())) {
          return;
        }
        // Enter sleep — this is the primary entry path
        enterScheduledSleep(activeRule!);
      } else if (!shouldSleep && isScheduledSleepRef.current) {
        // Wake up — this is the backup path (JS timer still running, e.g., non-Device-Owner)
        // In Device Owner mode, the native alarm handles wake instead
        exitScheduledSleep();
      }
    };

    checkScreenScheduleRef.current = checkScreenSchedule;

    // Check immediately
    checkScreenSchedule();

    // Check every 30 seconds — serves as:
    //   - Primary entry into sleep (JS side, screen is still on so timer works)
    //   - Backup wake for non-Device-Owner mode (screen stays on, just dimmed)
    screenSchedulerTimerRef.current = setInterval(checkScreenSchedule, 30000);

    return () => {
      if (screenSchedulerTimerRef.current) {
        clearInterval(screenSchedulerTimerRef.current);
        screenSchedulerTimerRef.current = null;
      }
      if (touchWakeTimerRef.current) {
        clearTimeout(touchWakeTimerRef.current);
        touchWakeTimerRef.current = null;
      }
      checkScreenScheduleRef.current = () => {};
    };
  }, [screenSchedulerEnabled, screenSchedulerRules, enterScheduledSleep, exitScheduledSleep]);

  // Every interaction restarts the wake duration; when it runs out untouched, check the
  // schedule at once rather than at the next 30 s tick.
  const noteScheduleInteraction = useCallback(() => {
    markScheduleInteraction();
    if (touchWakeTimerRef.current) clearTimeout(touchWakeTimerRef.current);
    touchWakeTimerRef.current = setTimeout(() => {
      touchWakeTimerRef.current = null;
      checkScreenScheduleRef.current();
    }, screenSchedulerWakeDurationRef.current * 60_000 + 1000);
  }, []);


  useEffect(() => {
    // Event emitter for native events (MainActivity)
    const eventEmitter = new NativeEventEmitter(NativeModules.DeviceEventManagerModule);

    // Listen for app return events (fired from MainActivity.onResume)
    const appReturnedListener = eventEmitter.addListener(
      'onAppReturned',
      (event: any) => {
        // Set guard SYNCHRONOUSLY (before any setTimeout) to prevent race with loadSettings
        if (event?.voluntary) {
          isNavigatingToPinRef.current = true;
          // Cancel any pending relaunch timeout
          if (appLaunchTimeoutRef.current) {
            clearTimeout(appLaunchTimeoutRef.current);
            appLaunchTimeoutRef.current = null;
          }
        }
        // Defer UI work to next tick to avoid CalledFromWrongThreadException
        setTimeout(() => handleAppReturned(event), 0);
      }
    );

    // Listen for navigateToPin event (5-tap depuis overlay ou Volume Up)
    const navigateToPinListener = eventEmitter.addListener(
      'navigateToPin',
      () => {
        // Set guard SYNCHRONOUSLY to prevent race with loadSettings
        isNavigatingToPinRef.current = true;
        
        // Cancel any pending relaunch timeout (from AppState "Immediate mode")
        if (appLaunchTimeoutRef.current) {
          clearTimeout(appLaunchTimeoutRef.current);
          appLaunchTimeoutRef.current = null;
        }
        
        // Defer UI work to next tick to avoid CalledFromWrongThreadException
        setTimeout(() => {
          // Stop overlay service to prevent foreground monitor from relaunching
          OverlayServiceModule.stopOverlayService().catch(() => {});
          
          // The native flag is already set by OverlayService.returnToFreeKiosk()
          navigation.navigate('Pin');
        }, 0);
      }
    );

    // Reset inactivity timer when user taps on external app (event from OverlayService tap handler)
    const screensaverActivityListener = eventEmitter.addListener(
      'screensaverActivity',
      () => {
        if (displayMode === 'external_app') {
          resetTimer();
        }
      }
    );

    return () => {
      appReturnedListener.remove();
      navigateToPinListener.remove();
      screensaverActivityListener.remove();
      if (relaunchTimerRef.current) {
        clearTimeout(relaunchTimerRef.current);
      }
    };
  }, [autoRelaunchApp, displayMode, externalAppPackage, appCrashCount, navigation]);

  // Pending ADB config is written by MainActivity and moved into storage here. Both
  // loadSettings() and the API start-up (REST server, MQTT client) read settings on launch
  // and ran in parallel, so the API often read them before the config landed: a
  // rest_api_enabled or mqtt_broker_url sent over ADB only took effect on the next launch.
  // Whichever gets here first applies it; the other awaits the same run.
  const pendingAdbApplyRef = useRef<Promise<void> | null>(null);
  const applyPendingAdbConfig = (): Promise<void> => {
    if (!pendingAdbApplyRef.current) {
      pendingAdbApplyRef.current = applyPendingAdbConfigNow().finally(() => {
        pendingAdbApplyRef.current = null;
      });
    }
    return pendingAdbApplyRef.current;
  };

  const applyPendingAdbConfigNow = async (): Promise<void> => {
    try {
      const pendingConfig = await KioskModule.getPendingAdbConfig();
      if (pendingConfig) {
        console.log('[KioskScreen] Found pending ADB config, applying to AsyncStorage...');
        const AsyncStorage = (await import('@react-native-async-storage/async-storage')).default;
        const entries: [string, string][] = [];
        // Secrets that failed to reach secure storage. These used to be logged as
        // successes: the save returned false, the return value was thrown away, and the
        // line below said it had worked. On a device whose Keystore is broken (#258)
        // that cost the reporter hours, because the app, the settings screen and the
        // logs all agreed and only the MQTT broker disagreed.
        const failedSecrets: string[] = [];
        for (const [key, value] of Object.entries(pendingConfig)) {
          if (typeof value === 'string') {
            if (key === '@kiosk_pin') {
              // PIN must be saved to Keystore (not just AsyncStorage)
              if (await saveSecurePin(value)) {
                console.log('[KioskScreen] PIN saved to secure Keystore via pending ADB config');
              } else {
                failedSecrets.push('PIN');
                console.error('[KioskScreen] PIN could NOT be saved to secure storage (see #258)');
              }
            } else if (key === '@kiosk_rest_api_key') {
              // REST API key goes to the Keychain too (#325). Written to AsyncStorage it was
              // read only while the Keychain held no key, so an ADB rotation was ignored and
              // the new key stayed in plain text. saveSecureApiKey also clears that legacy copy.
              if (await saveSecureApiKey(value)) {
                console.log('[KioskScreen] REST API key saved to secure Keychain via pending ADB config');
              } else {
                failedSecrets.push('REST API key');
                console.error('[KioskScreen] REST API key could NOT be saved to secure storage (see #258)');
              }
            } else if (key === '@mqtt_password_pending') {
              // MQTT password must be saved to Keychain (not AsyncStorage)
              if (await saveSecureMqttPassword(value)) {
                console.log('[KioskScreen] MQTT password saved to secure Keychain via pending ADB config');
              } else {
                failedSecrets.push('MQTT password');
                console.error('[KioskScreen] MQTT password could NOT be saved to secure storage (see #258)');
              }
            } else {
              entries.push([key, value]);
            }
          }
        }
        if (entries.length > 0) {
          await AsyncStorage.multiSet(entries);
          console.log('[KioskScreen] Applied', entries.length, 'pending ADB config entries to AsyncStorage');
        }
        // Only discard the pending config once everything in it landed. Clearing it
        // unconditionally meant a failed save also threw away the value, so re-running
        // the same ADB command produced the same silent failure with nothing left to
        // retry from. Reported with the rest of #258.
        if (failedSecrets.length > 0) {
          console.error(
            `[KioskScreen] Keeping the pending ADB config: ${failedSecrets.join(', ')} ` +
            'could not be stored. Fix secure storage on this device and reboot, or set ' +
            'the value from the settings screen.',
          );
        } else {
          await KioskModule.clearPendingAdbConfig();
          console.log('[KioskScreen] Pending ADB config cleared');
        }
      }
    } catch (pendingError) {
      console.log('[KioskScreen] No pending ADB config or error:', pendingError);
    }
  };

  const loadSettings = async (): Promise<void> => {
    try {
      // Check for pending ADB config FIRST - apply to AsyncStorage before reading
      await applyPendingAdbConfig();

      // #312: the scheduled reboot alarm is native and reads storage itself. Re-arm it on
      // every load (start, back from the settings, cloud push, ADB config, mode switch) so
      // any change of the schedule, wherever it came from, reaches the alarm. Not awaited.
      armScheduledReboot();

      // Batch load ALL settings in a single multiGet call (1 bridge crossing instead of 50+)
      const settings = await StorageService.getAllSettings();
      const K = StorageService.KEYS;

      // Helper to parse values from the batch map
      const str = (key: string): string | null => settings.get(key) ?? null;
      const bool = (key: string, def: boolean): boolean => {
        const v = settings.get(key);
        if (v == null) return def;
        try { return JSON.parse(v); } catch { return def; }
      };
      const num = (key: string, def: number): number => {
        const v = settings.get(key);
        if (v == null) return def;
        const n = parseFloat(v);
        return isNaN(n) ? def : n;
      };
      const jsonParse = (key: string, def: unknown): unknown => {
        const v = settings.get(key);
        if (v == null) return def;
        try { return JSON.parse(v); } catch { return def; }
      };

      const savedUrl = str(K.URL);
      console.log('[KioskScreen] savedUrl:', savedUrl);
      const savedAutoReload = bool(K.AUTO_RELOAD, true);
      const savedPauseWebMediaWhenHidden = bool(K.PAUSE_WEB_MEDIA_WHEN_HIDDEN, true);
      const savedKioskEnabled = bool(K.KIOSK_ENABLED, false);
      const savedScreensaverEnabled = bool(K.SCREENSAVER_ENABLED, false);
      const savedDefaultBrightness = num(K.DEFAULT_BRIGHTNESS, 0.5);
      const savedScreensaverBrightness = num(K.SCREENSAVER_BRIGHTNESS, 0);
      const savedInactivityEnabled = bool(K.SCREENSAVER_INACTIVITY_ENABLED, true);
      const savedInactivityDelay = num(K.SCREENSAVER_INACTIVITY_DELAY, 600000);
      const savedMotionEnabled = bool(K.SCREENSAVER_MOTION_ENABLED, false);
      const savedMotionAlwaysOn = bool(K.MQTT_MOTION_ALWAYS_ON, false);
      const savedMotionCameraPosition = (str(K.MOTION_CAMERA_POSITION) ?? 'front') as 'front' | 'back';
      const savedMotionSensitivity = (str(K.SCREENSAVER_MOTION_SENSITIVITY) ?? 'medium') as 'low' | 'medium' | 'high';
      const savedMotionRequireFace = bool(K.SCREENSAVER_MOTION_REQUIRE_FACE, false);
      const savedProximityEnabled = bool(K.SCREENSAVER_PROXIMITY_ENABLED, false);
      // Coerce any unknown/legacy value (e.g. the removed 'off' type) back to
      // 'dim' so the screensaver still works instead of silently doing nothing.
      const rawScreensaverType = str(K.SCREENSAVER_TYPE);
      const savedScreensaverType: 'dim' | 'url' | 'video' =
        rawScreensaverType === 'url' || rawScreensaverType === 'video' ? rawScreensaverType : 'dim';
      const savedScreensaverUrl = str(K.SCREENSAVER_URL) ?? '';
      const savedScreensaverVideoItems = jsonParse(K.SCREENSAVER_VIDEO_ITEMS, []) as MediaItem[];
      const savedScreensaverVideoLoop = bool(K.SCREENSAVER_VIDEO_LOOP, true);
      const savedScreensaverKeepExternalApp = bool(K.SCREENSAVER_KEEP_EXTERNAL_APP, false);
      const savedScreensaverDimContent = bool(K.SCREENSAVER_DIM_CONTENT, false);
      const savedScreensaverFadeSeconds = num(K.SCREENSAVER_FADE_SECONDS, 0);
      const savedStatusBarEnabled = bool(K.STATUS_BAR_ENABLED, false);
      const savedStatusBarOnOverlay = bool(K.STATUS_BAR_ON_OVERLAY, true);
      const savedStatusBarOnReturn = bool(K.STATUS_BAR_ON_RETURN, true);
      const savedShowBattery = bool(K.STATUS_BAR_SHOW_BATTERY, true);
      const savedShowWifi = bool(K.STATUS_BAR_SHOW_WIFI, true);
      const savedShowBluetooth = bool(K.STATUS_BAR_SHOW_BLUETOOTH, true);
      const savedShowVolume = bool(K.STATUS_BAR_SHOW_VOLUME, true);
      const savedShowTime = bool(K.STATUS_BAR_SHOW_TIME, true);
      const savedStatusBarTheme = (str(K.STATUS_BAR_THEME) === 'light' ? 'light' : 'dark') as 'dark' | 'light';
      const savedDashboardNavButtonSize = num(K.DASHBOARD_NAV_BUTTON_SIZE, 18);

      // #239: this MUST be applied before the URL. It drives allowFileAccess,
      // allowFileAccessFromFileURLs, allowUniversalAccessFromFileURLs and the file://*
      // entry of originWhitelist. It used to be read 200 lines below, past five awaits,
      // and each await ends a React batch: the WebView therefore mounted with the file://
      // URL while the flag was still false, Chromium answered ERR_ACCESS_DENIED straight
      // away, and flipping the prop a few milliseconds later changed nothing since the page
      // had already failed and webViewKey had not moved.
      const savedPdfViewerEnabled = bool(K.PDF_VIEWER_ENABLED, false);
      if (savedPdfViewerEnabled !== pdfViewerEnabledRef.current) {
        // Those WebView settings only take effect for a page loaded after they are applied,
        // so a change has to remount it. At startup this runs in the same batch as setUrl
        // below, so it costs a key value, not a second load.
        setWebViewKey(k => k + 1);
      }
      pdfViewerEnabledRef.current = savedPdfViewerEnabled;
      setPdfViewerEnabled(savedPdfViewerEnabled);
      setWebNfcEnabled(bool(K.WEB_NFC_ENABLED, false));
      setAllowIntentLinks(bool(K.ALLOW_INTENT_LINKS, false));
      setFullyApiEnabled(bool(K.FULLY_API_ENABLED, false));

      if (savedUrl) setUrl(savedUrl);
      setAutoReload(savedAutoReload);
      setHideErrorUrl(bool(K.HIDE_ERROR_URL, false));
      setAlwaysLoadFromNetwork(bool(K.ALWAYS_LOAD_FROM_NETWORK, false));
      setPauseWebMediaWhenHidden(savedPauseWebMediaWhenHidden);
      // #205 — re-apply the opt-in 2-way audio (intercom) mode on each kiosk launch: the
      // native AudioRecordingCallback registration doesn't survive an app restart. No-op when off.
      try { NativeModules.AudioControlModule?.setIntercomMode(bool(K.INTERCOM_MODE, false)); } catch {}
      setScreensaverEnabled(savedScreensaverEnabled);
      
      // Broadcast that settings are loaded (for ADB config waiting)
      try {
        await KioskModule.broadcastSettingsLoaded();
      } catch (e) {
        // Silently fail if broadcast not needed
      }
      setDefaultBrightness(savedDefaultBrightness);
      setScreensaverBrightness(savedScreensaverBrightness);
      setInactivityEnabled(savedInactivityEnabled);
      setInactivityDelay(savedInactivityDelay);
      setMotionEnabled(savedMotionEnabled);
      setMotionAlwaysOn(savedMotionAlwaysOn);
      setMotionCameraPosition(savedMotionCameraPosition);
      setMotionSensitivity(savedMotionSensitivity);
      setMotionRequireFace(savedMotionRequireFace);
      setProximityEnabled(savedProximityEnabled);
      setScreensaverType(savedScreensaverType);
      setScreensaverUrl(savedScreensaverUrl);
      setScreensaverVideoItems(savedScreensaverVideoItems);
      setScreensaverVideoLoop(savedScreensaverVideoLoop);
      setScreensaverKeepExternalApp(savedScreensaverKeepExternalApp);
      setScreensaverDimContent(savedScreensaverDimContent);
      setScreensaverFadeSeconds(savedScreensaverFadeSeconds);
      setStatusBarEnabled(savedStatusBarEnabled);
      setStatusBarOnOverlay(savedStatusBarOnOverlay);
      setStatusBarOnReturn(savedStatusBarOnReturn);
      setShowBattery(savedShowBattery);
      setShowWifi(savedShowWifi);
      setShowBluetooth(savedShowBluetooth);
      setShowVolume(savedShowVolume);
      setShowTime(savedShowTime);
      setStatusBarTheme(savedStatusBarTheme);
      setDashboardNavButtonSize(savedDashboardNavButtonSize);

      // Load external app settings
      const savedDisplayMode = (str(K.DISPLAY_MODE) ?? 'webview') as 'webview' | 'external_app' | 'media_player';
      const savedExternalAppPackage = str(K.EXTERNAL_APP_PACKAGE);
      const savedAutoRelaunchApp = bool(K.AUTO_RELAUNCH_APP, false);
      console.log('[KioskScreen] savedDisplayMode:', savedDisplayMode, 'savedExternalAppPackage:', savedExternalAppPackage, 'savedAutoRelaunchApp:', savedAutoRelaunchApp);

      const savedBackButtonMode = str(K.BACK_BUTTON_MODE) ?? 'disabled';
      const savedBackButtonTimerDelay = num(K.BACK_BUTTON_TIMER_DELAY, 5);
      const savedKeyboardMode = str(K.KEYBOARD_MODE) ?? 'default';
      const savedAllowPowerButton = bool(K.ALLOW_POWER_BUTTON, true);
      const savedBlockFactoryReset = bool(K.BLOCK_FACTORY_RESET, false);
      const savedAllowNotifications = bool(K.ALLOW_NOTIFICATIONS, false);
      const savedAllowSystemInfo = bool(K.ALLOW_SYSTEM_INFO, false);

      setDisplayMode(savedDisplayMode);
      // URL and mode are both known from here: render the real content (#507).
      setSettingsLoaded(true);
      setExternalAppPackage(savedExternalAppPackage);
      setAutoRelaunchApp(savedAutoRelaunchApp);
      setBackButtonMode(savedBackButtonMode);
      setBackButtonTimerDelay(savedBackButtonTimerDelay);
      setKeyboardMode(savedKeyboardMode);
      // #189: not on a TV or behind an external app, where the setting is not offered.
      NativeModules.RotationControlModule?.setAppOrientation?.(
        savedDisplayMode === 'external_app' ? 'auto' : (str(K.SCREEN_ORIENTATION) ?? 'auto')
      )?.catch?.(() => {});
      setAllowPowerButton(savedAllowPowerButton);
      setAllowNotifications(savedAllowNotifications);

      // Reconcile factory-reset restriction with the stored toggle on every launch (#201),
      // independently of Lock Mode. No-op natively if not Device Owner.
      try {
        await KioskModule.setFactoryResetBlocked(savedBlockFactoryReset);
      } catch (error) {
        console.warn('[KioskScreen] setFactoryResetBlocked reconcile error (non-blocking):', error);
      }

      // Load managed apps
      const savedManagedApps = await StorageService.getManagedApps();
      setManagedApps(savedManagedApps);
      console.log('[KioskScreen] Loaded managed apps:', savedManagedApps.length);
      
      // Load external app sub-mode (single vs multi)
      const savedExternalAppMode = (str(K.EXTERNAL_APP_MODE) ?? 'single') as 'single' | 'multi';
      setExternalAppMode(savedExternalAppMode);
      setMultiAppAppearance(parseMultiAppAppearance(settings.get(K.MULTI_APP_APPEARANCE)));
      externalAppModeRef.current = savedExternalAppMode;
      console.log('[KioskScreen] External app mode:', savedExternalAppMode);
      
      // Load return button settings (for WebView mode)
      // Default must be false (invisible) to match StorageService.getOverlayButtonVisible()
      // and the Settings toggle. A `true` default here made the return button reappear in
      // WebView when the key was never explicitly saved, e.g. after an /api/mode switch from
      // external_app to webview (#209 tester report) even though Settings showed it as off.
      const savedReturnButtonVisible = bool(K.OVERLAY_BUTTON_VISIBLE, false);
      const savedReturnTapCount = num(K.RETURN_TAP_COUNT, 5);
      const savedReturnTapTimeout = num(K.RETURN_TAP_TIMEOUT, 1500);
      const savedReturnMode = str(K.RETURN_MODE) ?? 'tap_anywhere';
      const savedReturnButtonPosition = str(K.RETURN_BUTTON_POSITION) ?? 'bottom-right';
      setReturnButtonVisible(savedReturnButtonVisible);
      setReturnTapCount(savedReturnTapCount);
      setReturnTapTimeout(savedReturnTapTimeout);
      setReturnMode(savedReturnMode);
      setReturnButtonPosition(savedReturnButtonPosition);
      
      // Load URL Rotation settings
      const savedUrlRotationEnabled = bool(K.URL_ROTATION_ENABLED, false);
      const savedUrlRotationList = jsonParse(K.URL_ROTATION_LIST, []) as string[];
      const savedUrlRotationInterval = num(K.URL_ROTATION_INTERVAL, 30);
      setUrlRotationEnabled(savedUrlRotationEnabled);
      setUrlRotationList(savedUrlRotationList);
      setUrlRotationInterval(savedUrlRotationInterval * 1000); // Convert seconds to ms
      setUrlRotationPauseOnTouch(bool(K.URL_ROTATION_PAUSE_ON_TOUCH, false));
      setUrlRotationResumeDelay(Math.max(5, num(K.URL_ROTATION_RESUME_DELAY, 60)) * 1000);
      
      // Load URL Planner settings
      const savedUrlPlannerEnabled = bool(K.URL_PLANNER_ENABLED, false);
      const savedUrlPlannerEvents = jsonParse(K.URL_PLANNER_EVENTS, []) as ScheduledEvent[];
      setUrlPlannerEnabled(savedUrlPlannerEnabled);
      setUrlPlannerEvents(savedUrlPlannerEvents);
      
      // Load Dashboard settings
      const savedDashboardMode = bool(K.DASHBOARD_MODE_ENABLED, false);
      const savedDashboardTiles = jsonParse(K.DASHBOARD_TILES, []) as DashboardTile[];
      setDashboardModeEnabled(savedDashboardMode);
      setDashboardTiles(savedDashboardTiles);
      setDashboardIconSize(parseDashboardIconSize(str(K.DASHBOARD_ICON_SIZE)));
      setDashboardNavAutoHide(bool(K.DASHBOARD_NAV_AUTO_HIDE, false));
      setDashboardNavAutoHideSeconds(navAutoHideSeconds(num(K.DASHBOARD_NAV_AUTO_HIDE_SECONDS, 4)));
      setDashboardSwipeBetweenTiles(bool(K.DASHBOARD_SWIPE_BETWEEN_TILES, false));
      const savedKeepTilesLoaded = bool(K.DASHBOARD_KEEP_TILES_LOADED, false);
      setDashboardKeepTilesLoaded(savedKeepTilesLoaded);
      if (savedDashboardMode) {
        // Open on the start tile when one is set (and still exists), else on the grid. Same as
        // openDashboardTile, which can't be used here: it reads state this load is still setting.
        const ordered = [...savedDashboardTiles].sort((a, b) => a.order - b.order);
        const startId = str(K.DASHBOARD_START_TILE);
        const startIndex = startId ? ordered.findIndex(tile => tile.id === startId) : -1;
        if (startIndex >= 0) {
          const startTile = ordered[startIndex];
          dashboardTileIndexRef.current = startIndex;
          setActiveTileId(startTile.id);
          if (savedKeepTilesLoaded) {
            setKeptTileIds(prev => [...prev.filter(id => id !== startTile.id), startTile.id].slice(-MAX_KEPT_TILES));
          }
          setUrl(startTile.url);
          setDashboardShowGrid(false);
        } else {
          setDashboardShowGrid(true);
        }
      }

      // Store base URL for when planner/rotation is not active
      if (savedUrl) setBaseUrl(savedUrl);
      
      // Load WebView Back Button settings
      const savedWebViewBackButtonEnabled = bool(K.WEBVIEW_BACK_BUTTON_ENABLED, false);
      const savedWebViewBackButtonXPercent = num(K.WEBVIEW_BACK_BUTTON_X_PERCENT, 5);
      const savedWebViewBackButtonYPercent = num(K.WEBVIEW_BACK_BUTTON_Y_PERCENT, 50);
      setWebViewBackButtonEnabled(savedWebViewBackButtonEnabled);
      setWebViewBackButtonXPercent(savedWebViewBackButtonXPercent);
      setWebViewBackButtonYPercent(savedWebViewBackButtonYPercent);
      webViewBackKeyEnabledRef.current = bool(K.WEBVIEW_BACK_KEY_ENABLED, false);

      const savedRestartButtonEnabled = bool(K.RESTART_BUTTON_ENABLED, false);
      const savedRestartButtonLongPressSeconds = num(K.RESTART_BUTTON_LONG_PRESS_SECONDS, 5);
      setRestartButtonEnabled(savedRestartButtonEnabled);
      setRestartButtonLongPressSeconds(savedRestartButtonLongPressSeconds);
      
      // Load Auto-Brightness settings
      const savedAutoBrightnessEnabled = bool(K.AUTO_BRIGHTNESS_ENABLED, false);
      const savedAutoBrightnessMin = num(K.AUTO_BRIGHTNESS_MIN, 0.1);
      const savedAutoBrightnessMax = num(K.AUTO_BRIGHTNESS_MAX, 1.0);
      const savedAutoBrightnessOffset = num(K.AUTO_BRIGHTNESS_OFFSET, 0.0);
      const savedAutoBrightnessInterval = num(K.AUTO_BRIGHTNESS_UPDATE_INTERVAL, 1000);
      setAutoBrightnessEnabled(savedAutoBrightnessEnabled);
      setAutoBrightnessMin(savedAutoBrightnessMin);
      setAutoBrightnessMax(savedAutoBrightnessMax);
      setAutoBrightnessOffset(savedAutoBrightnessOffset);
      setAutoBrightnessInterval(savedAutoBrightnessInterval);
      
      // Load Brightness Management setting
      const savedBrightnessManagementEnabled = bool(K.BRIGHTNESS_MANAGEMENT_ENABLED, true);
      setBrightnessManagementEnabled(savedBrightnessManagementEnabled);
      brightnessManagementRef.current = savedBrightnessManagementEnabled;
      
      // Load Screen Sleep Scheduler settings
      const savedScreenSchedulerEnabled = bool(K.SCREEN_SCHEDULER_ENABLED, false);
      const savedScreenSchedulerRules = jsonParse(K.SCREEN_SCHEDULER_RULES, []) as ScreenScheduleRule[];
      const savedScreenSchedulerWakeOnTouch = bool(K.SCREEN_SCHEDULER_WAKE_ON_TOUCH, true);
      setScreenSchedulerEnabled(savedScreenSchedulerEnabled);
      setScreenSchedulerRules(savedScreenSchedulerRules);
      setScreenSchedulerWakeOnTouch(savedScreenSchedulerWakeOnTouch);
      screenSchedulerWakeDurationRef.current = parseWakeDurationMinutes(
        num(K.SCREEN_SCHEDULER_WAKE_DURATION, DEFAULT_WAKE_DURATION_MINUTES),
      );
      
      // Load Keep Screen On setting
      const savedKeepScreenOn = bool(K.KEEP_SCREEN_ON, true);
      setKeepScreenOn(savedKeepScreenOn);
      // Apply the flag natively
      try {
        await KioskModule.setKeepScreenOn(savedKeepScreenOn);
        console.log('[KioskScreen] Keep screen on:', savedKeepScreenOn);
      } catch (error) {
        console.error('[KioskScreen] Error setting keep screen on:', error);
      }

      // Load Auto Wake on Screen Off setting
      const savedAutoWakeOnScreenOff = bool(K.AUTO_WAKE_ON_SCREEN_OFF, false);
      try {
        await KioskModule.setAutoWakeOnScreenOff(savedAutoWakeOnScreenOff);
        console.log('[KioskScreen] Auto wake on screen off:', savedAutoWakeOnScreenOff);
      } catch (error) {
        console.error('[KioskScreen] Error setting auto wake on screen off:', error);
      }

      // Load Inactivity Return to Home settings
      const savedInactivityReturnEnabled = bool(K.INACTIVITY_RETURN_ENABLED, false);
      const savedInactivityReturnDelay = num(K.INACTIVITY_RETURN_DELAY, 60000);
      const savedInactivityReturnResetOnNav = bool(K.INACTIVITY_RETURN_RESET_ON_NAV, true);
      const savedInactivityReturnClearCache = bool(K.INACTIVITY_RETURN_CLEAR_CACHE, false);
      const savedInactivityReturnScrollTop = bool(K.INACTIVITY_RETURN_SCROLL_TOP, true);
      setInactivityReturnEnabled(savedInactivityReturnEnabled);
      setInactivityReturnDelay(savedInactivityReturnDelay);
      setInactivityReturnResetOnNav(savedInactivityReturnResetOnNav);
      setInactivityReturnClearCache(savedInactivityReturnClearCache);
      setInactivityReturnScrollTop(savedInactivityReturnScrollTop);
      
      // Load URL Filtering settings
      const savedUrlFilterEnabled = bool(K.URL_FILTER_ENABLED, false);
      const savedUrlFilterMode = str(K.URL_FILTER_MODE) || 'blacklist';
      const savedUrlFilterList = jsonParse(K.URL_FILTER_LIST, []) as string[];
      const savedUrlFilterShowFeedback = bool(K.URL_FILTER_SHOW_FEEDBACK, false);
      setUrlFilterEnabled(savedUrlFilterEnabled);
      setUrlFilterMode(savedUrlFilterMode as 'blacklist' | 'whitelist');
      setUrlFilterList(savedUrlFilterList);
      setUrlFilterShowFeedback(savedUrlFilterShowFeedback);

      // Load Lock Screen Quick Controls settings
      const savedEmergencyEnabled = bool(K.LOCKSCREEN_EMERGENCY_CALL_ENABLED, false);
      setLockscreenEmergencyEnabled(savedEmergencyEnabled);
      
      
      // Load Printing setting
      const savedWindowPrintEnabled = bool(K.WINDOW_PRINT_ENABLED, false);
      setWindowPrintEnabled(savedWindowPrintEnabled);
      const savedPrintPaperSize = str(K.PRINT_PAPER_SIZE) ?? 'A4';
      setPrintPaperSize(savedPrintPaperSize);
      setSilentPrintEnabled(bool(K.SILENT_PRINT_ENABLED, false));
      setSilentPrintWindowPrint(bool(K.SILENT_PRINT_WINDOW_PRINT, false));
      setEscPosWidthDots(num(K.ESC_POS_WIDTH_DOTS, 384));
      setEscPosCut(bool(K.ESC_POS_CUT, false));
      setEscPosFeedLines(num(K.ESC_POS_FEED_LINES, 0));
      setPrintOrigins(toPrintOrigins(jsonParse(K.PRINT_ORIGINS, null)));
      
      // Load WebView Zoom Level
      const savedZoomLevel = num(K.WEBVIEW_ZOOM_LEVEL, 100);
      setZoomLevel(savedZoomLevel);

      // Load WebView Zoom Mode (#188)
      const savedZoomMode = str(K.WEBVIEW_ZOOM_MODE) ?? 'standard';
      setZoomMode(savedZoomMode);

      // Load Disable User Zoom
      const savedDisableUserZoom = bool(K.DISABLE_USER_ZOOM, false);
      setDisableUserZoom(savedDisableUserZoom);
      setDisableOverscroll(bool(K.DISABLE_OVERSCROLL, false));
      setDarkWebViewBackground(bool(K.DARK_WEBVIEW_BACKGROUND, false));
      setPullToRefresh(bool(K.PULL_TO_REFRESH, false));
      setSessionResetButtonEnabled(bool(K.SESSION_RESET_BUTTON_ENABLED, false));

      // Load Custom User Agent
      const savedCustomUserAgent = str(K.CUSTOM_USER_AGENT) ?? '';
      setCustomUserAgent(savedCustomUserAgent);

      const savedBasicAuthUsername = str(K.HTTP_BASIC_AUTH_USERNAME) ?? '';
      // Without a username the password is never sent (see basicAuthCredential), and a
      // Keystore read is slow on cheap devices and throws on broken ones (#258).
      const savedBasicAuthPassword = savedBasicAuthUsername ? await getSecureBasicAuthPassword() : '';
      setBasicAuthUsername(savedBasicAuthUsername);
      setBasicAuthPassword(savedBasicAuthPassword);
      
      // Load Media Player settings
      if (savedDisplayMode === 'media_player') {
        // A playlist assigned by FreeKiosk Cloud replaces the list set on the device
        const cloudPlaylist = await SignagePlaylist.getActive();
        const mpItems = cloudPlaylist
          ? cloudPlaylist.items
          : (jsonParse(K.MEDIA_PLAYER_ITEMS, []) as MediaItem[]);
        const mpAutoPlay = bool(K.MEDIA_PLAYER_AUTOPLAY, true);
        const mpLoop = bool(K.MEDIA_PLAYER_LOOP, true);
        const mpShuffle = bool(K.MEDIA_PLAYER_SHUFFLE, false);
        const mpImageDuration = num(K.MEDIA_PLAYER_IMAGE_DURATION, 10);
        const mpShowControls = bool(K.MEDIA_PLAYER_SHOW_CONTROLS, false);
        const mpFitMode = (str(K.MEDIA_PLAYER_FIT_MODE) ?? 'contain') as MediaFitMode;
        const mpBgColor = str(K.MEDIA_PLAYER_BG_COLOR) ?? '#000000';
        const mpBlurFill = bool(K.MEDIA_PLAYER_BLUR_FILL, false) === true;
        const mpTransition = bool(K.MEDIA_PLAYER_TRANSITION, true);
        const mpTransitionDuration = num(K.MEDIA_PLAYER_TRANSITION_DURATION, 500);
        const mpMute = bool(K.MEDIA_PLAYER_MUTE, false);
        const mpCache = bool(K.MEDIA_PLAYER_CACHE, defaultMediaCacheEnabled());
        const mpUnattended = bool(K.MEDIA_PLAYER_UNATTENDED, defaultMediaUnattended());
        const mpCacheLimitMb = num(K.MEDIA_PLAYER_CACHE_LIMIT_MB, DEFAULT_MEDIA_CACHE_LIMIT_MB);
        setMediaPlayerItems(mpItems);
        setSignagePrefetch(cloudPlaylist?.prefetch ?? []);
        setSignageScheduled(!!cloudPlaylist?.scheduled);
        signageActiveIdRef.current = cloudPlaylist ? cloudPlaylist.id : null;
        setSignageManaged(!!cloudPlaylist);
        setMediaPlayerAutoPlay(mpAutoPlay);
        setMediaPlayerLoop(mpLoop);
        setMediaPlayerShuffle(mpShuffle);
        setMediaPlayerImageDuration(mpImageDuration);
        setMediaPlayerShowControls(mpShowControls);
        setMediaPlayerFitMode(mpFitMode);
        setMediaPlayerBgColor(mpBgColor);
        setMediaPlayerBlurFill(mpBlurFill);
        setMediaPlayerTransition(mpTransition);
        setMediaPlayerTransitionDuration(mpTransitionDuration);
        setMediaPlayerMute(mpMute);
        setMediaPlayerCache(mpCache);
        setMediaPlayerUnattended(mpUnattended);
        setMediaPlayerCacheLimitMb(mpCacheLimitMb);
        console.log('[KioskScreen] Media player loaded:', mpItems.length, 'items');
      }

      // Start auto-brightness if enabled (only in webview/media_player mode and when app manages brightness)
      if (savedBrightnessManagementEnabled && savedAutoBrightnessEnabled && (savedDisplayMode === 'webview' || savedDisplayMode === 'media_player')) {
        try {
          await AutoBrightnessModule.startAutoBrightness(
            savedAutoBrightnessMin,
            savedAutoBrightnessMax,
            savedAutoBrightnessInterval,
            savedAutoBrightnessOffset
          );
          console.log('[KioskScreen] Auto-brightness started');
        } catch (error) {
          console.error('[KioskScreen] Failed to start auto-brightness:', error);
        }
      }
      
      // If brightness management is disabled, reset to system brightness
      if (!savedBrightnessManagementEnabled) {
        try {
          await AutoBrightnessModule.resetToSystemBrightness();
          console.log('[KioskScreen] Brightness management disabled, reset to system brightness');
        } catch (error) {
          console.error('[KioskScreen] Failed to reset to system brightness:', error);
        }
      }
      
      // Load and apply Blocking Overlays settings
      const savedBlockingOverlaysEnabled = await StorageService.getBlockingOverlaysEnabled();
      const savedBlockingOverlaysRegions = await StorageService.getBlockingOverlaysRegions();
      
      let blockingOverlaysActive = false;
      if (savedBlockingOverlaysEnabled) {
        await BlockingOverlayModule.applyConfiguration(true, savedBlockingOverlaysRegions);
        blockingOverlaysActive = true;
        
        // Recalculate overlays after a short delay to ensure screen dimensions are correct
        // This fixes issues at boot where dimensions might not be immediately available
        setTimeout(async () => {
          try {
            await BlockingOverlayModule.updateOverlays();
            console.log('[KioskScreen] Blocking overlays recalculated after boot delay');
          } catch (e) {
            console.error('[KioskScreen] Failed to recalculate overlays:', e);
          }
        }, 1000);
      } else {
        await BlockingOverlayModule.setEnabled(false);
      }
      
      // WebView mode: 5-tap detection is handled via onUserInteraction callback
      // No need for native overlay, stop it if running
      if (savedDisplayMode === 'webview') {
        try {
          await OverlayServiceModule.stopOverlayService();
        } catch (e) {
          // Silent fail - might not be running
        }
        // Stop background monitor — it's only relevant in external_app mode
        try {
          await AppLauncherModule.stopBackgroundMonitor();
          console.log('[KioskScreen] Background monitor stopped (not in external_app mode)');
        } catch (e) {
          // Silent fail
        }
      }

      if (savedKioskEnabled) {
        try {
          // Pass external app package so it gets added to whitelist
          const packageToWhitelist = savedDisplayMode === 'external_app' && savedExternalAppPackage ? savedExternalAppPackage : undefined;
          await KioskModule.startLockTask(packageToWhitelist, savedAllowPowerButton, savedAllowNotifications, savedAllowSystemInfo, savedEmergencyEnabled);
        } catch {
          // Silent fail
        }
      } else {
        try {
          await KioskModule.stopLockTask();
        } catch {
          // Silent fail
        }
      }

      // Launch external app if in external_app mode
      console.log('[KioskScreen] Checking external app launch: displayMode=' + savedDisplayMode + ', package=' + savedExternalAppPackage + ', mode=' + savedExternalAppMode);
      
      // CRITICAL: If navigateToPin is in progress (5-tap), do NOT launch external app.
      // loadSettings runs async and can reach this point after the navigateToPin event
      // has already started navigating to the PIN screen.
      if (isNavigatingToPinRef.current) {
        console.log('[KioskScreen] Skipping external app launch (navigateToPin in progress)');
        return;
      }
      
      // Start keep-alive background monitor for any mode that has keepAlive apps configured
      if (savedDisplayMode === 'webview') {
        try {
          await AppLauncherModule.startBackgroundMonitor();
          console.log('[KioskScreen] Background monitor started for webview mode (will auto-stop if no keep-alive apps)');
        } catch (e) {
          console.warn('[KioskScreen] Failed to start background monitor:', e);
        }
      }

      if (savedDisplayMode === 'external_app') {
        // Launch managed apps with launchOnBoot=true — only once per app session.
        // Calling this on every loadSettings() (e.g. return from Settings) would
        // launch boot apps again, bring Velocity to foreground, then bringFreeKioskToFront
        // would trigger onResume() fast-path → double-launch loop (#launchOnBoot-loop).
        if (!bootAppsLaunchedRef.current) {
          bootAppsLaunchedRef.current = true;
          // Start OverlayService BEFORE launching boot apps so kiosk protection is
          // active from the moment the boot app appears in foreground — preventing
          // the user from navigating outside authorized apps during the launch window.
          // Only for single-app mode; multi-app grid has its own protection.
          if (savedExternalAppMode === 'single' && savedExternalAppPackage) {
            try {
              await OverlayServiceModule.startOverlayService(
                savedReturnTapCount, savedReturnTapTimeout, savedReturnMode,
                savedReturnButtonPosition, savedExternalAppPackage,
                autoRelaunchApp, allowNotifications
              );
            } catch (e) {
              console.warn('[KioskScreen] Failed to pre-start overlay before boot apps:', e);
            }
          }
          try {
            const bootCount = await AppLauncherModule.launchBootApps();
            if (bootCount > 0) {
              console.log(`[KioskScreen] Launched ${bootCount} boot app(s)`);
              // Give boot apps time to initialize before the primary app is overlaid
              await new Promise<void>(resolve => setTimeout(resolve, 3000));
            }
          } catch (e) {
            console.warn('[KioskScreen] Failed to launch boot apps:', e);
          }
        }

        // Start keep-alive background monitor if any managed app has keepAlive=true
        try {
          await AppLauncherModule.startBackgroundMonitor();
          console.log('[KioskScreen] Background monitor started (will auto-stop if no keep-alive apps)');
        } catch (e) {
          console.warn('[KioskScreen] Failed to start background monitor:', e);
        }

        if (savedExternalAppMode === 'single' && savedExternalAppPackage) {
          // Single app mode: auto-launch the primary app (classic behavior)
          // Sync test mode and back button mode to native SharedPrefs before starting overlay
          const savedTestMode = bool(K.EXTERNAL_APP_TEST_MODE, true);
          const savedBackBtnMode = str(K.BACK_BUTTON_MODE) || 'test';
          try {
            await OverlayServiceModule.setTestMode(savedTestMode);
            console.log('[KioskScreen] Test mode synced to native:', savedTestMode);
          } catch (e) {
            console.warn('[KioskScreen] Failed to sync test mode:', e);
          }
          try {
            await OverlayServiceModule.setBackButtonMode(savedBackBtnMode);
            console.log('[KioskScreen] Back button mode synced to native:', savedBackBtnMode);
          } catch (e) {
            console.warn('[KioskScreen] Failed to sync back button mode:', e);
          }
          // FINAL CHECK: verify native blockAutoRelaunch flag right before launch.
          // This catches the race condition where 5-tap sets the flag AFTER our
          // earlier isNavigatingToPinRef check but BEFORE we reach this line.
          // The native flag is set synchronously by OverlayService.returnToFreeKiosk()
          // before startActivity, so it's always set by the time we get here.
          const blockBeforeLaunch = await KioskModule.shouldBlockAutoRelaunch();
          if (blockBeforeLaunch || isNavigatingToPinRef.current) {
            console.log('[KioskScreen] Skipping external app launch (blockAutoRelaunch=' + blockBeforeLaunch + ', navigatingToPin=' + isNavigatingToPinRef.current + ')');
            if (blockBeforeLaunch) {
              await KioskModule.clearBlockAutoRelaunch();
            }
            return;
          }
          console.log('[KioskScreen] Launching external app:', savedExternalAppPackage);
          await launchExternalApp(savedExternalAppPackage, savedReturnTapCount, savedReturnTapTimeout, savedReturnMode, savedReturnButtonPosition);
        } else if (savedExternalAppMode === 'multi') {
          // Multi-app mode: sync overlay settings for when user launches an app from grid
          const savedTestMode = bool(K.EXTERNAL_APP_TEST_MODE, true);
          const savedBackBtnMode = str(K.BACK_BUTTON_MODE) || 'test';
          try {
            await OverlayServiceModule.setTestMode(savedTestMode);
            await OverlayServiceModule.setBackButtonMode(savedBackBtnMode);
          } catch (e) {
            console.warn('[KioskScreen] Failed to sync overlay settings for multi-app:', e);
          }

          // If only one app is visible on the home screen, skip the grid and automatically launch it
          const homeScreenApps = savedManagedApps.filter(app => app.showOnHomeScreen);
          if (homeScreenApps.length === 1) {
            const soleApp = homeScreenApps[0];
            console.log('[KioskScreen] Multi-app mode with single home screen app - launching:', soleApp.packageName);
            const blockBeforeLaunch = await KioskModule.shouldBlockAutoRelaunch();
            if (blockBeforeLaunch || isNavigatingToPinRef.current) {
              console.log('[KioskScreen] Skipping auto-launch (blockAutoRelaunch=' + blockBeforeLaunch + ', navigatingToPin=' + isNavigatingToPinRef.current + ')');
              if (blockBeforeLaunch) {
                await KioskModule.clearBlockAutoRelaunch();
              }
              return;
            }
            await launchExternalApp(soleApp.packageName, savedReturnTapCount, savedReturnTapTimeout, savedReturnMode, savedReturnButtonPosition);
          } else {
            console.log('[KioskScreen] Multi-app mode: showing app grid (' + homeScreenApps.length + ' apps)');
          }
        }
      } else {
        console.log('[KioskScreen] NOT launching external app - displayMode:', savedDisplayMode, 'package:', savedExternalAppPackage);
      }
    } catch (error) {
      console.error('[KioskScreen] loadSettings error:', error);
      // Never stay on the blank placeholder: show whatever state we have.
      setSettingsLoaded(true);
    }
  };

  // #190 — Body of the inactivity expiry: optional motion pre-check, then activate the
  // screensaver. Extracted so it can be triggered by either the JS setTimeout (WebView/
  // media modes) or the native inactivity event (External App mode, where RN freezes JS
  // timers while FreeKiosk is backgrounded behind the external app).
  const triggerScreensaverTimeout = useCallback(() => {
    if (isScheduledSleep) return;
    if (!(screensaverEnabled && inactivityEnabled)) return;
    // A playlist from the cloud is on: inactivity is its normal state, not a reason to cover it (a
    // sleep schedule, a command or the schedule's own blank screen still can)
    if (signageManaged && displayMode === 'media_player') return;
    // #190 — No motion pre-check in External App mode: FreeKiosk is backgrounded there,
    // so the 10s pre-check setTimeout below is frozen by RN (the exact timer freeze the
    // native countdown works around) and the screensaver never activated. The camera
    // can't capture from the background anyway, so the pre-check could never see motion.
    // Activate directly; wake-on-motion still works once the screensaver has brought
    // FreeKiosk back to the foreground.
    if (motionEnabled && displayMode !== 'external_app') {
      console.log('[KioskScreen] Inactivity expired — starting motion pre-check');
      setIsPreCheckingMotion(true);
      // Pre-check window; if no motion is detected within it, activate the screensaver
      preCheckTimerRef.current = setTimeout(() => {
        console.log(`[KioskScreen] No motion detected after ${MOTION_PRE_CHECK_DELAY_MS}ms — activating screensaver`);
        Keyboard.dismiss();
        setIsScreensaverActive(true);
        setIsPreCheckingMotion(false);
      }, MOTION_PRE_CHECK_DELAY_MS);
    } else {
      Keyboard.dismiss();
      setIsScreensaverActive(true);
    }
  }, [isScheduledSleep, screensaverEnabled, inactivityEnabled, motionEnabled, displayMode, signageManaged]);

  const resetTimer = () => {
    clearTimer();
    // Don't start inactivity timer if screen is in scheduled sleep
    if (isScheduledSleep) return;
    // External App mode: RN freezes JS timers while FreeKiosk is backgrounded, so the
    // native countdown in OverlayService drives screensaver activation instead. #190
    if (displayMode === 'external_app') return;
    // PIN or Settings in front: the click that follows the last tap of the N-tap sequence
    // arrives after the navigation, and would start a screensaver that dims the PIN page.
    // navigation.isFocused() rather than isFocused: it is current before the next render.
    if (!navigation.isFocused()) return;
    if (screensaverEnabled && inactivityEnabled) {
      timerRef.current = setTimeout(() => {
        triggerScreensaverTimeout();
      }, inactivityDelay);
    }
  };
  resetTimerRef.current = resetTimer;

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (preCheckTimerRef.current) {
      clearTimeout(preCheckTimerRef.current);
      preCheckTimerRef.current = null;
    }
    setIsPreCheckingMotion(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // only refs and stable setState — safe to omit

  // Leaving through Settings unmounts this screen (navigation.reset): a timer left running
  // would fire on the dead instance
  useEffect(() => clearTimer, [clearTimer]);

  // #190 — External App mode: drive the inactivity countdown natively, since the JS
  // setTimeout is frozen while FreeKiosk is backgrounded behind the external app. The
  // native timer (OverlayService) re-arms on every tap and emits `inactivityExpiredNative`.
  // Re-armed whenever the screensaver is dismissed (isScreensaverActive → false); disarmed
  // during the motion pre-check, while the screensaver is active, or during scheduled sleep
  // so it can never double-fire. Only touches the overlay service in external_app mode.
  useEffect(() => {
    if (displayMode !== 'external_app') return;
    const enabled =
      screensaverEnabled && inactivityEnabled &&
      !isScreensaverActive && !isPreCheckingMotion && !isScheduledSleep;
    OverlayServiceModule.updateInactivityConfig?.(inactivityDelay, enabled).catch(() => {});
  }, [displayMode, screensaverEnabled, inactivityEnabled, inactivityDelay, isScreensaverActive, isPreCheckingMotion, isScheduledSleep]);

  // #190 — Native inactivity countdown expired (External App mode) → run the same
  // screensaver-activation path the JS timer would have run.
  useEffect(() => {
    const emitter = new NativeEventEmitter(NativeModules.DeviceEventManagerModule);
    const sub = emitter.addListener('inactivityExpiredNative', () => {
      if (displayMode !== 'external_app') return;
      console.log('[KioskScreen] Native inactivity event received — triggering screensaver');
      triggerScreensaverTimeout();
    });
    return () => sub.remove();
  }, [displayMode, triggerScreensaverTimeout]);

  // ==================== Inactivity Return to Home ====================
  // Simple approach: use a single ref for the "last user interaction" timestamp
  // A single useEffect manages the timer based on all relevant state
  const lastUserInteractionRef = useRef<number>(Date.now());
  // #475: a tap on the page since the session was last wiped. On the start page, "Clear
  // Cache on Return" wipes only after someone has used it (a login form can sit on the
  // start address), rather than reloading an untouched page every time the delay runs out.
  // Taps only: scrolls and navigations are also reported by the page itself.
  const tappedSinceSessionWipeRef = useRef<boolean>(false);

  const clearInactivityReturnTimer = useCallback(() => {
    if (inactivityReturnTimerRef.current) {
      clearTimeout(inactivityReturnTimerRef.current);
      inactivityReturnTimerRef.current = null;
    }
  }, []);

  // Mark user interaction timestamp (called from onUserInteraction)
  const markUserInteraction = useCallback(() => {
    lastUserInteractionRef.current = Date.now();
  }, []);

  // #198 — WebView renderer process died (white screen). Force a full remount of the
  // WebView (new native instance, as Android requires after onRenderProcessGone). A
  // crash-loop guard backs off to a delayed remount if the renderer dies repeatedly in
  // quick succession, so a page that crashes on every load can't pin the CPU.
  const handleWebViewRenderProcessGone = useCallback((didCrash: boolean) => {
    const now = Date.now();
    const g = rendererGoneRef.current;
    // Reset the streak if the last crash was a while ago (recovery considered stable).
    if (now - g.last > 30000) {
      g.count = 0;
    }
    g.last = now;
    g.count += 1;
    console.warn(`[KioskScreen] WebView renderer gone (didCrash=${didCrash}), remount #${g.count}`);
    if (g.count > 3) {
      // Repeated rapid crashes — back off before remounting to avoid a tight loop.
      setTimeout(() => setWebViewKey(prev => prev + 1), 5000);
    } else {
      setWebViewKey(prev => prev + 1);
    }
  }, []);

  // Single useEffect that manages the inactivity return timer
  // It re-runs whenever relevant state changes
  useEffect(() => {
    clearInactivityReturnTimer();

    console.log(`[InactivityReturn] useEffect fired — enabled=${inactivityReturnEnabled}, displayMode=${displayMode}, baseUrl="${baseUrl}", url="${url}", focused=${isFocused}, rotation=${urlRotationEnabled}, delay=${inactivityReturnDelay}`);

    // Guard: only active in webview mode with a valid base URL (or dashboard mode)
    if (!inactivityReturnEnabled || displayMode !== 'webview' || (!baseUrl && !dashboardModeEnabled)) {
      console.log(`[InactivityReturn] BLOCKED: enabled=${inactivityReturnEnabled}, mode=${displayMode}, baseUrl="${baseUrl}", dashboard=${dashboardModeEnabled}`);
      return;
    }
    // In dashboard mode, only arm timer when user is viewing a tile (not on the grid)
    if (dashboardModeEnabled && dashboardShowGrid) {
      console.log('[InactivityReturn] BLOCKED: already on dashboard grid');
      return;
    }
    // #344: the screensaver does not pause this timer. It keeps counting from the last real
    // interaction and resets the page behind the screensaver, so the next user wakes to the
    // start page. That is why isScreensaverActive is not a dependency: re-running here would
    // reset the timestamp below. Blur clears the timer; isFocused re-arms it on the way back.
    if (!isFocused) {
      console.log('[InactivityReturn] BLOCKED: screen not focused');
      return;
    }
    // Don't start during URL rotation or planner
    if (urlRotationEnabled && urlRotationList.length >= 2) {
      console.log('[InactivityReturn] BLOCKED: URL rotation active');
      return;
    }
    if (activeScheduledEvent) {
      console.log('[InactivityReturn] BLOCKED: planner event active');
      return;
    }

    const delayMs = inactivityReturnDelay * 1000;
    console.log(`[InactivityReturn] ✅ TIMER ARMED (${inactivityReturnDelay}s = ${delayMs}ms), baseUrl="${baseUrl}"`);
    // Reset interaction timestamp so timer starts fresh from now
    lastUserInteractionRef.current = Date.now();

    const tick = () => {
      const elapsed = Date.now() - lastUserInteractionRef.current;
      console.log(`[InactivityReturn] tick — elapsed=${Math.round(elapsed/1000)}s / ${inactivityReturnDelay}s, currentWebViewUrl="${currentWebViewUrlRef.current}"`);
      if (elapsed >= delayMs) {
        // Time's up — check if we need to return
        // #475: "Clear Cache on Return" wipes cookies, cache and web storage like the
        // Session Reset button, and only then shows the start page, so the next visitor
        // cannot reach the previous one's session.
        const wipeThen = (show: () => void) => {
          if (!inactivityReturnClearCache) {
            show();
            return;
          }
          console.log('[InactivityReturn] Clearing the session before returning');
          tappedSinceSessionWipeRef.current = false;
          wipeWebViewSession().then(show);
        };

        if (dashboardModeEnabled && !dashboardShowGrid) {
          // Dashboard mode: return to grid and reset webview for next tile open
          console.log(`[InactivityReturn] 🔄 RETURNING to dashboard grid NOW`);
          wipeThen(() => {
            setDashboardShowGrid(true);
            setWebViewKey(prev => prev + 1);
            setKeptTileIds([]);
          });
        } else if (baseUrl) {
          const currentUrl = currentWebViewUrlRef.current || url;
          const normalizedCurrent = currentUrl.replace(/\/+$/, '').toLowerCase();
          const normalizedBase = baseUrl.replace(/\/+$/, '').toLowerCase();

          console.log(`[InactivityReturn] TIME'S UP — currentUrl="${normalizedCurrent}" vs baseUrl="${normalizedBase}" — same=${normalizedCurrent === normalizedBase}`);

          if (normalizedCurrent === normalizedBase) {
            if (inactivityReturnClearCache && tappedSinceSessionWipeRef.current) {
              console.log('[InactivityReturn] Start page was used, clearing the session');
              wipeThen(() => {
                setUrl(baseUrl);
                setWebViewKey(prev => prev + 1);
              });
            } else if (inactivityReturnScrollTop && webViewRef.current) {
              console.log('[InactivityReturn] Already on start page — scrolling to top');
              webViewRef.current.scrollToTop();
            } else {
              console.log('[InactivityReturn] Already on start page, scroll-to-top disabled');
            }
          } else {
            console.log(`[InactivityReturn] 🔄 RETURNING to start page NOW`);
            // Always force a full WebView reload — because setUrl alone won't work
            // when the WebView navigated internally (url state hasn't changed)
            wipeThen(() => {
              setUrl(baseUrl);
              setWebViewKey(prev => prev + 1);
            });
          }
        }
        // Reset timestamp and schedule next check
        lastUserInteractionRef.current = Date.now();
      }
      // Schedule next check
      const remaining = delayMs - (Date.now() - lastUserInteractionRef.current);
      const nextCheck = Math.max(1000, remaining);
      inactivityReturnTimerRef.current = setTimeout(tick, nextCheck);
    };

    // Start the first check after the full delay
    inactivityReturnTimerRef.current = setTimeout(tick, delayMs);

    return () => clearInactivityReturnTimer();
  }, [inactivityReturnEnabled, inactivityReturnDelay, inactivityReturnClearCache, inactivityReturnScrollTop, displayMode, baseUrl, url, isFocused, urlRotationEnabled, urlRotationList.length, activeScheduledEvent, dashboardModeEnabled, dashboardShowGrid, wipeWebViewSession]);

  // Ref for 5-tap debounce (prevent multiple events per tap)
  const lastTapTimeRef = useRef<number>(0);
  
  // Ref to track screensaver state for callbacks (avoid stale closures)
  const isScreensaverActiveRef = useRef(isScreensaverActive);
  useEffect(() => {
    isScreensaverActiveRef.current = isScreensaverActive;
  }, [isScreensaverActive]);

  // Ref to track pre-checking state for callbacks
  const isPreCheckingMotionRef = useRef(isPreCheckingMotion);
  useEffect(() => {
    isPreCheckingMotionRef.current = isPreCheckingMotion;
  }, [isPreCheckingMotion]);

  // Ref to track scheduled sleep state for callbacks
  const isScheduledSleepRef = useRef(isScheduledSleep);
  useEffect(() => {
    isScheduledSleepRef.current = isScheduledSleep;
  }, [isScheduledSleep]);

  const screenSchedulerWakeOnTouchRef = useRef(screenSchedulerWakeOnTouch);
  useEffect(() => {
    screenSchedulerWakeOnTouchRef.current = screenSchedulerWakeOnTouch;
  }, [screenSchedulerWakeOnTouch]);

  const onUserInteraction = useCallback(async (event?: { isTap?: boolean; x?: number; y?: number; fromFallbackButton?: boolean }) => {
    // The fallback ⚙️ button (shown on the loading/error overlay when the page
    // can't load) is an explicit "take me to settings" affordance — it must
    // count toward the N-tap sequence in EVERY return mode, not just tap_anywhere (#180).
    const isTapForSettings = (displayMode === 'webview' || displayMode === 'media_player')
      && event?.isTap
      && (returnMode === 'tap_anywhere' || event?.fromFallbackButton);

    // A scroll or click reported by the page while the screensaver covers it came from the
    // page itself, e.g. the inactivity return scrolling it to the top (#344): not a wake.
    // People wake the screensaver through its overlay (onScreensaverTap).
    if (isScreensaverActiveRef.current && !event) return;

    // If in scheduled sleep and wake on touch is disabled, ignore user interaction
    // (except still allow N-tap for settings access)
    if (isScheduledSleepRef.current && !screenSchedulerWakeOnTouchRef.current) {
      // Still allow N-tap detection for PIN navigation even during scheduled sleep
      if (isTapForSettings) {
        // Fall through to tap detection below
      } else {
        return;
      }
    }

    // Keeps the screen up inside a sleep window until it has been untouched for the wake duration
    noteScheduleInteraction();

    // If in scheduled sleep and wake on touch IS enabled, wake the screen
    if (isScheduledSleepRef.current && screenSchedulerWakeOnTouchRef.current) {
      console.log('[KioskScreen] Waking from scheduled sleep via touch');
      await exitScheduledSleep();
    }
    
    // Off by the page: a touch wakes it (a scroll without one can come from the page itself)
    if (event?.isTap && pageScreenOffRef.current) await endPageScreenOffRef.current();

    // Toute interaction utilisateur sort du mode surveillance et relance le timer normal
    if (isPreCheckingMotionRef.current) {
      console.log('[KioskScreen] Interaction utilisateur - sortie mode surveillance');
      if (preCheckTimerRef.current) {
        clearTimeout(preCheckTimerRef.current);
        preCheckTimerRef.current = null;
      }
      setIsPreCheckingMotion(false);
    }
    
    resetTimer();
    if (isScreensaverActiveRef.current) {
      // #344: the touch that wakes the screensaver is not an interaction with the page,
      // so markUserInteraction() is left out here
      setIsScreensaverActive(false);
      // Restore brightness immediately (auto-brightness is handled by its own useEffect)
      if (brightnessManagementRef.current && !autoBrightnessEnabled) {
        try {
          await setBrightnessLevel(defaultBrightness);
        } catch (error) {
          console.error('[KioskScreen] Error restoring brightness on interaction:', error);
        }
      }
    } else {
      markUserInteraction();
      if (event?.isTap) tappedSinceSessionWipeRef.current = true;
    }

    // N-tap detection for WebView/MediaPlayer mode - Only count dedicated 'tap' events from clicks
    // In button mode: page taps are handled by the button itself, not here — but the
    // fallback ⚙️ button (event.fromFallbackButton) always counts (see isTapForSettings).
    if (isTapForSettings) {
      const now = Date.now();
      const tapX = event.x ?? 0;
      const tapY = event.y ?? 0;
      
      // tap_anywhere mode with spatial proximity - taps must be grouped together
      if (tapCountRef.current === 0) {
        // First tap - store position and time
        firstTapXRef.current = tapX;
        firstTapYRef.current = tapY;
        lastTapTimeRef.current = now;
        tapCountRef.current = 1;
        console.log(`[${returnTapCount}-tap ANYWHERE] First tap at (${tapX.toFixed(0)}, ${tapY.toFixed(0)})`);
      } else {
        // Check spatial proximity - must be within TAP_PROXIMITY_RADIUS of first tap
        const dx = tapX - firstTapXRef.current;
        const dy = tapY - firstTapYRef.current;
        const distance = Math.sqrt(dx * dx + dy * dy);
        
        if (distance <= TAP_PROXIMITY_RADIUS) {
          // Within proximity, count the tap
          tapCountRef.current += 1;
          console.log(`[${returnTapCount}-tap] Count: ${tapCountRef.current}/${returnTapCount} at (${tapX.toFixed(0)}, ${tapY.toFixed(0)}) - distance: ${distance.toFixed(0)}px ✓`);
        } else {
          // Too far from first tap - reset and start new sequence
          console.log(`[${returnTapCount}-tap] Too far (${distance.toFixed(0)}px > ${TAP_PROXIMITY_RADIUS}px) - resetting sequence`);
          firstTapXRef.current = tapX;
          firstTapYRef.current = tapY;
          lastTapTimeRef.current = now;
          tapCountRef.current = 1;
        }
      }
      
      // If N taps reached, go to PIN screen
      if (tapCountRef.current >= returnTapCount) {
        console.log(`[${returnTapCount}-tap] ✅ ${returnTapCount} grouped taps reached! Going to PIN`);
        tapCountRef.current = 0;
        if (tapTimerRef.current) {
          clearTimeout(tapTimerRef.current);
        }
        clearTimer();
        setIsScreensaverActive(false);
        
        // If in scheduled sleep, exit it before navigating to PIN
        // (even if wake-on-touch is disabled, we MUST wake for settings access)
        if (isScheduledSleepRef.current) {
          console.log('[KioskScreen] Exiting scheduled sleep for PIN navigation');
          await exitScheduledSleep();
        }
        
        navigation.navigate('Pin');
        return;
      }
      
      // Timeout global : reset si plus de returnTapTimeout depuis le premier tap
      if (tapTimerRef.current) {
        clearTimeout(tapTimerRef.current);
      }
      
      tapTimerRef.current = setTimeout(() => {
        const elapsed = Date.now() - lastTapTimeRef.current;
        console.log(`[${returnTapCount}-tap] ⏱ Timeout - ${elapsed}ms elapsed, resetting count`);
        tapCountRef.current = 0;
      }, returnTapTimeout - (now - lastTapTimeRef.current));
    }
  }, [displayMode, navigation, resetTimer, clearTimer, markUserInteraction, returnTapCount, returnTapTimeout, defaultBrightness, TAP_PROXIMITY_RADIUS, exitScheduledSleep, noteScheduleInteraction]);


  const onScreensaverTap = useCallback(async () => {
    // If in scheduled sleep and wake on touch is disabled, ignore tap
    if (isScheduledSleepRef.current && !screenSchedulerWakeOnTouchRef.current) {
      console.log('[KioskScreen] Tap ignored — screen is in scheduled sleep (wake on touch disabled)');
      return;
    }
    
    noteScheduleInteraction();

    // If waking from scheduled sleep via touch, actually exit sleep to restore brightness.
    // It sleeps again once untouched for the wake duration (noteScheduleInteraction).
    if (isScheduledSleepRef.current && screenSchedulerWakeOnTouchRef.current) {
      console.log('[KioskScreen] Waking from scheduled sleep via screensaver tap');
      await exitScheduledSleep();
    }
    
    if (pageScreenOffRef.current) await endPageScreenOffRef.current();

    // Exit pre-check mode if active
    if (isPreCheckingMotionRef.current) {
      console.log('[KioskScreen] Screensaver tap — exiting motion pre-check');
      if (preCheckTimerRef.current) {
        clearTimeout(preCheckTimerRef.current);
        preCheckTimerRef.current = null;
      }
      setIsPreCheckingMotion(false);
    }
    
    setIsScreensaverActive(false);
    resetTimer();
    // Restore brightness immediately (auto-brightness is handled by its own useEffect)
    if (brightnessManagementRef.current && !autoBrightnessEnabled) {
      try {
        await setBrightnessLevel(defaultBrightness);
      } catch (error) {
        console.error('[KioskScreen] Error restoring brightness on tap:', error);
      }
    }
  }, [resetTimer, defaultBrightness, autoBrightnessEnabled, exitScheduledSleep, noteScheduleInteraction]);

  // #266: the dim overlay over the external app was tapped. It has already removed itself;
  // run the same dismissal as a tap on FreeKiosk's own screensaver. Read through a ref:
  // onScreensaverTap is rebuilt on every render (resetTimer is not memoised).
  const onScreensaverTapRef = useRef(onScreensaverTap);
  onScreensaverTapRef.current = onScreensaverTap;
  // Android TV: a remote key press wakes the screensaver like a tap does.
  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('onTvKeyWake', () => {
      if (isScreensaverActiveRef.current) onScreensaverTapRef.current();
    });
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (displayMode !== 'external_app') return;
    const emitter = new NativeEventEmitter(NativeModules.DeviceEventManagerModule);
    const sub = emitter.addListener('dimOverlayTouched', () => {
      onScreensaverTapRef.current();
    });
    return () => sub.remove();
  }, [displayMode]);

  const onMotionDetected = useCallback(async () => {
    // The screensaver's own fade changed the camera image: not motion, neither reported nor a wake
    if (isScreensaverActiveRef.current && Date.now() < ignoreCameraMotionUntilRef.current) {
      console.log('[KioskScreen] Motion ignored — screensaver is still fading');
      return;
    }

    // Report motion to API/MQTT
    ApiService.updateStatus({ motionDetected: true });
    // Auto-clear after 10 seconds
    setTimeout(() => ApiService.updateStatus({ motionDetected: false }), 10000);

    // Don't wake on motion during scheduled sleep
    if (isScheduledSleepRef.current) {
      console.log('[KioskScreen] Motion ignored — screen is in scheduled sleep');
      return;
    }
    
    // Case 1: Pre-check phase is running — someone is present, cancel and reset the full timer
    if (isPreCheckingMotionRef.current && !isScreensaverActiveRef.current) {
      console.log('[KioskScreen] Motion detected during pre-check — restarting full inactivity timer');
      // Cancel the pre-check window
      if (preCheckTimerRef.current) {
        clearTimeout(preCheckTimerRef.current);
        preCheckTimerRef.current = null;
      }
      // Exit pre-check mode
      setIsPreCheckingMotion(false);
      // Restart the full inactivity timer
      resetTimer();
      return;
    }

    // Case 2: Screensaver is already active — wake it
    if (isScreensaverActiveRef.current) {
      console.log('[KioskScreen] Motion detected — waking screensaver');
      setIsScreensaverActive(false);
      // Restore brightness immediately (auto-brightness is handled by its own useEffect)
      if (brightnessManagementRef.current && !autoBrightnessEnabled) {
        try {
          await setBrightnessLevel(defaultBrightness);
        } catch (error) {
          console.error('[KioskScreen] Error restoring brightness on motion:', error);
        }
      }
      // Restart the full inactivity timer
      resetTimer();
    }
  }, [defaultBrightness, resetTimer, autoBrightnessEnabled]);

  // Expose the current handler to the API callbacks registered on mount, so motion coming from
  // the camera stream wakes the screen exactly like the regular detector does.
  useEffect(() => {
    onMotionDetectedRef.current = onMotionDetected;
  }, [onMotionDetected]);

  // Same condition as the MotionDetector `enabled` prop below, minus the stream check: while a
  // stream runs, its frames are the motion source instead of the detector. Those frames get no
  // face check, so with "Only wake for a face" they do not wake the screen.
  useEffect(() => {
    streamMotionAllowedRef.current = !motionRequireFace &&
      (motionAlwaysOn || (motionEnabled && (isPreCheckingMotion || isScreensaverActive)));
  }, [motionRequireFace, motionAlwaysOn, motionEnabled, isPreCheckingMotion, isScreensaverActive]);

  // Proximity wake: a hand/body moving close to the front sensor. Behaves like motion
  // (cancels the pre-check or wakes an active screensaver) but is a short-range, binary
  // hardware signal, so no false positives from lighting/scene changes.
  const onProximityNear = useCallback(async () => {
    if (isScheduledSleepRef.current) {
      console.log('[KioskScreen] Proximity ignored (screen is in scheduled sleep)');
      return;
    }
    // Pre-check phase: someone is present, cancel and reset the full timer.
    if (isPreCheckingMotionRef.current && !isScreensaverActiveRef.current) {
      console.log('[KioskScreen] Proximity near during pre-check, restarting full inactivity timer');
      if (preCheckTimerRef.current) {
        clearTimeout(preCheckTimerRef.current);
        preCheckTimerRef.current = null;
      }
      setIsPreCheckingMotion(false);
      resetTimer();
      return;
    }
    // Screensaver active: wake it.
    if (isScreensaverActiveRef.current) {
      console.log('[KioskScreen] Proximity near, waking screensaver');
      setIsScreensaverActive(false);
      if (brightnessManagementRef.current && !autoBrightnessEnabled) {
        try {
          await setBrightnessLevel(defaultBrightness);
        } catch (error) {
          console.error('[KioskScreen] Error restoring brightness on proximity:', error);
        }
      }
      resetTimer();
    }
  }, [defaultBrightness, resetTimer, autoBrightnessEnabled]);

  // Start/stop the hardware proximity listener alongside the camera motion detector:
  // active during the motion pre-check window and while the screensaver is showing.
  useEffect(() => {
    const shouldListen =
      proximityEnabled && isFocused && (isPreCheckingMotion || isScreensaverActive);
    if (!shouldListen) return;

    const unsubscribe = onProximityNearEvent(() => { onProximityNear(); });
    ProximityDetectionModule?.start().catch(() => {});

    return () => {
      unsubscribe();
      ProximityDetectionModule?.stop().catch(() => {});
    };
  }, [proximityEnabled, isFocused, isPreCheckingMotion, isScreensaverActive, onProximityNear]);

  const enableScreensaverEffects = async () => {
    // Content modes (URL/video) keep the current brightness unless the user opted in
    if (screensaverType !== 'dim' && !screensaverDimContent) return;
    // In external_app mode, bringToFront() brings FreeKiosk to the foreground first,
    // so RNBrightness applies normally — no special guard needed.
    if (!brightnessManagementRef.current) return;
    try {
      await applyScreensaverBrightness();
    } catch (error) {
      console.error('[KioskScreen] Error applying screensaver brightness:', error);
    }
  };

  // Dim to screensaverBrightness, over screensaverFadeMs when a fade is set. A newer ramp,
  // a wake or any setBrightnessLevel() call stops this ramp before its next step.
  const applyScreensaverBrightness = async () => {
    if (screensaverFadeMs > 0) {
      // A new ramp (e.g. the screensaver brightness changed while active) lights the room
      // again: keep camera motion ignored until it has ended too
      ignoreCameraMotionUntilRef.current = Date.now() + screensaverFadeMs + FADE_MOTION_SETTLE_MS;
    }
    await rampBrightness(() => RNBrightness.getBrightnessLevel(), screensaverBrightness, screensaverFadeMs,
      RNBrightness.setBrightnessLevel);
  };

  // The screen is back on: end the page's turnScreenOff(), and apply again the level the native
  // wake replaced with the stored one
  endPageScreenOffRef.current = async () => {
    if (!pageScreenOffRef.current && !pageBrightnessRef.current) return;
    setPageScreenOff(false);
    if (isScheduledSleepRef.current || isScreensaverActiveRef.current || !brightnessManagementRef.current) return;
    try {
      if (autoBrightnessEnabled) {
        await AutoBrightnessModule.startAutoBrightness(autoBrightnessMin, autoBrightnessMax, autoBrightnessInterval, autoBrightnessOffset);
      } else {
        await setBrightnessLevel(defaultBrightness);
      }
    } catch (error) {
      console.error('[KioskScreen] Error restoring brightness after the page turned the screen off:', error);
    }
  };

  // A command from window.fully in the page. Unlike the REST commands these leave the settings
  // alone: the screensaver also starts with the automatic one off, a brightness is not stored.
  const onFullyCommand = useCallback(async (request: FullyCommand) => {
    // Not over the PIN page or the settings; in scheduled sleep the schedule decides
    const blocked = !isFocused || isScheduledSleepRef.current;
    try {
      switch (request.command) {
        case 'startScreensaver':
          if (blocked || pageScreenOffRef.current) return;
          clearTimer();
          setIsScreensaverActive(true);
          break;
        case 'stopScreensaver':
          if (!isScreensaverActiveRef.current) return;
          setIsScreensaverActive(false);
          resetTimerRef.current();
          break;
        case 'setScreenBrightness':
          if (!brightnessManagementRef.current || autoBrightnessEnabled) return;
          pageBrightnessRef.current = true;
          setDefaultBrightness(request.level); // applied by its effect, or by the next wake
          break;
        case 'turnScreenOff':
          if (blocked) return;
          clearTimer();
          cancelBrightnessRamp();
          setPageScreenOff(true);
          setIsScreensaverActive(false);
          if (autoBrightnessEnabled) await AutoBrightnessModule.stopAutoBrightness();
          await KioskModule.turnScreenOff();
          break;
        case 'turnScreenOn':
          if (blocked) return;
          setIsScreensaverActive(false);
          isScreensaverActiveRef.current = false;
          await KioskModule.turnScreenOn();
          await endPageScreenOffRef.current();
          resetTimerRef.current();
          break;
      }
    } catch (error) {
      console.error(`[KioskScreen] window.fully.${request.command} failed:`, error);
    }
  }, [isFocused, clearTimer, autoBrightnessEnabled]);

  const launchExternalApp = async (packageName: string, tapCount?: number, tapTimeout?: number, mode?: string, buttonPos?: string): Promise<void> => {
    try {
      const isInstalled = await AppLauncherModule.isAppInstalled(packageName);
      if (!isInstalled) {
        console.error(`[KioskScreen] App not installed: ${packageName}`);
        return;
      }

      // Use provided values or fall back to the current settings (through the ref: this
      // function can be a stale closure, see overlaySettingsRef)
      const current = overlaySettingsRef.current;
      const finalTapCount = tapCount ?? current.returnTapCount;
      const finalTapTimeout = tapTimeout ?? current.returnTapTimeout;
      const finalReturnMode = mode ?? current.returnMode;
      const finalButtonPosition = buttonPos ?? current.returnButtonPosition;

      // Start OverlayService BEFORE launching the external app
      try {
        await OverlayServiceModule.startOverlayService(
          finalTapCount, 
          finalTapTimeout, 
          finalReturnMode, 
          finalButtonPosition,
          packageName, // Pass locked package for monitoring
          current.autoRelaunchApp, // Pass auto-relaunch setting
          current.allowNotifications // Pass NFC enabled flag for monitoring filter
        );
        console.log(`[KioskScreen] OverlayService started with tapCount=${finalTapCount}, tapTimeout=${finalTapTimeout}, mode=${finalReturnMode}, position=${finalButtonPosition}, package=${packageName}, autoRelaunch=${current.autoRelaunchApp}, nfcEnabled=${current.allowNotifications}`);
      } catch (overlayError) {
        console.warn('[KioskScreen] Failed to start overlay service:', overlayError);
        // Continue anyway — the external app can still be launched
      }

      await AppLauncherModule.launchExternalApp(packageName);
      setIsAppLaunched(true);
    } catch (error) {
      console.error('[KioskScreen] Failed to launch app:', error);
    }
  };

  const handleAppReturned = (event?: { voluntary?: boolean }): void => {
    const isVoluntary = event?.voluntary ?? false;
    setIsAppLaunched(false);

    // Stop OverlayService only on a voluntary return (5-tap), matching MainActivity (#106).
    // Involuntary returns include a transient resume while the external app is starting:
    // on a cold boot FreeKiosk resumes for a moment after launching it, and stopping here
    // left the app in front with no 5-tap escape. With FreeKiosk genuinely in front the
    // running overlay is harmless: its foreground monitor ignores FreeKiosk's own package.
    if (isVoluntary) {
      OverlayServiceModule.stopOverlayService()
        .catch(error => console.warn('[KioskScreen] Failed to stop overlay:', error));
    }

    // On a voluntary return (5-tap), the native flag is already set by OverlayService
    if (isVoluntary) {
      setAppCrashCount(0);
    }
    // Note: Automatic relaunch is now handled by the AppState listener
  };

  const handleSecretTap = (): void => {
    tapCountRef.current++;
    if (tapTimerRef.current) clearTimeout(tapTimerRef.current);

    if (tapCountRef.current === returnTapCount) {
      tapCountRef.current = 0;
      clearTimer();
      setIsScreensaverActive(false);
      navigation.navigate('Pin');
    }

    tapTimerRef.current = setTimeout(() => {
      tapCountRef.current = 0;
    }, 2000);
  };

  const handleReturnToExternalApp = async (): Promise<void> => {
    // Read fresh mode from ref (most up-to-date)
    if (externalAppModeRef.current === 'multi') {
      // Multi-app mode: if only one home screen app, re-launch it directly
      const homeScreenApps = managedApps.filter(app => app.showOnHomeScreen);
      if (homeScreenApps.length === 1) {
        await launchExternalApp(homeScreenApps[0].packageName);
      } else {
        // Multiple apps: return to the app grid
        setIsAppLaunched(false);
      }
    } else {
      // Single-app mode: read current package from storage (avoid stale state)
      const currentPkg = await StorageService.getExternalAppPackage();
      if (currentPkg) {
        await launchExternalApp(currentPkg);
      }
    }
  };

  const handleGoToSettings = (): void => {
    clearTimer();
    setIsScreensaverActive(false);
    // Stop background monitor when entering settings — will restart on loadSettings if needed
    AppLauncherModule.stopBackgroundMonitor().catch(() => {});
    // Stop OverlayService to prevent foreground monitor from relaunching external app
    // while user is navigating PIN/Settings screens
    OverlayServiceModule.stopOverlayService().catch(() => {});
    navigation.navigate('Pin');
  };

  const handleReturnButtonTap = (): void => {
    const now = Date.now();
    
    if (tapCountRef.current === 0) {
      lastTapTimeRef.current = now;
      console.log(`[${returnTapCount}-tap BUTTON] First tap`);
    }
    
    tapCountRef.current += 1;
    console.log(`[${returnTapCount}-tap BUTTON] Count: ${tapCountRef.current}/${returnTapCount}`);
    
    // If N taps reached, go to PIN screen
    if (tapCountRef.current >= returnTapCount) {
      console.log(`[${returnTapCount}-tap BUTTON] ✅ ${returnTapCount} taps reached! Going to PIN`);
      tapCountRef.current = 0;
      if (tapTimerRef.current) {
        clearTimeout(tapTimerRef.current);
      }
      clearTimer();
      setIsScreensaverActive(false);
      navigation.navigate('Pin');
      return;
    }
    
    // Timeout: reset if returnTapTimeout elapsed since first tap
    if (tapTimerRef.current) {
      clearTimeout(tapTimerRef.current);
    }
    
    tapTimerRef.current = setTimeout(() => {
      console.log(`[${returnTapCount}-tap BUTTON] ⏱ Timeout - resetting count`);
      tapCountRef.current = 0;
    }, returnTapTimeout - (now - lastTapTimeRef.current));
  };

  // Only a tile page auto-hides; the grid keeps its always-visible bar.
  const dashboardNavAutoHideActive = displayMode === 'webview' && dashboardModeEnabled && !dashboardShowGrid && dashboardNavAutoHide;

  const scheduleDashboardNavHide = useCallback(() => {
    if (dashboardNavHideTimerRef.current) {
      clearTimeout(dashboardNavHideTimerRef.current);
    }
    dashboardNavHideTimerRef.current = setTimeout(() => {
      dashboardNavHideTimerRef.current = null;
      setDashboardNavRevealed(false);
    }, dashboardNavAutoHideSeconds * 1000);
  }, [dashboardNavAutoHideSeconds]);

  const revealDashboardNav = useCallback(() => {
    setDashboardNavRevealed(true);
    scheduleDashboardNavHide();
  }, [scheduleDashboardNavHide]);

  // Tiles in the order the grid shows them.
  const orderedDashboardTiles = useMemo(
    () => [...dashboardTiles].sort((a, b) => a.order - b.order),
    [dashboardTiles],
  );

  const openDashboardTile = useCallback((tile: DashboardTile, index: number) => {
    dashboardTileIndexRef.current = index;
    setActiveTileId(tile.id);
    if (dashboardKeepTilesLoaded) {
      setKeptTileIds(prev => [...prev.filter(id => id !== tile.id), tile.id].slice(-MAX_KEPT_TILES));
      // A tile not loaded yet reports its own state once it is; until then, a blank one
      // rather than the previous tile's title and back/forward.
      const saved = tileNavStatesRef.current[tile.id] ?? { canGoBack: false, canGoForward: false, title: '' };
      setNavState(saved);
      setCanGoBack(saved.canGoBack);
    }
    setUrl(tile.url);
    setDashboardShowGrid(false);
  }, [dashboardKeepTilesLoaded]);

  const keepTilesActive = displayMode === 'webview' && dashboardModeEnabled && dashboardKeepTilesLoaded;
  // The kept tile on screen (null on the grid or when tiles are not kept). Mirrored in a ref
  // for the per-tile handlers, which stay stable and read it when they run.
  // A URL set from elsewhere (REST/MQTT setUrl, URL planner) is not a tile's: no tile shows.
  const activeTileUrl = dashboardTiles.find(t => t.id === activeTileId)?.url;
  const shownTileId = keepTilesActive && !dashboardShowGrid && activeTileUrl === url ? activeTileId : null;
  const shownTileIdRef = useRef<string | null>(null);
  shownTileIdRef.current = shownTileId;
  const previousShownTileIdRef = useRef<string | null>(null);

  // Point webViewRef at the tile on screen and make sure it is running (the screensaver or the
  // app going to the background may have paused it). Hidden tiles are not paused: a paused page
  // stops its live updates (WebSocket, timers), so a scoreboard or control page shown again was
  // stale and replayed everything it missed.
  useEffect(() => {
    if (!keepTilesActive) {
      previousShownTileIdRef.current = null;
      return;
    }
    // With no tile shown, the grid has no WebView, and singleWebView sets the ref itself.
    if (shownTileId) {
      (webViewRef as React.MutableRefObject<WebViewComponentRef | null>).current =
        tileWebViewRefs.current[shownTileId] ?? null;
    } else if (dashboardShowGrid) {
      (webViewRef as React.MutableRefObject<WebViewComponentRef | null>).current = null;
    }
    const previous = previousShownTileIdRef.current;
    if (previous !== shownTileId) {
      if (shownTileId) tileWebViewRefs.current[shownTileId]?.resumeMedia();
      previousShownTileIdRef.current = shownTileId;
    }
  }, [keepTilesActive, shownTileId, dashboardShowGrid]);

  // Load every tile (up to MAX_KEPT_TILES, in grid order) hidden as soon as the dashboard is
  // up, so even the first open of a tile is instant. Also runs again after the inactivity
  // return released them, which recreates them fresh.
  useEffect(() => {
    if (!keepTilesActive || keptTileIds.length > 0 || orderedDashboardTiles.length === 0) return;
    setKeptTileIds(orderedDashboardTiles.slice(0, MAX_KEPT_TILES).map(t => t.id));
  }, [keepTilesActive, keptTileIds.length, orderedDashboardTiles]);

  // Forget the refs and handlers of tiles that are no longer kept.
  useEffect(() => {
    const kept = new Set(keptTileIds);
    for (const store of [tileWebViewRefs.current, tileWrapperRefs.current, tileNavStatesRef.current, keptTileHandlersRef.current]) {
      Object.keys(store).forEach(id => {
        if (!kept.has(id)) delete store[id];
      });
    }
  }, [keptTileIds]);

  // Turning the option off (or leaving dashboard mode) releases the kept tiles.
  useEffect(() => {
    if (!keepTilesActive) setKeptTileIds([]);
  }, [keepTilesActive]);

  const onDashboardNavGesture = useCallback((direction: NavGestureDirection) => {
    if (direction === 'down') {
      if (dashboardNavAutoHideActive) revealDashboardNav();
      return;
    }
    if (direction === 'up') {
      // Hide the auto-hidden bar now instead of waiting for its timer.
      if (dashboardNavAutoHideActive) {
        if (dashboardNavHideTimerRef.current) {
          clearTimeout(dashboardNavHideTimerRef.current);
          dashboardNavHideTimerRef.current = null;
        }
        setDashboardNavRevealed(false);
      }
      return;
    }
    if (!dashboardSwipeBetweenTiles) return;
    const current = dashboardTileIndexRef.current;
    const next = nextTileIndex(current, orderedDashboardTiles.length, direction);
    if (next === current) return;
    openDashboardTile(orderedDashboardTiles[next], next);
    markUserInteraction();
  }, [dashboardNavAutoHideActive, revealDashboardNav, dashboardSwipeBetweenTiles, orderedDashboardTiles, openDashboardTile, markUserInteraction]);

  // Two-finger swipes are recognised natively (MainActivity), so nothing is injected into the
  // tile pages and they work whatever state a page is in. Only while a tile is on screen and
  // one of the gesture options is on.
  const navGestureActive = isFocused && displayMode === 'webview' && dashboardModeEnabled
    && !dashboardShowGrid && !isScreensaverActive && (dashboardNavAutoHide || dashboardSwipeBetweenTiles);
  useEffect(() => {
    KioskModule.setNavGestureEnabled?.(navGestureActive).catch(() => {});
  }, [navGestureActive]);
  useEffect(() => () => { KioskModule.setNavGestureEnabled?.(false).catch(() => {}); }, []);

  // A sideways drag slides the tiles natively (TileSlider, in MainActivity), in step with the
  // fingers; tell it which views are the tile on screen and the ones a drag brings in. Without
  // kept tiles there is nothing to slide and the switch is instant, on release.
  useEffect(() => {
    if (!navGestureActive || !dashboardSwipeBetweenTiles) return;
    const tag = (id: string | undefined) => {
      const view = id ? tileWrapperRefs.current[id] : null;
      return (view && findNodeHandle(view)) || -2; // -2: there is a tile, not mounted
    };
    const current = dashboardTileIndexRef.current;
    const neighbour = (direction: 'left' | 'right') => {
      const index = nextTileIndex(current, orderedDashboardTiles.length, direction);
      return index === current ? -1 : tag(orderedDashboardTiles[index]?.id);
    };
    const tiles = shownTileId ? [tag(shownTileId), neighbour('right'), neighbour('left')] : [-1, -1, -1];
    KioskModule.setNavSlideTiles?.(tiles[0], tiles[1], tiles[2]).catch(() => {});
  }, [navGestureActive, dashboardSwipeBetweenTiles, shownTileId, orderedDashboardTiles, keptTileIds, webViewKey]);

  const onDashboardNavGestureRef = useRef(onDashboardNavGesture);
  onDashboardNavGestureRef.current = onDashboardNavGesture;
  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('onNavGesture', (direction: unknown) => {
      if (isNavGestureDirection(direction)) onDashboardNavGestureRef.current(direction);
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!dashboardNavAutoHideActive) {
      if (dashboardNavHideTimerRef.current) {
        clearTimeout(dashboardNavHideTimerRef.current);
        dashboardNavHideTimerRef.current = null;
      }
      setDashboardNavRevealed(false);
    }
  }, [dashboardNavAutoHideActive]);

  useEffect(() => {
    Animated.timing(dashboardNavAnim, {
      toValue: dashboardNavRevealed ? 1 : 0,
      duration: 180,
      useNativeDriver: true,
    }).start();
  }, [dashboardNavRevealed, dashboardNavAnim]);

  useEffect(() => () => {
    if (dashboardNavHideTimerRef.current) {
      clearTimeout(dashboardNavHideTimerRef.current);
    }
  }, []);

  const webViewStatusBar = (
    <StatusBar
      showBattery={statusBarEnabled && showBattery}
      showWifi={statusBarEnabled && showWifi}
      showBluetooth={statusBarEnabled && showBluetooth}
      showVolume={statusBarEnabled && showVolume}
      showTime={statusBarEnabled && showTime}
      theme={statusBarTheme}
      dashboardMode={dashboardModeEnabled}
      navButtonSize={dashboardNavButtonSize}
      navCanGoBack={navState.canGoBack}
      navCanGoForward={navState.canGoForward}
      navTitle={dashboardShowGrid ? 'Dashboard' : navState.title}
      showNavBar={!dashboardShowGrid}
      onNavBack={() => webViewRef.current?.goBack()}
      onNavForward={() => webViewRef.current?.goForward()}
      onNavRefresh={() => webViewRef.current?.reload()}
      onNavHome={() => setDashboardShowGrid(true)}
    />
  );

  // WebView props shared by the single WebView and the kept tiles. Memoized so the kept
  // tiles (a memoized WebViewComponent) only re-render when one of these really changes.
  const onJsExecuted = useCallback(() => setJsToExecute(''), []);
  const basicAuthCredential = useMemo(
    () => (basicAuthUsername ? { username: basicAuthUsername, password: basicAuthPassword } : undefined),
    [basicAuthUsername, basicAuthPassword],
  );
  const sharedWebViewProps = useMemo(() => ({
    autoReload,
    hideErrorUrl,
    alwaysLoadFromNetwork,
    disableOverscroll,
    darkWebViewBackground,
    pullToRefresh,
    silentPrintWindowPrint,
    keyboardMode,
    onJsExecuted,
    showBackButton: webViewBackButtonEnabled,
    urlFilterMode: urlFilterEnabled ? urlFilterMode : undefined,
    urlFilterPatterns: urlFilterEnabled ? urlFilterList : undefined,
    urlFilterShowFeedback,
    pdfViewerEnabled,
    windowPrintEnabled,
    printPaperSize,
    silentPrintEnabled,
    escPosWidthDots,
    escPosCut,
    escPosFeedLines,
    printOrigins,
    zoomLevel,
    zoomMode,
    disableUserZoom,
    customUserAgent,
    basicAuthCredential,
    onRenderProcessGone: handleWebViewRenderProcessGone,
    mediaGuard: pauseWebMediaWhenHidden,
    webNfcEnabled,
    allowIntentLinks,
    fullyApiEnabled,
    fullyScreenOn: screenOn && !pageScreenOff && !isScheduledSleep,
    fullyBrightness: defaultBrightness,
    onFullyCommand,
    webNfcPaused: !isFocused || isScreensaverActive || isScheduledSleep,
  }), [autoReload, hideErrorUrl, alwaysLoadFromNetwork, disableOverscroll, darkWebViewBackground, pullToRefresh, silentPrintWindowPrint,
    keyboardMode, onJsExecuted, webViewBackButtonEnabled, urlFilterEnabled, urlFilterMode,
    urlFilterList, urlFilterShowFeedback, pdfViewerEnabled, windowPrintEnabled, printPaperSize,
    silentPrintEnabled, escPosWidthDots, escPosCut, escPosFeedLines, printOrigins, zoomLevel, zoomMode,
    disableUserZoom, customUserAgent, basicAuthCredential, handleWebViewRenderProcessGone, pauseWebMediaWhenHidden,
    webNfcEnabled, allowIntentLinks, fullyApiEnabled, screenOn, pageScreenOff, defaultBrightness, onFullyCommand, isFocused, isScreensaverActive, isScheduledSleep]);

  // Latest callbacks for the kept tiles' handlers, which are created once per tile.
  const keptTileCallbacksRef = useRef({ onUserInteraction, markUserInteraction });
  keptTileCallbacksRef.current = { onUserInteraction, markUserInteraction };

  // One stable set of handlers per kept tile; only the tile on screen acts on its page.
  const getKeptTileHandlers = (id: string): KeptTileHandlers => {
    const cached = keptTileHandlersRef.current[id];
    if (cached) return cached;
    const handlers: KeptTileHandlers = {
      wrapperRef: (view) => { tileWrapperRefs.current[id] = view; },
      ref: (instance) => {
        tileWebViewRefs.current[id] = instance;
        if (!instance) return;
        if (shownTileIdRef.current === id) {
          (webViewRef as React.MutableRefObject<WebViewComponentRef | null>).current = instance;
        }
      },
      onNavigationStateChange: (state) => {
        tileNavStatesRef.current[id] = state;
        if (shownTileIdRef.current !== id) return;
        setCanGoBack(state.canGoBack);
        setNavState(state);
      },
      onPageNavigated: (navUrl) => {
        if (shownTileIdRef.current !== id) return;
        currentWebViewUrlRef.current = navUrl;
        // A tile on screen always resets the inactivity timer on navigation, as before.
        keptTileCallbacksRef.current.markUserInteraction();
      },
      onUserInteraction: (event) => keptTileCallbacksRef.current.onUserInteraction(event),
    };
    keptTileHandlersRef.current[id] = handlers;
    return handlers;
  };

  // The one WebView of the non-kept path. With tiles kept it also shows a URL that is not
  // the open tile's (REST/MQTT setUrl, URL planner), over the hidden tiles.
  const singleWebView = (
    <WebViewComponent
      ref={webViewRef}
      key={webViewKey}
      url={url}
      initialMediaPaused={webMediaPausedRef.current}
      {...sharedWebViewProps}
      reportPageTouches={urlRotationEnabled && urlRotationPauseOnTouch}
      onPageTouch={() => { lastPageTouchRef.current = Date.now(); }}
      onUserInteraction={onUserInteraction}
      jsToExecute={jsToExecute}
      onNavigationStateChange={(state) => {
        setCanGoBack(state.canGoBack);
        setNavState(state);
      }}
      onPageNavigated={(navUrl: string) => {
        currentWebViewUrlRef.current = navUrl;
        // In dashboard mode (viewing a tile), always reset the inactivity timer on
        // any page navigation so self-refreshing pages don't trigger an unexpected
        // return to the grid. For non-dashboard mode, respect the user setting.
        if (inactivityReturnResetOnNav || (dashboardModeEnabled && !dashboardShowGrid)) {
          markUserInteraction();
        }
      }}
    />
  );

  if (!settingsLoaded) {
    return <View style={styles.notLoaded} />;
  }

  return (
    <View style={styles.container}>
      {displayMode === 'webview' ? (
        <>
          {(statusBarEnabled || dashboardModeEnabled) && !dashboardNavAutoHideActive && webViewStatusBar}
          {keepTilesActive ? (
            <View style={styles.keptTiles}>
              {keptTileIds.map(id => {
                const tile = dashboardTiles.find(t => t.id === id);
                if (!tile) return null;
                const active = id === shownTileId;
                const handlers = getKeptTileHandlers(id);
                return (
                  <View
                    key={`${id}-${webViewKey}`}
                    ref={handlers.wrapperRef}
                    collapsable={false}
                    style={[StyleSheet.absoluteFill, !active && styles.hiddenTile]}
                    pointerEvents={active ? 'auto' : 'none'}
                  >
                    <WebViewComponent
                      ref={handlers.ref}
                      url={tile.url}
                      {...sharedWebViewProps}
                      inactive={!active}
                      initialMediaPaused={active && webMediaPausedRef.current}
                      jsToExecute={active ? jsToExecute : ''}
                      onUserInteraction={active ? handlers.onUserInteraction : undefined}
                      onNavigationStateChange={handlers.onNavigationStateChange}
                      onPageNavigated={handlers.onPageNavigated}
                    />
                  </View>
                );
              })}
              {!dashboardShowGrid && !shownTileId && (
                <View style={StyleSheet.absoluteFill}>{singleWebView}</View>
              )}
              {dashboardShowGrid && (
                <View style={styles.gridOverKeptTiles}>
                  <DashboardGrid
                    tiles={dashboardTiles}
                    iconSize={dashboardIconSize}
                    onTilePress={(tile) => {
                      openDashboardTile(tile, orderedDashboardTiles.findIndex(t => t.id === tile.id));
                    }}
                    onUserInteraction={onUserInteraction}
                  />
                </View>
              )}
            </View>
          ) : dashboardModeEnabled && dashboardShowGrid ? (
            <DashboardGrid
              tiles={dashboardTiles}
              iconSize={dashboardIconSize}
              onTilePress={(tile) => {
                openDashboardTile(tile, orderedDashboardTiles.findIndex(t => t.id === tile.id));
              }}
              onUserInteraction={onUserInteraction}
            />
          ) : singleWebView}
          {dashboardNavAutoHideActive && (
            // Overlay on top of the page: the WebView keeps the full screen, so revealing
            // the bar causes no reflow. Any touch on the bar restarts the hide timer.
            <Animated.View
              pointerEvents={dashboardNavRevealed ? 'auto' : 'none'}
              onTouchStart={scheduleDashboardNavHide}
              onLayout={(e) => setDashboardNavHeight(e.nativeEvent.layout.height)}
              style={[
                styles.dashboardNavOverlay,
                {
                  opacity: dashboardNavAnim,
                  transform: [{
                    translateY: dashboardNavAnim.interpolate({
                      inputRange: [0, 1],
                      outputRange: [-(dashboardNavHeight || 100), 0],
                    }),
                  }],
                },
              ]}
            >
              {webViewStatusBar}
            </Animated.View>
          )}
        </>
      ) : displayMode === 'media_player' ? (
        <>
          {statusBarEnabled && (
            <StatusBar
              showBattery={showBattery}
              showWifi={showWifi}
              showBluetooth={showBluetooth}
              showVolume={showVolume}
              showTime={showTime}
              theme={statusBarTheme}
            />
          )}
          <MediaPlayerComponent
            items={mediaPlayerItems}
            autoPlay={mediaPlayerAutoPlay}
            loop={mediaPlayerLoop}
            shuffle={mediaPlayerShuffle}
            imageDuration={mediaPlayerImageDuration}
            showControls={mediaPlayerShowControls}
            fitMode={mediaPlayerFitMode}
            backgroundColor={mediaPlayerBgColor}
            blurFill={mediaPlayerBlurFill}
            transitionEnabled={mediaPlayerTransition}
            transitionDuration={mediaPlayerTransitionDuration}
            muteVideo={mediaPlayerMute}
            cacheOffline={mediaPlayerCache}
            unattended={mediaPlayerUnattended}
            prefetchItems={signagePrefetch}
            emptyIsBlank={signageScheduled}
            cacheLimitMb={mediaPlayerCacheLimitMb}
            onUserInteraction={onUserInteraction}
          />
        </>
      ) : (
        <ExternalAppOverlay
          externalAppPackage={externalAppPackage}
          managedApps={managedApps}
          externalAppMode={externalAppMode}
          multiAppAppearance={multiAppAppearance}
          isAppLaunched={isAppLaunched}
          backButtonMode={backButtonMode}
          returnTapCount={returnTapCount}
          returnMode={returnMode}
          returnTapTimeout={returnTapTimeout}
          returnButtonVisible={returnButtonVisible}
          returnButtonPosition={returnButtonPosition}
          showStatusBar={statusBarEnabled && statusBarOnReturn}
          showBattery={showBattery}
          showWifi={showWifi}
          showBluetooth={showBluetooth}
          showVolume={showVolume}
          showTime={showTime}
          statusBarTheme={statusBarTheme}
          onReturnToApp={handleReturnToExternalApp}
          onGoToSettings={handleGoToSettings}
          onLaunchApp={(pkg) => launchExternalApp(pkg)}
        />
      )}

      {/* Motion Detector - Active during pre-check OR when screensaver is ON (only if screen is focused) */}
      <MotionDetector
        enabled={isFocused && !cameraStreamActive && (motionAlwaysOn || (motionEnabled && (isPreCheckingMotion || isScreensaverActive)))}
        onMotionDetected={onMotionDetected}
        sensitivity={motionSensitivity}
        cameraPosition={motionCameraPosition}
        // The screensaver dims the screen: not movement
        referenceKey={isScreensaverActive}
        requireFace={motionRequireFace}
      />

      {/* Visual Button - WebView/Media mode only */}
      {/* In button mode: button always clickable, visibility controlled by opacity */}
      {/* In tap_anywhere mode: no button shown */}
      {(displayMode === 'webview' || displayMode === 'media_player') && returnMode === 'button' && (
        <TouchableOpacity 
          style={[
            styles.visualIndicator,
            returnButtonPositionStyle(returnButtonPosition),
            {
              opacity: returnButtonVisible ? 1 : 0,
              backgroundColor: returnButtonVisible ? '#2b7fff' : 'transparent',
            },
          ]}
          activeOpacity={1}
          onPress={handleReturnButtonTap}
        >
          <Icon name="arrow-u-left-top" size={28} color="#fff" style={{ opacity: returnButtonVisible ? 1 : 0 }} />
        </TouchableOpacity>
      )}

      {/* WebView Back Button - for web navigation only */}
      {displayMode === 'webview' && webViewBackButtonEnabled && canGoBack && (
        <View
          style={[
            styles.webBackButton,
            {
              left: `${webViewBackButtonXPercent}%`,
              top: `${webViewBackButtonYPercent}%`,
            }
          ]}
        >
          <TouchableWithoutFeedback onPress={() => webViewRef.current?.goBack()}>
            <View style={styles.webBackButtonTouchable}>
              <MaterialCommunityIcons name="arrow-left" size={28} color="#ffffff" />
            </View>
          </TouchableWithoutFeedback>
        </View>
      )}

      {/* Restart button - opt-in overlay over WebView content. Long-press remounts the
          WebView (via webViewKey), which restarts it on the configured URL rather than
          reloading whatever page the user navigated to: a remount also recovers a hung
          render process, which is the case this was asked for. Top-right, grey, circular
          reload arrow. A short tap does nothing (no onPress) so it can't be triggered
          accidentally. Hidden on the dashboard grid, where no WebView is mounted. */}
      {restartButtonEnabled && displayMode === 'webview' && !(dashboardModeEnabled && dashboardShowGrid) && (
        <RestartButton
          longPressSeconds={restartButtonLongPressSeconds}
          onTrigger={() => setWebViewKey(prev => prev + 1)}
        />
      )}

      {/* Session reset button (#156) - opt-in, for shared tablets. Asks for confirmation,
          wipes cookies / cache / web storage natively (the same path as the clearCache
          command), then goes back to the start URL. */}
      {sessionResetButtonEnabled && displayMode === 'webview' && !(dashboardModeEnabled && dashboardShowGrid) && (
        <SessionResetButton onConfirm={handleResetSession} />
      )}

      {/* Screensaver overlay - dim mode uses black/transparent based on brightness; URL/video modes render content */}
      {isScreensaverActive && (
        <TouchableOpacity
          style={[
            styles.screensaverOverlay,
            dimIsBlack && screensaverFadeMs <= 0 ? styles.screensaverBlack : styles.screensaverTransparent,
          ]}
          activeOpacity={1}
          onPress={onScreensaverTap}
        >
          {/* Fade-out: the black layer fades in over screensaverFadeMs */}
          {dimIsBlack && screensaverFadeMs > 0 && (
            <Animated.View
              pointerEvents="none"
              style={[StyleSheet.absoluteFill, styles.screensaverBlack, { opacity: screensaverFadeOpacity }]}
            />
          )}
          {screensaverType === 'url' && screensaverUrl.trim().length > 0 && (
            <View style={StyleSheet.absoluteFill} pointerEvents="none">
              <WebView
                source={{ uri: screensaverUrl }}
                style={styles.screensaverContent}
                javaScriptEnabled
                domStorageEnabled
                mixedContentMode="always"
                userAgent={customUserAgent?.trim() || undefined}
              />
            </View>
          )}

          {screensaverType === 'video' && screensaverVideoItems.length > 0 && (
            <View style={StyleSheet.absoluteFill} pointerEvents="none">
              <MediaPlayerComponent
                items={screensaverVideoItems}
                autoPlay
                loop={screensaverVideoLoop}
                shuffle={false}
                imageDuration={10}
                showControls={false}
                fitMode="contain"
                backgroundColor="#000"
                transitionEnabled={false}
                transitionDuration={0}
                muteVideo
              />
            </View>
          )}
        </TouchableOpacity>
      )}

      {/* Scheduled Sleep overlay - always black, independent from screensaver */}
      {isScheduledSleep && (
        <TouchableOpacity
          style={[styles.screensaverOverlay, styles.screensaverBlack]}
          activeOpacity={1}
          onPress={screenSchedulerWakeOnTouch ? onScreensaverTap : undefined}
        />
      )}
    </View>
  );
};

// Most tiles kept loaded at once when 'Keep tiles loaded' is on; the least recently opened goes first.
const MAX_KEPT_TILES = 5;

type KeptTileHandlers = {
  wrapperRef: (view: View | null) => void;
  ref: (instance: WebViewComponentRef | null) => void;
  onNavigationStateChange: (state: { canGoBack: boolean; canGoForward: boolean; title: string }) => void;
  onPageNavigated: (url: string) => void;
  onUserInteraction: (event?: { isTap?: boolean; x?: number; y?: number; fromFallbackButton?: boolean }) => void;
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  notLoaded: {
    flex: 1,
    backgroundColor: '#000',
  },
  keptTiles: {
    flex: 1,
    overflow: 'hidden', // TileSlider slides tiles in from off screen
  },
  // Invisible but still full size, so a tile loaded in the background is already laid out
  // when shown (display: 'none' would leave it at zero size until then). Touches are
  // blocked with pointerEvents on the wrapper.
  hiddenTile: {
    opacity: 0,
  },
  gridOverKeptTiles: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#000', // the grid itself is slightly translucent
  },
  dashboardNavOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 10,
    elevation: 10,
  },
  visualIndicator: {
    position: 'absolute',
    width: 50,
    height: 50,
    backgroundColor: '#2b7fff',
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
  visualIndicatorText: {
    color: '#FFFFFF',
    fontSize: 20,
    fontWeight: 'bold',
  },
  webBackButton: {
    position: 'absolute',
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    zIndex: 999,
  },
  webBackButtonTouchable: {
    width: 56,
    height: 56,
    borderRadius: 28,
    justifyContent: 'center',
    alignItems: 'center',
  },
  screensaverOverlay: {
    position: 'absolute',
    top: 0, left: 0, right: 0, bottom: 0,
    zIndex: 1000,
  },
  screensaverBlack: {
    backgroundColor: '#000',
    opacity: 1,
  },
  screensaverTransparent: {
    backgroundColor: 'transparent',
  },
  screensaverContent: {
    flex: 1,
    backgroundColor: '#000',
  },
});

export default KioskScreen;
