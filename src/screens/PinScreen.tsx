import React, { useState, useEffect } from 'react';
import { View, StyleSheet, TouchableOpacity, Text, NativeModules, BackHandler } from 'react-native';
import PinInput from '../components/PinInput';
import { StorageService } from '../utils/storage';
import { migrateOldPin, hasSecurePin } from '../utils/secureStorage';
import AppLauncherModule from '../utils/AppLauncherModule';
import { grantSettingsAccess } from '../utils/authState';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../navigation/AppNavigator';
import { useTranslation } from 'react-i18next';
import { useScheduleInteractionWhileMounted } from '../utils/scheduleInteraction';
import { useThemedStyles, type ThemeTokens } from '../theme';

type PinScreenNavigationProp = NativeStackNavigationProp<RootStackParamList, 'Pin'>;

interface PinScreenProps {
  navigation: PinScreenNavigationProp;
  route?: { params?: { initialTab?: string } };
}

const PinScreen: React.FC<PinScreenProps> = ({ navigation, route }) => {
  const styles = useThemedStyles(makeStyles);
  const initialTab = route?.params?.initialTab;
  const { t } = useTranslation();
  const [storedPin, setStoredPin] = useState<string>('1234');
  const [migrationDone, setMigrationDone] = useState<boolean>(false);
  const [displayMode, setDisplayMode] = useState<'webview' | 'external_app' | 'media_player'>('webview');
  const [externalAppPackage, setExternalAppPackage] = useState<string | null>(null);
  // Keeps a scheduled-sleep screen on for the person at it (Wake on Touch)
  useScheduleInteractionWhileMounted();

  useEffect(() => {
    migrateFromOldSystem();
    loadDisplayMode();
  }, []);

  // Block Android back gesture/button on PIN screen to prevent bypassing PIN (#93)
  useEffect(() => {
    const backHandler = BackHandler.addEventListener('hardwareBackPress', () => {
      // Navigate back to Kiosk instead of allowing default back behavior.
      // popTo, not navigate: in React Navigation 7 navigate() pushes a second Kiosk screen
      // on top of the one under this page, and the first one stays mounted with its WebViews.
      navigation.popTo('Kiosk');
      return true;
    });
    return () => backHandler.remove();
  }, [navigation]);

  const loadDisplayMode = async (): Promise<void> => {
    try {
      const savedDisplayMode = await StorageService.getDisplayMode();
      const savedExternalAppPackage = await StorageService.getExternalAppPackage();
      setDisplayMode(savedDisplayMode);
      setExternalAppPackage(savedExternalAppPackage);
    } catch (error) {
      console.error('[PinScreen] Failed to load display mode:', error);
    }
  };

  const migrateFromOldSystem = async (): Promise<void> => {
    try {
      // Check if already using secure storage
      const hasSecure = await hasSecurePin();

      if (!hasSecure) {
        // Migrate from old plaintext storage
        const oldPin = await StorageService.getPin();
        await migrateOldPin(oldPin);

        // Clear old PIN from AsyncStorage for security
        if (oldPin && oldPin !== '1234') {
          await StorageService.savePin(''); // Clear old plaintext PIN
        }
      }

      setMigrationDone(true);
    } catch (error) {
      console.error('[PinScreen] Migration error:', error);
      setMigrationDone(true); // Continue anyway
    }
  };

  const handleSuccess = (): void => {
    grantSettingsAccess();
    navigation.navigate('Settings', initialTab ? { initialTab } : undefined);
  };

  const handleBack = async (): Promise<void> => {
    // If in external app mode, relaunch the external app with overlay service
    if (displayMode === 'external_app' && externalAppPackage) {
      try {
        // Load return settings
        const returnTapCount = await StorageService.getReturnTapCount();
        const returnTapTimeout = await StorageService.getReturnTapTimeout();
        const returnMode = await StorageService.getReturnMode();
        const returnButtonPosition = await StorageService.getReturnButtonPosition();
        const autoRelaunch = await StorageService.getAutoRelaunchApp();
        
        // Start OverlayService BEFORE launching the external app
        const { OverlayServiceModule } = NativeModules;
        const nfcEnabled = await StorageService.getAllowNotifications();
        await OverlayServiceModule.startOverlayService(
          returnTapCount, 
          returnTapTimeout, 
          returnMode, 
          returnButtonPosition,
          externalAppPackage,
          autoRelaunch,
          nfcEnabled
        );
        console.log('[PinScreen] OverlayService started with auto-relaunch monitoring');
        
        await AppLauncherModule.launchExternalApp(externalAppPackage);
      } catch (error) {
        console.error('[PinScreen] Failed to relaunch external app:', error);
      }
    }
    // Back to the Kiosk screen under this page (popTo: see the back handler above)
    navigation.popTo('Kiosk');
  };

  // Wait for migration before showing PIN input
  if (!migrationDone) {
    return <View style={styles.container} />;
  }

  return (
    <View style={styles.container}>
      <TouchableOpacity style={styles.backButton} onPress={handleBack}>
        <Text style={styles.backButtonText}>{t('general.backToKiosk')}</Text>
      </TouchableOpacity>

      <PinInput onSuccess={handleSuccess} storedPin={storedPin} />
    </View>
  );
};

const makeStyles = ({ Colors, pick }: ThemeTokens) => StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: 'center',
    // Dark theme: the PIN input's background behind it too, while it loads
    backgroundColor: pick<string | undefined>(undefined, Colors.background),
  },
  backButton: {
    position: 'absolute',
    top: 40,
    left: 20,
    right: 20,
    backgroundColor: pick('#fff', Colors.surface),
    paddingVertical: 15,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: pick('#ddd', Colors.border),
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 3,
    zIndex: 1000,
  },
  backButtonText: {
    color: pick('#666', Colors.textSecondary),
    fontSize: 18,
    fontWeight: '600',
    textAlign: 'center',
  },
});

export default PinScreen;
