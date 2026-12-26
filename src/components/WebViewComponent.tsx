import React, { useRef, useState, useMemo, useCallback, useImperativeHandle, forwardRef } from 'react';
import {
  View,
  StyleSheet,
  ActivityIndicator,
  Text,
  TouchableOpacity,
  Animated,
  Image,
  ScrollView,
  Linking,
  NativeModules,
  DeviceEventEmitter,
  Platform,
  useColorScheme,
} from 'react-native';

const { HttpServerModule } = NativeModules;

import UpdateModule from '../utils/UpdateModule';
import Icon, { IconName } from './Icon';
import RNFS from 'react-native-fs';
import { WebView } from 'react-native-webview';
import { pullToRefreshScript } from '../utils/pullToRefreshScript';
import { MEDIA_GUARD_JS, MEDIA_PAUSE_JS, MEDIA_RESUME_JS } from '../utils/mediaGuard';
// From src/, not lib/: Metro resolves react-native-webview to its src/ entry, and loading lib/ as
// well registers the native view twice ("Tried to register two views with the same name RNCWebView").
import NativeRNCWebView, { Commands as NativeWebViewCommands } from 'react-native-webview/src/RNCWebViewNativeComponent';
import type { WebViewErrorEvent, ShouldStartLoadRequest, WebViewRenderProcessGoneEvent } from 'react-native-webview/lib/WebViewTypes';
import { useNavigation } from '@react-navigation/native';
import PrintModule from '../utils/PrintModule';
import SilentPrintModule from '../utils/SilentPrintModule';
import { CLOUD_ENABLED } from '../config/features';
import { CloudSyncService, PROVISIONING_STATUS_EVENT } from '../utils/CloudSyncService';
import type { ProvisioningStatus } from '../utils/CloudSyncService';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../navigation/AppNavigator';
import { useTranslation } from 'react-i18next';
import { cloudSignupLink } from '../utils/cloudLinks';
import { onDefaultNetworkChange } from '../utils/NetworkWatch';
import { isIntentUri, openIntentUri } from '../utils/intentUri';
import { fullyApiScript, fullyStateScript, parseFullyCommand } from '../utils/fullyApi';
import type { FullyCommand } from '../utils/fullyApi';

type NavigationProp = NativeStackNavigationProp<RootStackParamList>;

/**
 * The schemes the WebView itself may navigate to. Anything else is handed by react-native-webview
 * to Linking.openURL and never reaches onShouldStartLoadWithRequest, so intent: (#149) is only
 * added when links to apps are allowed, to be caught there and opened natively.
 */
export function webViewOriginWhitelist(pdfViewerEnabled: boolean, allowIntentLinks: boolean): string[] {
  const list = pdfViewerEnabled ? ['http://*', 'https://*', 'file://*', 'content://*'] : ['http://*', 'https://*'];
  return allowIntentLinks ? [...list, 'intent:*'] : list;
}

interface WebViewComponentProps {
  url: string;
  autoReload: boolean;
  hideErrorUrl?: boolean; // Leave the failed URL out of the error screen (#217)
  alwaysLoadFromNetwork?: boolean; // #263: never reuse cached subresources
  reportPageTouches?: boolean; // Post 'page-touch' on touches and keys only (#235, URL rotation pause)
  onPageTouch?: () => void;
  keyboardMode?: string; // 'default', 'force_numeric', 'smart', 'none'
  onUserInteraction?: (event?: { isTap?: boolean; x?: number; y?: number; fromFallbackButton?: boolean }) => void; // callback optionnel pour interaction utilisateur
  jsToExecute?: string; // JavaScript code to execute from API
  onJsExecuted?: () => void; // callback when JS is executed
  showBackButton?: boolean; // Enable web navigation back button
  onNavigationStateChange?: (state: { canGoBack: boolean; canGoForward: boolean; title: string }) => void; // Callback for web navigation state
  onPageNavigated?: (url: string) => void; // Callback when page URL changes (for inactivity return)
  urlFilterMode?: string; // 'whitelist' or 'blacklist'
  urlFilterPatterns?: string[]; // URL patterns to filter
  urlFilterShowFeedback?: boolean; // Show feedback when URL is blocked
  pdfViewerEnabled?: boolean; // Enable inline PDF viewing via PDF.js
  windowPrintEnabled?: boolean; // Enable window.print() interception for native printing
  printPaperSize?: string; // Default paper size: 'A4' | 'A5' | 'A3' | 'LETTER' | 'LEGAL'
  silentPrintEnabled?: boolean; // Inject window.FreeKiosk.silentPrinter, which drives an ESC/POS printer
  silentPrintWindowPrint?: boolean; // window.print() (and a frame's print()) goes to the silent printer
  escPosWidthDots?: number; // Printable width in dots
  escPosCut?: boolean;
  escPosFeedLines?: number;
  printOrigins?: string[] | null; // Origins allowed to use Silent Print; null = any, [] = none
  zoomLevel?: number; // Zoom level percentage (50-200, default 100)
  zoomMode?: string; // 'standard' (CSS zoom) | 'fit' (viewport reflow, #188)
  disableUserZoom?: boolean; // Prevent pinch-to-zoom and double-tap zoom
  disableOverscroll?: boolean; // Remove the elastic stretch at the edges of the page (#233)
  darkWebViewBackground?: boolean; // Black instead of white behind the page while it loads or redraws (#472)
  pullToRefresh?: boolean; // Drag down from the top of the page reloads it, as in a browser
  customUserAgent?: string; // Custom User-Agent string (empty = default modern Chrome UA)
  basicAuthCredential?: { username: string; password: string };
  onRenderProcessGone?: (didCrash: boolean) => void; // #198 — renderer process died, ask parent to remount
  inactive?: boolean; // Kept loaded but hidden (dashboard): no speech, no print
  webNfcEnabled?: boolean;
  allowIntentLinks?: boolean; // #149: a link to an intent: URI starts the app (opt-in)
  fullyApiEnabled?: boolean; // Give the page a subset of Fully Kiosk's window.fully (opt-in)
  fullyScreenOn?: boolean; // What window.fully.getScreenOn() answers
  fullyBrightness?: number; // What window.fully.getScreenBrightness() answers, here 0..1
  onFullyCommand?: (request: FullyCommand) => void; // A command from the page, except toasts
  webNfcPaused?: boolean;
  initialMediaPaused?: boolean; // #177: mounted while media is paused (behind the screensaver)
  mediaGuard?: boolean; // #177: install the media guard in the page (only when "Pause audio/video when hidden" is on)
}

export interface WebViewComponentRef {
  goBack: () => void;
  goForward: () => void;
  reload: () => void;
  scrollToTop: () => void;
  clearCache: () => void;
  pauseMedia: () => void;
  resumeMedia: () => void;
}

// Page messages ignored from a dashboard tile kept loaded in the background.
const HIDDEN_TILE_IGNORED_MESSAGES = ['SPEECH_SYNTH_SPEAK', 'SPEECH_SYNTH_CANCEL', 'PRINT_REQUEST', 'FULLY_API'];

// Only has to be unguessable to the page, which cannot observe this generator.
const makePrinterNonce = (): string =>
  Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);

/**
 * The user agent when none is set. Modern Chrome on Android, to avoid WAF blocks (e.g. SiteGround).
 * On a TV the "Mobile" token is left out: a site then serves its tablet or desktop layout, made
 * for a wide screen, instead of a phone layout stretched over 1920 pixels.
 */
export function defaultUserAgent(): string {
  const mobile = Platform.isTV ? '' : ' Mobile';
  return `Mozilla/5.0 (Linux; Android 13; Pixel 6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0${mobile} Safari/537.36`;
}

/**
 * Why the page failed to load, for the error screen (#143): the description Android gives, such
 * as "net::ERR_NAME_NOT_RESOLVED" or "SSL error: The host name does not match the certificate".
 * Before, every failure read the same "Loading Error", and the cause stayed in the logs.
 * It carries no address, so it is safe next to "Hide the URL on the error screen".
 */
export function loadErrorReason(nativeEvent: { description?: unknown } | null | undefined): string | null {
  const description = typeof nativeEvent?.description === 'string' ? nativeEvent.description.trim() : '';
  if (!description) {
    return null;
  }
  return description.length > 200 ? description.slice(0, 200) + '…' : description;
}

const WebViewComponent = forwardRef<WebViewComponentRef, WebViewComponentProps>(({ 
  url, 
  autoReload,
  hideErrorUrl = false,
  alwaysLoadFromNetwork = false,
  reportPageTouches = false,
  onPageTouch,
  keyboardMode = 'default',
  onUserInteraction,
  jsToExecute,
  onJsExecuted,
  showBackButton = false,
  onNavigationStateChange,
  onPageNavigated,
  urlFilterMode,
  urlFilterPatterns,
  urlFilterShowFeedback = false,
  pdfViewerEnabled = false,
  windowPrintEnabled = false,
  printPaperSize = 'A4',
  silentPrintEnabled = false,
  silentPrintWindowPrint = false,
  escPosWidthDots = 384,
  escPosCut = false,
  escPosFeedLines = 0,
  printOrigins = null,
  zoomLevel = 100,
  zoomMode = 'standard',
  disableUserZoom = false,
  disableOverscroll = false,
  darkWebViewBackground = false,
  pullToRefresh = false,
  customUserAgent = '',
  basicAuthCredential,
  onRenderProcessGone,
  inactive = false,
  webNfcEnabled = false,
  allowIntentLinks = false,
  fullyApiEnabled = false,
  fullyScreenOn = true,
  fullyBrightness = 0.5,
  onFullyCommand,
  webNfcPaused = false,
  initialMediaPaused = false,
  mediaGuard = false,
}, ref) => {
  const { t } = useTranslation();
  const navigation = useNavigation<NavigationProp>();
  const webViewRef = useRef<WebView>(null);
  // #177 — Set by pauseMedia/resumeMedia; picks the media guard's document-start script, so a page
  // loaded while paused starts paused.
  const [mediaPaused, setMediaPaused] = useState<boolean>(initialMediaPaused);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<boolean>(false);
  const [retryKey, setRetryKey] = useState<number>(0);
  const [errorReason, setErrorReason] = useState<string | null>(null);
  // The loading overlay follows the device's dark theme, so a dark dashboard is not
  // preceded by a white flash on every load.
  const darkLoading = useColorScheme() === 'dark';
  const [pageLoaded, setPageLoaded] = useState<boolean>(false);
  const [blockedUrlMessage, setBlockedUrlMessage] = useState<string | null>(null);
  // App version for the error-overlay footer — read from the installed APK (build.gradle)
  // via UpdateModule rather than hardcoded, so it never drifts on release bumps.
  const [appVersion, setAppVersion] = useState<string>('');
  const blockedUrlTimerRef = useRef<any>(null);
  const isGoingBackRef = useRef<boolean>(false); // Prevent goBack loop for URL filter
  const fadeAnim = useRef(new Animated.Value(0)).current;

  // Zero-touch cloud enrolment state, shown on the welcome screen. A QR-provisioned tablet
  // that is Device Owner but failed to enrol used to sit here in silence; see
  // ProvisioningStatus in CloudSyncService.
  const [provisioning, setProvisioning] = useState<ProvisioningStatus>(
    () => (CLOUD_ENABLED ? CloudSyncService.getProvisioningStatus() : { state: 'none' }),
  );
  React.useEffect(() => {
    if (!CLOUD_ENABLED) return;
    const sub = DeviceEventEmitter.addListener(PROVISIONING_STATUS_EVENT, setProvisioning);
    return () => sub.remove();
  }, []);
  // A tablet enrolled from Settings with no URL yet also lands on the welcome screen.
  const [cloudEnrolled, setCloudEnrolled] = useState<boolean | null>(null);
  React.useEffect(() => {
    if (!CLOUD_ENABLED) return;
    CloudSyncService.isEnrolled().then(setCloudEnrolled).catch(() => setCloudEnrolled(true));
  }, []);
  const showCloudPromo = CLOUD_ENABLED && cloudEnrolled === false && provisioning.state === 'none';
  const loadingTimeoutRef = useRef<any>(null);
  // Last top-frame (main document) URL requested — used to distinguish a fatal
  // main-page HTTP error from a harmless sub-resource error (favicon, analytics…).
  const lastTopFrameUrlRef = useRef<string | null>(null);
  // #366: what the WebView shows. A navigation the URL filter blocks while no page is shown (the
  // address redirects outside the whitelist) leaves a blank view; `blockedCandidateUrlRef` holds
  // that address until the load that follows says whether the blank view is the result.
  const pageShownRef = useRef<boolean>(false);
  const blockedCandidateUrlRef = useRef<string | null>(null);
  // Every frame can postMessage, and all of them arrive under the main frame's URL. Only the main
  // frame is injected, so only it knows this nonce. Checks read the ref, so rotation bites at once.
  const [printerNonce, setPrinterNonce] = useState<string>(makePrinterNonce);
  const printerNonceRef = useRef<string>(printerNonce);
  // Same reasoning: only the main frame's pull to refresh script knows it, so an iframe cannot
  // post a reload.
  const [pullRefreshToken] = useState<string>(makePrinterNonce);
  const [fullyApiToken] = useState<string>(makePrinterNonce);
  const documentStartScript = useMemo(() => [
    mediaGuard ? (mediaPaused ? MEDIA_PAUSE_JS : MEDIA_GUARD_JS) : '',
    fullyApiEnabled ? fullyApiScript(fullyApiToken, String((Platform.constants as any)?.Release ?? ''),
      { screenOn: fullyScreenOn, brightness: fullyBrightness }) : '',
  ].filter(Boolean).join('\n') || undefined, [mediaGuard, mediaPaused, fullyApiEnabled, fullyApiToken, fullyScreenOn, fullyBrightness]);
  // The script above only reaches the next page: tell the loaded one too
  React.useEffect(() => {
    if (!fullyApiEnabled) return;
    webViewRef.current?.injectJavaScript?.(fullyStateScript({ screenOn: fullyScreenOn, brightness: fullyBrightness }));
  }, [fullyApiEnabled, fullyScreenOn, fullyBrightness]);

  // Pre-compile URL filter patterns into RegExp for performance
  const compiledFilterPatterns = useMemo(() => {
    if (!urlFilterPatterns || urlFilterPatterns.length === 0) return [];
    return urlFilterPatterns.map(pattern => {
      try {
        // Strip leading/trailing whitespace
        let p = pattern.trim();
        if (!p) return null;

        // Escape regex special chars except *, then convert * to .*
        const escaped = p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');

        // If the pattern already starts with a protocol (http/https), anchor it
        // Otherwise, allow any protocol prefix and make trailing slash optional
        const hasProtocol = /^https?:\/\//i.test(p);
        if (hasProtocol) {
          // Exact match with optional trailing slash
          return new RegExp(`^${escaped}\\/?$`, 'i');
        } else {
          // No protocol: allow https?:// prefix, optional trailing slash
          return new RegExp(`^https?:\\/\\/${escaped}\\/?$`, 'i');
        }
      } catch {
        return null;
      }
    }).filter(Boolean) as RegExp[];
  }, [urlFilterPatterns]);

  // #149: a link to an intent: URI (setting on). Started natively with Chrome's restrictions
  // (no explicit activity, no selector, browsable only); when no app can open it, its http(s)
  // fallback loads in the page instead, through the URL filter like any navigation.
  const openIntentLink = useCallback((intentUrl: string) => {
    openIntentUri(intentUrl, true).then((opened) => {
      if (opened.executed) return;
      if (opened.fallbackUrl && webViewRef.current) {
        webViewRef.current.injectJavaScript(`window.location.href = ${JSON.stringify(opened.fallbackUrl)}; true;`);
        return;
      }
      console.warn('[FreeKiosk] Intent link not opened:', opened.error);
    });
  }, []);

  // Check if a URL should be blocked by the filter
  const isUrlBlocked = useCallback((targetUrl: string): boolean => {
    if (!urlFilterMode) return false;

    // Blacklist with empty list = nothing to block
    if (urlFilterMode === 'blacklist' && compiledFilterPatterns.length === 0) return false;

    // Helper: extract origin + pathname (without query/hash), normalize trailing slash
    const getOriginPath = (u: string): string => {
      const m = u.match(/^(https?:\/\/[^/?#]+)([^?#]*)/i);
      if (!m) return u.toLowerCase();
      let path = m[2] || '/';
      // Normalize: add leading /, remove trailing / (except for root)
      if (!path.startsWith('/')) path = '/' + path;
      if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
      return (m[1] + path).toLowerCase();
    };

    // Always allow navigation to the same page (same origin + path)
    // This allows form submits, JS buttons, hash/query changes on the SAME page
    const targetOriginPath = getOriginPath(targetUrl);
    const mainOriginPath = getOriginPath(url);
    
    if (targetOriginPath === mainOriginPath) return false;

    if (urlFilterMode === 'blacklist') {
      // Blacklist: block if URL matches any pattern
      return compiledFilterPatterns.some(regex => regex.test(targetUrl));
    } else {
      // Whitelist: block everything except same-page + matched patterns
      // Empty list = only same-page allowed (strictest mode)
      if (compiledFilterPatterns.length === 0) return true;
      // Check if target matches any whitelist pattern
      if (compiledFilterPatterns.some(regex => regex.test(targetUrl))) return false;
      // No match = blocked
      return true;
    }
  }, [urlFilterMode, compiledFilterPatterns, url]);

  // Show brief feedback when URL is blocked
  const showBlockedFeedback = useCallback((blockedUrl: string) => {
    if (!urlFilterShowFeedback) return;
    // Extract hostname from URL using regex (avoid URL constructor type issues in RN)
    const hostMatch = blockedUrl.match(/^https?:\/\/([^/]+)/);
    const hostname = hostMatch ? hostMatch[1] : blockedUrl;
    setBlockedUrlMessage(hostname);
    if (blockedUrlTimerRef.current) clearTimeout(blockedUrlTimerRef.current);
    blockedUrlTimerRef.current = setTimeout(() => setBlockedUrlMessage(null), 2000);
  }, [urlFilterShowFeedback]);

  // #462: retry a failed load by mounting a fresh WebView, never by swapping its `source`.
  // react-native-webview skips a source equal to the WebView's current URL, and after a fast
  // failure the current URL is the failed one (Chromium's error page): the `about:blank` round
  // trip could be skipped and the retry never loaded anything, leaving "Loading..." for good.
  // A new native view has no current URL, so its first source always loads.
  const autoReloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryWithFreshWebView = (): void => {
    autoReloadTimerRef.current = null;
    setRetryKey(k => k + 1);
    setError(false);
    setLoading(true);
    setPageLoaded(false);
  };
  const scheduleAutoReload = (delayMs: number = 5000): void => {
    if (autoReloadTimerRef.current) clearTimeout(autoReloadTimerRef.current);
    autoReloadTimerRef.current = setTimeout(retryWithFreshWebView, delayMs);
  };
  React.useEffect(() => () => {
    if (autoReloadTimerRef.current) clearTimeout(autoReloadTimerRef.current);
  }, []);

  // A page on the error screen is retried as soon as Android reports a new default network
  // (Wi-Fi back, a VPN coming up) instead of at the next timed retry. Reported on 2.1.0 with an
  // always-on VPN: after boot the page failed with net::ERR_NETWORK_ACCESS_DENIED and only a new
  // WebView loaded it. The short delay lets the new route settle; a retry that fails again falls
  // back to the timed retries.
  const errorRef = useRef<boolean>(false);
  errorRef.current = error;
  React.useEffect(() => {
    if (!autoReload) return undefined;
    return onDefaultNetworkChange(() => {
      if (errorRef.current) scheduleAutoReload(1000);
    });
    // scheduleAutoReload only touches refs and state setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoReload]);

  // #366: the main page was blocked by the URL filter and nothing is shown. Say so on the error
  // screen instead of leaving a blank view, and retry like any other failure.
  const showBlockedPage = (blockedUrl: string): void => {
    const hostMatch = blockedUrl.match(/^https?:\/\/([^/?#]+)/i);
    setErrorReason(
      hideErrorUrl || !hostMatch
        ? t('components.webView.blockedByFilter')
        : t('components.webView.blockedByFilterHost', { host: hostMatch[1] }),
    );
    setError(true);
    setLoading(false);
    if (autoReload) scheduleAutoReload();
  };

  // Expose goBack, scrollToTop, and clearCache methods to parent via ref
  useImperativeHandle(ref, () => ({
    goBack: () => {
      if (webViewRef.current) {
        webViewRef.current.goBack();
      }
    },
    goForward: () => {
      if (webViewRef.current) {
        webViewRef.current.goForward();
      }
    },
    reload: () => {
      if (webViewRef.current) {
        webViewRef.current.reload();
      }
    },
    scrollToTop: () => {
      if (webViewRef.current) {
        webViewRef.current.injectJavaScript('window.scrollTo({top: 0, behavior: "smooth"}); true;');
      }
    },
    clearCache: () => {
      if (webViewRef.current) {
        webViewRef.current.clearCache(true);
        console.log('[WebView] Cache cleared via ref');
      }
    },
    // #177 — Stop audio/video when the page is hidden (screensaver / screen off / app
    // backgrounded) without hiding the page: timers, animations and connections keep running.
    pauseMedia: () => {
      setMediaPaused(true);
      webViewRef.current?.injectJavaScript(MEDIA_PAUSE_JS);
    },
    // Media stays paused (the page/user decides); AudioContexts and camera/microphone come back.
    resumeMedia: () => {
      setMediaPaused(false);
      webViewRef.current?.injectJavaScript(MEDIA_RESUME_JS);
    }
  }));

  React.useEffect(() => {
    Animated.timing(fadeAnim, {
      toValue: 1,
      duration: 800,
      useNativeDriver: true,
    }).start();
  }, [fadeAnim]);

  // Fetch the installed app version once for the error-overlay footer.
  React.useEffect(() => {
    UpdateModule.getCurrentVersion()
      .then(info => setAppVersion(info.versionName))
      .catch(() => {});
  }, []);

  // Execute JavaScript from API — with retry if page is still loading
  React.useEffect(() => {
    if (!jsToExecute || !webViewRef.current) return;

    if (!loading) {
      // Page ready, inject immediately
      webViewRef.current.injectJavaScript(jsToExecute);
      console.log('[WebView] Executed JS from API');
      if (onJsExecuted) {
        onJsExecuted();
      }
    } else {
      // Page still loading — retry after a short delay (up to 5 seconds)
      console.log('[WebView] Page still loading, deferring JS execution...');
      let attempts = 0;
      const maxAttempts = 10;
      const retryInterval = setInterval(() => {
        attempts++;
        if (webViewRef.current && !loading) {
          clearInterval(retryInterval);
          webViewRef.current.injectJavaScript(jsToExecute);
          console.log('[WebView] Executed deferred JS from API after', attempts, 'retries');
          if (onJsExecuted) {
            onJsExecuted();
          }
        } else if (attempts >= maxAttempts) {
          clearInterval(retryInterval);
          console.warn('[WebView] Gave up executing JS after', maxAttempts, 'retries (page still loading)');
          if (onJsExecuted) {
            onJsExecuted();
          }
        }
      }, 500);
      return () => clearInterval(retryInterval);
    }
  }, [jsToExecute, loading, onJsExecuted]);

  // A document that loads before the rotated prop commits comes up holding the previous nonce.
  // Hand it the current one; injectJavaScript is main-frame only, so no iframe learns it.
  React.useEffect(() => {
    if (!silentPrintEnabled || !pageLoaded) return;
    webViewRef.current?.injectJavaScript(
      `window.__fkSetPrinterNonce && window.__fkSetPrinterNonce(${JSON.stringify(printerNonce)}); true;`
    );
  }, [silentPrintEnabled, pageLoaded, printerNonce]);

  // Cleanup loading timeout on unmount
  React.useEffect(() => {
    return () => {
      if (loadingTimeoutRef.current) {
        clearTimeout(loadingTimeoutRef.current);
      }
    };
  }, []);

  // Injection JS pour détecter les clics dans la webview
  // Optimisé pour Fire OS : throttling des événements, protection double-init
  // Only with the API injected: the redirect calls window.FreeKiosk.silentPrinter.
  const printToSilent = silentPrintEnabled && silentPrintWindowPrint;

  const injectedJavaScript = `
    (function() {
    // Protection contre double exécution (important pour Fire OS)
    if (window.__FREEKIOSK_INITIALIZED__) {
      return;
    }
    window.__FREEKIOSK_INITIALIZED__ = true;

    // ===== Web page zoom (#188) =====
    //   'standard' -> CSS zoom on document.documentElement (<html>) above 100%. Good for most sites.
    //   'fit'      -> a mobile viewport 1/ZOOM times the screen width, scaled by ZOOM. The page
    //                 lays itself out on that width, so a Home Assistant dashboard RE-FLOWS its
    //                 columns and fills the screen instead of just enlarging card contents
    //                 inside cards that don't grow. It used to zoom document.body (the
    //                 HADashboard method), which reflows too but leaves 100vh at ZOOM x the
    //                 screen height (#439). The native useWideViewPort + loadWithOverviewMode
    //                 (scalesPageToFit) are enabled, so the WebView honours the viewport.
    // Below 100% both modes use the viewport (#382).
    (function() {
      var ZOOM = ${zoomLevel} / 100;
      var FIT = ${zoomMode === 'fit' ? 'true' : 'false'};
      var DISABLE_USER_ZOOM = ${disableUserZoom ? 'true' : 'false'};

      // Block pinch / double-tap zoom gestures when requested (applies in both modes).
      if (DISABLE_USER_ZOOM) {
        document.addEventListener('touchstart', function(e) {
          if (e.touches.length > 1) { e.preventDefault(); }
        }, { passive: false });
        document.addEventListener('gesturestart', function(e) { e.preventDefault(); });
        var vp = document.querySelector('meta[name="viewport"]');
        if (!vp) {
          vp = document.createElement('meta');
          vp.setAttribute('name', 'viewport');
          (document.head || document.documentElement).appendChild(vp);
        }
        vp.setAttribute('content', 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no');
      }

      if (ZOOM < 1 || (FIT && ZOOM > 1)) {
        // Zoom out (#382): CSS zoom shrinks the boxes but not the viewport units, so a page laid
        // out with height:100vh stayed at ZOOM x the screen height with white below it. A mobile
        // viewport that is 1/ZOOM times larger makes the page lay itself out on the whole screen.
        // Zoom in with 'fit' (#439): the same in reverse, the zoomed body made a 100vh page ZOOM x
        // the screen height, so it scrolled. A viewport 1/ZOOM times smaller narrows the layout
        // just the same, and 100vh is the screen height again.
        var applyViewport = function() {
          var vp = document.querySelector('meta[name="viewport"]');
          if (!vp) {
            vp = document.createElement('meta');
            vp.setAttribute('name', 'viewport');
            (document.head || document.documentElement).appendChild(vp);
          }
          var content = 'width=' + Math.round(screen.width / ZOOM) +
            ', initial-scale=' + ZOOM + ', minimum-scale=' + ZOOM +
            (DISABLE_USER_ZOOM ? ', maximum-scale=' + ZOOM + ', user-scalable=no' : '');
          if (vp.getAttribute('content') !== content) { vp.setAttribute('content', content); }
        };
        applyViewport();
        if (document.readyState === 'loading') {
          document.addEventListener('DOMContentLoaded', applyViewport);
        }
        // screen.width changes with the orientation.
        window.addEventListener('orientationchange', function() { setTimeout(applyViewport, 300); });
      } else if (ZOOM > 1) {
        document.documentElement.style.zoom = String(ZOOM);
      }
    })();

    // Ensure storage is working properly
    try {
      localStorage.setItem('__test__', '1');
      localStorage.removeItem('__test__');
    } catch(e) {
      console.error('[FreeKiosk] localStorage FAILED:', e);
    }

    // Intercept window.print(): the Android print dialog (Enable Window Printing), or the receipt
    // printer when Silent Printing is set to take it. A print() called on a same-origin iframe
    // (react-to-print, print-js) prints that frame: both paths render the page itself, so the
    // frame's content is copied into the page for the time of the print.
    ${windowPrintEnabled || printToSilent ? `
    (function() {
      var toSilent = ${printToSilent ? 'true' : 'false'};
      var COPY_ID = '__fk_frame_print';

      function clearCopy() {
        var ids = [COPY_ID, COPY_ID + '_css'];
        for (var i = 0; i < ids.length; i++) {
          var node = document.getElementById(ids[i]);
          if (node && node.parentNode) node.parentNode.removeChild(node);
        }
      }
      // Called from the app once the print dialog is closed.
      window.__fkClearFramePrint = clearCopy;

      function printPage(fromFrame) {
        if (toSilent) {
          var printer = window.FreeKiosk && window.FreeKiosk.silentPrinter;
          if (!printer) { clearCopy(); return; }
          printer.print(document.title || '').then(clearCopy, function(e) {
            clearCopy();
            console.error('[FreeKiosk] Silent print failed: ' + (e && e.message));
          });
          return;
        }
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'PRINT_REQUEST',
          title: document.title || '',
          paperSize: '${printPaperSize}',
          framePrint: !!fromFrame
        }));
      }

      window.print = function() { clearCopy(); printPage(false); };

      // Cloning a node keeps attributes, not what was typed or drawn since.
      function copyState(from, to) {
        var a = from.querySelectorAll('input, textarea, select, canvas');
        var b = to.querySelectorAll('input, textarea, select, canvas');
        for (var i = 0; i < a.length && i < b.length; i++) {
          try {
            if (a[i].tagName === 'CANVAS') {
              b[i].width = a[i].width;
              b[i].height = a[i].height;
              b[i].getContext('2d').drawImage(a[i], 0, 0);
            } else if (a[i].type === 'checkbox' || a[i].type === 'radio') {
              b[i].checked = a[i].checked;
            } else {
              b[i].value = a[i].value;
            }
          } catch (e) {}
        }
      }

      function copyFrame(doc) {
        clearCopy();
        var host = document.createElement('div');
        host.id = COPY_ID;
        var sheets = doc.querySelectorAll('style, link[rel~="stylesheet"]');
        for (var i = 0; i < sheets.length; i++) host.appendChild(document.importNode(sheets[i], true));
        var body = document.createElement('div');
        var nodes = doc.body.childNodes;
        for (var j = 0; j < nodes.length; j++) body.appendChild(document.importNode(nodes[j], true));
        copyState(doc.body, body);
        // Hidden on screen, so a lazy image would never load before the print.
        var images = body.getElementsByTagName('img');
        for (var k = 0; k < images.length; k++) images[k].loading = 'eager';
        host.appendChild(body);

        var css = document.createElement('style');
        css.id = COPY_ID + '_css';
        css.textContent = '#' + COPY_ID + '{display:none}' +
          '@media print{body>*:not(#' + COPY_ID + '){display:none!important}' +
          '#' + COPY_ID + '{display:block!important}' +
          'html,body{height:auto!important;overflow:visible!important}}';
        (document.head || document.documentElement).appendChild(css);
        document.body.appendChild(host);
        return host;
      }

      // The page is rendered as it stands, so images still loading would print blank.
      function whenImagesLoaded(root, done) {
        var images = root.getElementsByTagName('img');
        var left = 0;
        var finished = false;
        function finish() { if (!finished) { finished = true; done(); } }
        function one() { if (--left <= 0) finish(); }
        for (var i = 0; i < images.length; i++) {
          if (!images[i].complete) {
            left++;
            images[i].addEventListener('load', one);
            images[i].addEventListener('error', one);
          }
        }
        if (left === 0) finish(); else setTimeout(finish, 3000);
      }

      function patchFrame(win) {
        try {
          if (!win || (win.print && win.print.__fk)) return;
          var framePrint = function() {
            var doc;
            try { doc = win.document; } catch (e) { return; }
            if (!doc || !doc.body) return;
            whenImagesLoaded(copyFrame(doc), function() { printPage(true); });
          };
          framePrint.__fk = true;
          win.print = framePrint;
        } catch (e) {
          // A cross-origin frame cannot be reached, and Android ignores its print() anyway.
        }
      }

      // A library prints its hidden frame with frame.contentWindow.print(): patched on that read,
      // which also covers a frame whose window was replaced by a navigation.
      var desc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow');
      if (desc && desc.get && !desc.get.__fk) {
        var getter = function() { var w = desc.get.call(this); patchFrame(w); return w; };
        getter.__fk = true;
        Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
          configurable: true, enumerable: desc.enumerable, get: getter
        });
      }
      // A frame that calls its own print(), from a button inside it.
      document.addEventListener('load', function(e) {
        var target = e.target;
        if (target && target.tagName === 'IFRAME') patchFrame(target.contentWindow);
      }, true);
      var frames = document.getElementsByTagName('iframe');
      for (var f = 0; f < frames.length; f++) patchFrame(frames[f].contentWindow);
    })();
    ` : '// Printing disabled - window.print() not intercepted'}

    // Silent Print: window.FreeKiosk.silentPrinter drives the ESC/POS printer with no dialog.
    // window.print() is left to the block above.
    ${silentPrintEnabled ? `
    (function() {
      var pending = {};
      var nextId = 1;
      // Closure scope: an iframe gets postMessage but never this script, so it cannot stamp this.
      var nonce = ${JSON.stringify(printerNonce)};

      function call(op, data) {
        return new Promise(function(resolve, reject) {
          var id = String(nextId++);
          pending[id] = { resolve: resolve, reject: reject };
          window.ReactNativeWebView.postMessage(JSON.stringify({
            type: 'FK_PRINTER', nonce: nonce, origin: window.location.origin,
            op: op, id: id, data: data || {}
          }));
        });
      }

      // Re-armed after each load through injectJavaScript, which no iframe can reach.
      window.__fkSetPrinterNonce = function(value) { nonce = value; };

      window.__fkSettle = function(json) {
        var result;
        try { result = JSON.parse(json); } catch (e) { return; }
        var entry = pending[result.id];
        if (!entry) return;
        delete pending[result.id];
        if (result.ok) {
          entry.resolve(result.value);
        } else {
          var error = new Error(result.message || 'Printing failed');
          error.code = result.code || 'ERROR';
          entry.reject(error);
        }
      };

      window.FreeKiosk = window.FreeKiosk || {};
      window.FreeKiosk.version = 1;
      window.FreeKiosk.silentPrinter = {
        getStatus: function() { return call('getStatus'); },
        print: function(jobName) {
          return call('print', { jobName: jobName || document.title || '' });
        },
        printImage: function(base64) { return call('printImage', { base64: base64 }); }
      };

      // Injection happens after load, so a page that booted first has to be told.
      window.dispatchEvent(new Event('freekiosk:ready'));
    })();
    ` : ''}

    // Throttling pour éviter le flood de messages (critique sur Fire OS)
    let lastInteraction = 0;
    const THROTTLE_MS = 200; // Max 5 messages/sec

    function sendInteraction() {
      const now = Date.now();
      if (now - lastInteraction > THROTTLE_MS) {
        window.ReactNativeWebView.postMessage('user-interaction');
        lastInteraction = now;
      }
    }

    // Tap detection for 5-tap - Use touchend on mobile (click doesn't always fire)
    // Send coordinates for spatial proximity detection
    document.addEventListener('touchend', function(e) {
      if (e.changedTouches && e.changedTouches.length > 0) {
        var touch = e.changedTouches[0];
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'FIVE_TAP_CLICK',
          x: touch.clientX,
          y: touch.clientY
        }));
      }
    }, true);
    
    // A mouse click fires no touch event, so a mouse (USB or Bluetooth, typically on an
    // Android TV) would never count toward the tap sequence. pointerType tells the two
    // apart, so a touch is not counted twice.
    document.addEventListener('pointerup', function(e) {
      if (e.pointerType === 'mouse' && e.button === 0) {
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'FIVE_TAP_CLICK',
          x: e.clientX,
          y: e.clientY
        }));
      }
    }, true);

    // Click handler for desktop/fallback - Also send user-interaction for screensaver reset
    document.addEventListener('click', function(e) {
      sendInteraction();
    }, true);

    // Scroll avec throttling (évite 50+ msg/sec)
    document.addEventListener('scroll', sendInteraction, true);

    // #235: a person at the screen, not a page that scrolls itself: touches and keys only,
    // at most once a second, so the URL rotation can wait for them.
    ${reportPageTouches ? `
    (function() {
      var lastTouch = 0;
      function pageTouch() {
        var now = Date.now();
        if (now - lastTouch > 1000) {
          lastTouch = now;
          window.ReactNativeWebView.postMessage('page-touch');
        }
      }
      document.addEventListener('touchstart', pageTouch, true);
      document.addEventListener('keydown', pageTouch, true);
    })();
    ` : ''}

    ${pullToRefresh ? pullToRefreshScript(pullRefreshToken) : ''}

    // Touch events avec throttling (for screensaver only, not for tap counting)
    document.addEventListener('touchstart', sendInteraction, true);
    document.addEventListener('touchmove', sendInteraction, true);

    // Keyboard / text input events — typing with the on-screen keyboard does NOT
    // produce touch/scroll/click events, so without these the inactivity timer
    // (screensaver + "Return to Start Page") keeps counting down while the user is
    // typing into a text field. Android soft keyboards with predictive text fire
    // 'keydown' with keyCode 229 and often skip per-character key events, but
    // 'input' and 'compositionupdate' fire reliably for every character, so we
    // listen to all of them (throttled via sendInteraction).
    document.addEventListener('keydown', sendInteraction, true);
    document.addEventListener('input', sendInteraction, true);
    document.addEventListener('compositionupdate', sendInteraction, true);

    // ==================== speechSynthesis Polyfill ====================
    // Android WebView does not implement the Web Speech API (speechSynthesis).
    // This polyfill bridges window.speechSynthesis.speak() to FreeKiosk's native
    // Android TextToSpeech engine via postMessage → React Native → NativeModules.
    // It also enumerates real TTS voices (Google TTS etc.) via async query.
    // This allows web apps that use TTS to work transparently in kiosk mode.
    (function() {
      // Only polyfill if speechSynthesis is missing or non-functional
      if (window.speechSynthesis && typeof window.speechSynthesis.speak === 'function') {
        try {
          var testVoices = window.speechSynthesis.getVoices();
          // If native implementation returns voices, it might be real. Still polyfill
          // because Android WebView speechSynthesis is notoriously broken (returns
          // voices but speak() is a no-op). Only skip if there are > 2 voices.
          if (testVoices && testVoices.length > 2) return;
        } catch(e) {}
      }

      var _fkVoices = [];
      var _fkVoicesLoaded = false;
      var _fkVoicesChangedCbs = [];
      var _fkSpeaking = false;
      var _fkEndTimer = null;
      var _fkPendingSpeak = null;  // utterance queued while voices not yet loaded

      // Request real TTS voices from native Android
      function _fkLoadVoices() {
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'SPEECH_SYNTH_GET_VOICES'
        }));
      }

      // Called from native via injectJavaScript when voices are ready
      window.__fkSetVoices = function(voicesJson) {
        try {
          var voices = JSON.parse(voicesJson);
          _fkVoices = voices.map(function(v, i) {
            return {
              default: v.default || (i === 0),
              lang: v.lang || 'en-US',
              localService: v.localService !== false,
              name: v.name || ('Voice ' + i),
              voiceURI: v.voiceUri || v.name || ('voice-' + i)
            };
          });
          _fkVoicesLoaded = true;
          // Fire voiceschanged event for each registered callback
          var evt = new Event('voiceschanged');
          _fkVoicesChangedCbs.forEach(function(cb) { try { cb(evt); } catch(e) {} });
          _fkVoicesChangedCbs = [];
          // If an utterance was queued before voices loaded, speak it now
          if (_fkPendingSpeak) {
            var u = _fkPendingSpeak;
            _fkPendingSpeak = null;
            synth.speak(u);
          }
        } catch(e) {
          console.error('[FreeKiosk] Failed to parse voices:', e);
        }
      };

      function FKSpeechSynthesisUtterance(text) {
        this.text = text || '';
        this.lang = '';
        this.pitch = 1;
        this.rate = 1;
        this.volume = 1;
        this.voice = null;
        this.onstart = null;
        this.onend = null;
        this.onerror = null;
        this.onpause = null;
        this.onresume = null;
        this.onmark = null;
        this.onboundary = null;
      }
      window.SpeechSynthesisUtterance = FKSpeechSynthesisUtterance;

      var synth = {
        speaking: false,
        pending: false,
        paused: false,
        speak: function(utterance) {
          if (!utterance || !utterance.text) return;
          // If voices not yet loaded, queue the utterance
          if (!_fkVoicesLoaded) {
            _fkPendingSpeak = utterance;
            _fkLoadVoices();
            return;
          }
          this.speaking = true;
          _fkSpeaking = true;
          // Pick the best voice: use utterance.voice if set, else find matching lang
          var voiceUri = '';
          var lang = utterance.lang || '';
          if (utterance.voice && utterance.voice.voiceURI) {
            voiceUri = utterance.voice.voiceURI;
            lang = utterance.voice.lang || lang;
          } else if (lang) {
            // Find a voice matching the requested language
            var exactMatch = _fkVoices.find(function(v) { return v.lang === lang; });
            var prefixMatch = _fkVoices.find(function(v) { return v.lang.indexOf(lang.split('-')[0]) === 0; });
            var bestVoice = exactMatch || prefixMatch || (utterance.voice || (_fkVoices[0] || null));
            if (bestVoice && bestVoice.voiceURI) {
              voiceUri = bestVoice.voiceURI;
              lang = bestVoice.lang || lang;
            }
          }
          window.ReactNativeWebView.postMessage(JSON.stringify({
            type: 'SPEECH_SYNTH_SPEAK',
            text: utterance.text,
            lang: lang,
            voiceUri: voiceUri,
            rate: utterance.rate || 1,
            pitch: utterance.pitch || 1,
            volume: utterance.volume || 1
          }));
          if (utterance.onstart) {
            try { utterance.onstart(new Event('start')); } catch(e) {}
          }
          // Estimate duration and fire onend (rough: 100ms per character for normal rate)
          if (_fkEndTimer) clearTimeout(_fkEndTimer);
          var estimatedMs = Math.max(500, utterance.text.length * 100 / (utterance.rate || 1));
          var self = this;
          var utt = utterance;
          _fkEndTimer = setTimeout(function() {
            self.speaking = false;
            _fkSpeaking = false;
            if (utt.onend) {
              try { utt.onend(new Event('end')); } catch(e) {}
            }
          }, estimatedMs);
        },
        cancel: function() {
          this.speaking = false;
          _fkSpeaking = false;
          _fkPendingSpeak = null;
          if (_fkEndTimer) { clearTimeout(_fkEndTimer); _fkEndTimer = null; }
          window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'SPEECH_SYNTH_CANCEL' }));
        },
        pause: function() { this.paused = true; },
        resume: function() { this.paused = false; },
        getVoices: function() {
          // Trigger async load on first call (browsers typically call getVoices()
          // and then listen for voiceschanged event to get the real list)
          if (!_fkVoicesLoaded && _fkVoices.length === 0) {
            _fkLoadVoices();
          }
          return _fkVoices.slice();
        },
        addEventListener: function(type, fn) {
          if (type === 'voiceschanged') {
            if (_fkVoicesLoaded) {
              // Voices already loaded, fire immediately
              try { fn(new Event('voiceschanged')); } catch(e) {}
            } else {
              _fkVoicesChangedCbs.push(fn);
              _fkLoadVoices();
            }
          }
        },
        removeEventListener: function(type, fn) {
          if (type === 'voiceschanged') {
            _fkVoicesChangedCbs = _fkVoicesChangedCbs.filter(function(cb) { return cb !== fn; });
          }
        }
      };
      Object.defineProperty(synth, 'onvoiceschanged', {
        get: function() { return _fkVoicesChangedCbs[0] || null; },
        set: function(fn) {
          _fkVoicesChangedCbs = fn ? [fn] : [];
          if (fn && _fkVoicesLoaded) {
            try { fn(new Event('voiceschanged')); } catch(e) {}
          } else if (fn) {
            _fkLoadVoices();
          }
        }
      });
      Object.defineProperty(window, 'speechSynthesis', {
        get: function() { return synth; },
        configurable: true
      });
      // Voices load on first use (getVoices, a voiceschanged listener, speak). Loading them
      // here bound the native TTS engine for every page, including the ones that never speak.
    })();

    // PDF link interception: prevent <a download href="...pdf"> from triggering
    // the native Android DownloadManager — instead force a real navigation so
    // onShouldStartLoadWithRequest can redirect to the local PDF viewer.
    if (${pdfViewerEnabled ? 'true' : 'false'}) {
      function interceptPdfLinks() {
        document.querySelectorAll('a[href]').forEach(function(a) {
          if (a.__pdfIntercepted) return;
          var href = (a.getAttribute('href') || '').toLowerCase().split('?')[0].split('#')[0];
          var hasDownload = a.hasAttribute('download');
          if (href.endsWith('.pdf') || hasDownload) {
            a.__pdfIntercepted = true;
            // Strip the download attribute so Android doesn't trigger the DownloadManager
            a.removeAttribute('download');
          }
        });
      }
      // Run immediately and watch for DOM changes (SPAs)
      interceptPdfLinks();
      var pdfObserver = new MutationObserver(interceptPdfLinks);
      pdfObserver.observe(document.body, { childList: true, subtree: true });

      // PDF built by the page itself and handed over as a blob: URL (single-page apps that
      // fetch a PDF with an Authorization header, then download it through
      // URL.createObjectURL). Neither the native download listener nor the viewer, which is
      // another page, can read a blob: URL of this page, so read the bytes here and give them
      // to the app, which opens them in the viewer.
      var fkBlobs = {};
      var fkCreateObjectURL = URL.createObjectURL;
      var fkRevokeObjectURL = URL.revokeObjectURL;
      URL.createObjectURL = function(obj) {
        var u = fkCreateObjectURL.apply(URL, arguments);
        try { if (obj instanceof Blob) fkBlobs[u] = obj; } catch (e) {}
        return u;
      };
      function fkIsPdf(blob) {
        return !!blob && String(blob.type || '').toLowerCase().indexOf('pdf') !== -1;
      }
      URL.revokeObjectURL = function(u) {
        // The page often revokes right after clicking: the FileReader below already holds the Blob.
        // A PDF is kept for a minute: when the click did not go through the hooks below (#311),
        // the native download listener only asks for it a moment later, and the URL is gone.
        setTimeout(function() { delete fkBlobs[u]; }, fkIsPdf(fkBlobs[u]) ? 60000 : 0);
        return fkRevokeObjectURL.apply(URL, arguments);
      };
      function fkPostPdfBlob(blob) {
        var reader = new FileReader();
        reader.onload = function() {
          var s = String(reader.result);
          window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'PDF_BLOB', data: s.slice(s.indexOf(',') + 1) }));
        };
        reader.readAsDataURL(blob);
      }
      function fkSendPdfBlob(url) {
        var blob = fkBlobs[url];
        if (!fkIsPdf(blob)) return false;
        fkPostPdfBlob(blob);
        return true;
      }
      // Called by the native download listener (#311) for a blob: PDF that none of the hooks
      // below saw, e.g. a FileSaver.js style save (a click dispatched on a detached anchor,
      // which reaches neither HTMLAnchorElement.click nor the document listener).
      window.__fkOpenBlobPdf = function(url) {
        if (fkSendPdfBlob(url)) return;
        // Not tracked (created before this script ran): read it back from its URL
        fetch(url).then(function(r) { return r.blob(); }).then(function(b) {
          if (fkIsPdf(b)) fkPostPdfBlob(b);
        }).catch(function() {});
      };
      // Programmatic anchor.click() (even on a detached element) and real taps on a link
      var fkAnchorClick = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function() {
        if (this.href && this.href.indexOf('blob:') === 0 && fkSendPdfBlob(this.href)) return;
        return fkAnchorClick.apply(this, arguments);
      };
      document.addEventListener('click', function(e) {
        var a = e.target && e.target.closest ? e.target.closest('a[href^="blob:"]') : null;
        if (a && fkSendPdfBlob(a.href)) { e.preventDefault(); e.stopPropagation(); }
      }, true);
      var fkWindowOpen = window.open;
      window.open = function(u) {
        if (typeof u === 'string' && u.indexOf('blob:') === 0 && fkSendPdfBlob(u)) return null;
        return fkWindowOpen.apply(window, arguments);
      };
    }
  })();
  true;
  `;

  // Script d'injection pour forcer le clavier numérique
  const getKeyboardModeScript = (): string => {
    if (keyboardMode === 'default') {
      return '';
    }

    if (keyboardMode === 'force_numeric') {
      return `
        (function() {
          function forceNumericKeyboard() {
            const inputs = document.querySelectorAll('input');
            inputs.forEach(input => {
              // Ne pas modifier les types spéciaux
              const type = input.type.toLowerCase();
              if (type !== 'hidden' && type !== 'submit' && type !== 'button' && type !== 'checkbox' && type !== 'radio') {
                input.setAttribute('inputmode', 'numeric');
                input.setAttribute('pattern', '[0-9]*');
              }
            });
          }
          
          // Appliquer immédiatement
          forceNumericKeyboard();
          
          // Observer les changements du DOM
          const observer = new MutationObserver(forceNumericKeyboard);
          observer.observe(document.body, { childList: true, subtree: true });
        })();
      `;
    }

    if (keyboardMode === 'none') {
      // #148: no on-screen keyboard, for pages filled by a barcode scanner. inputmode="none"
      // keeps the field focusable and typed into, it only tells Android not to show the IME.
      return `
        (function() {
          var SKIP = { hidden: 1, submit: 1, button: 1, checkbox: 1, radio: 1, reset: 1, file: 1, image: 1 };
          function noKeyboard() {
            var fields = document.querySelectorAll('input, textarea, [contenteditable]');
            for (var i = 0; i < fields.length; i++) {
              var f = fields[i];
              if (f.tagName === 'INPUT' && SKIP[(f.type || '').toLowerCase()]) continue;
              if (f.getAttribute('inputmode') !== 'none') f.setAttribute('inputmode', 'none');
            }
          }
          noKeyboard();
          // A field focused before this ran (autofocus) keeps the keyboard it opened with:
          // focus it again so the new inputmode is read.
          var active = document.activeElement;
          if (active && active !== document.body && active.getAttribute('inputmode') === 'none') {
            active.blur();
            active.focus();
          }
          var observer = new MutationObserver(noKeyboard);
          observer.observe(document.body, { childList: true, subtree: true });
        })();
      `;
    }

    if (keyboardMode === 'smart') {
      return `
        (function() {
          function smartDetectNumeric() {
            const inputs = document.querySelectorAll('input');
            inputs.forEach(input => {
              const type = input.type.toLowerCase();
              const name = (input.name || '').toLowerCase();
              const id = (input.id || '').toLowerCase();
              const placeholder = (input.placeholder || '').toLowerCase();
              const className = (input.className || '').toLowerCase();
              
              // Détecter les champs numériques
              const isNumericType = type === 'number' || type === 'tel';
              const hasNumericPattern = input.pattern && /[0-9]/.test(input.pattern);
              const hasNumericName = /price|quantity|qty|amount|number|num|phone|tel|code|zip|postal|card/.test(name + id + placeholder + className);
              
              if (isNumericType || hasNumericPattern || hasNumericName) {
                input.setAttribute('inputmode', 'numeric');
                input.setAttribute('pattern', '[0-9]*');
              }
            });
          }
          
          // Appliquer immédiatement
          smartDetectNumeric();
          
          // Observer les changements du DOM
          const observer = new MutationObserver(smartDetectNumeric);
          observer.observe(document.body, { childList: true, subtree: true });
        })();
      `;
    }

    return '';
  };

  const combinedInjectedJavaScript = injectedJavaScript + getKeyboardModeScript();

  // Gestion des messages venant de la webview
  const settlePrinterRequest = (payload: Record<string, unknown>) => {
    // Double-stringify so the JSON survives being embedded in a JS string literal.
    const safeArg = JSON.stringify(JSON.stringify(payload));
    webViewRef.current?.injectJavaScript(`window.__fkSettle && window.__fkSettle(${safeArg}); true;`);
  };

  const originOf = (address?: string): string | null =>
    address?.trim().match(/^[a-z]+:\/\/[^/?#]+/i)?.[0].toLowerCase() ?? null;

  /** No allow-list means any displayed page may print. */
  const printerOriginAllowed = (address?: string): boolean => {
    if (!printOrigins) return true;
    const origin = originOf(address);
    return origin !== null && printOrigins.some((entry) => originOf(entry) === origin);
  };

  /** Only the main-frame bridge holds the nonce, and an iframe has no way to learn it. */
  const isFromPageBridge = (data: any): boolean => data.nonce === printerNonceRef.current;

  const rotatePrinterNonce = () => {
    const nonce = makePrinterNonce();
    printerNonceRef.current = nonce;
    setPrinterNonce(nonce);
  };

  // A frame print copies the frame into the page, and the print dialog renders the page again
  // each time its options change: the copy goes once the dialog is closed, which only the
  // native side knows (bounded there to two minutes).
  const framePrintTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearFramePrint = () => {
    if (framePrintTimer.current) clearTimeout(framePrintTimer.current);
    framePrintTimer.current = null;
    webViewRef.current?.injectJavaScript('window.__fkClearFramePrint && window.__fkClearFramePrint(); true;');
  };
  const clearFramePrintWhenDone = () => {
    if (framePrintTimer.current) clearTimeout(framePrintTimer.current);
    const check = () => {
      PrintModule.isPrintActive()
        .then((active) => {
          if (active) framePrintTimer.current = setTimeout(check, 1000);
          else clearFramePrint();
        })
        .catch(() => clearFramePrint());
    };
    framePrintTimer.current = setTimeout(check, 1000);
  };
  React.useEffect(() => () => {
    if (framePrintTimer.current) clearTimeout(framePrintTimer.current);
  }, []);

  const handlePrinterRequest = (data: any, pageUrl?: string) => {
    // The API is only injected when Silent Print is on, but any page can post this message itself.
    if (!silentPrintEnabled) return;

    // Dropped in silence: an answer would settle whatever request holds that id in the page.
    if (!isFromPageBridge(data)) {
      console.warn('[FreeKiosk] Printer request dropped: not from the page bridge');
      return;
    }

    const id = data.id;
    const fail = (code: string, message: string) =>
      settlePrinterRequest({ id, ok: false, code, message });

    // data.origin is where the bridge posted from; pageUrl is where the main frame had got to by
    // the time the message landed, which a navigation right after the post can have moved on.
    if (!printerOriginAllowed(data.origin) || !printerOriginAllowed(pageUrl)) {
      console.warn('[FreeKiosk] Printer request blocked for origin:', data.origin, pageUrl);
      fail('ORIGIN_NOT_ALLOWED', 'This page is not allowed to print');
      return;
    }

    const options = {
      widthDots: escPosWidthDots,
      cut: escPosCut,
      feedLines: escPosFeedLines,
    };
    const payload = data.data || {};
    let work: Promise<unknown>;
    switch (data.op) {
      case 'getStatus':
        work = SilentPrintModule.status();
        break;
      case 'print':
        work = SilentPrintModule.printPage(payload.jobName ?? null, options);
        break;
      case 'printImage':
        work = SilentPrintModule.printImage(payload.base64 ?? '', options);
        break;
      default:
        fail('UNKNOWN_OP', `Unknown printer operation: ${data.op}`);
        return;
    }

    work
      .then((value) => settlePrinterRequest({ id, ok: true, value }))
      .catch((err: any) => fail(err?.code ?? 'ERROR', err?.message ?? 'Printing failed'));
  };

  // The native WebView, captured as it is rendered (see nativeConfig below): the ref the
  // WebView hands out has no loadUrl, and a page cannot navigate itself to file:// (that is
  // what the native download listener does for http PDFs).
  const nativeWebViewRef = useRef<any>(null);
  const NativeWebViewWithRef = useMemo(() => forwardRef<any, any>((props, ref) => {
    const setRef = useCallback((node: any) => {
      nativeWebViewRef.current = node;
      if (typeof ref === 'function') {
        ref(node);
      } else if (ref) {
        ref.current = node;
      }
    }, [ref]);
    const NativeView: any = NativeRNCWebView;
    return <NativeView {...props} ref={setRef} />;
  }), []);

  // A PDF the page built as a blob: URL, sent by the script injected when the PDF viewer is on.
  // Written to the cache (the previous one is removed) and opened in the local viewer.
  const MAX_BLOB_PDF_BASE64_CHARS = 40 * 1024 * 1024; // about 30 MB of PDF
  const openBlobPdf = async (base64: unknown): Promise<void> => {
    if (typeof base64 !== 'string' || base64.length === 0 || base64.length > MAX_BLOB_PDF_BASE64_CHARS) {
      console.warn('[FreeKiosk] PDF blob ignored (empty or too large)');
      return;
    }
    try {
      const dir = `${RNFS.CachesDirectoryPath}/fk-pdf`;
      if (await RNFS.exists(dir)) {
        for (const f of await RNFS.readDir(dir)) {
          await RNFS.unlink(f.path).catch(() => {});
        }
      } else {
        await RNFS.mkdir(dir);
      }
      const path = `${dir}/blob-${Date.now()}.pdf`;
      await RNFS.writeFile(path, base64, 'base64');
      const viewerUrl = `file:///android_asset/pdfjs/viewer.html?file=${encodeURIComponent(`file://${path}`)}`;
      console.log('[FreeKiosk] PDF blob received, opening in viewer');
      if (nativeWebViewRef.current) {
        NativeWebViewCommands.loadUrl(nativeWebViewRef.current, viewerUrl);
      }
    } catch (e) {
      console.error('[FreeKiosk] Could not open the PDF blob:', e);
    }
  };

  const onMessageHandler = (event: any) => {
    const message = event.nativeEvent.data;
    
    if (message === 'page-touch') {
      onPageTouch?.();
    } else if (pullToRefresh && message === `pull-refresh:${pullRefreshToken}`) {
      webViewRef.current?.reload();
    } else if (message === 'user-interaction' && onUserInteraction) {
      onUserInteraction();
    } else if (message.startsWith('{')) {
      // Parse JSON message
      try {
        const data = JSON.parse(message);
        // A dashboard tile kept loaded in the background must not reach what the tile on
        // screen shares: native TTS, or a print (which prints the page on screen).
        if (inactive && HIDDEN_TILE_IGNORED_MESSAGES.includes(data.type)) return;
        if (data.type === 'FIVE_TAP_CLICK' && onUserInteraction) {
          onUserInteraction({ isTap: true, x: data.x, y: data.y });
        } else if (data.type === 'SPEECH_SYNTH_SPEAK') {
          // speechSynthesis polyfill: bridge to native Android TTS
          if (HttpServerModule?.speak) {
            HttpServerModule.speak(data.text || '', data.lang || '', data.voiceUri || '')
              .catch((err: any) => console.error('[WebView] TTS speak failed:', err));
          }
        } else if (data.type === 'SPEECH_SYNTH_CANCEL') {
          // speechSynthesis polyfill: stop native TTS
          if (HttpServerModule?.stopSpeaking) {
            HttpServerModule.stopSpeaking()
              .catch((err: any) => console.error('[WebView] TTS cancel failed:', err));
          }
        } else if (data.type === 'SPEECH_SYNTH_GET_VOICES') {
          // speechSynthesis polyfill: query available TTS voices from native
          if (HttpServerModule?.getTtsVoices) {
            HttpServerModule.getTtsVoices()
              .then((voices: any[]) => {
                const voicesJson = JSON.stringify(voices || []);
                // Use JSON.stringify on the already-stringified JSON to properly escape
                // quotes and special chars for injection into a JS string literal
                const safeArg = JSON.stringify(voicesJson);
                webViewRef.current?.injectJavaScript(
                  `window.__fkSetVoices && window.__fkSetVoices(${safeArg}); true;`
                );
              })
              .catch((err: any) => console.error('[WebView] TTS getVoices failed:', err));
          }
        } else if (data.type === 'PRINT_REQUEST') {
          // Handle print request from window.print()
          PrintModule.printWebView(data.title || 'FreeKiosk Print', data.paperSize || 'A4')
            .then(() => {
              console.log('[WebView] Print job started');
              if (data.framePrint) clearFramePrintWhenDone();
            })
            .catch((err: any) => {
              console.error('[WebView] Print failed:', err);
              if (data.framePrint) clearFramePrint();
            });
        } else if (data.type === 'FK_PRINTER') {
          handlePrinterRequest(data, event.nativeEvent?.url);
        } else if (data.type === 'FULLY_API' && fullyApiEnabled) {
          const request = parseFullyCommand(data, fullyApiToken);
          if (request?.command === 'showToast') {
            HttpServerModule?.showToast?.(request.text)
              .catch((err: any) => console.error('[WebView] Toast failed:', err));
          } else if (request) {
            onFullyCommand?.(request);
          }
        } else if (data.type === 'PDF_BLOB' && pdfViewerEnabled) {
          openBlobPdf(data.data);
        } else if (data.type === 'PDF_VIEWER_CLOSE') {
          // User closed PDF viewer, go back to previous page
          if (webViewRef.current) {
            webViewRef.current.goBack();
          }
        }
      } catch (e) {
        // Ignore parse errors
      }
    } else if (message === 'FIVE_TAP_CLICK' && onUserInteraction) {
      // Legacy: Dedicated tap event for 5-tap detection (no coordinates)
      onUserInteraction({ isTap: true });
    }
  };

  const handleError = (event: WebViewErrorEvent): void => {
    console.error('[FreeKiosk] WebView error:', event.nativeEvent);
    setErrorReason(loadErrorReason(event.nativeEvent));
    setError(true);
    setLoading(false);
    
    // Load about:blank to clear the native Android error page
    // This is the ONLY way to prevent the native WebView error page from covering our overlay
    webViewRef.current?.injectJavaScript('window.location.href = "about:blank"; true;');
    
    if (autoReload) scheduleAutoReload();
  };

  const handleHttpError = (event: any): void => {
    const statusCode = event.nativeEvent.statusCode;
    const failedUrl = event.nativeEvent.url;
    console.error('[FreeKiosk] HTTP Error:', statusCode, failedUrl);

    // Only treat the error as fatal when it comes from the main document.
    // onReceivedHttpError also fires for sub-resources (images, scripts,
    // favicons…); a 404 on those must not hijack an otherwise-working page.
    if (failedUrl && lastTopFrameUrlRef.current && failedUrl !== lastTopFrameUrlRef.current) {
      return;
    }

    // 4xx responses carry a page body the site wants shown, notably Cloudflare's
    // JS challenge, served as 403. Let it render like a browser would.
    if (statusCode >= 400 && statusCode < 500) {
      return;
    }

    // Show the error overlay (with the fallback settings button) for any other
    // main-page HTTP error code, regardless of autoReload — otherwise the user is stranded
    // with no way back to settings when the page can't load (#180).
    setErrorReason('HTTP ' + statusCode);
    setError(true);
    setLoading(false);
    webViewRef.current?.injectJavaScript('window.location.href = "about:blank"; true;');

    // Auto-retry only when the feature is enabled.
    if (autoReload) scheduleAutoReload();
  };

  // #198 — The Chromium renderer process died (typically an OOM kill). The native
  // RNCWebViewClient already returns true so the app process survives, but the WebView
  // instance is now defunct (blank white screen) and, per Android's contract, must be
  // remounted rather than reused. Best-effort clear the WebView cache to rebuild the
  // corrupted Chromium code-cache index, then ask the parent to bump webViewKey for a
  // full remount (same recovery pattern as inactivity return / planner).
  const handleRenderProcessGone = (event: WebViewRenderProcessGoneEvent): void => {
    const didCrash = !!event?.nativeEvent?.didCrash;
    console.error('[FreeKiosk] WebView renderer process gone (didCrash=' + didCrash + '), recovering...');
    try {
      webViewRef.current?.clearCache(true);
    } catch {
      // Defunct WebView — clearing may throw; the remount below is the real recovery.
    }
    if (onRenderProcessGone) {
      onRenderProcessGone(didCrash);
    }
  };

  const handleReload = (): void => {
    setRetryKey(k => k + 1);
    setError(false);
    setLoading(true);
    setPageLoaded(false);
    pageShownRef.current = false;
    blockedCandidateUrlRef.current = null;
  };

  const handleNavigateToSettings = (): void => {
    navigation.navigate('Pin');
  };

  // The PIN screen forwards the tab, so Settings opens on Advanced, where Cloud lives.
  const handleConnectCloud = (): void => {
    navigation.navigate('Pin', { initialTab: 'advanced' });
  };

  const handleDiscoverCloud = (): void => {
    Linking.openURL(cloudSignupLink('welcome_screen')).catch(err =>
      console.error('[FreeKiosk] Failed to open Cloud URL:', err)
    );
  };

  const handleOpenGitHub = (): void => {
    Linking.openURL('https://github.com/rushb-fr/freekiosk').catch(err =>
      console.error('[FreeKiosk] Failed to open GitHub URL:', err)
    );
  };

  if (!url) {
    return (
      <View style={styles.welcomeContainer}>
        <ScrollView 
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          <Animated.View style={[styles.welcomeContent, { opacity: fadeAnim }]}>
              
              {/* Logo / Icon */}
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
            <Text style={styles.welcomeTitle}>FreeKiosk</Text>
            <Text style={styles.welcomeSubtitle}>
              {t('components.webView.welcomeSubtitle')}
            </Text>

            {/* Features List */}
            <View style={styles.featuresList}>
              <FeatureItem
                icon="shield-check"
                text={t('components.webView.featureSecureKiosk')}
              />
              <FeatureItem
                icon="flash"
                text={t('components.webView.featureOptimalPerformance')}
              />
              <FeatureItem
                icon="github"
                text={t('components.webView.featureOpenSource')}
              />
            </View>

            {/* Cloud enrolment state for a QR-provisioned device */}
            {provisioning.state !== 'none' && (
              <View style={styles.provisioningBox}>
                <Text style={styles.provisioningText}>
                  {provisioning.state === 'enrolling'
                    ? t('components.webView.provisioningEnrolling', { attempts: provisioning.attempts })
                    : provisioning.state === 'retrying'
                      ? t('components.webView.provisioningRetrying', { attempts: provisioning.attempts })
                      : t('components.webView.provisioningFailed', { error: provisioning.error })}
                </Text>
              </View>
            )}

            {/* Action Button */}
            <TouchableOpacity
              style={[styles.setupButton, styles.rowCenter]}
              onPress={handleNavigateToSettings}
              activeOpacity={0.8}
            >
              <Icon name="rocket-launch" size={20} color="#2b7fff" style={styles.buttonLeadingIcon} />
              <Text style={styles.setupButtonText}>
                {t('components.webView.startConfiguration')}
              </Text>
            </TouchableOpacity>

            {/* FreeKiosk Cloud: not shown once enrolled or while a QR enrolment is running */}
            {showCloudPromo && (
              <View style={styles.cloudPromoBox} testID="welcome-cloud-promo">
                <View style={styles.cloudPromoHeader}>
                  <Icon name="cloud-outline" size={22} color="#fff" style={styles.buttonLeadingIcon} />
                  <Text style={styles.cloudPromoTitle}>{t('components.webView.cloudTitle')}</Text>
                </View>
                <Text style={styles.cloudPromoText}>{t('components.webView.cloudText')}</Text>
                <View style={styles.cloudPromoActions}>
                  <TouchableOpacity
                    style={styles.cloudPromoPrimary}
                    onPress={handleConnectCloud}
                    activeOpacity={0.8}
                  >
                    <Text style={styles.cloudPromoPrimaryText}>{t('components.webView.cloudConnect')}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.cloudPromoSecondary}
                    onPress={handleDiscoverCloud}
                    activeOpacity={0.7}
                  >
                    <Text style={styles.cloudPromoSecondaryText}>{t('components.webView.cloudDiscover')}</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {/* Hint */}
            <View style={styles.hintContainer}>
              <Text style={styles.hintText}>
                {t(Platform.isTV ? 'components.webView.tapHintTv' : 'components.webView.tapHint')}
              </Text>
            </View>

            {/* Footer */}
            <TouchableOpacity onPress={handleOpenGitHub} activeOpacity={0.7} style={styles.githubLink}>
              <Icon name="github" size={16} color="rgba(255, 255, 255, 0.85)" style={styles.githubLinkIcon} />
              <Text style={styles.githubLinkText}>{t('components.webView.supportOnGithub')}</Text>
            </TouchableOpacity>
            <Text style={styles.footerText}>
              {appVersion ? t('components.webView.footerVersion', { version: appVersion }) : t('components.webView.footerByRushb')}
            </Text>
          </Animated.View>
        </ScrollView>
      </View>
    );
  }

  // Only bind the reader to the configured HTTPS origin, never a redirect or iframe.
  // A change of origin or opt-in remounts the view before any page script runs.
  const origin = webNfcEnabled ? originOf(url) : null;
  const nfcOrigin = origin?.startsWith('https://') && !/[*@]/.test(origin) ? origin : null;
  const nfcState = inactive || webNfcPaused ? 'paused' : 'active';

  return (
    <View style={styles.container}>
      <WebView
        key={nfcOrigin ? `${retryKey}:${nfcOrigin}` : retryKey}
        nativeID={nfcOrigin ? `web-nfc:${nfcState}:${nfcOrigin}` : undefined}
        ref={webViewRef}
        nativeConfig={{ component: NativeWebViewWithRef as any }}
        source={{ uri: error ? 'about:blank' : url }}
        style={[styles.webview, darkWebViewBackground && styles.webviewDark]}
        
        // User Agent - Modern Chrome on Android to avoid WAF blocks (e.g. SiteGround)
        // Custom UA takes precedence if set, otherwise use a recent Chrome stable UA
        userAgent={customUserAgent?.trim() || defaultUserAgent()}
        
        originWhitelist={webViewOriginWhitelist(pdfViewerEnabled, allowIntentLinks)}
        mixedContentMode={nfcOrigin ? 'never' : 'always'}
        // Left undefined when off, so the library default ('always') applies as before.
        overScrollMode={disableOverscroll ? 'never' : undefined}
        onHttpError={handleHttpError}
        basicAuthCredential={basicAuthCredential}

        onLoadStart={() => {
          // Retires the old nonce at once: a page cannot post a request and then navigate to an
          // allow-listed origin to get it past the URL check.
          if (silentPrintEnabled) rotatePrinterNonce();

          // #263: a reload reuses a cached image, script or style sheet still within its
          // max-age, so a site updated behind a long-lived kiosk shows its new page with old
          // files. cacheMode LOAD_NO_CACHE does not change that (checked on an Android 15
          // emulator: the cached file was never fetched again); clearing the cache does.
          // Done on every page load, whoever starts it: the page itself, FreeKiosk or a command.
          if (alwaysLoadFromNetwork) webViewRef.current?.clearCache(true);

          // Don't reset error state when loading about:blank (error recovery)
          if (!error) {
            setLoading(true);
            setPageLoaded(false);
          }

          // Fire OS/Fire Tablet workaround: Force hide loading spinner after 10s
          // This handles cases where onLoadEnd doesn't fire on SPAs or redirects.
          // Only start the timer once — don't reset it on intermediate redirect/frame
          // events, otherwise a redirect chain can keep resetting the countdown forever.
          if (!error && !loadingTimeoutRef.current) {
            loadingTimeoutRef.current = setTimeout(() => {
              setLoading(false);
              loadingTimeoutRef.current = null;
            }, 10000);
          }
        }}
        onLoad={(event) => {
          const loadedUrl = event.nativeEvent.url;
          if (error || loadedUrl === 'about:blank') return;
          if (!pageShownRef.current && loadedUrl === blockedCandidateUrlRef.current) {
            blockedCandidateUrlRef.current = null;
            showBlockedPage(loadedUrl);
          } else {
            pageShownRef.current = true;
            blockedCandidateUrlRef.current = null;
          }
        }}
        onLoadEnd={() => {
          // Don't mark as loaded when loading about:blank during error state
          if (!error) {
            setLoading(false);
            setPageLoaded(true);
          }

          // Clear timeout since load completed normally
          if (loadingTimeoutRef.current) {
            clearTimeout(loadingTimeoutRef.current);
            loadingTimeoutRef.current = null;
          }
        }}
        onLoadProgress={({ nativeEvent }) => {
          // For SPAs like Nuxt/Home Assistant, hide spinner when fully loaded
          if (nativeEvent.progress === 1 && !error) {
            setLoading(false);
            setPageLoaded(true);

            // Clear timeout since we've reached 100%
            if (loadingTimeoutRef.current) {
              clearTimeout(loadingTimeoutRef.current);
              loadingTimeoutRef.current = null;
            }
          }
        }}
        onError={handleError}
        onRenderProcessGone={handleRenderProcessGone}

        javaScriptEnabled={true}
        domStorageEnabled={true}
        injectedJavaScript={combinedInjectedJavaScript}
        // #177: the media guard as a document-start script in every frame, cross-origin iframes
        // too (our react-native-webview patch); main frame only without DOCUMENT_START_SCRIPT.
        // Only with the option on: the guard wraps play(), Audio, AudioContext and getUserMedia, which
        // a page should not see changed when nobody asked to pause its media.
        injectedJavaScriptBeforeContentLoaded={documentStartScript}
        injectedJavaScriptBeforeContentLoadedForMainFrameOnly={false}
        // Android ignores this (injection runs from onPageFinished), but the nonce rests on it.
        injectedJavaScriptForMainFrameOnly={true}

        onMessage={onMessageHandler}

        startInLoadingState={true}

        onShouldStartLoadWithRequest={(request: ShouldStartLoadRequest) => {
          // Security: Block dangerous URL schemes
          const urlLower = request.url.toLowerCase();
          
          // Allow file:// only for our bundled PDF viewer
          if (urlLower.startsWith('file:///android_asset/pdfjs/')) {
            return true;
          }
          
          // #149: a link to an intent: URI. Only reaches here when the setting is on (the
          // origin whitelist lets it through); the app is started natively, and the page stays.
          if (isIntentUri(request.url)) {
            if (allowIntentLinks) openIntentLink(request.url);
            return false;
          }

          // content:// (#385) is the page picked with "Choose a local HTML file": a page may not
          // navigate to one, as it may not to file://.
          if (urlLower.startsWith('file://') ||
              urlLower.startsWith('content://') ||
              urlLower.startsWith('javascript:')) {
            console.warn('[FreeKiosk] Blocked dangerous URL scheme:', request.url);
            return false;
          }
          
          // data: URLs - allow when window.print() is enabled (some label/receipt sites
          // generate print content as data:text/html popups)
          if (urlLower.startsWith('data:')) {
            if (windowPrintEnabled || printToSilent) {
              console.log('[FreeKiosk] Allowing data: URL (printing enabled)');
              return true;
            }
            console.warn('[FreeKiosk] Blocked data: URL (printing disabled):', request.url.substring(0, 100));
            return false;
          }

          // PDF Viewer: intercept PDF links and redirect to local viewer
          if (pdfViewerEnabled && request.isTopFrame) {
            // Check direct PDF URLs (path ends with .pdf)
            const urlPath = urlLower.split('?')[0].split('#')[0];
            let pdfUrl: string | null = null;

            if (urlPath.endsWith('.pdf')) {
              pdfUrl = request.url;
            }

            // Check Google redirect URLs: google.com/url?...url=<pdf_url>...
            if (!pdfUrl && (urlLower.includes('google.com/url?') || urlLower.includes('google.com/url&'))) {
              try {
                const queryStart = request.url.indexOf('?');
                if (queryStart !== -1) {
                  const queryStr = request.url.substring(queryStart + 1);
                  const params = queryStr.split('&');
                  for (const param of params) {
                    const [key, ...valueParts] = param.split('=');
                    if (key === 'url' || key === 'q') {
                      const targetUrl = decodeURIComponent(valueParts.join('='));
                      const targetPath = targetUrl.toLowerCase().split('?')[0].split('#')[0];
                      if (targetPath.endsWith('.pdf')) {
                        pdfUrl = targetUrl;
                        break;
                      }
                    }
                  }
                }
              } catch (e) {
                // Invalid URL, ignore
              }
            }

            if (pdfUrl) {
              console.log('[FreeKiosk] PDF detected, opening in viewer:', pdfUrl);
              const viewerUrl = `file:///android_asset/pdfjs/viewer.html?file=${encodeURIComponent(pdfUrl)}`;
              if (webViewRef.current) {
                webViewRef.current.injectJavaScript(
                  `window.location.href = ${JSON.stringify(viewerUrl)}; true;`
                );
              }
              return false;
            }
          }

          // URL Filtering (blacklist/whitelist)
          if (isUrlBlocked(request.url)) {
            showBlockedFeedback(request.url);
            // Android sends no isTopFrame, so only an explicit false rules a frame out. Whether the
            // main page was meant is settled by onLoad, which Android fires with this very address
            // when it cancels the main-frame load, and with the page's own address otherwise.
            if (request.isTopFrame !== false && !pageShownRef.current) {
              blockedCandidateUrlRef.current = request.url;
            }
            return false;
          }

          // Remember the main-document navigation target so HTTP errors can be
          // attributed to the main frame vs. a sub-resource (see handleHttpError).
          if (request.isTopFrame) {
            lastTopFrameUrlRef.current = request.url;
          }

          return true;
        }}

        onNavigationStateChange={(navState) => {
          // Track web navigation state (for back button and dashboard nav)
          if (onNavigationStateChange) {
            onNavigationStateChange({
              canGoBack: navState.canGoBack,
              canGoForward: navState.canGoForward,
              title: navState.title || '',
            });
          }
          // Report URL changes for inactivity return feature
          if (onPageNavigated && navState.url) {
            onPageNavigated(navState.url);
          }
          // URL Filtering: catch SPA/client-side navigations (pushState, router.push)
          // that don't trigger onShouldStartLoadWithRequest
          if (navState.url && !isGoingBackRef.current && isUrlBlocked(navState.url)) {
            showBlockedFeedback(navState.url);
            // Navigate back to cancel the SPA navigation
            isGoingBackRef.current = true;
            if (webViewRef.current) {
              webViewRef.current.goBack();
            }
            // Reset guard after a short delay
            setTimeout(() => { isGoingBackRef.current = false; }, 500);
          }
        }}

        textZoom={100}
        scalesPageToFit={true}
        cacheEnabled={true}
        incognito={false}
        sharedCookiesEnabled={true}
        thirdPartyCookiesEnabled={true}
        
        // Storage settings for Pinia/Nuxt compatibility
        cacheMode="LOAD_DEFAULT"
        
        // Allow popups/new windows - required for some login flows
        // Instead of opening a new window, we redirect in the same WebView
        setSupportMultipleWindows={true}
        onOpenWindow={(syntheticEvent) => {
          const { nativeEvent } = syntheticEvent;
          if (!nativeEvent.targetUrl) return;

          // PDF Viewer: intercept PDF popups before URL filtering
          // Some sites open PDFs via window.open() — handle them the same as link navigations
          if (pdfViewerEnabled) {
            const popupLower = nativeEvent.targetUrl.toLowerCase();
            const popupPath = popupLower.split('?')[0].split('#')[0];
            if (popupPath.endsWith('.pdf')) {
              console.log('[FreeKiosk] PDF popup detected, opening in viewer:', nativeEvent.targetUrl);
              const viewerUrl = `file:///android_asset/pdfjs/viewer.html?file=${encodeURIComponent(nativeEvent.targetUrl)}`;
              if (webViewRef.current) {
                webViewRef.current.injectJavaScript(
                  `window.location.href = ${JSON.stringify(viewerUrl)}; true;`
                );
              }
              return;
            }
          }

          // URL Filtering: block popups to filtered URLs
          if (isUrlBlocked(nativeEvent.targetUrl)) {
            showBlockedFeedback(nativeEvent.targetUrl);
            return;
          }
          // Load the URL in the same WebView instead of opening a popup
          if (webViewRef.current) {
            webViewRef.current.injectJavaScript(
              `window.location.href = ${JSON.stringify(nativeEvent.targetUrl)};`
            );
          }
        }}

        // Security: File access disabled by default.
        // When PDF viewer is enabled, allow file access for loading bundled PDF.js from assets
        // and allow universal access so PDF.js can fetch remote PDF files.
        allowFileAccess={pdfViewerEnabled}
        allowUniversalAccessFromFileURLs={pdfViewerEnabled}
        allowFileAccessFromFileURLs={pdfViewerEnabled}

        nestedScrollEnabled={true}

        mediaPlaybackRequiresUserAction={false}
        allowsInlineMediaPlayback={true}

        // Kiosk mode: auto-grant camera/microphone permissions to web pages.
        // On Android this is handled by our RNCWebChromeClient patch (auto-grant in onPermissionRequest).
        // On iOS this prop handles it natively.
        mediaCapturePermissionGrantType="grant"
      />
      
      {loading && !error && (
        <View style={[styles.loadingContainer, darkLoading && styles.loadingContainerDark]}>
          <ActivityIndicator size="large" color={darkLoading ? '#8ab4ff' : '#2b7fff'} />
          <Text style={[styles.loadingText, darkLoading && styles.loadingTextDark]}>
            {t('components.webView.loading')}
          </Text>
          {/* Fallback settings button inside loading overlay */}
          <TouchableOpacity
            style={[styles.fallbackSettingsButton, darkLoading && styles.fallbackSettingsButtonDark]}
            activeOpacity={0.7}
            onPress={() => {
              if (onUserInteraction) {
                onUserInteraction({ isTap: true, x: 0, y: 0, fromFallbackButton: true });
              }
            }}
          >
            <Icon name="cog" size={24} color={darkLoading ? '#ccc' : '#333'} />
          </TouchableOpacity>
        </View>
      )}

      {error && (
        <View style={styles.errorContainer}>
          <Icon name="alert" size={48} color="#f59e0b" style={styles.errorIcon} />
          <Text style={styles.errorText}>{t('components.webView.loadingError')}</Text>
          {!hideErrorUrl && (
            <Text style={styles.errorSubtext}>{t('components.webView.urlLabel', { url })}</Text>
          )}
          {errorReason !== null && (
            <Text style={styles.errorSubtext}>{t('components.webView.errorReason', { reason: errorReason })}</Text>
          )}
          {autoReload && (
            <Text style={styles.helpText}>
              {t('components.webView.autoReloadText')}
            </Text>
          )}
          <TouchableOpacity style={[styles.reloadButton, styles.rowCenter]} onPress={handleReload}>
            <Icon name="refresh" size={18} color="#fff" style={styles.buttonLeadingIcon} />
            <Text style={styles.reloadText}>{t('components.webView.reloadNow')}</Text>
          </TouchableOpacity>
          {/* Fallback settings button inside error overlay */}
          <Text style={styles.fallbackSettingsHint}>
            {t('components.webView.fallbackSettingsHint')}
          </Text>
          <TouchableOpacity
            style={styles.fallbackSettingsButton}
            activeOpacity={0.7}
            onPress={() => {
              if (onUserInteraction) {
                onUserInteraction({ isTap: true, x: 0, y: 0, fromFallbackButton: true });
              }
            }}
          >
            <Icon name="cog" size={24} color="#333" />
          </TouchableOpacity>
        </View>
      )}

      {blockedUrlMessage && (
        <View style={[styles.blockedToast, styles.rowCenter]}>
          <Icon name="block-helper" size={15} color="#fff" style={styles.buttonLeadingIcon} />
          <Text style={styles.blockedToastText}>{blockedUrlMessage}</Text>
        </View>
      )}
    </View>
  );
});

const FeatureItem: React.FC<{ icon: IconName; text: string }> = ({ icon, text }) => (
  <View style={styles.featureItem}>
    <Icon name={icon} size={22} color="#2b7fff" style={styles.featureIcon} />
    <Text style={styles.featureText}>{text}</Text>
  </View>
);

const styles = StyleSheet.create({
  // WELCOME SCREEN STYLES
  welcomeContainer: {
    flex: 1,
    backgroundColor: '#2b7fff',
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingVertical: 24,
    paddingHorizontal: 24,
  },
  welcomeContent: {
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
    tintColor: undefined,
  },
  welcomeTitle: {
    fontSize: 42,
    fontWeight: 'bold',
    color: '#fff',
    marginBottom: 8,
    textAlign: 'center',
  },
  welcomeSubtitle: {
    fontSize: 18,
    color: 'rgba(255, 255, 255, 0.9)',
    marginBottom: 48,
    textAlign: 'center',
  },
  featuresList: {
    width: '100%',
    marginBottom: 40,
  },
  featureItem: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
    paddingVertical: 16,
    paddingHorizontal: 20,
    borderRadius: 12,
    marginBottom: 12,
  },
  featureIcon: {
    marginRight: 16,
  },
  rowCenter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonLeadingIcon: {
    marginRight: 10,
  },
  featureText: {
    fontSize: 16,
    color: '#fff',
    fontWeight: '500',
    flex: 1,
  },
  provisioningBox: {
    backgroundColor: 'rgba(255, 255, 255, 0.18)',
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
    marginBottom: 16,
    maxWidth: 480,
  },
  provisioningText: {
    color: '#ffffff',
    fontSize: 14,
    textAlign: 'center',
  },
  setupButton: {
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
    marginBottom: 24,
  },
  setupButtonText: {
    color: '#2b7fff',
    fontSize: 18,
    fontWeight: 'bold',
  },
  hintContainer: {
    marginTop: 8,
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
  cloudPromoBox: {
    width: '100%',
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.35)',
    padding: 16,
    marginBottom: 16,
  },
  cloudPromoHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 6,
  },
  cloudPromoTitle: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
    flexShrink: 1,
  },
  cloudPromoText: {
    color: 'rgba(255, 255, 255, 0.9)',
    fontSize: 13,
    lineHeight: 18,
    marginBottom: 12,
  },
  cloudPromoActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
  },
  cloudPromoPrimary: {
    backgroundColor: 'rgba(255, 255, 255, 0.25)',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.5)',
    paddingVertical: 10,
    paddingHorizontal: 16,
    marginRight: 12,
  },
  cloudPromoPrimaryText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '600',
  },
  cloudPromoSecondary: {
    paddingVertical: 10,
  },
  cloudPromoSecondaryText: {
    color: '#fff',
    fontSize: 14,
    textDecorationLine: 'underline',
  },
  githubLink: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 24,
  },
  githubLinkIcon: {
    marginRight: 6,
  },
  githubLinkText: {
    color: 'rgba(255, 255, 255, 0.85)',
    fontSize: 13,
    textDecorationLine: 'underline',
  },
  footerText: {
    marginTop: 12,
    fontSize: 12,
    color: 'rgba(255, 255, 255, 0.6)',
    textAlign: 'center',
  },

  // WEBVIEW STYLES
  container: { 
    flex: 1, 
    backgroundColor: '#000' 
  },
  webview: { 
    flex: 1 
  },
  // The WebView's own background, shown for a few frames while the page loads or redraws,
  // e.g. after the screen wakes with a new rotation. White by default; black only when the
  // "Black page background" setting is on (#472), for pages with a dark background of their own.
  webviewDark: {
    backgroundColor: '#000',
  },
  loadingContainer: {
    position: 'absolute',
    top: 0, left: 0, right: 0, bottom: 0,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#fff',
  },
  loadingText: {
    marginTop: 10,
    fontSize: 16,
    color: '#666'
  },
  loadingContainerDark: {
    backgroundColor: '#000',
  },
  loadingTextDark: {
    color: '#aaa',
  },
  fallbackSettingsButtonDark: {
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
  },
  errorContainer: {
    position: 'absolute',
    top: 0, left: 0, right: 0, bottom: 0,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#fff',
    padding: 20,
  },
  errorIcon: {
    fontSize: 48,
    marginBottom: 16,
  },
  errorText: { 
    fontSize: 18, 
    color: '#333', 
    marginBottom: 10, 
    textAlign: 'center', 
    fontWeight: 'bold' 
  },
  errorSubtext: { 
    fontSize: 14, 
    color: '#666', 
    marginBottom: 10, 
    textAlign: 'center' 
  },
  helpText: { 
    fontSize: 14, 
    color: '#666', 
    marginBottom: 20, 
    textAlign: 'center' 
  },
  reloadButton: { 
    backgroundColor: '#2b7fff', 
    paddingHorizontal: 30, 
    paddingVertical: 15, 
    borderRadius: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 4,
    elevation: 4,
  },
  reloadText: { 
    color: '#fff', 
    fontSize: 16, 
    fontWeight: 'bold' 
  },
  blockedToast: {
    position: 'absolute',
    bottom: 40,
    alignSelf: 'center',
    backgroundColor: 'rgba(0,0,0,0.8)',
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 20,
  },
  blockedToastText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '600',
  },
  fallbackSettingsButton: {
    position: 'absolute',
    bottom: 20,
    right: 20,
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: 'rgba(0, 0, 0, 0.08)',
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 9999,
    elevation: 9999,
    borderWidth: 1,
    borderColor: 'rgba(0, 0, 0, 0.12)',
  },
  fallbackSettingsButtonText: {
    fontSize: 22,
    opacity: 1,
  },
  fallbackSettingsHint: {
    position: 'absolute',
    bottom: 76,
    right: 8,
    fontSize: 11,
    color: '#999',
    textAlign: 'right',
  },
});

WebViewComponent.displayName = 'WebViewComponent';

// Memoized so a dashboard tile kept loaded in the background (KioskScreen passes it stable
// props) does not re-render on every KioskScreen update.
export default React.memo(WebViewComponent);