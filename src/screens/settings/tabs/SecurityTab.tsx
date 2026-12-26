/**
 * FreeKiosk v1.2 - Security Tab
 * Lock mode, Auto-launch, External app behavior
 */

import React from 'react';
import { View, Text, StyleSheet, Linking, Platform } from 'react-native';
import {
  SettingsSection,
  SettingsSwitch,
  SettingsRadioGroup,
  SettingsInput,
  SettingsInfoBox,
  SettingsButton,
  SettingsModeSelector,
  UrlListEditor,
} from '../../../components/settings';
import { Spacing, useThemedStyles, type ThemeTokens } from '../../../theme';
import { useTranslation } from 'react-i18next';
import TvBootPermissionNotice from '../../../components/settings/TvBootPermissionNotice';

interface SecurityTabProps {
  displayMode: 'webview' | 'external_app' | 'media_player';
  isDeviceOwner: boolean;
  /** Full lock task allowed: Device Owner, or allowlisted by another Device Owner (an MDM). */
  lockTaskPermitted?: boolean;
  navigation?: any; // Navigation prop for sub-screens
  
  // Lock mode
  kioskEnabled: boolean;
  onKioskEnabledChange: (value: boolean) => void;
  
  // Power button
  allowPowerButton: boolean;
  onAllowPowerButtonChange: (value: boolean) => void;

  // Block factory reset (Device Owner only) (#201)
  blockFactoryReset: boolean;
  onBlockFactoryResetChange: (value: boolean) => void;

  // Allow remote screenshots (Device Owner only) (#229)
  allowRemoteScreenshot: boolean;
  onAllowRemoteScreenshotChange: (value: boolean) => void;
  allowHardwareScreenshot: boolean;
  onAllowHardwareScreenshotChange: (value: boolean) => void;
  allowUsbDebugDialog: boolean;
  onAllowUsbDebugDialogChange: (value: boolean) => void;
  allowNfcTags: boolean;
  onAllowNfcTagsChange: (value: boolean) => void;
  /** 'multi' when the external app mode is the Multi-App home grid (#378) */
  externalAppMode?: 'single' | 'multi';
  allowOverview: boolean;
  onAllowOverviewChange: (value: boolean) => void;
  webNfcEnabled: boolean;
  onWebNfcEnabledChange: (value: boolean) => void;
  allowIntentLinks: boolean;
  onAllowIntentLinksChange: (value: boolean) => void;
  fullyApiEnabled: boolean;
  onFullyApiEnabledChange: (value: boolean) => void;
  
  // Notifications (NFC support)
  allowNotifications: boolean;
  onAllowNotificationsChange: (value: boolean) => void;
  
  // System Info (audio fix for Samsung)
  allowSystemInfo: boolean;
  onAllowSystemInfoChange: (value: boolean) => void;
  
  // Return to Settings
  returnMode: string; // 'tap_anywhere' | 'button' | 'corner_sequence'
  onReturnModeChange: (value: string) => void;
  returnTapCount: string;
  onReturnTapCountChange: (value: string) => void;
  returnTapTimeout: string;
  onReturnTapTimeoutChange: (value: string) => void;
  returnButtonPosition: string; // 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
  onReturnButtonPositionChange: (value: string) => void;
  overlayButtonVisible: boolean;
  onOverlayButtonVisibleChange: (value: boolean) => void;
  volumeUp5TapEnabled: boolean;
  onVolumeUp5TapEnabledChange: (value: boolean) => void;
  volumeControlMode: string;
  onVolumeControlModeChange: (value: string) => void;
  volumeMinimumPercent: string;
  onVolumeMinimumPercentChange: (value: string) => void;
  
  // Auto launch
  autoLaunchEnabled: boolean;
  onAutoLaunchChange: (value: boolean) => void;
  onOpenSystemSettings: () => void;

  // System screen-lock compatibility (#199)
  screenLockCompatEnabled: boolean;
  onScreenLockCompatChange: (value: boolean) => void;

  // Default launcher / persistent Home (#199)
  defaultLauncherEnabled: boolean;
  onDefaultLauncherChange: (value: boolean) => void;
  
  // External app specific
  autoRelaunchApp: boolean;
  onAutoRelaunchAppChange: (value: boolean) => void;
  backButtonMode: string;
  onBackButtonModeChange: (value: string) => void;
  backButtonTimerDelay: string;
  onBackButtonTimerDelayChange: (value: string) => void;
  
  // URL Filtering
  urlFilterEnabled: boolean;
  onUrlFilterEnabledChange: (value: boolean) => void;
  urlFilterMode: string; // 'blacklist' | 'whitelist'
  onUrlFilterModeChange: (value: string) => void;
  urlFilterList: string[];
  onUrlFilterListChange: (patterns: string[]) => void;
  urlFilterShowFeedback: boolean;
  onUrlFilterShowFeedbackChange: (value: boolean) => void;

  // Lock Screen Controls
  lockscreenControlsEnabled: boolean;
  onLockscreenControlsEnabledChange: (value: boolean) => void;
  lockscreenWifiEnabled: boolean;
  onLockscreenWifiEnabledChange: (value: boolean) => void;
  lockscreenBluetoothEnabled: boolean;
  onLockscreenBluetoothEnabledChange: (value: boolean) => void;
  lockscreenEmergencyCallEnabled: boolean;
  onLockscreenEmergencyCallEnabledChange: (value: boolean) => void;
  lockscreenAudioEnabled: boolean;
  onLockscreenAudioEnabledChange: (value: boolean) => void;
  lockscreenFlashlightEnabled: boolean;
  onLockscreenFlashlightEnabledChange: (value: boolean) => void;
  lockscreenBrightnessEnabled: boolean;
  onLockscreenBrightnessEnabledChange: (value: boolean) => void;
  lockscreenRotationLockEnabled: boolean;
  onLockscreenRotationLockEnabledChange: (value: boolean) => void;
  lockscreenRotationLockAvailable: boolean;
}

const SecurityTab: React.FC<SecurityTabProps> = ({
  displayMode,
  isDeviceOwner,
  lockTaskPermitted = false,
  navigation,
  kioskEnabled,
  onKioskEnabledChange,
  allowPowerButton,
  onAllowPowerButtonChange,
  blockFactoryReset,
  onBlockFactoryResetChange,
  allowRemoteScreenshot,
  onAllowRemoteScreenshotChange,
  allowHardwareScreenshot,
  onAllowHardwareScreenshotChange,
  allowUsbDebugDialog,
  onAllowUsbDebugDialogChange,
  allowNfcTags,
  onAllowNfcTagsChange,
  externalAppMode = 'single',
  allowOverview,
  onAllowOverviewChange,
  webNfcEnabled,
  onWebNfcEnabledChange,
  allowIntentLinks,
  onAllowIntentLinksChange,
  fullyApiEnabled,
  onFullyApiEnabledChange,
  allowNotifications,
  onAllowNotificationsChange,
  allowSystemInfo,
  onAllowSystemInfoChange,
  returnMode,
  onReturnModeChange,
  returnTapCount,
  onReturnTapCountChange,
  returnTapTimeout,
  onReturnTapTimeoutChange,
  returnButtonPosition,
  onReturnButtonPositionChange,
  overlayButtonVisible,
  onOverlayButtonVisibleChange,
  volumeUp5TapEnabled,
  onVolumeUp5TapEnabledChange,
  volumeControlMode,
  onVolumeControlModeChange,
  volumeMinimumPercent,
  onVolumeMinimumPercentChange,
  autoLaunchEnabled,
  onAutoLaunchChange,
  onOpenSystemSettings,
  screenLockCompatEnabled,
  onScreenLockCompatChange,
  defaultLauncherEnabled,
  onDefaultLauncherChange,
  autoRelaunchApp,
  onAutoRelaunchAppChange,
  backButtonMode,
  onBackButtonModeChange,
  backButtonTimerDelay,
  onBackButtonTimerDelayChange,
  urlFilterEnabled,
  onUrlFilterEnabledChange,
  urlFilterMode,
  onUrlFilterModeChange,
  urlFilterList,
  onUrlFilterListChange,
  urlFilterShowFeedback,
  onUrlFilterShowFeedbackChange,
  lockscreenControlsEnabled,
  onLockscreenControlsEnabledChange,
  lockscreenWifiEnabled,
  onLockscreenWifiEnabledChange,
  lockscreenBluetoothEnabled,
  onLockscreenBluetoothEnabledChange,
  lockscreenEmergencyCallEnabled,
  onLockscreenEmergencyCallEnabledChange,
  lockscreenAudioEnabled,
  onLockscreenAudioEnabledChange,
  lockscreenFlashlightEnabled,
  onLockscreenFlashlightEnabledChange,
  lockscreenBrightnessEnabled,
  onLockscreenBrightnessEnabledChange,
  lockscreenRotationLockEnabled,
  onLockscreenRotationLockEnabledChange,
  lockscreenRotationLockAvailable,
}) => {
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();
  // The corner sequence is detected over FreeKiosk's own screen only: over an external app
  // the overlay counts N taps instead
  const cornerAvailable = displayMode !== 'external_app';
  const returnModeShown = returnMode === 'corner_sequence' && !cornerAvailable ? 'tap_anywhere' : returnMode;

  return (
    <View>
      {/* Lock Mode */}
      <SettingsSection title={t('security.lockMode.title')} icon="lock">
        <SettingsSwitch
          label={t('security.lockMode.enable')}
          hint={t('security.lockMode.enableHint')}
          value={kioskEnabled}
          onValueChange={onKioskEnabledChange}
        />

        {!kioskEnabled && (
          <SettingsInfoBox variant="warning">
            <Text style={styles.infoText}>
              {t('security.lockMode.disabledWarning')}
            </Text>
          </SettingsInfoBox>
        )}

        {kioskEnabled && (displayMode === 'webview' || displayMode === 'media_player') && isDeviceOwner && (
          <SettingsInfoBox variant="info">
            <Text style={styles.infoText}>
              {t('security.lockMode.screenPinningInfo')}
            </Text>
          </SettingsInfoBox>
        )}

        {kioskEnabled && (displayMode === 'webview' || displayMode === 'media_player') && !isDeviceOwner && !lockTaskPermitted && (
          <SettingsInfoBox variant="warning">
            <Text style={styles.infoText}>
              {t('security.lockMode.noDeviceOwnerWarning')}
            </Text>
          </SettingsInfoBox>
        )}

        {kioskEnabled && (displayMode === 'webview' || displayMode === 'media_player') && !isDeviceOwner && lockTaskPermitted && (
          <SettingsInfoBox variant="info">
            <Text style={styles.infoText}>
              {t('security.lockMode.managedLockInfo')}
            </Text>
          </SettingsInfoBox>
        )}

        {kioskEnabled && displayMode === 'external_app' && !isDeviceOwner && (
          <SettingsInfoBox variant="error">
            <Text style={styles.infoText}>
              {t('security.lockMode.externalAppNoOwnerError')}
            </Text>
          </SettingsInfoBox>
        )}

        {kioskEnabled && displayMode === 'external_app' && isDeviceOwner && (
          <SettingsInfoBox variant="info">
            <Text style={styles.infoText}>
              {t('security.lockMode.externalAppOwnerInfo')}
            </Text>
          </SettingsInfoBox>
        )}

        {/* Power Button Setting - Only show when Lock Mode is enabled and Device Owner */}
        {kioskEnabled && isDeviceOwner && (
          <>
            <View style={styles.divider} />
            <SettingsSwitch
              label={t('security.lockMode.blockPowerMenu')}
              hint={t('security.lockMode.blockPowerMenuHint')}
              value={!allowPowerButton}
              onValueChange={(value) => onAllowPowerButtonChange(!value)}
            />
            <View style={styles.divider} />
            <SettingsSwitch
              label={t('security.lockMode.allowNotifications')}
              icon="nfc"
              hint={t('security.lockMode.allowNotificationsHint')}
              value={allowNotifications}
              onValueChange={onAllowNotificationsChange}
            />
            <View style={styles.divider} />
            <SettingsSwitch
              label={t('security.lockMode.showSystemInfo')}
              icon="information-outline"
              hint={t('security.lockMode.showSystemInfoHint')}
              value={allowSystemInfo}
              onValueChange={onAllowSystemInfoChange}
            />
            <View style={styles.divider} />
            <SettingsSwitch
              label={t('security.lockMode.allowUsbDebugDialog')}
              icon="usb"
              hint={t('security.lockMode.allowUsbDebugDialogHint')}
              value={allowUsbDebugDialog}
              onValueChange={onAllowUsbDebugDialogChange}
            />
            {allowUsbDebugDialog && (
              <SettingsInfoBox variant="warning">
                <Text style={styles.infoText}>
                  {t('security.lockMode.allowUsbDebugDialogWarning')}
                </Text>
              </SettingsInfoBox>
            )}
            <View style={styles.divider} />
            <SettingsSwitch
              label={t('security.lockMode.allowNfcTags')}
              icon="nfc"
              hint={t('security.lockMode.allowNfcTagsHint')}
              value={allowNfcTags}
              onValueChange={onAllowNfcTagsChange}
            />
            {allowNfcTags && (
              <SettingsInfoBox variant="warning">
                <Text style={styles.infoText}>
                  {t('security.lockMode.allowNfcTagsWarning')}
                </Text>
              </SettingsInfoBox>
            )}
            {/* Recents in Multi-App mode (#378): only meaningful with several apps to switch between */}
            {displayMode === 'external_app' && externalAppMode === 'multi' && (
              <>
                <View style={styles.divider} />
                <SettingsSwitch
                  label={t('security.lockMode.allowOverview')}
                  icon="apps"
                  hint={t('security.lockMode.allowOverviewHint')}
                  value={allowOverview}
                  onValueChange={onAllowOverviewChange}
                />
              </>
            )}
          </>
        )}

        {/* Block factory reset — Device Owner only, independent of Lock Mode (#201) */}
        {isDeviceOwner && (
          <>
            <View style={styles.divider} />
            <SettingsSwitch
              label={t('security.lockMode.blockFactoryReset')}
              icon="lock-reset"
              hint={t('security.lockMode.blockFactoryResetHint')}
              value={blockFactoryReset}
              onValueChange={onBlockFactoryResetChange}
            />
          </>
        )}

        {/* Allow remote screenshots (#229) - Device Owner only */}
        {isDeviceOwner && (
          <>
            <View style={styles.divider} />
            <SettingsSwitch
              label={t('security.lockMode.allowRemoteScreenshots')}
              icon="camera-outline"
              hint={t('security.lockMode.allowRemoteScreenshotsHint')}
              value={allowRemoteScreenshot}
              onValueChange={onAllowRemoteScreenshotChange}
            />
            {allowRemoteScreenshot && (
              <SettingsInfoBox variant="warning">
                <Text style={styles.infoText}>
                  {t('security.lockMode.remoteScreenshotWarning')}
                </Text>
              </SettingsInfoBox>
            )}
            <View style={styles.divider} />
            <SettingsSwitch
              label={t('security.lockMode.allowHardwareScreenshots')}
              icon="monitor-screenshot"
              hint={t('security.lockMode.allowHardwareScreenshotsHint')}
              value={allowHardwareScreenshot}
              onValueChange={onAllowHardwareScreenshotChange}
            />
          </>
        )}
      </SettingsSection>
      
      {displayMode === 'webview' && (
        <SettingsSection title="Web NFC" icon="nfc">
          <SettingsSwitch
            label={t('security.webNfc')}
            hint={t('security.webNfcHint')}
            value={webNfcEnabled}
            onValueChange={onWebNfcEnabledChange}
          />
        </SettingsSection>
      )}

      {/* window.fully for pages written for Fully Kiosk Browser */}
      {displayMode === 'webview' && (
        <SettingsSection title={t('security.fullyApi.title')} icon="weather-night">
          <SettingsSwitch
            label={t('security.fullyApi.enable')}
            hint={t('security.fullyApi.hint')}
            value={fullyApiEnabled}
            onValueChange={onFullyApiEnabledChange}
          />
        </SettingsSection>
      )}

      {/* #149: links to intent: URIs in the page start apps */}
      {displayMode === 'webview' && (
        <SettingsSection title={t('security.intentLinks.title')} icon="open-in-new">
          <SettingsSwitch
            label={t('security.intentLinks.enable')}
            hint={t('security.intentLinks.hint')}
            value={allowIntentLinks}
            onValueChange={onAllowIntentLinksChange}
          />
          {allowIntentLinks && (
            <SettingsInfoBox variant="warning">
              {t('security.intentLinks.warning')}
            </SettingsInfoBox>
          )}
        </SettingsSection>
      )}

      {/* Auto Launch */}
      <SettingsSection title={t('security.autoLaunch.title')} icon="rocket-launch">
        <SettingsSwitch
          label={t('security.autoLaunch.launchOnBoot')}
          hint={t('security.autoLaunch.launchOnBootHint')}
          value={autoLaunchEnabled}
          onValueChange={onAutoLaunchChange}
        />

        {Platform.isTV ? (
          // A TV has no screen to grant it from, and Device Owner does not need it
          !isDeviceOwner && <TvBootPermissionNotice />
        ) : (
          <>
            <SettingsInfoBox variant="info">
              <Text style={styles.infoText}>
                {t('security.autoLaunch.appearOnTopInfo')}
              </Text>
            </SettingsInfoBox>

            <SettingsButton
              title={t('security.autoLaunch.openSystemSettings')}
              icon="cog-outline"
              variant="primary"
              onPress={onOpenSystemSettings}
            />
          </>
        )}

        {/* System screen-lock compatibility — Device Owner only (#199) */}
        {isDeviceOwner && (
          <>
            <View style={styles.divider} />
            <SettingsSwitch
              label={t('security.autoLaunch.screenLockCompat')}
              icon="shield-lock"
              hint={t('security.autoLaunch.screenLockCompatHint')}
              value={screenLockCompatEnabled}
              onValueChange={onScreenLockCompatChange}
            />
            {screenLockCompatEnabled && (
              <SettingsInfoBox variant="warning">
                <Text style={styles.infoText}>
                  {t('security.autoLaunch.screenLockCompatWarning')}
                </Text>
              </SettingsInfoBox>
            )}
          </>
        )}

        {/* Default launcher / persistent Home (#199) — works with or without Device Owner */}
        <View style={styles.divider} />
        <SettingsSwitch
          label={t('security.autoLaunch.defaultLauncher')}
          icon="home"
          hint={isDeviceOwner
            ? t('security.autoLaunch.defaultLauncherHintOwner')
            : t('security.autoLaunch.defaultLauncherHintNonOwner')}
          value={defaultLauncherEnabled}
          onValueChange={onDefaultLauncherChange}
        />
        {defaultLauncherEnabled && (
          <SettingsInfoBox variant="warning">
            <Text style={styles.infoText}>
              {isDeviceOwner
                ? t('security.autoLaunch.defaultLauncherWarningOwner')
                : t('security.autoLaunch.defaultLauncherWarningNonOwner')}
            </Text>
          </SettingsInfoBox>
        )}
      </SettingsSection>
      
      {/* Return to Settings: taps and the volume keys. A TV has neither (Back x5, see the info box at the bottom) */}
      {!Platform.isTV && (
      <SettingsSection title={t('security.returnToSettings.title')} icon="gesture-tap">
        <SettingsRadioGroup
          hint={t('security.returnToSettings.hint')}
          options={[
            {
              value: 'tap_anywhere',
              label: t('security.returnToSettings.tapAnywhere'),
              icon: 'gesture-tap',
              hint: t('security.returnToSettings.tapAnywhereHint'),
            },
            {
              value: 'button',
              label: t('security.returnToSettings.fixedButton'),
              icon: 'square-outline',
              hint: t('security.returnToSettings.fixedButtonHint'),
            },
            ...(cornerAvailable ? [{
              value: 'corner_sequence',
              label: t('security.returnToSettings.cornerSequence'),
              icon: 'gesture-double-tap' as const,
              hint: t('security.returnToSettings.cornerSequenceHint'),
            }] : []),
          ]}
          value={returnModeShown}
          onValueChange={onReturnModeChange}
        />
        <View style={styles.divider} />

        {returnModeShown !== 'corner_sequence' && (
          <>
            <SettingsInput
              label={t('security.returnToSettings.numTaps')}
              hint={returnModeShown === 'button' ? t('security.returnToSettings.numTapsHintButton') : t('security.returnToSettings.numTapsHintAnywhere')}
              value={returnTapCount}
              onChangeText={(text) => {
                const filtered = text.replace(/[^0-9]/g, '');
                onReturnTapCountChange(filtered);
              }}
              keyboardType="numeric"
              placeholder="5"
              maxLength={2}
              error={returnTapCount !== '' && (parseInt(returnTapCount, 10) < 2 || parseInt(returnTapCount, 10) > 20) ? t('security.returnToSettings.numTapsError') : undefined}
            />

            <SettingsInput
              label={t('security.returnToSettings.timeout')}
              hint={t('security.returnToSettings.timeoutHint')}
              value={returnTapTimeout}
              onChangeText={(text) => {
                const filtered = text.replace(/[^0-9]/g, '');
                onReturnTapTimeoutChange(filtered);
              }}
              keyboardType="numeric"
              placeholder="1500"
              maxLength={4}
              error={returnTapTimeout !== '' && (parseInt(returnTapTimeout, 10) < 500 || parseInt(returnTapTimeout, 10) > 5000) ? t('security.returnToSettings.timeoutError') : undefined}
            />
          </>
        )}

        {returnModeShown === 'button' && (
          <>
            <View style={styles.divider} />
            <SettingsRadioGroup
              hint={t('security.returnToSettings.buttonPositionHint')}
              options={[
                { value: 'top-left', label: t('security.returnToSettings.topLeft'), icon: 'arrow-top-left' },
                { value: 'top-right', label: t('security.returnToSettings.topRight'), icon: 'arrow-top-right' },
                { value: 'bottom-left', label: t('security.returnToSettings.bottomLeft'), icon: 'arrow-bottom-left' },
                { value: 'bottom-right', label: t('security.returnToSettings.bottomRight'), icon: 'arrow-bottom-right' },
              ]}
              value={returnButtonPosition}
              onValueChange={onReturnButtonPositionChange}
            />
            <View style={styles.divider} />
            <SettingsSwitch
              label={t('security.returnToSettings.showButton')}
              icon="eye"
              hint={displayMode === 'external_app'
                ? t('security.returnToSettings.showButtonHintExternal')
                : t('security.returnToSettings.showButtonHintOther')}
              value={overlayButtonVisible}
              onValueChange={onOverlayButtonVisibleChange}
            />
          </>
        )}

        <>
          <View style={styles.divider} />
          <SettingsSwitch
            label={t('security.returnToSettings.volumeAlt')}
            icon="volume-high"
            hint={displayMode === 'external_app'
              ? t('security.returnToSettings.volumeAltHintExternal')
              : t('security.returnToSettings.volumeAltHintOther')}
            value={volumeUp5TapEnabled}
            onValueChange={onVolumeUp5TapEnabledChange}
          />

          <View style={styles.divider} />

          <SettingsRadioGroup
            label={t('security.volumeControl.volumeControl')}
            hint={t('security.volumeControl.volumeControlHint')}
            icon="volume-high"
            options={[
              { value: 'normal', label: t('security.volumeControl.volumeNormal') },
              { value: 'locked', label: t('security.volumeControl.volumeLocked') },
              { value: 'minimum', label: t('security.volumeControl.volumeMinimum') },
            ]}
            value={volumeControlMode}
            onValueChange={onVolumeControlModeChange}
          />

          {volumeControlMode === 'minimum' && (
            <SettingsInput
              label={t('security.volumeControl.minimumVolume')}
              hint={t('security.volumeControl.minimumVolumeHint')}
              value={volumeMinimumPercent}
              onChangeText={(text) => {
                const filtered = text.replace(/[^0-9]/g, '');
                onVolumeMinimumPercentChange(filtered);
              }}
              keyboardType="numeric"
              placeholder="20"
              maxLength={3}
            />
          )}
        </>

        <SettingsInfoBox variant="info">
          <Text style={styles.infoText}>
            {returnModeShown === 'button'
              ? t('security.returnToSettings.infoButtonMode', { position: returnButtonPosition, count: returnTapCount || '5' })
              : returnModeShown === 'corner_sequence'
              ? t('security.returnToSettings.infoCornerMode')
              : t('security.returnToSettings.infoAnywhereMode', { count: returnTapCount || '5', timeout: returnTapTimeout ? `${(parseInt(returnTapTimeout, 10) / 1000).toFixed(1)}s` : '1.5s' })}
            {kioskEnabled && t('security.returnToSettings.pinRequired')}
          </Text>
        </SettingsInfoBox>
      </SettingsSection>
      )}
      
      {/* Touch Blocking Overlays - Works without Device Owner but less secure. Nothing to block on a TV: no touch */}
      {!Platform.isTV && (
      <SettingsSection title={t('security.touchBlocking.title')} icon="gesture-tap-button">
        <SettingsInfoBox variant="info">
          <Text style={styles.infoText}>
            {t('security.touchBlocking.info', { target: displayMode === 'webview' ? t('security.touchBlocking.website') : t('security.touchBlocking.externalApps') })}
          </Text>
        </SettingsInfoBox>

        {(!kioskEnabled || !isDeviceOwner) && (
          <SettingsInfoBox variant="warning">
            <Text style={styles.infoText}>
              {t('security.touchBlocking.warningNoLockMode')}
            </Text>
          </SettingsInfoBox>
        )}

        <SettingsButton
          title={t('security.touchBlocking.configureButton')}
          icon="rectangle-outline"
          variant="primary"
          onPress={() => navigation?.navigate('BlockingOverlays')}
        />

        {kioskEnabled && isDeviceOwner && (
          <SettingsInfoBox variant="success">
            <Text style={styles.infoText}>
              {t('security.touchBlocking.maxSecurity')}
            </Text>
          </SettingsInfoBox>
        )}
      </SettingsSection>
      )}

      {/* URL Filtering - Blacklist/Whitelist (WebView mode only) */}
      {displayMode === 'webview' && (
        <SettingsSection title={t('security.urlFiltering.title')} icon="shield-lock">
          <SettingsSwitch
            label={t('security.urlFiltering.enable')}
            hint={t('security.urlFiltering.enableHint')}
            value={urlFilterEnabled}
            onValueChange={onUrlFilterEnabledChange}
          />

          {urlFilterEnabled && (
            <>
              <View style={styles.divider} />

              <SettingsModeSelector
                label={t('security.urlFiltering.filterMode')}
                options={[
                  {
                    value: 'blacklist',
                    label: t('security.urlFiltering.blacklist'),
                    icon: 'close-circle',
                  },
                  {
                    value: 'whitelist',
                    label: t('security.urlFiltering.whitelist'),
                    icon: 'check-circle-outline',
                  },
                ]}
                value={urlFilterMode}
                onValueChange={onUrlFilterModeChange}
                hint={urlFilterMode === 'blacklist'
                  ? t('security.urlFiltering.blacklistHint')
                  : t('security.urlFiltering.whitelistHint')}
              />

              <View style={styles.divider} />

              <UrlListEditor
                urls={urlFilterList}
                onUrlsChange={onUrlFilterListChange}
                maxUrls={0}
                patternMode={true}
                placeholder={urlFilterMode === 'blacklist' ? '*facebook.com*' : '*mysite.com/*'}
                emptyTitle={t('security.urlFiltering.emptyTitle')}
                emptyHint={urlFilterMode === 'blacklist'
                  ? t('security.urlFiltering.emptyHintBlacklist')
                  : t('security.urlFiltering.emptyHintWhitelist')}
              />

              <SettingsInfoBox variant="info">
                <Text style={styles.infoText}>
                  {t('security.urlFiltering.wildcardInfo')}
                </Text>
              </SettingsInfoBox>

              <SettingsInfoBox variant="success">
                <Text style={styles.infoText}>
                  {t('security.urlFiltering.mainUrlAlwaysAllowed')}
                </Text>
              </SettingsInfoBox>

              <View style={styles.divider} />

              <SettingsSwitch
                label={t('security.urlFiltering.showBlockedNotif')}
                hint={t('security.urlFiltering.showBlockedNotifHint')}
                value={urlFilterShowFeedback}
                onValueChange={onUrlFilterShowFeedbackChange}
              />
            </>
          )}
        </SettingsSection>
      )}
      
      {/* External App Specific Settings */}
      {displayMode === 'external_app' && (
        <>
          {/* Auto Relaunch */}
          <SettingsSection title={t('security.externalAppBehavior.title')} icon="application">
            <SettingsSwitch
              label={t('security.externalAppBehavior.autoRelaunch')}
              icon="restart"
              hint={t('security.externalAppBehavior.autoRelaunchHint')}
              value={autoRelaunchApp}
              onValueChange={onAutoRelaunchAppChange}
            />
          </SettingsSection>

          {/* Back Button Behavior */}
          <SettingsSection title={t('security.backButton.title')} icon="undo">
            <SettingsRadioGroup
              hint={t('security.backButton.hint')}
              options={[
                {
                  value: 'test',
                  label: t('security.backButton.testMode'),
                  icon: 'test-tube',
                  hint: t('security.backButton.testModeHint'),
                },
                {
                  value: 'immediate',
                  label: t('security.backButton.immediate'),
                  icon: 'flash',
                  hint: t('security.backButton.immediateHint'),
                },
                {
                  value: 'timer',
                  label: t('security.backButton.delayed'),
                  icon: 'timer',
                  hint: t('security.backButton.delayedHint'),
                },
              ]}
              value={backButtonMode}
              onValueChange={onBackButtonModeChange}
            />

            {backButtonMode === 'timer' && (
              <View style={styles.timerInput}>
                <SettingsInput
                  label={t('security.backButton.delayLabel')}
                  value={backButtonTimerDelay}
                  onChangeText={(text) => {
                    const num = text.replace(/[^0-9]/g, '');
                    onBackButtonTimerDelayChange(num);
                  }}
                  keyboardType="numeric"
                  placeholder="10"
                  maxLength={4}
                />
              </View>
            )}
          </SettingsSection>
        </>
      )}
      
      {/* Lock Screen Controls */}
      <SettingsSection title={t('security.lockScreenControls.title')} icon="lock">
        <SettingsSwitch
          label={t('security.lockScreenControls.enable')}
          hint={t('security.lockScreenControls.enableHint')}
          value={lockscreenControlsEnabled}
          onValueChange={onLockscreenControlsEnabledChange}
        />
        {lockscreenControlsEnabled && (
          <>
            <SettingsInfoBox variant="info">
              <Text style={styles.infoText}>
                {t('security.lockScreenControls.info')}
              </Text>
            </SettingsInfoBox>
            <View style={styles.divider} />
            <SettingsSwitch
              label={t('security.lockScreenControls.wifi')}
              icon="wifi"
              hint={t('security.lockScreenControls.wifiHint')}
              value={lockscreenWifiEnabled}
              onValueChange={onLockscreenWifiEnabledChange}
            />
            <View style={styles.divider} />
            <SettingsSwitch
              label={t('security.lockScreenControls.bluetooth')}
              icon="bluetooth"
              hint={t('security.lockScreenControls.bluetoothHint')}
              value={lockscreenBluetoothEnabled}
              onValueChange={onLockscreenBluetoothEnabledChange}
            />
            {!Platform.isTV && (
              <>
              <View style={styles.divider} />
              <SettingsSwitch
                label={t('security.lockScreenControls.emergencyCall')}
                icon="phone"
                hint={t('security.lockScreenControls.emergencyCallHint')}
                value={lockscreenEmergencyCallEnabled}
                onValueChange={onLockscreenEmergencyCallEnabledChange}
              />
              </>
            )}
            <View style={styles.divider} />
            <SettingsSwitch
              label={t('security.lockScreenControls.audio')}
              icon="volume-high"
              hint={t('security.lockScreenControls.audioHint')}
              value={lockscreenAudioEnabled}
              onValueChange={onLockscreenAudioEnabledChange}
            />
            {!Platform.isTV && (
              <>
              <View style={styles.divider} />
              <SettingsSwitch
                label={t('security.lockScreenControls.flashlight')}
                icon="flashlight"
                hint={t('security.lockScreenControls.flashlightHint')}
                value={lockscreenFlashlightEnabled}
                onValueChange={onLockscreenFlashlightEnabledChange}
              />
              </>
            )}
            {!Platform.isTV && (
              <>
              <View style={styles.divider} />
              <SettingsSwitch
                label={t('security.lockScreenControls.brightness')}
                icon="white-balance-sunny"
                hint={t('security.lockScreenControls.brightnessHint')}
                value={lockscreenBrightnessEnabled}
                onValueChange={onLockscreenBrightnessEnabledChange}
              />
              </>
            )}
            {!Platform.isTV && (
              <>
              <View style={styles.divider} />
              <SettingsSwitch
                label={t('security.lockScreenControls.rotationLock')}
                icon="screen-rotation"
                hint={
                  lockscreenRotationLockAvailable
                    ? t('security.lockScreenControls.rotationLockHintAvailable')
                    : t('security.lockScreenControls.rotationLockHintUnavailable')
                }
                value={lockscreenRotationLockAvailable && lockscreenRotationLockEnabled}
                onValueChange={onLockscreenRotationLockEnabledChange}
                disabled={!lockscreenRotationLockAvailable}
              />
              </>
            )}
          </>
        )}
      </SettingsSection>

      {/* Return Mechanism Info - Always visible */}
      <SettingsSection variant="info">
        <Text style={styles.infoTitle}>{t('security.returnInfo.title')}</Text>
        <Text style={styles.infoText}>
          {Platform.isTV
            ? (displayMode === 'external_app' ? t('security.returnInfo.tvExternal') : t('security.returnInfo.tvBack'))
            : returnModeShown === 'button'
            ? t('security.returnInfo.buttonLine', {
                position: returnButtonPosition,
                count: returnTapCount || '5',
                invisible: overlayButtonVisible ? '' : t('security.returnInfo.invisible'),
              })
            : returnModeShown === 'corner_sequence'
            ? t('security.returnInfo.cornerLine')
            : t('security.returnInfo.anywhereLine', {
                count: returnTapCount || '5',
                timeout: returnTapTimeout ? `${(parseInt(returnTapTimeout, 10) / 1000).toFixed(1)}s` : '1.5s',
                visual: overlayButtonVisible ? t('security.returnInfo.visualIndicator') : '',
              })}
          {!Platform.isTV && displayMode === 'external_app' && '\n' + t('security.returnInfo.recentApps')}
          {!Platform.isTV && (displayMode === 'webview' || displayMode === 'media_player') && volumeUp5TapEnabled && '\n' + t('security.returnInfo.volumeAlt', { count: returnTapCount || '5' })}
        </Text>
      </SettingsSection>
    </View>
  );
};

const makeStyles = ({ Colors, Typography }: ThemeTokens) => StyleSheet.create({
  infoText: {
    ...Typography.body,
    lineHeight: 22,
  },
  infoTitle: {
    ...Typography.label,
    color: Colors.infoDark,
    marginBottom: Spacing.sm,
  },
  divider: {
    height: 1,
    backgroundColor: Colors.divider,
    marginVertical: Spacing.md,
  },
  timerInput: {
    marginTop: Spacing.md,
    paddingLeft: Spacing.xxl,
  },
});

export default SecurityTab;
