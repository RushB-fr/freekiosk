/**
 * FreeKiosk v1.2 - Icon Component
 * Centralized icon system using Material Design Icons
 */

import React from 'react';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { useTheme } from '../theme/ThemeContext';

export type IconName =
  // Navigation & General
  | 'home'
  | 'cog'
  | 'cog-outline'
  | 'arrow-left'
  | 'close'
  | 'check'
  | 'chevron-right'
  | 'chevron-down'
  | 'chevron-up'
  | 'dots-vertical'
  | 'menu'
  | 'translate'
  | 'qrcode-scan'
  // Display & Screen
  | 'monitor'
  | 'cellphone'
  | 'tablet'
  | 'android'
  | 'brightness-6'
  | 'brightness-4'
  | 'brightness-7'
  | 'brightness-auto'
  | 'moon-waning-crescent'
  | 'weather-night'
  | 'eye'
  | 'eye-off'
  | 'palette'
  | 'theme-light-dark'
  // Web & URL
  | 'web'
  | 'earth'
  | 'link'
  | 'link-variant'
  | 'open-in-new'
  | 'refresh'
  | 'sync'
  | 'rotate-3d-variant'
  // Security
  | 'lock'
  | 'lock-outline'
  | 'lock-open'
  | 'shield'
  | 'shield-check'
  | 'shield-lock'
  | 'key'
  | 'key-variant'
  | 'pin'
  | 'pin-outline'
  | 'fingerprint'
  // Time & Schedule
  | 'clock'
  | 'clock-outline'
  | 'calendar'
  | 'calendar-clock'
  | 'calendar-outline'
  | 'calendar-today'
  | 'calendar-month'
  | 'calendar-sync'
  | 'timer'
  | 'timer-sand'
  | 'history'
  // Actions
  | 'play'
  | 'play-circle-outline'
  | 'pause'
  | 'stop'
  | 'pencil'
  | 'delete'
  | 'delete-outline'
  | 'plus'
  | 'minus'
  | 'plus-circle'
  | 'plus-circle-outline'
  | 'content-copy'
  | 'download'
  | 'upload'
  | 'magnify'
  | 'information'
  | 'information-outline'
  | 'alert'
  | 'alert-circle'
  | 'alert-circle-outline'
  | 'help-circle'
  | 'help-circle-outline'
  // Media
  | 'image-outline'
  | 'video-outline'
  | 'volume-off'
  | 'volume-high'
  | 'shuffle-variant'
  | 'repeat'
  | 'fit-to-screen-outline'
  | 'arrow-left-circle'
  | 'file-pdf-box'
  // Apps & System
  | 'apps'
  | 'package-variant'
  | 'application'
  | 'view-grid'
  | 'cellphone-link'
  | 'restore'
  | 'rocket-launch'
  | 'rocket-launch-outline'
  | 'power'
  | 'power-sleep'
  | 'exit-to-app'
  | 'door-open'
  | 'restart'
  | 'update'
  // Status
  | 'check-circle'
  | 'check-circle-outline'
  | 'close-circle'
  | 'close-circle-outline'
  | 'checkbox-marked'
  | 'checkbox-blank-outline'
  | 'radiobox-marked'
  | 'radiobox-blank'
  | 'toggle-switch'
  | 'toggle-switch-off'
  // Features
  | 'camera'
  | 'camera-outline'
  | 'camera-flip'
  | 'video'
  | 'rotate-right'
  | 'camera-retake'
  | 'monitor-screenshot'
  | 'quality-high'
  | 'arrow-expand-horizontal'
  | 'motion-sensor'
  | 'keyboard'
  | 'keyboard-outline'
  | 'certificate'
  | 'certificate-outline'
  | 'chart-bar'
  | 'format-list-bulleted'
  | 'view-list'
  | 'flash'
  | 'flash-outline'
  | 'test-tube'
  | 'speedometer'
  | 'gesture-tap'
  | 'gesture-tap-button'
  | 'gesture-double-tap'
  | 'undo'
  | 'arrow-u-left-top'
  // Arrow directions
  | 'arrow-top-left'
  | 'arrow-top-right'
  | 'arrow-bottom-left'
  | 'arrow-bottom-right'
  // Shapes & Grid
  | 'grid'
  | 'rectangle-outline'
  | 'square-outline'
  | 'lightbulb-outline'
  | 'stop'
  // Dashboard
  | 'view-dashboard'
  | 'arrow-right'
  | 'arrow-up'
  | 'arrow-down'
  // API & Network
  | 'api'
  | 'server-network'
  | 'server'
  | 'remote'
  | 'numeric'
  | 'home-assistant'
  // Files & Folders
  | 'folder'
  | 'folder-open-outline'
  | 'file-document-outline'
  // Network & MQTT
  | 'lan-connect'
  | 'lan-disconnect'
  | 'home-search'
  | 'timer-outline'
  // Identity & misc
  | 'account'
  | 'identifier'
  | 'rename-box'
  | 'tag'
  | 'printer'
  // Connectivity & hardware (emoji replacements)
  | 'wifi'
  | 'wifi-strength-1'
  | 'wifi-strength-2'
  | 'wifi-strength-3'
  | 'wifi-strength-4'
  | 'wifi-strength-outline'
  | 'lock-open-variant'
  | 'eye-off-outline'
  | 'bluetooth'
  | 'nfc'
  | 'usb'
  | 'headphones'
  | 'television'
  | 'microphone'
  | 'flashlight'
  | 'screen-rotation'
  | 'phone'
  | 'content-save'
  | 'cloud-check'
  | 'cloud-outline'
  | 'cloud-sync'
  | 'lock-reset'
  | 'shield-alert'
  | 'shield-off'
  | 'white-balance-sunny'
  | 'movie-outline'
  | 'party-popper'
  | 'github'
  | 'star'
  | 'block-helper'
  | 'rocket';

interface IconProps {
  name: IconName;
  size?: number;
  color?: string;
  style?: object;
}

const Icon: React.FC<IconProps> = ({
  name,
  size = 24,
  color,
  style,
}) => {
  // Without a colour of its own, an icon takes the text colour of the theme it is drawn in
  const { Colors } = useTheme();
  return (
    <MaterialCommunityIcons
      name={name}
      size={size}
      color={color ?? Colors.textPrimary}
      style={style}
    />
  );
};

// Icon mapping for easy reference - maps semantic names to icon names
export const IconMap = {
  // Tabs
  tabGeneral: 'home' as IconName,
  tabDisplay: 'monitor' as IconName,
  tabSecurity: 'shield-lock' as IconName,
  tabAdvanced: 'cog' as IconName,
  
  // General Tab
  displayMode: 'cellphone' as IconName,
  website: 'web' as IconName,
  androidApp: 'package-variant' as IconName,
  url: 'link-variant' as IconName,
  urlRotation: 'sync' as IconName,
  urlPlanner: 'calendar-clock' as IconName,
  application: 'apps' as IconName,
  clipboard: 'content-copy' as IconName,
  pinCode: 'pin' as IconName,
  autoReload: 'refresh' as IconName,
  backToKiosk: 'arrow-u-left-top' as IconName,
  
  // Display Tab
  brightness: 'brightness-6' as IconName,
  brightnessAuto: 'brightness-auto' as IconName,
  screensaver: 'weather-night' as IconName,
  inactivityDelay: 'timer-sand' as IconName,
  motionDetection: 'motion-sensor' as IconName,
  statusBar: 'chart-bar' as IconName,
  keyboard: 'keyboard-outline' as IconName,
  
  // Security Tab
  lockMode: 'lock' as IconName,
  autoLaunch: 'rocket-launch' as IconName,
  bootBehavior: 'power' as IconName,
  externalApp: 'application' as IconName,
  backButton: 'undo' as IconName,
  testMode: 'test-tube' as IconName,
  fastMode: 'flash' as IconName,
  delayMode: 'timer' as IconName,
  
  // Advanced Tab
  updates: 'update' as IconName,
  download: 'download' as IconName,
  search: 'magnify' as IconName,
  certificates: 'certificate-outline' as IconName,
  actions: 'cog-outline' as IconName,
  reload: 'refresh' as IconName,
  warning: 'alert' as IconName,
  exit: 'exit-to-app' as IconName,
  
  // Planner
  recurring: 'calendar-sync' as IconName,
  oneTime: 'calendar-today' as IconName,
  empty: 'calendar' as IconName,
  
  // Actions
  play: 'play' as IconName,
  pause: 'pause' as IconName,
  edit: 'pencil' as IconName,
  delete: 'delete-outline' as IconName,
  add: 'plus-circle-outline' as IconName,
  
  // Status
  enabled: 'checkbox-marked' as IconName,
  disabled: 'checkbox-blank-outline' as IconName,
  check: 'check' as IconName,
  close: 'close' as IconName,
  info: 'information-outline' as IconName,
  help: 'help-circle-outline' as IconName,
};

export default Icon;
