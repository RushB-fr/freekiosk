import AsyncStorage from '@react-native-async-storage/async-storage';
import { StorageService } from '../src/utils/storage';

// React Native's type library omits the browser globals provided by the Node test runtime.
const {Event, EventTarget, DOMException, TextDecoder, atob, Buffer} = globalThis as any;
const script = require('fs').readFileSync('android/app/src/main/assets/web-nfc.js', 'utf8');

function page(overrides: Record<string, unknown> = {}, protocol = 'https:') {
  const bridge: any = {postMessage: jest.fn()};
  const win: any = new EventTarget();
  Object.assign(win, {top: win, isSecureContext: true, FreeKioskNfc: bridge}, overrides);
  const userActivation = {isActive: true};
  const document = {hidden: false};
  const permissions = {query: jest.fn().mockResolvedValue('native')};
  require('vm').runInNewContext(script, {
    window: win, document, location: {protocol}, navigator: {userActivation, permissions},
    Event, EventTarget, DOMException, TextEncoder, TextDecoder, atob,
  });
  const send = (event: object) => bridge.onmessage({data: JSON.stringify({id: 1, ...event})});
  return {win, document, userActivation, permissions, post: bridge.postMessage, send};
}

test('Web NFC is opt-in, survives config round trips and is separate from Lock Mode', async () => {
  await AsyncStorage.clear();
  await StorageService.saveAllowNfcTags(true);
  expect(await StorageService.getWebNfcEnabled()).toBe(false);
  await StorageService.saveWebNfcEnabled(true);
  const config = await StorageService.exportConfig();
  await StorageService.clearAll();
  expect(await StorageService.getWebNfcEnabled()).toBe(false);
  await StorageService.importConfig(config);
  expect(await StorageService.getWebNfcEnabled()).toBe(true);
});

test('install only in secure HTTPS top frames with the native bridge', () => {
  expect(page({top: {}}).win.NDEFReader).toBeUndefined();
  expect(page({isSecureContext: false}).win.NDEFReader).toBeUndefined();
  expect(page({}, 'http:').win.NDEFReader).toBeUndefined();
  expect(page({FreeKioskNfc: null}).win.NDEFReader).toBeUndefined();
});

test('replaces a denied WebView stub and routes only NFC permission queries', async () => {
  const {win, permissions, send, post} = page({NDEFReader: 'native'});
  expect(await permissions.query({name: 'camera'})).toBe('native');
  const query = permissions.query({name: 'nfc'});
  expect(post).toHaveBeenCalledWith('permission');
  send({type: 'permission', granted: false});
  const status = await query;
  expect(status.state).toBe('prompt');
  status.onchange = jest.fn();
  const scan = new win.NDEFReader().scan();
  send({type: 'permission', granted: true});
  send({type: 'started'});
  await expect(scan).resolves.toBeUndefined();
  expect(status.state).toBe('granted');
  expect(status.onchange).toHaveBeenCalledTimes(1);
});

test('hidden documents cannot scan and a gesture-free call cannot request a new grant', async () => {
  const {win, document, userActivation, post, send} = page();
  const reader = new win.NDEFReader();
  document.hidden = true;
  await expect(reader.scan()).rejects.toMatchObject({name: 'NotAllowedError'});
  expect(post).not.toHaveBeenCalled();
  document.hidden = false;
  userActivation.isActive = false;
  const scan = reader.scan();
  expect(post).toHaveBeenCalledWith('resume:1');
  send({error: 'NotAllowedError'});
  await expect(scan).rejects.toMatchObject({name: 'NotAllowedError'});
});

test('a fresh document can query a remembered grant and resume without a tap', async () => {
  const {win, permissions, post, send, userActivation} = page();
  userActivation.isActive = false;
  const queries = [permissions.query({name: 'nfc'}), permissions.query({name: 'nfc'})];
  expect(post).toHaveBeenCalledTimes(1);
  send({type: 'permission', granted: true});
  const [a, b] = await Promise.all(queries);
  expect(a).toBe(b);
  expect(a.state).toBe('granted');
  const scan = new win.NDEFReader().scan();
  expect(post).toHaveBeenLastCalledWith('resume:1');
  send({type: 'permission', granted: true});
  send({type: 'started'});
  await expect(scan).resolves.toBeUndefined();
});

test('approval is independent of hardware availability and the next page asks native again', async () => {
  const first = page();
  const scan = new first.win.NDEFReader().scan();
  first.send({type: 'permission', granted: true});
  first.send({error: 'NotReadableError'});
  await expect(scan).rejects.toMatchObject({name: 'NotReadableError'});
  expect((await first.permissions.query({name: 'nfc'})).state).toBe('granted');
  first.win.dispatchEvent(new Event('pagehide'));
  const next = page();
  const query = next.permissions.query({name: 'nfc'});
  expect(next.post).toHaveBeenCalledWith('permission');
  next.send({type: 'permission', granted: false});
  expect((await query).state).toBe('prompt');
});

test.each(['NotAllowedError', 'NotSupportedError', 'NotReadableError'])(
  'rejects with %s and allows a retry', async error => {
    const {win, send, post} = page();
    const reader = new win.NDEFReader();
    const first = reader.scan();
    send({error});
    await expect(first).rejects.toMatchObject({name: error});
    const next = reader.scan();
    expect(post).toHaveBeenLastCalledWith('scan:2');
    send({type: 'started', id: 2});
    await next;
  },
);

test('scan waits for approval, then delivers text, URL, MIME and external records', async () => {
  const {win, send, post} = page();
  const reader = new win.NDEFReader();
  const handler = jest.fn();
  reader.addEventListener('reading', handler);
  const scan = reader.scan();
  expect(post).toHaveBeenCalledWith('scan:1');
  await expect(reader.scan()).rejects.toMatchObject({name: 'InvalidStateError'});
  send({type: 'reading', records: []});
  expect(handler).not.toHaveBeenCalled();
  send({type: 'started'});
  await expect(scan).resolves.toBeUndefined();
  const url = 'https://example.org/';
  send({type: 'reading', serialNumber: '04:ab:00:ff', records: [
    {tnf: 1, type: 'T', id: 'x', payload: Buffer.from('\x02ko안녕').toString('base64')},
    {tnf: 1, type: 'U', url, payload: ''},
    {tnf: 2, type: 'image/png', payload: 'AP8='},
    {tnf: 4, type: 'example.org:id', payload: 'AQ=='},
  ]});
  const event = handler.mock.calls[0][0];
  expect(event.serialNumber).toBe('04:ab:00:ff');
  const [text, link, mime, external] = event.message.records;
  expect(text).toMatchObject({id: 'x', recordType: 'text', lang: 'ko', encoding: 'utf-8'});
  expect(new TextDecoder(text.encoding).decode(text.data)).toBe('안녕');
  expect(new TextDecoder().decode(link.data)).toBe(url);
  expect(mime).toMatchObject({recordType: 'mime', mediaType: 'image/png'});
  expect(mime.data.getUint8(1)).toBe(255);
  expect(external.recordType).toBe('example.org:id');
});

test('text records keep the UTF-16 payload separate from the language code', async () => {
  const {win, send} = page();
  const reader = new win.NDEFReader();
  reader.onreading = jest.fn();
  reader.onreadingerror = jest.fn();
  const scan = reader.scan();
  send({type: 'started'});
  await scan;
  const text = (bytes: number[]) => send({type: 'reading', records: [
    {tnf: 1, type: 'T', payload: Buffer.from(bytes).toString('base64')},
  ]});
  text([]);
  text([0x82, 0x65]);
  expect(reader.onreadingerror).toHaveBeenCalledTimes(2);
  text([0x82, 0x65, 0x6e, 0xfe, 0xff, 0x00, 0x41]);
  const [record] = reader.onreading.mock.calls[0][0].message.records;
  expect(record).toMatchObject({lang: 'en', encoding: 'utf-16'});
  expect(Array.from(new Uint8Array(record.data.buffer, record.data.byteOffset, record.data.byteLength)))
    .toEqual([0xfe, 0xff, 0x00, 0x41]);
});

test('abort cancels a prompt, drops stale replies and stops Android after the last reader', async () => {
  const {win, send, post, document} = page();
  const a = new win.NDEFReader();
  const b = new win.NDEFReader();
  const aborted = new AbortController();
  const pending = a.scan({signal: aborted.signal});
  aborted.abort();
  await expect(pending).rejects.toMatchObject({name: 'AbortError'});
  await expect(a.scan({signal: aborted.signal})).rejects.toMatchObject({name: 'AbortError'});
  expect(post).toHaveBeenLastCalledWith('stop:1');
  const ctrl = new AbortController();
  const scans = [a.scan({signal: ctrl.signal}), b.scan()];
  expect(post).toHaveBeenCalledTimes(3);
  send({id: 2, type: 'started'});
  await Promise.all(scans);
  a.onreading = jest.fn();
  b.onreading = jest.fn();
  b.onreadingerror = jest.fn();
  ctrl.abort();
  expect(post).toHaveBeenLastCalledWith('scan:2');
  const tag = {type: 'reading', records: []};
  send(tag);
  document.hidden = true;
  send({...tag, id: 2});
  document.hidden = false;
  send({type: 'readingerror', id: 2});
  send({...tag, id: 2, records: [{tnf: 1, type: 'T', payload: 'Bw=='}]});
  expect(b.onreadingerror).toHaveBeenCalledTimes(2);
  send({...tag, id: 2});
  expect(a.onreading).not.toHaveBeenCalled();
  expect(b.onreading).toHaveBeenCalledTimes(1);
  win.dispatchEvent(new Event('pagehide'));
  expect(post).toHaveBeenLastCalledWith('stop:2');
  send({...tag, id: 2});
  expect(b.onreading).toHaveBeenCalledTimes(1);
});
