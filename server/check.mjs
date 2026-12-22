/**
 * End-to-end check: plays the tablet's side of the protocol against a real server
 * on a temporary database. Run with `node server/check.mjs`.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, after } from 'node:test';
import { createApp } from './server.mjs';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-check-'));
let clock = Date.now();
const app = createApp({ dataDir, now: () => clock });
await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${app.server.address().port}`;
after(async () => {
  app.server.closeAllConnections();
  await new Promise((resolve) => app.server.close(resolve));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

let cookie = '';
async function call(method, url, body, headers = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, headers: res.headers, body: await res.json() };
}
const admin = (method, url, body) => call(method, url, body, { Cookie: cookie });

async function enroll(uses = 1) {
  const { body } = await admin('POST', '/admin/tokens', { uses, group: 'Lantai 1' });
  const res = await call('POST', '/api/v1/devices/enroll/', { token: body.token, device_info: { model: 'TB336FU' } });
  assert.equal(res.status, 200);
  const auth = { Authorization: `Bearer ${res.body.api_key}` };
  const id = res.body.device_id;
  return {
    id, auth, token: body.token,
    beat: (extra = {}) => call('POST', `/api/v1/devices/${id}/heartbeat/`,
      { config_version: 0, config: { general: { url: 'http://a' } }, app: { kiosk_mode: false }, ...extra }, auth),
  };
}

test('the dashboard needs the password', async () => {
  assert.equal((await call('GET', '/admin/overview')).status, 401);
  assert.equal((await call('POST', '/admin/login', { password: 'salah' })).status, 401);
  const ok = await call('POST', '/admin/login', { password: app.initialPassword });
  assert.equal(ok.status, 200);
  cookie = ok.headers.get('set-cookie').split(';')[0];
  assert.equal((await admin('GET', '/admin/overview')).status, 200);
});

test('a token enrols only as many tablets as allowed, and expires', async () => {
  const d = await enroll(1);
  const again = await call('POST', '/api/v1/devices/enroll/', { token: d.token });
  assert.equal(again.status, 400);
  assert.ok(again.body.error);
  const { body } = await admin('POST', '/admin/tokens', { uses: 5 });
  clock += 25 * 3600_000;
  assert.equal((await call('POST', '/api/v1/devices/enroll/', { token: body.token })).status, 400);
  const login = await call('POST', '/admin/login', { password: app.initialPassword });
  cookie = login.headers.get('set-cookie').split(';')[0];
});

test('one tablet cannot act as another', async () => {
  const a = await enroll();
  const b = await enroll();
  assert.equal((await call('GET', `/api/v1/devices/${b.id}/commands/`, null, a.auth)).status, 401);
  await admin('POST', '/admin/commands', { type: 'reload', device_ids: [b.id] });
  const { body } = await call('GET', `/api/v1/devices/${b.id}/commands/`, null, b.auth);
  const url = `/api/v1/commands/${body.commands[0].id}/result/`;
  assert.equal((await call('POST', url, { status: 'success' }, a.auth)).status, 404);
});

test('a command is delivered once and its result is recorded', async () => {
  const d = await enroll();
  const sent = await admin('POST', '/admin/commands', { type: 'toast', params: { message: 'Halo' }, device_ids: [d.id] });
  assert.equal(sent.status, 200);
  assert.equal((await d.beat()).body.pending_commands, 1);
  const first = await call('GET', `/api/v1/devices/${d.id}/commands/`, null, d.auth);
  assert.deepEqual(first.body.commands[0].params, { message: 'Halo' });
  assert.equal((await call('GET', `/api/v1/devices/${d.id}/commands/`, null, d.auth)).body.commands.length, 0);
  await call('POST', `/api/v1/commands/${first.body.commands[0].id}/result/`,
    { status: 'error', error_message: 'gagal' }, d.auth);
  const { body } = await admin('GET', '/admin/overview');
  const row = body.commands.find((c) => c.id === first.body.commands[0].id);
  assert.deepEqual([row.status, row.error], ['error', 'gagal']);
  assert.equal((await admin('POST', '/admin/commands', { type: 'execute_js', device_ids: [d.id] })).status, 400);
});

test('an undelivered command expires', async () => {
  const d = await enroll();
  await admin('POST', '/admin/commands', { type: 'reboot', device_ids: [d.id] });
  clock += 11 * 60_000;
  assert.equal((await d.beat()).body.pending_commands, 0);
});

test('settings are pushed until confirmed, merged, then left alone', async () => {
  const d = await enroll();
  await admin('POST', '/admin/settings', { settings: { url: 'https://contoh.test/' }, pin: '4321', device_ids: [d.id] });
  let r = (await d.beat()).body;
  assert.equal(r.sync_action, 'apply');
  assert.deepEqual(r.config, { general: { url: 'https://contoh.test/' } });
  assert.deepEqual(r.sensitive_config, { pin: '4321' });
  await admin('POST', '/admin/settings', { settings: { brightness: 0.4 }, device_ids: [d.id] });
  r = (await d.beat({ config_version: r.config_version })).body;
  assert.equal(r.sync_action, 'apply');
  assert.deepEqual(r.config, { general: { url: 'https://contoh.test/' }, display: { defaultBrightness: 0.4 } });
  r = (await d.beat({ config_version: r.config_version })).body;
  assert.equal(r.sync_action, 'none');
  await admin('POST', '/admin/settings', { settings: { autoLaunch: true }, device_ids: [d.id] });
  assert.deepEqual((await d.beat({ config_version: r.config_version })).body.config, { security: { autoLaunch: true } });
  assert.equal((await admin('POST', '/admin/settings', { settings: { url: 'javascript:alert(1)' }, device_ids: [d.id] })).status, 400);
});

test('secrets sent by the tablet are not stored', async () => {
  const d = await enroll();
  await d.beat({ sensitive_config: { mqttPassword: 'RAHASIA-MQTT' } });
  const files = fs.readdirSync(dataDir).filter((f) => f.startsWith('kiosk.db'));
  for (const f of files) assert.ok(!fs.readFileSync(path.join(dataDir, f)).includes('RAHASIA-MQTT'));
});

test('a screenshot is stored and only served to the admin', async () => {
  const d = await enroll();
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('isi')]);
  const upload = (data) => {
    const form = new FormData();
    form.append('image', new Blob([data], { type: 'image/png' }), 'screenshot.png');
    return fetch(`${base}/api/v1/devices/${d.id}/screenshot/`, { method: 'POST', headers: d.auth, body: form });
  };
  assert.equal((await upload(Buffer.from('<html>'))).status, 400);
  assert.equal((await upload(png)).status, 200);
  const url = `${base}/admin/screenshots/${d.id}`;
  assert.equal((await fetch(url)).status, 401);
  assert.deepEqual(Buffer.from(await (await fetch(url, { headers: { Cookie: cookie } })).arrayBuffer()), png);
});

test('a removed tablet is told to leave, then forgotten', async () => {
  const d = await enroll();
  await admin('DELETE', `/admin/devices/${d.id}`);
  assert.equal((await d.beat()).body.force_unenroll, true);
  assert.equal((await d.beat()).status, 401);
});

test('repeated wrong passwords are blocked', async () => {
  let status;
  for (let i = 0; i < 12; i++) status = (await call('POST', '/admin/login', { password: 'x' })).status;
  assert.equal(status, 429);
});
