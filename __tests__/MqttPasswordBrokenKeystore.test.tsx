/**
 * The MQTT password on a device whose Keystore cannot hold it (#200, #258). The field saves on
 * every keystroke, but the question must wait until the user is done typing.
 */
import React from 'react';
import { Alert } from 'react-native';
import renderer, { act } from 'react-test-renderer';
import { MqttSettingsSection } from '../src/components/MqttSettingsSection';
import SettingsInput from '../src/components/settings/SettingsInput';
import { ApiService } from '../src/utils/ApiService';
import { StorageService } from '../src/utils/storage';
import {
  saveSecureMqttPassword,
  saveMqttPasswordUnprotected,
  getSecureMqttPassword,
  clearSecureMqttPassword,
} from '../src/utils/secureStorage';

const Keychain = require('react-native-keychain');
const AsyncStorage = require('@react-native-async-storage/async-storage');

let broken = false;
let stored: { password: string } | false = false;
const tick = () => new Promise<void>(resolve => setImmediate(() => resolve()));
const settle = async () => { for (let i = 0; i < 50; i++) await tick(); };
const plainStorage = async (): Promise<string> =>
  JSON.stringify(await AsyncStorage.multiGet(await AsyncStorage.getAllKeys()));

beforeEach(async () => {
  await AsyncStorage.clear();
  broken = false;
  stored = false;
  jest.spyOn(console, 'error').mockImplementation(() => {});
  Keychain.setGenericPassword.mockImplementation(async (_u: string, password: string) => {
    await tick();
    if (broken) throw new Error('Keystore operation failed');
    stored = { password };
    return true;
  });
  Keychain.getGenericPassword.mockImplementation(async () => { await tick(); return stored; });
  Keychain.resetGenericPassword.mockImplementation(async () => { stored = false; return true; });
});

afterEach(() => jest.restoreAllMocks());

test('keystrokes in quick succession do not make a working Keystore look broken', async () => {
  const results = await Promise.all(['s', 's3', 's3c'].map(saveSecureMqttPassword));
  expect(results).toEqual([true, true, true]);
  expect(await getSecureMqttPassword()).toBe('s3c');
  expect(await plainStorage()).not.toContain('s3c');
});

test('without consent nothing is stored, with it later changes are kept, clearing removes it', async () => {
  broken = true;
  expect(await saveSecureMqttPassword('s3cret')).toBe(false);
  expect(await getSecureMqttPassword()).toBe('');
  expect(await plainStorage()).not.toContain('s3cret');

  await saveMqttPasswordUnprotected('s3cret');
  expect(await saveSecureMqttPassword('changed')).toBe(true);
  expect(await getSecureMqttPassword()).toBe('changed');

  await clearSecureMqttPassword();
  expect(await getSecureMqttPassword()).toBe('');
  expect(await plainStorage()).not.toContain('changed');
});

describe('the password field', () => {
  let tree: renderer.ReactTestRenderer;
  let alert: jest.SpyInstance;
  const field = () => tree.root.findAllByType(SettingsInput).find(i => i.props.secureTextEntry)!;
  const type = (...values: string[]) =>
    act(async () => { values.forEach(v => field().props.onChangeText(v)); await settle(); });
  const blur = () => act(async () => { field().props.onBlur(); await settle(); });
  // Effect cleanups run when act() ends, so what they start is awaited in a second one.
  const leave = async () => { await act(async () => { tree.unmount(); }); await act(settle); };
  const answer = async (index: number) => {
    await act(async () => { alert.mock.calls[alert.mock.calls.length - 1][2][index].onPress(); await settle(); });
  };

  beforeEach(async () => {
    await StorageService.saveMqttEnabled(true);
    await StorageService.saveMqttDeviceName('frame');
    await StorageService.saveMqttBrokerUrl('broker.lan');
    alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    broken = true;
    await act(async () => { tree = renderer.create(<MqttSettingsSection />); });
    for (let i = 0; i < 20 && !field(); i++) {
      await act(settle);
    }
    await type('s', 's3', 's3cret');
  });

  afterEach(async () => { await leave(); });

  test('does not ask while typing', () => {
    expect(alert).not.toHaveBeenCalled();
    expect(field().props.value).toBe('s3cret');
  });

  test('asks once afterwards and, on consent, keeps the password and later changes', async () => {
    await blur();
    await answer(1);
    expect(field().props.value).toBe('s3cret');
    expect(await getSecureMqttPassword()).toBe('s3cret');
    await type('changed');
    await blur();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(await getSecureMqttPassword()).toBe('changed');
  });

  test('declining clears the field, stores nothing, and typing again does not ask until done', async () => {
    await blur();
    await answer(0);
    expect(field().props.value).toBe('');
    expect(await plainStorage()).not.toContain('s3cret');
    await blur();
    await type('a', 'ab');
    expect(alert).toHaveBeenCalledTimes(1);
    await blur();
    expect(alert).toHaveBeenCalledTimes(2);
  });

  test('Connect waits for the answer, and does not connect when declined', async () => {
    const start = jest.spyOn(ApiService, 'autoStartMqtt').mockResolvedValue(undefined as never);
    jest.spyOn(ApiService, 'stopMqtt').mockResolvedValue(undefined as never);
    const connect = () => tree.root.findAll(n =>
      n.props.onPress && n.findAll(c => c.props.children === 'components.mqtt.connect').length > 0).pop()!;
    await act(async () => { connect().props.onPress(); await settle(); });
    expect(alert).toHaveBeenCalledTimes(1);
    await answer(0);
    expect(start).not.toHaveBeenCalled();
  });

  test('leaving the screen asks too', async () => {
    await leave();
    expect(alert).toHaveBeenCalledTimes(1);
  });
});
