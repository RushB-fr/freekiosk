import React, { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import KioskScreen from '../screens/KioskScreen';
import PinScreen from '../screens/PinScreen';
// v1.2: Use new settings screen with Material tabs
import { SettingsScreen } from '../screens/settings';
import BlockingOverlaysScreen from '../screens/settings/BlockingOverlaysScreen';
import SetupWizardScreen from '../screens/SetupWizardScreen';
import { isFreshInstall } from '../utils/setupWizard';
import { Colors, withAppTheme } from '../theme';

export type RootStackParamList = {
  Kiosk: undefined;
  // The guided first launch, shown once on a tablet where nothing is configured
  Setup: undefined;
  // initialTab: the Settings tab to open once the PIN is entered (e.g. 'advanced' for Cloud)
  Pin: { initialTab?: string } | undefined;
  // cloudToken/cloudUrl: a FreeKiosk Cloud code scanned at the first launch, to enroll straight away
  Settings: { initialTab?: string; cloudToken?: string; cloudUrl?: string } | undefined;
  BlockingOverlays: undefined;
};

const Stack = createNativeStackNavigator<RootStackParamList>();

// The PIN and settings screens follow Settings > General > Appearance (#164). The kiosk screen
// and the setup wizard stay as they are: the page, the media and the Multi-App home screen have
// colours of their own.
const ThemedPinScreen = withAppTheme(PinScreen);
const ThemedSettingsScreen = withAppTheme(SettingsScreen);
const ThemedBlockingOverlaysScreen = withAppTheme(BlockingOverlaysScreen);

const styles = StyleSheet.create({
  placeholder: { flex: 1, backgroundColor: Colors.background },
});

const AppNavigator: React.FC = () => {
  // A tablet where nothing is configured starts on the setup wizard, every other one on the kiosk.
  // The answer comes from the storage, a few milliseconds: a plain background until then.
  const [initialRoute, setInitialRoute] = useState<'Kiosk' | 'Setup' | null>(null);
  useEffect(() => {
    let active = true;
    isFreshInstall().then((fresh) => {
      if (active) setInitialRoute(fresh ? 'Setup' : 'Kiosk');
    });
    return () => {
      active = false;
    };
  }, []);

  if (!initialRoute) {
    return <View style={styles.placeholder} />;
  }

  return (
    <NavigationContainer>
      <Stack.Navigator
        initialRouteName={initialRoute}
        screenOptions={{
          headerShown: false,
        }}
      >
        <Stack.Screen 
          name="Kiosk" 
          component={KioskScreen}
          options={{
            headerShown: false,
          }}
        />
        <Stack.Screen
          name="Setup"
          component={SetupWizardScreen}
          options={{
            headerShown: false,
            gestureEnabled: false,
          }}
        />
        <Stack.Screen 
          name="Pin" 
          component={ThemedPinScreen}
          options={{
            headerShown: false,
            gestureEnabled: false,
          }}
        />
        <Stack.Screen 
          name="Settings" 
          component={ThemedSettingsScreen}
          options={{
            headerShown: false, // v1.2: Custom header with tabs
            gestureEnabled: false,
          }}
        />
        <Stack.Screen 
          name="BlockingOverlays" 
          component={ThemedBlockingOverlaysScreen}
          options={{
            headerShown: false,
          }}
        />
      </Stack.Navigator>
    </NavigationContainer>
  );
};

export default AppNavigator;
