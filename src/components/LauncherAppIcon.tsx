import React from 'react';
import {
  Image,
  Platform,
  requireNativeComponent,
  StyleSheet,
  View,
  type ViewProps,
} from 'react-native';

interface LauncherAppIconProps extends ViewProps {
  packageName: string;
  iconUri: string;
}

const NativeLauncherAppIcon = Platform.OS === 'android'
  ? requireNativeComponent<LauncherAppIconProps>('LauncherAppIcon')
  : null;

export default function LauncherAppIcon({
  packageName,
  iconUri,
  style,
}: LauncherAppIconProps) {
  return (
    <View style={[style, styles.clip]} pointerEvents="none">
      {NativeLauncherAppIcon ? (
        <NativeLauncherAppIcon
          packageName={packageName}
          iconUri={iconUri}
          style={StyleSheet.absoluteFill}
        />
      ) : (
        <Image
          source={{ uri: iconUri }}
          style={StyleSheet.absoluteFill}
          resizeMode="contain"
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
});
