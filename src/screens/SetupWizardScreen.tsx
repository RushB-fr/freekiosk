/**
 * SetupWizardScreen - the guided first launch.
 *
 * Shown once, on a tablet where nothing is configured (see isFreshInstall). It asks for what a
 * basic kiosk needs, in this order: the page to show, the user's own PIN, a few things that keep
 * the kiosk running, and whether to lock the device. The last screen explains how to get back to
 * the settings and lets the user practise the gesture. Nothing is saved before "Start the kiosk",
 * so leaving half way leaves the tablet as it was.
 *
 * FreeKiosk Cloud is the second choice of the welcome screen and opens its settings at once, without
 * a PIN step. Scanning is a corner icon: one scanner reads a setup code or a cloud code (scannedCode.ts).
 *
 * Works with a touch screen and with the remote of an Android TV (every control is focusable,
 * and the last screen explains the Back key instead of the tap gesture).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState,
  BackHandler,
  Image,
  Linking,
  NativeModules,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useTranslation } from 'react-i18next';
import type { RootStackParamList } from '../navigation/AppNavigator';
import SettingsButton from '../components/settings/SettingsButton';
import SettingsInput from '../components/settings/SettingsInput';
import Icon from '../components/Icon';
import type { IconName } from '../components/Icon';
import { Colors, Spacing } from '../theme';
import { askPermissions } from '../utils/runtimePermissions';
import { StorageService } from '../utils/storage';
import { saveSecureApiKey, saveSecurePin } from '../utils/secureStorage';
import QrScannerModal from '../components/QrScannerModal';
import OverlayPermissionModule from '../utils/OverlayPermissionModule';
import { OVERLAY_GRANT_COMMAND } from '../components/settings/TvBootPermissionNotice';
import { carriesSecrets } from '../utils/setupQr';
import type { SetupQrConfig, SetupQrSettingValue } from '../utils/setupQr';
import { classifyScannedCode } from '../utils/scannedCode';
import type { CloudEnrollmentCode } from '../utils/scannedCode';
import { grantSettingsAccess } from '../utils/authState';
import { CLOUD_ENABLED } from '../config/features';
import { cloudSignupLink } from '../utils/cloudLinks';
import {
  TAP_RADIUS_DP,
  WIZARD_PIN_MAX,
  WIZARD_PIN_MIN,
  isValidWizardPin,
  markSetupDone,
  nextTapState,
  normalizeWizardUrl,
} from '../utils/setupWizard';
import type { TapState } from '../utils/setupWizard';

const { KioskModule } = NativeModules;

type Step = 'welcome' | 'scan' | 'qr' | 'url' | 'page' | 'pin' | 'alive' | 'lock' | 'ready';
type PagePermission = 'camera' | 'microphone' | 'location';
const PAGE_PERMISSIONS: { key: PagePermission; icon: IconName }[] = [
  { key: 'camera', icon: 'camera' },
  { key: 'microphone', icon: 'microphone' },
  { key: 'location', icon: 'earth' },
];
type LockChoice = 'lock' | 'later';
type Props = { navigation: NativeStackNavigationProp<RootStackParamList, 'Setup'> };

const GUIDE_URL = 'https://freekiosk.app/docs/installation/';

/** Key of the label of each orientation in the display settings (display.orientation.*). */
const ORIENTATION_LABEL: Record<NonNullable<SetupQrConfig['orientation']>, string> = {
  auto: 'auto',
  portrait: 'portrait',
  landscape: 'landscape',
  reverse_portrait: 'reversePortrait',
  reverse_landscape: 'reverseLandscape',
};

/**
 * Version-2 settings of a setup QR code (SETUP_QR_SETTINGS in setupQr.ts): how each is saved, and the
 * key of the existing settings label shown in the summary. A new setting needs a line in both.
 */
const QR_SETTING_SAVE: Record<string, (value: SetupQrSettingValue) => Promise<void>> = {
  'general.autoReload': (v) => StorageService.saveAutoReload(v as boolean),
  'general.hideErrorUrl': (v) => StorageService.saveHideErrorUrl(v as boolean),
  'general.alwaysLoadFromNetwork': (v) => StorageService.saveAlwaysLoadFromNetwork(v as boolean),
  'general.inactivityReturn.enabled': (v) => StorageService.saveInactivityReturnEnabled(v as boolean),
  'general.inactivityReturn.delay': (v) => StorageService.saveInactivityReturnDelay(v as number),
  'display.pullToRefresh': (v) => StorageService.savePullToRefresh(v as boolean),
  'display.disableOverscroll': (v) => StorageService.saveDisableOverscroll(v as boolean),
  'display.zoom.level': (v) => StorageService.saveWebViewZoomLevel(v as number),
  'display.zoom.mode': (v) => StorageService.saveWebViewZoomMode(v as string),
  'display.zoom.disableUserZoom': (v) => StorageService.saveDisableUserZoom(v as boolean),
  'security.returnTapCount': (v) => StorageService.saveReturnTapCount(v as number),
  'security.returnTapTimeout': (v) => StorageService.saveReturnTapTimeout(v as number),
  'security.pinMaxAttempts': (v) => StorageService.savePinMaxAttempts(v as number),
};

const QR_SETTING_LABEL: Record<string, string> = {
  'general.autoReload': 'general.autoReload.reloadOnError',
  'general.hideErrorUrl': 'general.autoReload.hideUrl',
  'general.alwaysLoadFromNetwork': 'general.autoReload.alwaysNetwork',
  'general.inactivityReturn.enabled': 'general.inactivityReturn.enable',
  'general.inactivityReturn.delay': 'general.inactivityReturn.timeout',
  'display.pullToRefresh': 'display.overscroll.pullToRefresh',
  'display.disableOverscroll': 'display.overscroll.disable',
  'display.zoom.level': 'display.zoom.title',
  'display.zoom.mode': 'display.zoom.title',
  'display.zoom.disableUserZoom': 'display.zoom.disableUserZoom',
  'security.returnTapCount': 'security.returnToSettings.numTaps',
  'security.returnTapTimeout': 'security.returnToSettings.timeout',
  'security.pinMaxAttempts': 'general.password.maxAttempts',
};

/**
 * The steps of a normal setup, in order: the progress line counts them (the welcome screen is not one).
 * 'page' asks what the page itself needs (camera, microphone, location) while Android can still show
 * its prompt: it cannot once the kiosk is pinned. Not on TV, where pages rarely need them.
 */
const FLOW: Step[] = Platform.isTV
  ? ['url', 'pin', 'alive', 'lock', 'ready']
  : ['url', 'page', 'pin', 'alive', 'lock', 'ready'];

const SetupWizardScreen: React.FC<Props> = ({ navigation }) => {
  const { t } = useTranslation();
  const [step, setStep] = useState<Step>('welcome');

  // A configuration read from a setup QR code (see setupQr.ts). While it is set, the wizard skips
  // the steps the code already answers; nothing is saved before "Start the kiosk", as usual.
  const [qrConfig, setQrConfig] = useState<SetupQrConfig | null>(null);
  const [scanning, setScanning] = useState(false);
  const [qrError, setQrError] = useState<string | undefined>();

  const [url, setUrl] = useState('');
  const [urlError, setUrlError] = useState<string | undefined>();
  const [pageNeeds, setPageNeeds] = useState<PagePermission[]>([]);

  const [pin, setPin] = useState('');
  const [firstPin, setFirstPin] = useState<string | null>(null);
  const [chosenPin, setChosenPin] = useState<string | null>(null);
  const [pinError, setPinError] = useState<string | undefined>();

  const [autoLaunch, setAutoLaunch] = useState(true);
  const [batteryOk, setBatteryOk] = useState(false);
  const [isDeviceOwner, setIsDeviceOwner] = useState(false);
  // null until known: say nothing rather than something wrong
  const [overlayOk, setOverlayOk] = useState<boolean | null>(null);
  const [lockChoice, setLockChoice] = useState<LockChoice>('lock');

  const [tapCount, setTapCount] = useState(5);
  const [tapTimeout, setTapTimeout] = useState(1500);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | undefined>();

  // What the real gesture will be, so the last screen describes (and lets the user try) the real one.
  useEffect(() => {
    StorageService.getReturnTapCount().then((n) => setTapCount(n || 5)).catch(() => {});
    StorageService.getReturnTapTimeout().then((n) => setTapTimeout(n || 1500)).catch(() => {});
    KioskModule?.isDeviceOwner?.().then((v: boolean) => setIsDeviceOwner(!!v)).catch(() => {});
  }, []);

  // A TV cannot be pinned without Device Owner (Android shows no pinning prompt there): nothing to choose.
  const tvWithoutOwner = Platform.isTV && !isDeviceOwner;
  useEffect(() => {
    if (tvWithoutOwner) setLockChoice('later');
  }, [tvWithoutOwner]);

  const refreshBattery = useCallback(() => {
    KioskModule?.isIgnoringBatteryOptimizations?.()
      .then((v: boolean) => setBatteryOk(!!v))
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (step === 'alive') refreshBattery();
  }, [step, refreshBattery]);

  // Without "Display over other apps" Android blocks the start at boot (BAL_BLOCK in the log): the
  // option is saved but nothing starts after a restart. Checked again when the user comes back from the system screen.
  const refreshOverlay = useCallback(() => {
    OverlayPermissionModule?.canDrawOverlays?.()
      .then((v: boolean) => setOverlayOk(typeof v === 'boolean' ? v : null))
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (step !== 'ready') return undefined;
    refreshOverlay();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') refreshOverlay();
    });
    return () => sub.remove();
  }, [step, refreshOverlay]);

  // Nothing is a kiosk yet: the status and navigation bars stay visible while the wizard is on
  // screen, and are hidden again when it leaves (for the kiosk or the settings).
  useEffect(() => {
    KioskModule?.setSystemBarsVisible?.(true)?.catch?.(() => {});
    return () => {
      KioskModule?.setSystemBarsVisible?.(false)?.catch?.(() => {});
    };
  }, []);

  // The Back key (and a TV remote's Back) goes one step back; on the first screen it leaves the app
  // as any app does, since nothing is configured or locked yet.
  const goBack = useCallback((): boolean => {
    setSaveError(undefined);
    switch (step) {
      case 'welcome':
        return false;
      case 'url':
      case 'scan':
        setStep('welcome');
        return true;
      case 'page':
        setStep('url');
        return true;
      case 'pin':
        if (chosenPin === null && firstPin !== null) {
          setFirstPin(null);
          setPin('');
          setPinError(undefined);
        } else {
          setChosenPin(null);
          setFirstPin(null);
          setPin('');
          setStep(qrConfig ? 'qr' : FLOW[FLOW.indexOf('pin') - 1]);
        }
        return true;
      case 'alive':
        setStep('pin');
        setPin(chosenPin ?? '');
        setFirstPin(null);
        setChosenPin(null);
        return true;
      case 'lock':
        setStep('alive');
        return true;
      case 'ready':
        if (!qrConfig) {
          setStep('lock');
        } else if (qrConfig.pin !== undefined) {
          setChosenPin(null);
          setStep('qr');
        } else {
          setStep('pin');
          setPin(chosenPin ?? '');
          setFirstPin(null);
          setChosenPin(null);
        }
        return true;
      case 'qr':
        setQrConfig(null);
        setStep('welcome');
        return true;
      default:
        return true;
    }
  }, [step, chosenPin, firstPin, qrConfig]);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', goBack);
    return () => sub.remove();
  }, [goBack]);

  const stepNumber = FLOW.indexOf(step) + 1;

  // ---- actions ----

  const submitUrl = (): void => {
    const check = normalizeWizardUrl(url);
    if (!check.ok) {
      setUrlError(
        check.reason === 'empty'
          ? t('setup.url.errorEmpty')
          : check.reason === 'blocked'
            ? t('setup.url.errorBlocked')
            : t('setup.url.errorInvalid'),
      );
      return;
    }
    setUrl(check.url);
    setUrlError(undefined);
    setStep(FLOW[FLOW.indexOf('url') + 1]);
    setPin('');
    setFirstPin(null);
    setChosenPin(null);
    setPinError(undefined);
  };

  /** Asks Android for what the page needs (nothing when none is ticked), then goes on whatever the answer. */
  const submitPage = async (): Promise<void> => {
    if (pageNeeds.length > 0) {
      setBusy(true);
      try {
        await askPermissions(...pageNeeds);
      } finally {
        setBusy(false);
      }
    }
    setStep('pin');
  };

  const submitPin = async (): Promise<void> => {
    if (!isValidWizardPin(pin)) {
      setPinError(t('setup.pin.errorLength', { min: WIZARD_PIN_MIN, max: WIZARD_PIN_MAX }));
      return;
    }
    if (firstPin === null) {
      setFirstPin(pin);
      setPin('');
      setPinError(undefined);
      return;
    }
    if (firstPin !== pin) {
      setFirstPin(null);
      setPin('');
      setPinError(t('setup.pin.errorMismatch'));
      return;
    }
    setPinError(undefined);
    setChosenPin(pin);
    setStep(qrConfig ? 'ready' : 'alive');
  };

  /**
   * A code was scanned. A FreeKiosk Cloud code goes straight to the enrollment; a setup code is
   * checked, then its summary is shown (nothing is applied yet).
   */
  const onQrScanned = (raw: string): void => {
    setScanning(false);
    const scanned = classifyScannedCode(raw);
    if (scanned.kind === 'unknown') {
      setQrError(t('setup.scan.unknown'));
      return;
    }
    if (scanned.kind === 'cloud') {
      setQrError(undefined);
      openCloudSettings(scanned.code);
      return;
    }
    const result = scanned.result;
    if (!result.ok) {
      setQrError(
        t(`setup.qr.error.${result.error}`, { field: result.field ?? '' }),
      );
      return;
    }
    setQrError(undefined);
    setQrConfig(result.config);
    setStep('qr');
  };

  /** The user accepted the code: load it into the wizard's own state, then go on to the missing PIN or the end. */
  const acceptQr = (): void => {
    if (!qrConfig) return;
    setUrl(qrConfig.url);
    setAutoLaunch(qrConfig.autoLaunch ?? true);
    if (qrConfig.kiosk !== undefined) {
      setLockChoice(qrConfig.kiosk && !tvWithoutOwner ? 'lock' : 'later');
    }
    setPin('');
    setFirstPin(null);
    setPinError(undefined);
    if (qrConfig.pin !== undefined) {
      setChosenPin(qrConfig.pin);
      setStep('ready');
    } else {
      setChosenPin(null);
      setStep('pin');
    }
  };

  /** Saves everything the wizard collected, then leaves for the kiosk (or the settings). */
  const finish = async (destination: 'kiosk' | 'settings' | 'cloud'): Promise<void> => {
    if (busy || chosenPin === null) return;
    setBusy(true);
    setSaveError(undefined);
    try {
      const pinSaved = await saveSecurePin(chosenPin);
      if (!pinSaved) {
        setSaveError(t('setup.pin.errorSave'));
        return;
      }
      await StorageService.savePin('');
      await StorageService.saveDisplayMode('webview');
      await StorageService.saveUrl(url);
      if (qrConfig) {
        // What only a setup QR code can carry; the page, the lock and the auto launch are saved as usual.
        if (qrConfig.orientation !== undefined) await StorageService.saveScreenOrientation(qrConfig.orientation);
        if (qrConfig.brightness !== undefined) await StorageService.saveDefaultBrightness(qrConfig.brightness / 100);
        if (qrConfig.statusBar !== undefined) await StorageService.saveStatusBarEnabled(qrConfig.statusBar);
        if (qrConfig.apiKey !== undefined) {
          if (!(await saveSecureApiKey(qrConfig.apiKey))) {
            setSaveError(t('setup.qr.errorApiKeySave'));
            return;
          }
          await StorageService.saveRestApiEnabled(true);
        }
        for (const [path, value] of Object.entries(qrConfig.settings ?? {})) {
          await QR_SETTING_SAVE[path]?.(value);
        }
      }
      await StorageService.saveAutoLaunch(autoLaunch);
      if (autoLaunch) {
        await KioskModule?.enableAutoLaunch?.().catch(() => {});
      }
      const lock = lockChoice === 'lock';
      await StorageService.saveKioskEnabled(lock);
      await markSetupDone();
      if (lock) {
        try {
          await KioskModule?.startLockTask?.(null, true, false, false, false);
        } catch (error) {
          console.warn('[SetupWizard] startLockTask error (non-blocking):', error);
        }
      }
      if (destination === 'kiosk') {
        navigation.reset({ index: 0, routes: [{ name: 'Kiosk' }] });
      } else {
        // The PIN was chosen a moment ago: no need to type it again.
        openSettingsDirectly(destination === 'cloud' ? { initialTab: 'advanced' } : undefined);
      }
    } catch (error) {
      console.warn('[SetupWizard] Saving failed:', error);
      setSaveError(t('setup.errorGeneric'));
    } finally {
      setBusy(false);
    }
  };

  /**
   * Opens the settings without the PIN screen. Only from here: on a fresh install there is no PIN
   * yet (the PIN screen would ask for the default, 1234), or the wizard has just saved the one the
   * user chose. The settings are the only screen in the stack: the kiosk screen revokes the access
   * when it mounts, and every way out of the settings resets to the kiosk anyway.
   */
  const openSettingsDirectly = (params?: RootStackParamList['Settings']): void => {
    grantSettingsAccess();
    navigation.reset({ index: 0, routes: [{ name: 'Settings', params }] });
  };

  const openAdvancedSettings = async (): Promise<void> => {
    // Someone who knows FreeKiosk: all the settings, with the default PIN until they set their own.
    await markSetupDone();
    openSettingsDirectly();
  };

  /**
   * The cloud path: straight to Advanced > Cloud, with no PIN to choose (the cloud replaces the
   * local settings at enrollment anyway). Not marked as set up: until the tablet is enrolled, a
   * restart shows the welcome screen again. A scanned cloud code is passed on to enroll at once.
   */
  const openCloudSettings = (code?: CloudEnrollmentCode): void => {
    openSettingsDirectly({ initialTab: 'advanced', cloudToken: code?.token, cloudUrl: code?.url });
  };

  const openLink = (target: string): void => {
    Linking.openURL(target).catch(() => {});
  };

  // ---- screens ----

  const renderWelcome = (): React.ReactNode => (
    <>
      <View style={styles.logoCircle}>
        <Image source={require('../assets/images/logo_circle.png')} style={styles.logoImage} resizeMode="contain" />
      </View>
      <Text style={styles.title}>{t('setup.welcome.title')}</Text>
      <Text style={styles.text}>{t('setup.welcome.text')}</Text>
      <SettingsButton
        title={t(Platform.isTV ? 'setup.welcome.startTv' : 'setup.welcome.start')}
        icon="rocket-launch"
        size="large"
        onPress={() => setStep('url')}
        style={styles.gap}
        hasTVPreferredFocus={Platform.isTV}
      />
      {CLOUD_ENABLED && (
        <View style={[styles.card, styles.cloudCard]}>
          <View style={styles.cardHeader}>
            <Icon name="cloud-outline" size={22} color={Colors.primary} style={styles.cardIcon} />
            <Text style={styles.cardTitle}>{t('components.webView.cloudTitle')}</Text>
          </View>
          <Text style={styles.cardText}>{t('components.webView.cloudText')}</Text>
          <SettingsButton title={t('setup.welcome.cloudConnect')} icon="cloud-sync" onPress={() => openCloudSettings()} style={styles.gap} />
          <Text style={styles.cardHint}>{t('setup.welcome.cloudPin')}</Text>
          {!Platform.isTV && (
            <TouchableOpacity onPress={() => openLink(cloudSignupLink('first_launch'))} style={styles.linkButton}>
              <Text style={styles.link}>{t('components.webView.cloudDiscover')}</Text>
            </TouchableOpacity>
          )}
        </View>
      )}
      <TouchableOpacity onPress={openAdvancedSettings} style={styles.linkButton}>
        <Text style={styles.link}>{t('setup.welcome.advanced')}</Text>
      </TouchableOpacity>
    </>
  );

  /** What can be scanned here, before the camera opens: a setup code or a FreeKiosk Cloud code. */
  const renderScan = (): React.ReactNode => (
    <>
      <Icon name="qrcode-scan" size={48} color={Colors.primary} style={styles.readyIcon} />
      <Text style={styles.title}>{t('setup.scan.title')}</Text>
      <Text style={styles.text}>{t('setup.scan.text')}</Text>
      <View style={styles.option}>
        <Icon name="web" size={26} color={Colors.primary} style={styles.optionIcon} />
        <View style={styles.optionBody}>
          <Text style={styles.optionTitle}>{t('setup.scan.setupTitle')}</Text>
          <Text style={styles.optionText}>{t('setup.scan.setupText')}</Text>
        </View>
      </View>
      {CLOUD_ENABLED && (
        <View style={styles.option}>
          <Icon name="cloud-outline" size={26} color={Colors.primary} style={styles.optionIcon} />
          <View style={styles.optionBody}>
            <Text style={styles.optionTitle}>{t('setup.scan.cloudTitle')}</Text>
            <Text style={styles.optionText}>{t('setup.scan.cloudText')}</Text>
          </View>
        </View>
      )}
      <SettingsButton
        title={t('setup.scan.open')}
        icon="camera"
        size="large"
        onPress={() => {
          setQrError(undefined);
          setScanning(true);
        }}
        style={styles.gap}
      />
      {qrError !== undefined && <Text style={styles.errorText}>{qrError}</Text>}
    </>
  );

  const renderUrl = (): React.ReactNode => (
    <>
      <Text style={styles.title}>{t('setup.url.title')}</Text>
      <Text style={styles.text}>{t('setup.url.text')}</Text>
      <SettingsInput
        label={t('setup.url.label')}
        icon="web"
        value={url}
        onChangeText={(v) => {
          setUrl(v);
          setUrlError(undefined);
        }}
        placeholder="https://example.com"
        keyboardType="url"
        error={urlError}
        hint={t('setup.url.hint')}
        autoFocus={Platform.isTV}
      />
      <SettingsButton title={t('setup.next')} icon="arrow-right" onPress={submitUrl} style={styles.gap} />
    </>
  );

  const renderPage = (): React.ReactNode => (
    <>
      <Text style={styles.title}>{t('setup.page.title')}</Text>
      <Text style={styles.text}>{t('setup.page.text')}</Text>
      {PAGE_PERMISSIONS.map(({ key, icon }) => {
        const on = pageNeeds.includes(key);
        return (
          <TouchableOpacity
            key={key}
            testID={`setup-page-${key}`}
            style={[styles.option, on && styles.optionOn]}
            onPress={() => setPageNeeds((v) => (on ? v.filter((k) => k !== key) : [...v, key]))}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: on }}
          >
            <Icon name={icon} size={26} color={on ? Colors.primary : Colors.textSecondary} style={styles.optionIcon} />
            <View style={styles.optionBody}>
              <Text style={styles.optionTitle}>{t(`setup.page.${key}`)}</Text>
              <Text style={styles.optionText}>{t(`setup.page.${key}Text`)}</Text>
            </View>
            <Icon name={on ? 'checkbox-marked' : 'checkbox-blank-outline'} size={24} color={on ? Colors.primary : Colors.textSecondary} />
          </TouchableOpacity>
        );
      })}
      <SettingsButton
        title={t(pageNeeds.length > 0 ? 'setup.page.allow' : 'setup.next')}
        icon="arrow-right"
        onPress={submitPage}
        loading={busy}
        style={styles.gap}
      />
      <Text style={styles.cardHint}>{t('setup.page.hint')}</Text>
    </>
  );

  const renderPin = (): React.ReactNode => {
    const confirming = firstPin !== null;
    return (
      <>
        <Text style={styles.title}>{t(confirming ? 'setup.pin.titleConfirm' : 'setup.pin.titleChoose')}</Text>
        <Text style={styles.text}>
          {confirming ? t('setup.pin.textConfirm') : t('setup.pin.textChoose', { min: WIZARD_PIN_MIN, max: WIZARD_PIN_MAX })}
        </Text>
        <SettingsInput
          key={confirming ? 'confirm' : 'choose'}
          label={t('setup.pin.label')}
          icon="key"
          value={pin}
          onChangeText={(v) => {
            setPin(v.replace(/\D/g, ''));
            setPinError(undefined);
          }}
          keyboardType="number-pad"
          secureTextEntry
          maxLength={WIZARD_PIN_MAX}
          error={pinError}
          autoFocus={Platform.isTV}
        />
        <SettingsButton
          title={t(confirming ? 'setup.pin.confirm' : 'setup.next')}
          icon="arrow-right"
          onPress={submitPin}
          loading={busy}
          disabled={pin.length < WIZARD_PIN_MIN}
          style={styles.gap}
        />
      </>
    );
  };

  const renderAlive = (): React.ReactNode => (
    <>
      <Text style={styles.title}>{t('setup.alive.title')}</Text>
      <Text style={styles.text}>{t('setup.alive.text')}</Text>

      <TouchableOpacity
        style={[styles.option, autoLaunch && styles.optionOn]}
        onPress={() => setAutoLaunch((v) => !v)}
        hasTVPreferredFocus={Platform.isTV}
        accessibilityRole="switch"
        accessibilityState={{ checked: autoLaunch }}
      >
        <Icon name={autoLaunch ? 'check-circle' : 'power'} size={26} color={autoLaunch ? Colors.success : Colors.textSecondary} style={styles.optionIcon} />
        <View style={styles.optionBody}>
          <Text style={styles.optionTitle}>{t('setup.alive.autoLaunchTitle')}</Text>
          <Text style={styles.optionText}>{t('setup.alive.autoLaunchText')}</Text>
        </View>
      </TouchableOpacity>

      {!Platform.isTV && (
        <View style={[styles.option, batteryOk && styles.optionOn]}>
          <Icon name={batteryOk ? 'check-circle' : 'power-sleep'} size={26} color={batteryOk ? Colors.success : Colors.textSecondary} style={styles.optionIcon} />
          <View style={styles.optionBody}>
            <Text style={styles.optionTitle}>{t('setup.alive.batteryTitle')}</Text>
            <Text style={styles.optionText}>{t('setup.alive.batteryText')}</Text>
            {!batteryOk && !isDeviceOwner && (
              <SettingsButton
                title={t('setup.alive.batteryAllow')}
                size="small"
                variant="outline"
                fullWidth={false}
                style={styles.gapSmall}
                onPress={() => {
                  KioskModule?.requestIgnoreBatteryOptimizations?.().catch(() => {}).finally(() => setTimeout(refreshBattery, 800));
                }}
              />
            )}
          </View>
        </View>
      )}

      <SettingsButton title={t('setup.next')} icon="arrow-right" onPress={() => setStep('lock')} style={styles.gap} />
    </>
  );

  const renderLock = (): React.ReactNode => tvWithoutOwner ? (
    <>
      <Text style={styles.title}>{t('setup.lock.title')}</Text>
      <View style={styles.note}>
        <Icon name="information" size={20} color={Colors.primary} style={styles.cardIcon} />
        <View style={styles.optionBody}>
          <Text style={styles.optionTitle}>{t('setup.lock.tvTitle')}</Text>
          <Text style={styles.optionText}>{t('setup.lock.tvText')}</Text>
        </View>
      </View>
      <SettingsButton title={t('setup.next')} icon="arrow-right" onPress={() => setStep('ready')} style={styles.gap} hasTVPreferredFocus />
    </>
  ) : (
    <>
      <Text style={styles.title}>{t('setup.lock.title')}</Text>
      <Text style={styles.text}>{t('setup.lock.text')}</Text>

      <TouchableOpacity
        style={[styles.option, lockChoice === 'lock' && styles.optionOn]}
        onPress={() => setLockChoice('lock')}
        hasTVPreferredFocus={Platform.isTV}
        accessibilityRole="radio"
        accessibilityState={{ selected: lockChoice === 'lock' }}
      >
        <Icon name="lock" size={26} color={lockChoice === 'lock' ? Colors.primary : Colors.textSecondary} style={styles.optionIcon} />
        <View style={styles.optionBody}>
          <Text style={styles.optionTitle}>{t('setup.lock.lockTitle')}</Text>
          <Text style={styles.optionText}>{t(isDeviceOwner ? 'setup.lock.lockTextOwner' : 'setup.lock.lockText')}</Text>
        </View>
      </TouchableOpacity>

      <TouchableOpacity
        style={[styles.option, lockChoice === 'later' && styles.optionOn]}
        onPress={() => setLockChoice('later')}
        accessibilityRole="radio"
        accessibilityState={{ selected: lockChoice === 'later' }}
      >
        <Icon name="arrow-right" size={26} color={lockChoice === 'later' ? Colors.primary : Colors.textSecondary} style={styles.optionIcon} />
        <View style={styles.optionBody}>
          <Text style={styles.optionTitle}>{t('setup.lock.laterTitle')}</Text>
          <Text style={styles.optionText}>{t('setup.lock.laterText')}</Text>
        </View>
      </TouchableOpacity>

      {!isDeviceOwner && (
        <View style={styles.note}>
          <Icon name="information" size={20} color={Colors.primary} style={styles.cardIcon} />
          <View style={styles.optionBody}>
            <Text style={styles.optionTitle}>{t('setup.lock.fullTitle')}</Text>
            <Text style={styles.optionText}>{t('setup.lock.fullText')}</Text>
            {!Platform.isTV && (
              <TouchableOpacity onPress={() => openLink(GUIDE_URL)} style={styles.linkButtonLeft}>
                <Text style={styles.link}>{t('setup.lock.fullLink')}</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>
      )}

      <SettingsButton title={t('setup.next')} icon="arrow-right" onPress={() => setStep('ready')} style={styles.gap} />
    </>
  );

  const renderReady = (): React.ReactNode => {
    const seconds = Math.round((tapTimeout / 1000) * 10) / 10;
    return (
      <>
        <Icon name="check-circle" size={52} color={Colors.success} style={styles.readyIcon} />
        <Text style={styles.title}>{t('setup.ready.title')}</Text>
        <Text style={styles.text}>{t('setup.ready.text')}</Text>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>{t('setup.ready.settingsTitle')}</Text>
          {Platform.isTV ? (
            <Text style={styles.cardText}>{t('setup.ready.tvBack')}</Text>
          ) : (
            <>
              <Text style={styles.cardText}>{t('setup.ready.tapStep', { count: tapCount, seconds })}</Text>
              <Text style={styles.cardText}>{t('setup.ready.pinStep')}</Text>
              <TapPractice count={tapCount} timeoutMs={tapTimeout} hint={t('setup.ready.practiceHint', { count: tapCount })} done={t('setup.ready.practiceDone')} />
              <Text style={styles.cardHint}>{t('setup.ready.volume')}</Text>
            </>
          )}
        </View>

        {autoLaunch && !isDeviceOwner && overlayOk === false && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>{t('setup.ready.bootTitle')}</Text>
            {Platform.isTV ? (
              <>
                <Text style={styles.cardText}>{t('security.autoLaunch.tvBootBlocked')}</Text>
                <Text selectable style={styles.command}>{OVERLAY_GRANT_COMMAND}</Text>
              </>
            ) : (
              <>
                <Text style={styles.cardText}>{t('setup.ready.bootText')}</Text>
                <SettingsButton
                  title={t('setup.ready.bootAllow')}
                  size="small"
                  variant="outline"
                  fullWidth={false}
                  style={styles.gapSmall}
                  onPress={() => {
                    OverlayPermissionModule?.requestOverlayPermission?.().catch(() => {});
                  }}
                />
              </>
            )}
          </View>
        )}

        {lockChoice === 'lock' && !isDeviceOwner && <Text style={styles.cardHint}>{t('setup.ready.pinningNote')}</Text>}
        {saveError && <Text style={styles.errorText}>{saveError}</Text>}

        <SettingsButton title={t('setup.ready.start')} icon="play" size="large" onPress={() => finish('kiosk')} loading={busy} style={styles.gap} hasTVPreferredFocus={Platform.isTV} />

        {CLOUD_ENABLED && (
          <View style={[styles.card, styles.cloudCard]}>
            <View style={styles.cardHeader}>
              <Icon name="cloud-outline" size={22} color={Colors.primary} style={styles.cardIcon} />
              <Text style={styles.cardTitle}>{t('setup.ready.cloudTitle')}</Text>
            </View>
            <Text style={styles.cardText}>{t('components.webView.cloudText')}</Text>
            <SettingsButton title={t('setup.welcome.cloudConnect')} icon="cloud-sync" onPress={() => finish('cloud')} disabled={busy} style={styles.gap} />
          </View>
        )}

        <SettingsButton title={t('setup.ready.openSettings')} variant="outline" onPress={() => finish('settings')} disabled={busy} style={styles.gap} />
      </>
    );
  };

  /** What the scanned code would apply, shown before anything is. */
  const renderQr = (): React.ReactNode => {
    if (!qrConfig) return null;
    const onOff = (value: boolean): string => t(value ? 'setup.qr.on' : 'setup.qr.off');
    let expiresText: string | undefined;
    if (qrConfig.expires) {
      const at = new Date(qrConfig.expires);
      // ISO date of the local day, never a locale-formatted one.
      const pad = (n: number): string => String(n).padStart(2, '0');
      expiresText = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
    }
    const lines: string[] = [
      t('setup.qr.summary.page', { url: qrConfig.url }),
      ...(qrConfig.kiosk !== undefined ? [t('setup.qr.summary.kiosk', { value: onOff(qrConfig.kiosk) })] : []),
      ...(qrConfig.autoLaunch !== undefined ? [t('setup.qr.summary.autoLaunch', { value: onOff(qrConfig.autoLaunch) })] : []),
      ...(qrConfig.orientation !== undefined ? [t('setup.qr.summary.orientation', { value: t(`display.orientation.${ORIENTATION_LABEL[qrConfig.orientation]}`) })] : []),
      ...(qrConfig.brightness !== undefined ? [t('setup.qr.summary.brightness', { value: qrConfig.brightness })] : []),
      ...(qrConfig.statusBar !== undefined ? [t('setup.qr.summary.statusBar', { value: onOff(qrConfig.statusBar) })] : []),
      ...(qrConfig.pin !== undefined ? [t('setup.qr.summary.pin')] : []),
      ...(qrConfig.apiKey !== undefined ? [t('setup.qr.summary.apiKey')] : []),
      ...Object.entries(qrConfig.settings ?? {}).map(([path, value]) => {
        const shown =
          typeof value === 'boolean'
            ? onOff(value)
            : path === 'display.zoom.mode'
              ? t(value === 'fit' ? 'display.zoom.homeAssistant' : 'display.zoom.standard')
              : String(value);
        return `${t(QR_SETTING_LABEL[path])}: ${shown}`;
      }),
      ...(qrConfig.unusedSettings?.length ? [t('setup.qr.summary.unused', { list: qrConfig.unusedSettings.join(', ') })] : []),
      ...(expiresText ? [t('setup.qr.summary.expires', { date: expiresText })] : []),
    ];
    return (
      <>
        <Text style={styles.title}>{t('setup.qr.title')}</Text>
        <View style={styles.card}>
          {lines.map((line) => (
            <Text key={line} style={styles.cardText}>{line}</Text>
          ))}
        </View>
        {carriesSecrets(qrConfig) && <Text style={[styles.text, styles.qrNote]}>{t('setup.qr.secretsWarning')}</Text>}
        {qrConfig.pin === undefined && <Text style={[styles.text, styles.qrNote]}>{t('setup.qr.pinMissing')}</Text>}
        <SettingsButton
          title={t('setup.qr.apply')}
          icon="arrow-right"
          size="large"
          onPress={acceptQr}
          style={styles.gap}
          hasTVPreferredFocus={Platform.isTV}
        />
      </>
    );
  };

  const body = (): React.ReactNode => {
    switch (step) {
      case 'welcome':
        return renderWelcome();
      case 'scan':
        return renderScan();
      case 'qr':
        return renderQr();
      case 'url':
        return renderUrl();
      case 'page':
        return renderPage();
      case 'pin':
        return renderPin();
      case 'alive':
        return renderAlive();
      case 'lock':
        return renderLock();
      default:
        return renderReady();
    }
  };

  return (
    <View style={styles.screen}>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <View style={styles.column}>
          {step !== 'welcome' && !qrConfig && stepNumber > 0 && (
            <Text style={styles.progress}>{t('setup.progress', { current: stepNumber, total: FLOW.length })}</Text>
          )}
          {/* key: a new step is a new tree, so what asks for the TV focus (autoFocus, hasTVPreferredFocus) gets it again */}
          <React.Fragment key={step}>{body()}</React.Fragment>
          <QrScannerModal
            visible={scanning}
            onClose={() => setScanning(false)}
            onScanned={onQrScanned}
            hint={t('setup.scan.hint')}
          />
          {step !== 'welcome' && (
            <TouchableOpacity onPress={goBack} style={styles.linkButton} disabled={busy}>
              <Text style={styles.link}>{t('setup.back')}</Text>
            </TouchableOpacity>
          )}
        </View>
      </ScrollView>
      {/* Scanning is a shortcut for those who prepared a code: a corner icon, not a main choice. No camera on a TV. */}
      {step === 'welcome' && !Platform.isTV && (
        <TouchableOpacity
          onPress={() => {
            setQrError(undefined);
            setStep('scan');
          }}
          style={styles.scanCorner}
          accessibilityRole="button"
          accessibilityLabel={t('setup.scan.title')}
          testID="setup-scan-corner"
        >
          <Icon name="qrcode-scan" size={26} color={Colors.primary} />
        </TouchableOpacity>
      )}
    </View>
  );
};

/** A zone to try the settings gesture with the real rule (taps close together, within the timeout). */
const TapPractice: React.FC<{ count: number; timeoutMs: number; hint: string; done: string }> = ({ count, timeoutMs, hint, done }) => {
  const [taps, setTaps] = useState<TapState | null>(null);
  const [succeeded, setSucceeded] = useState(false);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (resetTimer.current) clearTimeout(resetTimer.current);
  }, []);

  const onTap = (x: number, y: number): void => {
    const next = nextTapState(taps, Date.now(), x, y, timeoutMs, TAP_RADIUS_DP);
    if (resetTimer.current) clearTimeout(resetTimer.current);
    if (next.count >= count) {
      setTaps(null);
      setSucceeded(true);
      resetTimer.current = setTimeout(() => setSucceeded(false), 2500);
      return;
    }
    setSucceeded(false);
    setTaps(next);
    resetTimer.current = setTimeout(() => setTaps(null), timeoutMs + 200);
  };

  return (
    <View
      style={[styles.practice, succeeded && styles.practiceDone]}
      onStartShouldSetResponder={() => true}
      onResponderRelease={(e) => onTap(e.nativeEvent.pageX, e.nativeEvent.pageY)}
    >
      <Text style={[styles.practiceText, succeeded && styles.practiceTextDone]}>
        {succeeded ? done : taps ? `${taps.count} / ${count}` : hint}
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: Colors.background },
  scroll: { flexGrow: 1, justifyContent: 'center', paddingVertical: Spacing.xxxl, paddingHorizontal: Spacing.screenHorizontal },
  column: { width: '100%', maxWidth: 560, alignSelf: 'center' },
  progress: { fontSize: 13, fontWeight: '600', color: Colors.textHint, textTransform: 'uppercase', letterSpacing: 0.6, textAlign: 'center', marginBottom: Spacing.md },
  logoCircle: { alignSelf: 'center', width: 96, height: 96, borderRadius: 48, backgroundColor: Colors.primaryLight, alignItems: 'center', justifyContent: 'center', marginBottom: Spacing.lg },
  logoImage: { width: 64, height: 64 },
  title: { fontSize: 26, fontWeight: '700', color: Colors.textPrimary, textAlign: 'center', marginBottom: Spacing.sm },
  text: { fontSize: 16, lineHeight: 23, color: Colors.textSecondary, textAlign: 'center', marginBottom: Spacing.xl },
  gap: { marginTop: Spacing.lg },
  gapSmall: { marginTop: Spacing.sm },
  linkButton: { alignSelf: 'center', paddingVertical: Spacing.md, paddingHorizontal: Spacing.lg, marginTop: Spacing.xs },
  linkButtonLeft: { alignSelf: 'flex-start', paddingVertical: Spacing.sm },
  link: { fontSize: 15, fontWeight: '600', color: Colors.primary },
  card: { marginTop: Spacing.xl, padding: Spacing.lg, borderRadius: Spacing.cardRadius, backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.border },
  cloudCard: { borderWidth: 2, borderColor: Colors.primary, backgroundColor: Colors.primaryLight },
  scanCorner: { position: 'absolute', top: Spacing.lg, right: Spacing.lg, padding: Spacing.sm, borderRadius: 24, backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.border },
  cardHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: Spacing.xs },
  qrNote: { marginTop: Spacing.lg, marginBottom: 0 },
  cardIcon: { marginRight: Spacing.sm },
  cardTitle: { fontSize: 16, fontWeight: '700', color: Colors.textPrimary, marginBottom: Spacing.xs },
  cardText: { fontSize: 14, lineHeight: 20, color: Colors.textSecondary, marginTop: Spacing.xs },
  command: { fontFamily: 'monospace', fontSize: 13, lineHeight: 18, color: Colors.textPrimary, marginTop: Spacing.sm },
  cardHint: { fontSize: 13, lineHeight: 18, color: Colors.textHint, marginTop: Spacing.md, textAlign: 'center' },
  option: { flexDirection: 'row', alignItems: 'flex-start', padding: Spacing.lg, marginBottom: Spacing.md, borderRadius: Spacing.cardRadius, backgroundColor: Colors.surface, borderWidth: 2, borderColor: Colors.border },
  optionOn: { borderColor: Colors.primary, backgroundColor: Colors.primaryLight },
  optionIcon: { marginRight: Spacing.md, marginTop: 2 },
  optionBody: { flex: 1 },
  optionTitle: { fontSize: 16, fontWeight: '700', color: Colors.textPrimary },
  optionText: { fontSize: 14, lineHeight: 20, color: Colors.textSecondary, marginTop: 2 },
  note: { flexDirection: 'row', alignItems: 'flex-start', padding: Spacing.md, borderRadius: Spacing.cardRadius, backgroundColor: Colors.infoLight },
  readyIcon: { alignSelf: 'center', marginBottom: Spacing.md },
  practice: { marginTop: Spacing.lg, height: 90, borderRadius: Spacing.cardRadius, borderWidth: 2, borderStyle: 'dashed', borderColor: Colors.primary, backgroundColor: Colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  practiceDone: { borderColor: Colors.success, backgroundColor: Colors.successLight },
  practiceText: { fontSize: 18, fontWeight: '700', color: Colors.primary },
  practiceTextDone: { color: Colors.successDark },
  errorText: { fontSize: 14, color: Colors.error, textAlign: 'center', marginTop: Spacing.md },
});

export default SetupWizardScreen;
