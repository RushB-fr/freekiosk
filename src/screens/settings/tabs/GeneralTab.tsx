/**
 * FreeKiosk v1.2 - General Tab
 * Display mode, URL/App selection, PIN configuration
 */

import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Alert, Linking, Platform } from 'react-native';
import {
  SettingsSection,
  SettingsInput,
  SettingsSwitch,
  SettingsSlider,
  SettingsModeSelector,
  SettingsInfoBox,
  SettingsButton,
  UrlListEditor,
  ScheduleEventList,
  ManagedAppsSection,
  SettingsRadioGroup,
  EscPosPrinterSection,
} from '../../../components/settings';
import { ManagedApp } from '../../../types/managedApps';
import { MultiAppAppearance } from '../../../types/multiAppAppearance';
import MultiAppAppearanceSection from '../../../components/settings/MultiAppAppearanceSection';
import NotificationBadgesSection from '../../../components/settings/NotificationBadgesSection';
import type { HomeButtonPosition } from '../../../utils/multiAppHomeButton';
import Icon from '../../../components/Icon';
import { Spacing, useTheme, useThemedStyles, useAppThemeSetting, type ThemeTokens } from '../../../theme';
import { StorageService } from '../../../utils/storage';
import type { AppThemeSetting } from '../../../theme/appTheme';
import AppLauncherModule, { AppInfo } from '../../../utils/AppLauncherModule';
import { ScheduledEvent } from '../../../types/planner';
import type { MediaItem, MediaFitMode } from '../../../types/mediaPlayer';
import { generateMediaItemId, detectMediaType, isLocalMedia, getMediaDisplayName } from '../../../types/mediaPlayer';
import { useFilePickerAvailable } from '../../../utils/useFilePickerAvailable';
import MediaCacheStatus from '../../../components/settings/MediaCacheStatus';
import SignageManagedNotice from '../../../components/settings/SignageManagedNotice';
import FilePickerModule from '../../../utils/FilePickerModule';
import type { PickedFile } from '../../../utils/FilePickerModule';
import { useTranslation } from 'react-i18next';
import { LANGUAGE_OPTIONS, type SupportedLanguage } from '../../../i18n';

interface GeneralTabProps {
  // Language
  language: SupportedLanguage;
  onLanguageChange: (language: SupportedLanguage) => void;

  // Display mode
  displayMode: 'webview' | 'external_app' | 'media_player';
  onDisplayModeChange: (mode: 'webview' | 'external_app' | 'media_player') => void;
  
  // WebView settings
  url: string;
  onUrlChange: (url: string) => void;
  
  // External app settings
  externalAppPackage: string;
  onExternalAppPackageChange: (pkg: string) => void;
  onPickApp: () => void;
  loadingApps: boolean;
  
  // External app sub-mode (single vs multi)
  multiAppAppearance: MultiAppAppearance;
  onMultiAppAppearanceChange: (value: MultiAppAppearance) => void;
  externalAppMode: 'single' | 'multi';
  onExternalAppModeChange: (mode: 'single' | 'multi') => void;
  // On-screen Home button over the managed apps (multi-app mode, #380)
  multiAppHomeButton: boolean;
  onMultiAppHomeButtonChange: (value: boolean) => void;
  multiAppHomeButtonPosition: HomeButtonPosition;
  onMultiAppHomeButtonPositionChange: (value: HomeButtonPosition) => void;
  
  // Managed apps (multi-app mode)
  managedApps: ManagedApp[];
  onManagedAppsChange: (apps: ManagedApp[]) => void;
  
  // Permissions
  hasOverlayPermission: boolean;
  onRequestOverlayPermission: () => void;
  hasUsageStatsPermission: boolean;
  onRequestUsageStatsPermission: () => void;
  isDeviceOwner: boolean;
  
  // PIN
  pin: string;
  onPinChange: (pin: string) => void;
  isPinConfigured: boolean;
  pinModeChanged: boolean;
  pinMaxAttemptsText: string;
  onPinMaxAttemptsChange: (text: string) => void;
  onPinMaxAttemptsBlur: () => void;
  pinMode: 'numeric' | 'alphanumeric';
  onPinModeChange: (mode: 'numeric' | 'alphanumeric') => void;
  
  // Dashboard mode (webview only)
  dashboardModeEnabled: boolean;
  onDashboardModeEnabledChange: (value: boolean) => void;

  // Auto reload (webview only)
  autoReload: boolean;
  onAutoReloadChange: (value: boolean) => void;
  hideErrorUrl: boolean;
  onHideErrorUrlChange: (value: boolean) => void;
  alwaysLoadFromNetwork: boolean;
  onAlwaysLoadFromNetworkChange: (value: boolean) => void;
  
  // PDF Viewer (webview only)
  pdfViewerEnabled: boolean;
  onPdfViewerEnabledChange: (value: boolean) => void;
  
  // Printing (webview only)
  windowPrintEnabled: boolean;
  onWindowPrintEnabledChange: (value: boolean) => void;
  printPaperSize: string;
  onPrintPaperSizeChange: (value: string) => void;
  silentPrintEnabled: boolean;
  onSilentPrintEnabledChange: (value: boolean) => void;
  silentPrintWindowPrint: boolean;
  onSilentPrintWindowPrintChange: (value: boolean) => void;
  escPosWidthDots: number;
  onEscPosWidthDotsChange: (value: number) => void;
  escPosCut: boolean;
  onEscPosCutChange: (value: boolean) => void;
  escPosFeedLines: number;
  onEscPosFeedLinesChange: (value: number) => void;
  printOrigins: string[] | null;
  onPrintOriginsChange: (value: string[] | null) => void;
  
  // URL Rotation (webview only)
  urlRotationEnabled: boolean;
  onUrlRotationEnabledChange: (value: boolean) => void;
  urlRotationList: string[];
  onUrlRotationListChange: (urls: string[]) => void;
  urlRotationInterval: string;
  onUrlRotationIntervalChange: (value: string) => void;
  urlRotationPauseOnTouch: boolean;
  onUrlRotationPauseOnTouchChange: (value: boolean) => void;
  urlRotationResumeDelay: string;
  onUrlRotationResumeDelayChange: (value: string) => void;
  
  // URL Planner (webview only)
  urlPlannerEnabled: boolean;
  onUrlPlannerEnabledChange: (value: boolean) => void;
  urlPlannerEvents: ScheduledEvent[];
  onUrlPlannerEventsChange: (events: ScheduledEvent[]) => void;
  onAddRecurringEvent: () => void;
  onAddOneTimeEvent: () => void;
  onEditEvent: (event: ScheduledEvent) => void;
  
  // WebView Back Button (webview only)
  webViewBackButtonEnabled: boolean;
  onWebViewBackButtonEnabledChange: (value: boolean) => void;
  webViewBackButtonXPercent: string;
  onWebViewBackButtonXPercentChange: (value: string) => void;
  webViewBackButtonYPercent: string;
  onWebViewBackButtonYPercentChange: (value: string) => void;
  onResetWebViewBackButtonPosition: () => void;
  webViewBackKeyEnabled: boolean;
  onWebViewBackKeyEnabledChange: (value: boolean) => void;

  // Restart Button (webview only): long-press reloads the WebView
  restartButtonEnabled: boolean;
  onRestartButtonEnabledChange: (value: boolean) => void;
  sessionResetButtonEnabled: boolean;
  onSessionResetButtonEnabledChange: (value: boolean) => void;
  restartButtonLongPressSeconds: number;
  onRestartButtonLongPressSecondsChange: (value: number) => void;

  // Inactivity Return to Home (webview only)
  inactivityReturnEnabled: boolean;
  onInactivityReturnEnabledChange: (value: boolean) => void;
  inactivityReturnDelay: string;
  onInactivityReturnDelayChange: (value: string) => void;
  inactivityReturnResetOnNav: boolean;
  onInactivityReturnResetOnNavChange: (value: boolean) => void;
  inactivityReturnClearCache: boolean;
  onInactivityReturnClearCacheChange: (value: boolean) => void;
  inactivityReturnScrollTop: boolean;
  onInactivityReturnScrollTopChange: (value: boolean) => void;
  
  // Media Player settings
  mediaPlayerItems: MediaItem[];
  onMediaPlayerItemsChange: (items: MediaItem[]) => void;
  mediaPlayerAutoPlay: boolean;
  onMediaPlayerAutoPlayChange: (value: boolean) => void;
  mediaPlayerLoop: boolean;
  onMediaPlayerLoopChange: (value: boolean) => void;
  mediaPlayerShuffle: boolean;
  onMediaPlayerShuffleChange: (value: boolean) => void;
  mediaPlayerImageDuration: string;
  onMediaPlayerImageDurationChange: (value: string) => void;
  mediaPlayerShowControls: boolean;
  onMediaPlayerShowControlsChange: (value: boolean) => void;
  mediaPlayerFitMode: MediaFitMode;
  onMediaPlayerFitModeChange: (value: MediaFitMode) => void;
  mediaPlayerBgColor: string;
  onMediaPlayerBgColorChange: (value: string) => void;
  mediaPlayerBlurFill: boolean;
  onMediaPlayerBlurFillChange: (value: boolean) => void;
  mediaPlayerTransition: boolean;
  onMediaPlayerTransitionChange: (value: boolean) => void;
  mediaPlayerTransitionDuration: string;
  onMediaPlayerTransitionDurationChange: (value: string) => void;
  mediaPlayerMute: boolean;
  onMediaPlayerMuteChange: (value: boolean) => void;
  mediaPlayerCache: boolean;
  onMediaPlayerCacheChange: (value: boolean) => void;
  mediaPlayerUnattended: boolean;
  onMediaPlayerUnattendedChange: (value: boolean) => void;
  onPickMediaFromDevice: (type: 'video' | 'image' | 'any') => void;
  pickingMedia: boolean;
  
  // HTTP Basic Auth (webview only)
  basicAuthUsername: string;
  onBasicAuthUsernameChange: (value: string) => void;
  basicAuthPassword: string;
  onBasicAuthPasswordChange: (value: string) => void;

  // Navigation
  onBackToKiosk: () => void;
}

const GeneralTab: React.FC<GeneralTabProps> = ({
  language,
  onLanguageChange,
  displayMode,
  onDisplayModeChange,
  url,
  onUrlChange,
  externalAppPackage,
  onExternalAppPackageChange,
  onPickApp,
  loadingApps,
  multiAppAppearance,
  onMultiAppAppearanceChange,
  externalAppMode,
  multiAppHomeButton,
  onMultiAppHomeButtonChange,
  multiAppHomeButtonPosition,
  onMultiAppHomeButtonPositionChange,
  onExternalAppModeChange,
  managedApps,
  onManagedAppsChange,
  hasOverlayPermission,
  onRequestOverlayPermission,
  hasUsageStatsPermission,
  onRequestUsageStatsPermission,
  isDeviceOwner,
  pin,
  onPinChange,
  isPinConfigured,
  pinModeChanged,
  pinMaxAttemptsText,
  onPinMaxAttemptsChange,
  onPinMaxAttemptsBlur,
  pinMode,
  onPinModeChange,
  dashboardModeEnabled,
  onDashboardModeEnabledChange,
  autoReload,
  onAutoReloadChange,
  hideErrorUrl,
  onHideErrorUrlChange,
  alwaysLoadFromNetwork,
  onAlwaysLoadFromNetworkChange,
  pdfViewerEnabled,
  onPdfViewerEnabledChange,
  windowPrintEnabled,
  onWindowPrintEnabledChange,
  printPaperSize,
  onPrintPaperSizeChange,
  silentPrintEnabled,
  onSilentPrintEnabledChange,
  silentPrintWindowPrint,
  onSilentPrintWindowPrintChange,
  escPosWidthDots,
  onEscPosWidthDotsChange,
  escPosCut,
  onEscPosCutChange,
  escPosFeedLines,
  onEscPosFeedLinesChange,
  printOrigins,
  onPrintOriginsChange,
  urlRotationEnabled,
  onUrlRotationEnabledChange,
  urlRotationList,
  onUrlRotationListChange,
  urlRotationInterval,
  onUrlRotationIntervalChange,
  urlRotationPauseOnTouch,
  onUrlRotationPauseOnTouchChange,
  urlRotationResumeDelay,
  onUrlRotationResumeDelayChange,
  urlPlannerEnabled,
  onUrlPlannerEnabledChange,
  urlPlannerEvents,
  onUrlPlannerEventsChange,
  onAddRecurringEvent,
  onAddOneTimeEvent,
  onEditEvent,
  webViewBackButtonEnabled,
  onWebViewBackButtonEnabledChange,
  webViewBackButtonXPercent,
  onWebViewBackButtonXPercentChange,
  webViewBackButtonYPercent,
  onWebViewBackButtonYPercentChange,
  onResetWebViewBackButtonPosition,
  webViewBackKeyEnabled,
  onWebViewBackKeyEnabledChange,
  restartButtonEnabled,
  onRestartButtonEnabledChange,
  sessionResetButtonEnabled,
  onSessionResetButtonEnabledChange,
  restartButtonLongPressSeconds,
  onRestartButtonLongPressSecondsChange,
  inactivityReturnEnabled,
  onInactivityReturnEnabledChange,
  inactivityReturnDelay,
  onInactivityReturnDelayChange,
  inactivityReturnResetOnNav,
  onInactivityReturnResetOnNavChange,
  inactivityReturnClearCache,
  onInactivityReturnClearCacheChange,
  inactivityReturnScrollTop,
  onInactivityReturnScrollTopChange,
  mediaPlayerItems,
  onMediaPlayerItemsChange,
  mediaPlayerAutoPlay,
  onMediaPlayerAutoPlayChange,
  mediaPlayerLoop,
  onMediaPlayerLoopChange,
  mediaPlayerShuffle,
  onMediaPlayerShuffleChange,
  mediaPlayerImageDuration,
  onMediaPlayerImageDurationChange,
  mediaPlayerShowControls,
  onMediaPlayerShowControlsChange,
  mediaPlayerFitMode,
  onMediaPlayerFitModeChange,
  mediaPlayerBgColor,
  onMediaPlayerBgColorChange,
  mediaPlayerBlurFill,
  onMediaPlayerBlurFillChange,
  mediaPlayerTransition,
  onMediaPlayerTransitionChange,
  mediaPlayerTransitionDuration,
  onMediaPlayerTransitionDurationChange,
  mediaPlayerMute,
  onMediaPlayerMuteChange,
  mediaPlayerCache,
  onMediaPlayerCacheChange,
  mediaPlayerUnattended,
  onMediaPlayerUnattendedChange,
  onPickMediaFromDevice,
  pickingMedia,
  basicAuthUsername,
  onBasicAuthUsernameChange,
  basicAuthPassword,
  onBasicAuthPasswordChange,
  onBackToKiosk,
}) => {
  const { Colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const appTheme = useAppThemeSetting();
  const { t } = useTranslation();
  const filePickerAvailable = useFilePickerAvailable();

  // #385: pick an HTML page on the device. The address is a content:// document the app keeps a
  // permission on, so a page another app rewrites is read fresh each time.
  const handlePickLocalPage = async (): Promise<void> => {
    try {
      const picked = await FilePickerModule.pickHtmlDocument();
      onUrlChange(picked.uri);
    } catch (error: any) {
      if (error?.code !== 'PICKER_CANCELLED') {
        Alert.alert(t('screens.settingsMain.error'), t('screens.settingsMain.pickMediaError', { error: error?.message || error }));
      }
    }
  };

  return (
    <View>
      {/* Display Mode Selection */}
      <SettingsSection title={t('general.displayMode.title')} icon="cellphone">
        <SettingsModeSelector
          options={([
            { value: 'webview', label: t('general.displayMode.website'), icon: 'web' },
            { value: 'media_player', label: t('general.displayMode.media'), icon: 'play-circle-outline' },
            { value: 'external_app', label: t('general.displayMode.app'), icon: 'android' },
          ] as React.ComponentProps<typeof SettingsModeSelector>['options']).filter(
            // On a TV there is no remote escape from another app, so the option is not offered.
            // A device already in that mode (set from the cloud or adb) keeps it visible.
            option => !(Platform.isTV && option.value === 'external_app' && displayMode !== 'external_app'),
          )}
          value={displayMode}
          onValueChange={(value) => onDisplayModeChange(value as 'webview' | 'external_app' | 'media_player')}
          hint={t('general.displayMode.hint')}
        />

        {/* Device Owner warning for External App */}
        {displayMode === 'external_app' && !isDeviceOwner && (
          <SettingsInfoBox variant="error" icon="shield-alert" title={t('general.displayMode.deviceOwnerWarningTitle')}>
            <Text style={styles.infoText}>
              {t('general.displayMode.deviceOwnerWarningBody')}
            </Text>
          </SettingsInfoBox>
        )}
      </SettingsSection>

      {/* External App mode on a TV: no key reaches FreeKiosk while another app is in front */}
      {Platform.isTV && displayMode === 'external_app' && (
        <SettingsInfoBox variant="warning">
          <Text style={styles.infoText}>{t('general.externalAppTvWarning')}</Text>
        </SettingsInfoBox>
      )}

      {/* How to Use */}
      <SettingsSection variant="info">
        <Text style={styles.infoTitle}>{t('general.howToUse.title')}</Text>
        <Text style={styles.infoText}>
          {Platform.isTV && displayMode !== 'external_app'
            ? t('general.howToUse.tv')
            : displayMode === 'media_player'
              ? t('general.howToUse.media')
              : t('general.howToUse.webview')}
        </Text>
      </SettingsSection>
      
      {/* ===== MEDIA PLAYER SETTINGS ===== */}
      {displayMode === 'media_player' && (
        <>
          {/* Media Items / Playlist */}
          <SettingsSection title={t('general.mediaPlaylist.title')} icon="play-circle-outline">
            <SignageManagedNotice />
            <SettingsInfoBox variant="info">
              <Text style={styles.infoText}>
                {t('general.mediaPlaylist.info')}
              </Text>
            </SettingsInfoBox>

            {/* Pick from device buttons: a TV usually has no file picker */}
            {filePickerAvailable === false ? (
              <SettingsInfoBox variant="warning">
                <Text style={styles.infoText}>{t('general.mediaPlaylist.noFilePicker')}</Text>
              </SettingsInfoBox>
            ) : (
            <View style={styles.pickButtonsRow}>
              <TouchableOpacity
                style={[styles.pickButton, pickingMedia && styles.pickButtonDisabled]}
                onPress={() => !pickingMedia && onPickMediaFromDevice('any')}
                disabled={pickingMedia}
              >
                <View style={styles.pickButtonRow}>
                  <Icon name="folder-open-outline" size={18} color={Colors.textOnPrimary} style={styles.pickButtonIcon} />
                  <Text style={styles.pickButtonText}>
                    {pickingMedia ? t('general.mediaPlaylist.picking') : t('general.mediaPlaylist.pickFromDevice')}
                  </Text>
                </View>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.pickButtonSmall, { backgroundColor: Colors.info }, pickingMedia && styles.pickButtonDisabled]}
                onPress={() => !pickingMedia && onPickMediaFromDevice('video')}
                disabled={pickingMedia}
              >
                <Icon name="video-outline" size={20} color={Colors.textOnPrimary} />
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.pickButtonSmall, { backgroundColor: Colors.secondary }, pickingMedia && styles.pickButtonDisabled]}
                onPress={() => !pickingMedia && onPickMediaFromDevice('image')}
                disabled={pickingMedia}
              >
                <Icon name="image-outline" size={20} color={Colors.textOnPrimary} />
              </TouchableOpacity>
            </View>
            )}
            
            {mediaPlayerItems.map((item, index) => (
              <View key={item.id} style={styles.mediaItemCard}>
                <View style={styles.mediaItemHeader}>
                  <Text style={styles.mediaItemIndex}>{index + 1}</Text>
                  <View style={[
                    styles.mediaItemTypeBadge,
                    { backgroundColor: item.type === 'video' ? Colors.info : Colors.secondary }
                  ]}>
                    <Text style={styles.mediaItemTypeText}>
                      {item.type === 'video' ? t('general.mediaPlaylist.video') : t('general.mediaPlaylist.image')}
                    </Text>
                  </View>
                  {item.isLocal && (
                    <View style={styles.localBadge}>
                      <Text style={styles.localBadgeText}>{t('general.mediaPlaylist.local')}</Text>
                    </View>
                  )}
                  <TouchableOpacity
                    style={styles.mediaItemDeleteBtn}
                    onPress={() => {
                      // The copied file is deleted on Save (SettingsScreenNew), not here: leaving
                      // without saving used to keep a playlist pointing at a file already gone.
                      const updated = mediaPlayerItems.filter(i => i.id !== item.id);
                      onMediaPlayerItemsChange(updated);
                    }}
                  >
                    <Icon name="close" size={18} color={Colors.error} />
                  </TouchableOpacity>
                </View>
                
                {item.isLocal ? (
                  <View style={styles.localFileInfo}>
                    <Text style={styles.localFileName} numberOfLines={1}>
                      {getMediaDisplayName(item)}
                    </Text>
                    <Text style={styles.localFilePath} numberOfLines={1}>
                      {item.url}
                    </Text>
                  </View>
                ) : (
                  <SettingsInput
                    label={t('general.mediaPlaylist.urlLabel')}
                    value={item.url}
                    onChangeText={(text) => {
                      const updated = mediaPlayerItems.map(i =>
                        i.id === item.id ? { ...i, url: text, type: detectMediaType(text) } : i
                      );
                      onMediaPlayerItemsChange(updated);
                    }}
                    placeholder={t('general.mediaPlaylist.urlPlaceholder')}
                    keyboardType="url"
                  />
                )}

                {item.type === 'image' && (
                  <SettingsInput
                    label={t('general.mediaPlaylist.durationLabel')}
                    value={item.duration ? String(item.duration) : ''}
                    onChangeText={(text) => {
                      const dur = parseInt(text, 10);
                      const updated = mediaPlayerItems.map(i =>
                        i.id === item.id ? { ...i, duration: isNaN(dur) ? undefined : dur } : i
                      );
                      onMediaPlayerItemsChange(updated);
                    }}
                    placeholder={mediaPlayerImageDuration || '10'}
                    keyboardType="numeric"
                    hint={t('general.mediaPlaylist.durationHint')}
                  />
                )}
              </View>
            ))}

            <SettingsButton
              title={t('general.mediaPlaylist.addUrlEntry')}
              icon="plus-circle"
              variant="success"
              onPress={() => {
                const newItem: MediaItem = {
                  id: generateMediaItemId(),
                  url: '',
                  type: 'video',
                  isLocal: false,
                };
                onMediaPlayerItemsChange([...mediaPlayerItems, newItem]);
              }}
            />

            {mediaPlayerItems.length > 1 && (
              <SettingsButton
                title={t('general.mediaPlaylist.removeAll')}
                icon="delete-outline"
                variant="danger"
                onPress={() => {
                  // #269: one confirmation instead of one tap per item.
                  Alert.alert(
                    t('general.mediaPlaylist.removeAllTitle'),
                    t('general.mediaPlaylist.removeAllMessage'),
                    [
                      { text: t('general.mediaPlaylist.removeAllCancel'), style: 'cancel' },
                      {
                        text: t('general.mediaPlaylist.removeAllConfirm'),
                        style: 'destructive',
                        onPress: () => onMediaPlayerItemsChange([]),
                      },
                    ],
                  );
                }}
              />
            )}

            {mediaPlayerItems.length === 0 && (
              <SettingsInfoBox variant="warning">
                <Text style={styles.infoText}>
                  {t('general.mediaPlaylist.emptyWarning')}
                </Text>
              </SettingsInfoBox>
            )}
          </SettingsSection>

          {/* Playback Settings */}
          <SettingsSection title={t('general.playback.title')} icon="play">
            <SettingsSwitch
              label={t('general.playback.autoPlay')}
              value={mediaPlayerAutoPlay}
              onValueChange={onMediaPlayerAutoPlayChange}
              hint={t('general.playback.autoPlayHint')}
            />

            <SettingsSwitch
              label={t('general.playback.loop')}
              value={mediaPlayerLoop}
              onValueChange={onMediaPlayerLoopChange}
              hint={t('general.playback.loopHint')}
            />

            <SettingsSwitch
              label={t('general.playback.shuffle')}
              value={mediaPlayerShuffle}
              onValueChange={onMediaPlayerShuffleChange}
              hint={t('general.playback.shuffleHint')}
            />

            <SettingsSwitch
              label={t('general.playback.mute')}
              value={mediaPlayerMute}
              onValueChange={onMediaPlayerMuteChange}
              hint={t('general.playback.muteHint')}
            />

            <SettingsSwitch
              label={t('general.playback.cache')}
              value={mediaPlayerCache}
              onValueChange={onMediaPlayerCacheChange}
              hint={t('general.playback.cacheHint')}
            />
            {mediaPlayerCache && <MediaCacheStatus />}

            <SettingsSwitch
              label={t('general.playback.unattended')}
              value={mediaPlayerUnattended}
              onValueChange={onMediaPlayerUnattendedChange}
              hint={t('general.playback.unattendedHint')}
            />

            <View style={styles.rotationSpacer} />
            <SettingsInput
              label={t('general.playback.defaultDuration')}
              value={mediaPlayerImageDuration}
              onChangeText={onMediaPlayerImageDurationChange}
              placeholder="10"
              keyboardType="numeric"
              hint={t('general.playback.defaultDurationHint')}
            />
          </SettingsSection>

          {/* Display Settings */}
          <SettingsSection title={t('general.displayOptions.title')} icon="monitor">
            <SettingsSwitch
              label={t('general.displayOptions.showControls')}
              value={mediaPlayerShowControls}
              onValueChange={onMediaPlayerShowControlsChange}
              hint={t('general.displayOptions.showControlsHint')}
            />

            <View style={styles.rotationSpacer} />
            <SettingsRadioGroup
              label={t('general.displayOptions.fitMode')}
              options={[
                { value: 'contain', label: t('general.displayOptions.fitContain') },
                { value: 'cover', label: t('general.displayOptions.fitCover') },
                { value: 'fill', label: t('general.displayOptions.fitFill') },
              ]}
              value={mediaPlayerFitMode}
              onValueChange={(v) => onMediaPlayerFitModeChange(v as MediaFitMode)}
            />

            {/* Only Contain leaves bars to fill: Cover and Fill use the whole screen */}
            {mediaPlayerFitMode === 'contain' && (
              <SettingsSwitch
                label={t('general.displayOptions.blurFill')}
                value={mediaPlayerBlurFill}
                onValueChange={onMediaPlayerBlurFillChange}
                hint={t('general.displayOptions.blurFillHint')}
              />
            )}

            <View style={styles.rotationSpacer} />
            <SettingsInput
              label={t('general.displayOptions.bgColor')}
              value={mediaPlayerBgColor}
              onChangeText={onMediaPlayerBgColorChange}
              placeholder="#000000"
              hint={t('general.displayOptions.bgColorHint')}
            />

            <View style={styles.rotationSpacer} />
            <SettingsSwitch
              label={t('general.displayOptions.crossfade')}
              value={mediaPlayerTransition}
              onValueChange={onMediaPlayerTransitionChange}
              hint={t('general.displayOptions.crossfadeHint')}
            />

            {mediaPlayerTransition && (
              <SettingsInput
                label={t('general.displayOptions.transitionDuration')}
                value={mediaPlayerTransitionDuration}
                onChangeText={onMediaPlayerTransitionDurationChange}
                placeholder="500"
                keyboardType="numeric"
                hint={t('general.displayOptions.transitionDurationHint')}
              />
            )}
          </SettingsSection>
        </>
      )}
      
      {/* URL Input (WebView mode) */}
      {displayMode === 'webview' && (
        <SettingsSection title={t('general.urlSection.title')} icon="link-variant">
          <SettingsSwitch
            label={t('general.urlSection.dashboardMode')}
            value={dashboardModeEnabled}
            onValueChange={onDashboardModeEnabledChange}
            hint={t('general.urlSection.dashboardModeHint')}
          />

          {dashboardModeEnabled ? (
            <SettingsInfoBox variant="info">
              <Text style={styles.infoText}>
                {t('general.urlSection.dashboardActive')}
              </Text>
            </SettingsInfoBox>
          ) : (
            <>
              <SettingsInput
                label=""
                value={url}
                onChangeText={onUrlChange}
                placeholder={t('general.urlSection.placeholder')}
                keyboardType="url"
                hint={t('general.urlSection.hint')}
              />

              {filePickerAvailable === true && (
                <>
                  <SettingsButton
                    title={t('general.urlSection.pickLocalFile')}
                    icon="file-document-outline"
                    variant="outline"
                    onPress={handlePickLocalPage}
                  />
                  <Text style={styles.infoText}>{t('general.urlSection.pickLocalFileHint')}</Text>
                </>
              )}

              {url.trim().toLowerCase().startsWith('http://') && (
                <SettingsInfoBox variant="warning">
                  <Text style={styles.infoText}>
                    {t('general.urlSection.httpWarning')}
                  </Text>
                </SettingsInfoBox>
              )}
            </>
          )}
        </SettingsSection>
      )}

      {/* HTTP Basic Auth (WebView mode only) */}
      {displayMode === 'webview' && (
        <SettingsSection title={t('general.auth.title')} icon="lock-outline">
          <SettingsInput
            label={t('general.auth.username')}
            value={basicAuthUsername}
            onChangeText={onBasicAuthUsernameChange}
            placeholder={t('general.auth.usernamePlaceholder')}
            hint={t('general.auth.usernameHint')}
            autoCapitalize="none"
          />
          {basicAuthUsername.trim().length > 0 && (
            <SettingsInput
              label={t('general.auth.password')}
              value={basicAuthPassword}
              onChangeText={onBasicAuthPasswordChange}
              placeholder={t('general.auth.passwordPlaceholder')}
              secureTextEntry={true}
              hint={t('general.auth.passwordHint')}
              autoCapitalize="none"
            />
          )}
          <SettingsInfoBox variant="info">
            <Text style={styles.infoText}>
              {t('general.auth.info')}
            </Text>
          </SettingsInfoBox>
        </SettingsSection>
      )}

      {/* URL Rotation (WebView mode only) */}
      {displayMode === 'webview' && (
        <SettingsSection title={t('general.urlRotation.title')} icon="sync">
          {dashboardModeEnabled && (
            <SettingsInfoBox variant="info">
              <Text style={styles.infoText}>
                {t('general.urlRotation.disabledInDashboard')}
              </Text>
            </SettingsInfoBox>
          )}
          {!dashboardModeEnabled && (
            <>
              <SettingsSwitch
                label={t('general.urlRotation.enable')}
                value={urlRotationEnabled}
                onValueChange={onUrlRotationEnabledChange}
                hint={t('general.urlRotation.enableHint')}
              />

              {urlRotationEnabled && (
                <>
                  <View style={styles.rotationSpacer} />
                  <UrlListEditor
                    urls={urlRotationList}
                    onUrlsChange={onUrlRotationListChange}
                  />

                  <View style={styles.rotationSpacer} />
                  <SettingsInput
                    label={t('general.urlRotation.interval')}
                    value={urlRotationInterval}
                    onChangeText={onUrlRotationIntervalChange}
                    placeholder="30"
                    keyboardType="numeric"
                    hint={t('general.urlRotation.intervalHint')}
                  />

                  <SettingsSwitch
                    label={t('general.urlRotation.pauseOnTouch')}
                    hint={t('general.urlRotation.pauseOnTouchHint')}
                    value={urlRotationPauseOnTouch}
                    onValueChange={onUrlRotationPauseOnTouchChange}
                  />
                  {urlRotationPauseOnTouch && (
                    <SettingsInput
                      label={t('general.urlRotation.resumeDelay')}
                      value={urlRotationResumeDelay}
                      onChangeText={onUrlRotationResumeDelayChange}
                      placeholder="60"
                      keyboardType="numeric"
                      hint={t('general.urlRotation.resumeDelayHint')}
                    />
                  )}

                  {urlRotationList.length < 2 && (
                    <SettingsInfoBox variant="warning">
                      <Text style={styles.infoText}>
                        {t('general.urlRotation.needTwoUrls')}
                      </Text>
                    </SettingsInfoBox>
                  )}
                </>
              )}
            </>
          )}
        </SettingsSection>
      )}

      {/* URL Planner (WebView mode only) */}
      {displayMode === 'webview' && (
        <SettingsSection title={t('general.urlPlanner.title')} icon="calendar-clock">
          <SettingsSwitch
            label={t('general.urlPlanner.enable')}
            value={urlPlannerEnabled}
            onValueChange={onUrlPlannerEnabledChange}
            hint={t('general.urlPlanner.enableHint')}
          />

          {urlPlannerEnabled && (
            <>
              <SettingsInfoBox variant="info">
                <Text style={styles.infoText}>
                  {t('general.urlPlanner.priorityInfo')}
                </Text>
              </SettingsInfoBox>
              
              <View style={styles.rotationSpacer} />
              
              <ScheduleEventList
                events={urlPlannerEvents}
                onEventsChange={onUrlPlannerEventsChange}
                onAddRecurring={onAddRecurringEvent}
                onAddOneTime={onAddOneTimeEvent}
                onEditEvent={onEditEvent}
              />
            </>
          )}
        </SettingsSection>
      )}
      
      {/* External App Sub-Mode Selection */}
      {displayMode === 'external_app' && (
        <>
          <SettingsSection title={t('general.appMode.title')} icon="apps">
            <SettingsModeSelector
              options={[
                { value: 'single', label: t('general.appMode.single'), icon: 'cellphone' },
                { value: 'multi', label: t('general.appMode.multi'), icon: 'view-grid', badge: 'BETA', badgeColor: Colors.warning },
              ]}
              value={externalAppMode}
              onValueChange={(value) => onExternalAppModeChange(value as 'single' | 'multi')}
              hint={externalAppMode === 'single'
                ? t('general.appMode.singleHint')
                : t('general.appMode.multiHint')}
            />
          </SettingsSection>

          {/* Single App: classic package name + picker */}
          {externalAppMode === 'single' && (
            <SettingsSection title={t('general.application.title')} icon="cellphone-link">
              <SettingsInput
                label={t('general.application.packageName')}
                value={externalAppPackage}
                onChangeText={onExternalAppPackageChange}
                placeholder={t('general.application.packageNamePlaceholder')}
                hint={t('general.application.packageNameHint')}
              />

              <SettingsButton
                title={loadingApps ? t('general.application.loading') : t('general.application.choose')}
                icon="format-list-bulleted"
                variant="success"
                onPress={onPickApp}
                disabled={loadingApps}
                loading={loadingApps}
              />
            </SettingsSection>
          )}

          {/* Multi App: managed apps grid */}
          {externalAppMode === 'multi' && (
            <SettingsSection title={t('general.applications.title')} icon="view-grid">
              <SettingsInfoBox variant="info">
                <Text style={styles.infoText}>
                  {t('general.applications.info')}
                </Text>
              </SettingsInfoBox>
              <ManagedAppsSection
                managedApps={managedApps}
                onManagedAppsChange={onManagedAppsChange}
                isDeviceOwner={isDeviceOwner}
                showReorder
                showCustomize
              />
            </SettingsSection>
          )}

          {externalAppMode === 'multi' && (
            <MultiAppAppearanceSection appearance={multiAppAppearance} onChange={onMultiAppAppearanceChange} />
          )}

          {/* Home button over the managed apps (#380). Not on a TV: the floating button takes no remote focus */}
          {externalAppMode === 'multi' && !Platform.isTV && (
            <SettingsSection title={t('general.homeButton.title')} icon="home">
              <SettingsSwitch
                label={t('general.homeButton.enable')}
                icon="home"
                hint={t('general.homeButton.enableHint')}
                value={multiAppHomeButton}
                onValueChange={(value) => {
                  onMultiAppHomeButtonChange(value);
                  // The button is drawn over the other apps: ask for that permission from the switch
                  if (value && !hasOverlayPermission) onRequestOverlayPermission();
                }}
              />
              {multiAppHomeButton && !hasOverlayPermission && (
                <SettingsInfoBox variant="warning">
                  <Text style={styles.infoText}>
                    {t('general.homeButton.needsOverlay')}
                  </Text>
                </SettingsInfoBox>
              )}
              {multiAppHomeButton && (
                <SettingsRadioGroup
                  hint={t('general.homeButton.positionHint')}
                  options={[
                    { value: 'top-left', label: t('security.returnToSettings.topLeft'), icon: 'arrow-top-left' },
                    { value: 'top-right', label: t('security.returnToSettings.topRight'), icon: 'arrow-top-right' },
                    { value: 'bottom-left', label: t('security.returnToSettings.bottomLeft'), icon: 'arrow-bottom-left' },
                    { value: 'bottom-right', label: t('security.returnToSettings.bottomRight'), icon: 'arrow-bottom-right' },
                  ]}
                  value={multiAppHomeButtonPosition}
                  onValueChange={(value) => onMultiAppHomeButtonPositionChange(value as HomeButtonPosition)}
                />
              )}
            </SettingsSection>
          )}

          {/* Notification count badges on the home grid tiles (#428) */}
          {externalAppMode === 'multi' && <NotificationBadgesSection />}

          {/* Managed Apps for Single App mode (optional, for background/accessibility features) */}
          {externalAppMode === 'single' && (
            <SettingsSection title={t('general.additionalApps.title')} icon="apps">
              <SettingsInfoBox variant="info">
                <Text style={styles.infoText}>
                  {t('general.additionalApps.info')}
                </Text>
              </SettingsInfoBox>
              <ManagedAppsSection
                managedApps={managedApps}
                onManagedAppsChange={onManagedAppsChange}
                isDeviceOwner={isDeviceOwner}
              />
            </SettingsSection>
          )}

          {/* Overlay Permission */}
          <SettingsSection
            variant={hasOverlayPermission ? 'success' : 'warning'}
          >
            <View style={styles.permissionRow}>
              <View style={styles.permissionTextContainer}>
                <Text style={[styles.permissionTitle, { color: hasOverlayPermission ? Colors.successDark : Colors.warningDark }]}>
                  {hasOverlayPermission ? t('general.overlayPermission.enabled') : t('general.overlayPermission.required')}
                </Text>
                <Text style={styles.permissionHint}>
                  {hasOverlayPermission
                    ? t('general.overlayPermission.enabledHint')
                    : t('general.overlayPermission.requiredHint')}
                </Text>
              </View>
            </View>

            {!hasOverlayPermission && (
              <SettingsButton
                title={t('general.overlayPermission.enableButton')}
                variant="success"
                onPress={onRequestOverlayPermission}
              />
            )}
          </SettingsSection>

          {/* Usage Stats Permission - required for auto-relaunch monitoring */}
          <SettingsSection
            variant={hasUsageStatsPermission ? 'success' : 'warning'}
          >
            <View style={styles.permissionRow}>
              <View style={styles.permissionTextContainer}>
                <Text style={[styles.permissionTitle, { color: hasUsageStatsPermission ? Colors.successDark : Colors.warningDark }]}>
                  {hasUsageStatsPermission ? t('general.usageStats.granted') : t('general.usageStats.required')}
                </Text>
                <Text style={styles.permissionHint}>
                  {hasUsageStatsPermission
                    ? t('general.usageStats.grantedHint')
                    : t('general.usageStats.requiredHint')}
                </Text>
              </View>
            </View>

            {!hasUsageStatsPermission && (
              <SettingsButton
                title={t('general.usageStats.grantButton')}
                variant="warning"
                onPress={onRequestUsageStatsPermission}
              />
            )}
          </SettingsSection>
        </>
      )}
      
      {/* Password Configuration */}
      <SettingsSection title={t('general.password.title')} icon="pin">
        <SettingsSwitch
          label={t('general.password.advancedMode')}
          hint={t('general.password.advancedModeHint')}
          value={pinMode === 'alphanumeric'}
          onValueChange={(enabled) => onPinModeChange(enabled ? 'alphanumeric' : 'numeric')}
        />

        <SettingsInput
          label=""
          value={pin}
          onChangeText={onPinChange}
          // Not '1234': greyed, it read as a PIN already filled in, and a beta tester
          // hunted for a missing password in a field that looked set.
          placeholder={isPinConfigured && !pinModeChanged ? '••••' : t('general.password.notSetPlaceholder')}
          keyboardType={pinMode === 'alphanumeric' ? 'default' : 'numeric'}
          secureTextEntry
          maxLength={pinMode === 'alphanumeric' ? undefined : 6}
          autoCapitalize={pinMode === 'alphanumeric' ? 'none' : undefined}
          error={pinModeChanged && !pin ? t('general.password.errorNewRequired') : undefined}
          hint={pinModeChanged
            ? t('general.password.hintModeChanged')
            : isPinConfigured
              ? t('general.password.hintConfigured')
              : pinMode === 'alphanumeric'
                ? t('general.password.hintAlphanumeric')
                : t('general.password.hintNumeric')}
        />

        <View style={styles.pinAttemptsContainer}>
          <SettingsInput
            icon="lock"
            label={t('general.password.maxAttempts')}
            value={pinMaxAttemptsText}
            onChangeText={onPinMaxAttemptsChange}
            onBlur={onPinMaxAttemptsBlur}
            keyboardType="numeric"
            maxLength={3}
            placeholder="5"
            hint={t('general.password.maxAttemptsHint')}
          />
        </View>
      </SettingsSection>

      {/* Inactivity Return to Home - WebView only */}
      {displayMode === 'webview' && (
        <SettingsSection title={t('general.inactivityReturn.title')} icon="timer-sand">
          <SettingsSwitch
            label={t('general.inactivityReturn.enable')}
            value={inactivityReturnEnabled}
            onValueChange={onInactivityReturnEnabledChange}
            hint={t('general.inactivityReturn.enableHint')}
          />

          {inactivityReturnEnabled && (
            <>
              <View style={styles.rotationSpacer} />
              <SettingsInput
                label={t('general.inactivityReturn.timeout')}
                value={inactivityReturnDelay}
                onChangeText={onInactivityReturnDelayChange}
                placeholder="60"
                keyboardType="numeric"
                hint={t('general.inactivityReturn.timeoutHint')}
              />

              <View style={styles.rotationSpacer} />
              <SettingsSwitch
                label={t('general.inactivityReturn.resetOnLoad')}
                value={inactivityReturnResetOnNav}
                onValueChange={onInactivityReturnResetOnNavChange}
                hint={t('general.inactivityReturn.resetOnLoadHint')}
              />

              <SettingsSwitch
                label={t('general.inactivityReturn.clearCache')}
                value={inactivityReturnClearCache}
                onValueChange={onInactivityReturnClearCacheChange}
                hint={t('general.inactivityReturn.clearCacheHint')}
              />

              <SettingsSwitch
                label={t('general.inactivityReturn.scrollTop')}
                value={inactivityReturnScrollTop}
                onValueChange={onInactivityReturnScrollTopChange}
                hint={t('general.inactivityReturn.scrollTopHint')}
              />

              <SettingsInfoBox variant="info">
                <Text style={styles.infoText}>
                  {t('general.inactivityReturn.info')}
                </Text>
              </SettingsInfoBox>
            </>
          )}
        </SettingsSection>
      )}

      {/* Auto Reload - WebView only */}
      {displayMode === 'webview' && (
        <SettingsSection title={t('general.autoReload.title')} icon="refresh">
          <SettingsSwitch
            label={t('general.autoReload.reloadOnError')}
            hint={t('general.autoReload.reloadOnErrorHint')}
            value={autoReload}
            onValueChange={onAutoReloadChange}
          />
          <SettingsSwitch
            label={t('general.autoReload.hideUrl')}
            hint={t('general.autoReload.hideUrlHint')}
            value={hideErrorUrl}
            onValueChange={onHideErrorUrlChange}
          />
          <SettingsSwitch
            label={t('general.autoReload.alwaysNetwork')}
            hint={t('general.autoReload.alwaysNetworkHint')}
            value={alwaysLoadFromNetwork}
            onValueChange={onAlwaysLoadFromNetworkChange}
          />
        </SettingsSection>
      )}

      {/* PDF Viewer - WebView only */}
      {displayMode === 'webview' && (
        <SettingsSection title={t('general.pdfViewer.title')} icon="file-pdf-box">
          <SettingsSwitch
            label={t('general.pdfViewer.enable')}
            hint={t('general.pdfViewer.enableHint')}
            value={pdfViewerEnabled}
            onValueChange={onPdfViewerEnabledChange}
          />

          {pdfViewerEnabled && (
            <SettingsInfoBox variant="info">
              <Text style={styles.infoText}>
                {t('general.pdfViewer.info')}
              </Text>
            </SettingsInfoBox>
          )}
        </SettingsSection>
      )}
      
      {/* Printing - WebView only */}
      {displayMode === 'webview' && (
        <SettingsSection title={t('general.printing.title')} icon="printer">
          {/* Window Printing (Android print dialog): a TV has no print service */}
          {!Platform.isTV && (
          <>
          <Text style={[styles.subSectionTitle, styles.subSectionTitleFirst]}>{t('general.printing.windowTitle')}</Text>
          <SettingsSwitch
            label={t('general.printing.allow')}
            hint={t('general.printing.allowHint')}
            value={windowPrintEnabled}
            onValueChange={onWindowPrintEnabledChange}
          />

          {windowPrintEnabled && (
            <>
              <View style={styles.rotationSpacer} />
              <SettingsRadioGroup
                label={t('general.printing.paperSize')}
                options={[
                  { value: 'A4',     label: 'A4 (210 × 297 mm)' },
                  { value: 'A5',     label: 'A5 (148 × 210 mm)' },
                  { value: 'A3',     label: 'A3 (297 × 420 mm)' },
                  { value: 'LETTER', label: 'Letter (8.5 × 11 in)' },
                  { value: 'LEGAL',  label: 'Legal (8.5 × 14 in)' },
                ]}
                value={printPaperSize}
                onValueChange={onPrintPaperSizeChange}
              />
            </>
          )}

          {windowPrintEnabled && (
            <SettingsInfoBox variant="info">
              <Text style={styles.infoText}>
                {t('general.printing.info')}
              </Text>
            </SettingsInfoBox>
          )}

          </>
          )}

          {/* Silent Printing (USB ESC/POS, no dialog) */}
          <View style={styles.subSection}>
            <Text style={styles.subSectionTitle}>{t('general.printing.silentTitle')}</Text>
            <SettingsSwitch
              label={t('general.printing.silentEnable')}
              hint={t('general.printing.silentEnableHint')}
              value={silentPrintEnabled}
              onValueChange={onSilentPrintEnabledChange}
            />

            {silentPrintEnabled && (
              <SettingsSwitch
                label={t('general.printing.silentWindowPrint')}
                hint={t('general.printing.silentWindowPrintHint')}
                value={silentPrintWindowPrint}
                onValueChange={onSilentPrintWindowPrintChange}
              />
            )}

            {silentPrintEnabled && (
              <EscPosPrinterSection
                widthDots={escPosWidthDots}
                onWidthDotsChange={onEscPosWidthDotsChange}
                cut={escPosCut}
                onCutChange={onEscPosCutChange}
                feedLines={escPosFeedLines}
                onFeedLinesChange={onEscPosFeedLinesChange}
                origins={printOrigins}
                onOriginsChange={onPrintOriginsChange}
              />
            )}
          </View>
        </SettingsSection>
      )}

      {/* WebView Back Button - WebView only */}
      {displayMode === 'webview' && (
        <SettingsSection title={t('general.webNav.title')} icon="arrow-left-circle">
          <SettingsSwitch
            label={t('general.webNav.enable')}
            hint={t('general.webNav.enableHint')}
            value={webViewBackButtonEnabled}
            onValueChange={onWebViewBackButtonEnabledChange}
          />

          {webViewBackButtonEnabled && (
            <>
              <View style={styles.rotationSpacer} />
              <SettingsInfoBox variant="info">
                <Text style={styles.infoText}>
                  {t('general.webNav.info')}
                </Text>
              </SettingsInfoBox>

              <View style={styles.rotationSpacer} />
              <SettingsInput
                label={t('general.webNav.positionX')}
                value={webViewBackButtonXPercent}
                onChangeText={onWebViewBackButtonXPercentChange}
                placeholder="2"
                keyboardType="numeric"
                hint={t('general.webNav.positionXHint')}
              />

              <SettingsInput
                label={t('general.webNav.positionY')}
                value={webViewBackButtonYPercent}
                onChangeText={onWebViewBackButtonYPercentChange}
                placeholder="10"
                keyboardType="numeric"
                hint={t('general.webNav.positionYHint')}
              />

              <SettingsButton
                title={t('general.webNav.resetPosition')}
                icon="restore"
                variant="outline"
                onPress={onResetWebViewBackButtonPosition}
              />
            </>
          )}

          {/* #471: on a TV the remote's Back is the natural way to close a dialog of the page */}
          <View style={styles.rotationSpacer} />
          <SettingsSwitch
            label={t('general.webNav.backKey')}
            hint={t('general.webNav.backKeyHint')}
            value={webViewBackKeyEnabled}
            onValueChange={onWebViewBackKeyEnabledChange}
          />
        </SettingsSection>
      )}

      {/* Restart Button - WebView only. Top-right grey button, long-press restarts the WebView. */}
      {displayMode === 'webview' && (
        <SettingsSection title={t('general.restartButton.title')} icon="refresh">
          <SettingsSwitch
            label={t('general.restartButton.enable')}
            hint={t('general.restartButton.enableHint')}
            value={restartButtonEnabled}
            onValueChange={onRestartButtonEnabledChange}
          />

          {restartButtonEnabled && (
            <>
              <View style={styles.rotationSpacer} />
              <SettingsSlider
                label={t('general.restartButton.longPress')}
                hint={t('general.restartButton.longPressHint')}
                icon="refresh"
                value={restartButtonLongPressSeconds}
                onValueChange={onRestartButtonLongPressSecondsChange}
                minimumValue={1}
                maximumValue={10}
                step={1}
                unit="s"
                formatValue={(v) => `${Math.round(v)}s`}
              />
            </>
          )}
        </SettingsSection>
      )}

      {/* Session reset button - WebView only, for shared tablets (#156) */}
      {displayMode === 'webview' && (
        <SettingsSection title={t('general.sessionReset.title')} icon="account">
          <SettingsSwitch
            label={t('general.sessionReset.enable')}
            hint={t('general.sessionReset.enableHint')}
            value={sessionResetButtonEnabled}
            onValueChange={onSessionResetButtonEnabledChange}
          />
        </SettingsSection>
      )}

      {/* Background Apps - WebView mode only */}
      {displayMode === 'webview' && (
        <SettingsSection title={t('general.backgroundApps.title')} icon="apps">
          <SettingsInfoBox variant="info">
            <Text style={styles.infoText}>
              {t('general.backgroundApps.info')}
            </Text>
          </SettingsInfoBox>
          <ManagedAppsSection
            managedApps={managedApps}
            onManagedAppsChange={onManagedAppsChange}
            isDeviceOwner={isDeviceOwner}
            showHomeScreenToggle={false}
          />
        </SettingsSection>
      )}

      {/* Language, last (#305): set once, and seven options pushed Display Mode below the fold */}
      <SettingsSection title={t('general.language.title')} icon="translate">
        <SettingsRadioGroup
          label={t('general.language.label')}
          options={[...LANGUAGE_OPTIONS]}
          value={language}
          onValueChange={(v) => onLanguageChange(v as SupportedLanguage)}
        />
      </SettingsSection>

      {/* Appearance of the settings and PIN screens (#164), saved and applied at once like the language */}
      <SettingsSection title={t('general.theme.title')} icon="theme-light-dark">
        <SettingsRadioGroup
          hint={t('general.theme.hint')}
          options={[
            { value: 'light', label: t('general.theme.light'), icon: 'white-balance-sunny' },
            { value: 'dark', label: t('general.theme.dark'), icon: 'weather-night' },
            { value: 'system', label: t('general.theme.system'), hint: t('general.theme.systemHint'), icon: 'theme-light-dark' },
          ]}
          value={appTheme}
          onValueChange={(v) => { StorageService.saveAppTheme(v as AppThemeSetting); }}
        />
      </SettingsSection>

      {/* Back to Kiosk Button */}
      <SettingsButton
        title={t('general.backToKiosk')}
        icon="arrow-u-left-top"
        variant="outline"
        onPress={onBackToKiosk}
      />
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
  permissionRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  permissionTextContainer: {
    flex: 1,
  },
  permissionTitle: {
    ...Typography.label,
    marginBottom: 4,
  },
  permissionHint: {
    ...Typography.hint,
  },
  pinAttemptsContainer: {
    marginTop: Spacing.lg,
  },
  rotationSpacer: {
    height: Spacing.md,
  },
  subSection: {
    marginTop: Spacing.md,
    paddingTop: Spacing.md,
    borderTopWidth: 1,
    borderTopColor: Colors.divider,
  },
  subSectionTitle: {
    ...Typography.labelSmall,
    marginTop: Spacing.md,
    marginBottom: Spacing.sm,
  },
  subSectionTitleFirst: {
    // Directly under the section header, which already provides the gap
    marginTop: 0,
  },
  mediaItemCard: {
    backgroundColor: Colors.surfaceVariant,
    borderRadius: 10,
    padding: Spacing.md,
    marginBottom: Spacing.sm,
    borderWidth: 1,
    borderColor: Colors.borderLight,
  },
  mediaItemHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: Spacing.sm,
  },
  mediaItemIndex: {
    ...Typography.label,
    color: Colors.textSecondary,
    width: 24,
    textAlign: 'center',
    fontSize: 14,
  },
  mediaItemTypeBadge: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 12,
    marginLeft: 8,
  },
  mediaItemTypeText: {
    color: '#fff',
    fontSize: 12,
    fontWeight: '600',
  },
  mediaItemDeleteBtn: {
    marginLeft: 'auto',
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: Colors.errorLight,
    justifyContent: 'center',
    alignItems: 'center',
  },
  mediaItemDeleteText: {
    color: Colors.error,
    fontSize: 16,
    fontWeight: 'bold',
  },
  pickButtonsRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: Spacing.md,
  },
  pickButton: {
    flex: 1,
    backgroundColor: Colors.primary,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pickButtonRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  pickButtonIcon: {
    marginRight: 8,
  },
  pickButtonDisabled: {
    opacity: 0.5,
  },
  pickButtonText: {
    color: '#fff',
    fontWeight: '700',
    fontSize: 14,
  },
  pickButtonSmall: {
    width: 48,
    height: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pickButtonSmallText: {
    fontSize: 20,
  },
  localBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 10,
    backgroundColor: Colors.successLight,
    marginLeft: 6,
  },
  localBadgeText: {
    color: Colors.success,
    fontSize: 11,
    fontWeight: '600',
  },
  localFileInfo: {
    backgroundColor: Colors.surface,
    borderRadius: 8,
    padding: Spacing.sm,
    borderWidth: 1,
    borderColor: Colors.borderLight,
  },
  localFileName: {
    ...Typography.label,
    color: Colors.textPrimary,
    marginBottom: 2,
  },
  localFilePath: {
    ...Typography.body,
    color: Colors.textSecondary,
    fontSize: 11,
  },
});

export default GeneralTab;
