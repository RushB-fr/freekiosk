/**
 * The Play Store build's support banner, and the Play Store build's other pieces of the rating
 * prompt (native module, source sets, dependency) that must stay consistent with each other.
 */
import React from 'react';
import { Text } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('../src/components/Icon', () => 'Icon');

import SupportBanner from '../src/components/settings/SupportBanner';

// Node modules through require: this project's TypeScript setup has no Node types for the tests.
export {};
declare const __dirname: string;
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const read = (relative: string): string => fs.readFileSync(path.join(ROOT, relative), 'utf8');

const render = async (props: { onContact?: () => void; onDismiss?: () => void } = {}) => {
  let renderer!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <SupportBanner onContact={props.onContact ?? jest.fn()} onDismiss={props.onDismiss ?? jest.fn()} />,
    );
  });
  return renderer;
};

const press = async (renderer: ReactTestRenderer.ReactTestRenderer, testID: string) => {
  const node = renderer.root.findAll((n) => n.props.testID === testID && typeof n.props.onPress === 'function');
  expect(node.length).toBeGreaterThan(0);
  await act(async () => node[0].props.onPress());
};

describe('SupportBanner', () => {
  it('offers the contact and the close button, and asks nothing about the app', async () => {
    const renderer = await render();
    const texts = renderer.root.findAllByType(Text).map((n) => String(n.props.children));
    expect(texts).toEqual([
      'components.supportBanner.title',
      'components.supportBanner.body',
      'components.supportBanner.contact',
    ]);
  });

  it('calls onContact from the contact button and onDismiss from the close button, nothing else', async () => {
    const onContact = jest.fn();
    const onDismiss = jest.fn();
    const renderer = await render({ onContact, onDismiss });
    await press(renderer, 'support-banner-contact');
    expect(onContact).toHaveBeenCalledTimes(1);
    expect(onDismiss).not.toHaveBeenCalled();
    await press(renderer, 'support-banner-dismiss');
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onContact).toHaveBeenCalledTimes(1);
  });
});

describe('the Play Store pieces agree', () => {
  const gradle = read('android/app/build.gradle');
  const real = read('android/app/src/playstore/java/com/freekiosk/InAppReviewFlow.kt');
  const stub = read('android/app/src/nostore/java/com/freekiosk/InAppReviewFlow.kt');
  const module = read('android/app/src/main/java/com/freekiosk/InAppReviewModule.kt');

  it('compiles the real flow only with -Pplaystore and the stub otherwise', () => {
    expect(gradle).toMatch(/java\.srcDir\(project\.hasProperty\('playstore'\) \? 'src\/playstore\/java' : 'src\/nostore\/java'\)/);
  });

  it('carries the Google Play review library only with -Pplaystore', () => {
    const lines = gradle.split(/\r?\n/);
    const at = lines.findIndex((l: string) => l.includes('com.google.android.play:review'));
    expect(at).toBeGreaterThan(0);
    expect(lines[at - 1]).toMatch(/if \(project\.hasProperty\('playstore'\)\)/);
    // and nowhere else
    expect(lines.filter((l: string) => l.includes('com.google.android.play')).length).toBe(1);
  });

  it('exposes the same call in the real flow and in the stub, and only the real one imports Play', () => {
    const signature = /fun launch\(\s*(?:@Suppress\("UNUSED_PARAMETER"\)\s*)?activity: Activity, done: \(Throwable\?\) -> Unit\)/;
    expect(real).toMatch(signature);
    expect(stub).toMatch(signature);
    expect(real).toContain('import com.google.android.play.core.review.ReviewManagerFactory');
    expect(stub).not.toContain('com.google.android.play');
    expect(module).not.toContain('com.google.android.play');
  });

  it('answers the JavaScript side with a PLAY_STORE_BUILD constant tied to the build flag', () => {
    expect(gradle).toMatch(/buildConfigField "boolean", "PLAY_STORE_BUILD", "\$\{project\.hasProperty\('playstore'\)\}"/);
    expect(module).toContain('"PLAY_STORE_BUILD" to BuildConfig.PLAY_STORE_BUILD');
    expect(module).toMatch(/if \(!BuildConfig\.PLAY_STORE_BUILD \|\| activity == null\)/);
  });

  it('registers the package', () => {
    expect(read('android/app/src/main/java/com/freekiosk/MainApplication.kt')).toContain('add(InAppReviewPackage())');
  });

  it('puts the lock task whitelist back after the flow, with a timeout', () => {
    expect(module).toContain('restoreLockTaskPackages()');
    expect(module).toMatch(/InAppReviewFlow\.launch\(activity\) \{ error ->\s*restoreLockTaskPackages\(\)/);
    expect(module).toContain('postDelayed(timeout, WHITELIST_TIMEOUT_MS)');
  });
});

describe('the settings screen wiring', () => {
  const settings = read('src/screens/settings/SettingsScreenNew.tsx');
  const advanced = read('src/screens/settings/tabs/AdvancedTab.tsx');

  it('counts an opening once, at mount, and only shows the dialog for the "review" answer', () => {
    expect(settings.match(/registerSettingsOpen\(\)/g)).toHaveLength(1);
    expect(settings).toMatch(/if \(action === 'contact'\) setShowSupportBanner\(true\)/);
    expect(settings).toMatch(/if \(action === 'review'\) timer = setTimeout/);
  });

  it('keeps the button of the About section on the store page, never on the in-app dialog', () => {
    expect(advanced).toContain('openStoreListing()');
    expect(advanced).not.toContain('requestInAppReview');
  });

  it('never runs the banner and the dialog from the same answer', () => {
    expect(settings).not.toMatch(/action === 'contact'[^\n]*requestInAppReview/);
  });
});
