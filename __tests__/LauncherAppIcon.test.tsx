import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { Image, Platform, requireNativeComponent, View } from 'react-native';
import LauncherAppIcon from '../src/components/LauncherAppIcon';

jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  return Object.setPrototypeOf({
    Platform: { ...actual.Platform, OS: 'android' },
    requireNativeComponent: jest.fn(() => 'LauncherAppIcon'),
  }, actual);
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('passes the package and PNG fallback to Android without intercepting tile taps', async () => {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(
      <LauncherAppIcon
        packageName="com.android.deskclock"
        iconUri="data:image/png;base64,clock"
        style={{ width: 60, height: 60 }}
      />,
    );
  });
  const nativeIcon = tree.root.findByType('LauncherAppIcon' as React.ElementType);
  expect(nativeIcon.props.packageName).toBe('com.android.deskclock');
  expect(nativeIcon.props.iconUri).toBe('data:image/png;base64,clock');
  expect(tree.root.findByType(View).props.pointerEvents).toBe('none');
  expect(tree.root.findAllByType(Image)).toHaveLength(0);

  await act(async () => {
    tree.update(
      <LauncherAppIcon packageName="org.example.app" iconUri="data:image/png;base64,app" />,
    );
  });
  expect(nativeIcon.props.packageName).toBe('org.example.app');
  expect(nativeIcon.props.iconUri).toBe('data:image/png;base64,app');
  await act(async () => { tree.unmount(); });
});

it('keeps the PNG image and does not request the native view on non-Android platforms', async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  const nativeLookup = jest.mocked(requireNativeComponent);
  nativeLookup.mockClear();
  let StaticAppIcon!: typeof LauncherAppIcon;
  jest.isolateModules(() => {
    StaticAppIcon = require('../src/components/LauncherAppIcon').default;
  });
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(
      <StaticAppIcon packageName="org.example.clock" iconUri="data:image/png;base64,clock" />,
    );
  });
  expect(nativeLookup).not.toHaveBeenCalled();
  const fallback = tree.root.findByProps({ resizeMode: 'contain' });
  expect(fallback.props.source).toEqual({
    uri: 'data:image/png;base64,clock',
  });
  await act(async () => { tree.unmount(); });
});
