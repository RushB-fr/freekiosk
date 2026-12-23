/**
 * #343: the multi-app grid shows the custom name and icon of a managed app, and falls back
 * to what Android reports when there is none or when the custom image does not load.
 */
import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { Image, Text } from 'react-native';
import ExternalAppOverlay from '../src/components/ExternalAppOverlay';
import { createManagedApp } from '../src/types/managedApps';

jest.mock('../src/utils/AppLauncherModule', () => ({
  __esModule: true,
  default: {
    getPackageLabel: jest.fn(async (pkg: string) => `Android ${pkg}`),
    getAppIcon: jest.fn(async (pkg: string) => `data:image/png;base64,${pkg}`),
  },
}));
jest.mock('../src/components/LauncherAppIcon', () => 'LauncherAppIcon');
jest.mock('../src/components/StatusBar', () => () => null);
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

let mounted: renderer.ReactTestRenderer | null = null;

// Unmount inside act: FlatList schedules a render batch that would otherwise fire after the test.
afterEach(async () => {
  await act(async () => {
    mounted?.unmount();
  });
  mounted = null;
});

const render = async (apps: ReturnType<typeof createManagedApp>[]) => {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(
      <ExternalAppOverlay
        externalAppPackage={null}
        managedApps={apps}
        externalAppMode="multi"
        isAppLaunched={false}
        backButtonMode="immediate"
        onReturnToApp={() => {}}
        onGoToSettings={() => {}}
      />,
    );
  });
  mounted = tree;
  return tree;
};

const texts = (tree: renderer.ReactTestRenderer) =>
  tree.root.findAllByType(Text).map(node => node.props.children);

it('shows the custom name and icon, and the Android ones for an app without', async () => {
  const tree = await render([
    createManagedApp('com.a.one', 'One', { customLabel: 'Orders', customIcon: 'https://example.com/logo.png' }),
    createManagedApp('com.b.two', 'Two'),
  ]);

  expect(texts(tree)).toEqual(expect.arrayContaining(['Orders', 'Android com.b.two']));
  expect(texts(tree)).not.toContain('Android com.a.one');
  const custom = tree.root.findAllByType(Image).filter(img => img.props.source?.uri === 'https://example.com/logo.png');
  expect(custom).toHaveLength(1);
  const android = tree.root.findAllByType('LauncherAppIcon' as React.ElementType);
  expect(android.map(node => node.props.packageName)).toEqual(['com.b.two']);
});

it('falls back to the Android icon when the custom image fails to load', async () => {
  const tree = await render([
    createManagedApp('com.a.one', 'One', { customIcon: 'https://example.com/missing.png' }),
    createManagedApp('com.b.two', 'Two'),
  ]);
  const custom = tree.root.findAllByType(Image).find(img => img.props.source?.uri === 'https://example.com/missing.png');
  await act(async () => {
    custom!.props.onError();
  });

  expect(tree.root.findAllByType(Image).filter(img => img.props.source?.uri === 'https://example.com/missing.png')).toHaveLength(0);
  const android = tree.root.findAllByType('LauncherAppIcon' as React.ElementType);
  expect(android.map(node => node.props.packageName)).toEqual(['com.a.one', 'com.b.two']);
});
