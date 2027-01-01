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
const HOLD_MS = 1500;
/** Telegram messages the server would have sent; `failSend` plays a PC without internet. */
const sent = [];
let failSend = false;
const app = createApp({
  dataDir, now: () => clock, holdMs: HOLD_MS,
  send: async (telegram, text) => {
    if (failSend) throw new Error('tidak ada internet');
    sent.push({ chat: telegram.chat_id, text });
  },
  chats: async () => [{ id: '12345', name: 'Admin Sekolah' }],
});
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

test('ringing takes a bounded duration and can be stopped', async () => {
  const d = await enroll();
  const ring = (seconds) => admin('POST', '/admin/commands', { type: 'ring', params: { seconds }, device_ids: [d.id] });
  assert.equal((await ring(60)).status, 200);
  for (const bad of [5, 301, 'lama', 12.5]) assert.equal((await ring(bad)).status, 400);
  assert.equal((await admin('POST', '/admin/commands', { type: 'audio_stop', device_ids: [d.id] })).status, 200);
  const { body } = await call('GET', `/api/v1/devices/${d.id}/commands/`, null, d.auth);
  assert.deepEqual(body.commands.map((c) => [c.type, c.params]), [['ring', { seconds: 60 }], ['audio_stop', {}]]);
});

test('an idle heartbeat is held, and answered as soon as there is work', async () => {
  const d = await enroll();
  const timed = async (promise) => {
    const start = Date.now();
    return [await promise, Date.now() - start];
  };
  const [idle, idleMs] = await timed(d.beat());
  assert.equal(idle.body.pending_commands, 0);
  assert.ok(idleMs >= HOLD_MS - 100, `idle beat returned after ${idleMs} ms`);

  let held = timed(d.beat());
  await new Promise((resolve) => setTimeout(resolve, 200));
  await admin('POST', '/admin/commands', { type: 'reload', device_ids: [d.id] });
  let [res, ms] = await held;
  assert.equal(res.body.pending_commands, 1);
  assert.ok(ms < HOLD_MS - 500, `command released the beat after ${ms} ms`);
  await call('GET', `/api/v1/devices/${d.id}/commands/`, null, d.auth);

  held = timed(d.beat());
  await new Promise((resolve) => setTimeout(resolve, 200));
  await admin('POST', '/admin/settings', { settings: { kioskEnabled: false }, device_ids: [d.id] });
  [res, ms] = await held;
  assert.equal(res.body.sync_action, 'apply');
  assert.deepEqual(res.body.config, { security: { kioskEnabled: false } });
  assert.ok(ms < HOLD_MS - 500, `settings released the beat after ${ms} ms`);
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

test('a weekly schedule is checked, then pushed with the server\'s day names', async () => {
  const d = await enroll();
  const day = (n, extra = {}) => ({
    day: n, name: 'x', enabled: n > 0 && n < 6, onTime: '05:30', offTime: '08:30',
    enableSession2: true, onTime2: '14:45', offTime2: '17:00',
    enableSession3: true, onTime3: '00:00', offTime3: '00:05', ...extra,
  });
  const week = [1, 2, 3, 4, 5, 6, 0].map((n) => day(n));
  const push = (settings) => admin('POST', '/admin/settings', { settings, device_ids: [d.id] });

  assert.equal((await push({ scheduleDays: week.slice(1) })).status, 400);
  assert.equal((await push({ scheduleDays: [...week.slice(1), day(2)] })).status, 400);
  assert.equal((await push({ scheduleDays: [day(0, { onTime: '24:00' }), ...week.slice(1)] })).status, 400);
  assert.equal((await push({ scheduleDays: [day(0, { enabled: 'ya' }), ...week.slice(1)] })).status, 400);
  assert.equal((await push({ scheduleSleepMode: 'off' })).status, 400);

  assert.equal((await push({
    schedulerEnabled: true, scheduleDays: week, scheduleSleepMode: 'turn_off', scheduleWakeOnTouch: false,
  })).status, 200);
  const sent = (await d.beat()).body.config.display.screenScheduler;
  assert.deepEqual([sent.enabled, sent.sleepMode, sent.wakeOnTouch], [true, 'turn_off', false]);
  assert.deepEqual(sent.dailySchedules.map((x) => x.name),
    ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu']);

  await d.beat({ config: { display: { screenScheduler: { enabled: true, dailySchedules: week } } } });
  const shown = (await admin('GET', '/admin/overview')).body.devices.find((x) => x.id === d.id).schedule;
  assert.deepEqual([shown.enabled, shown.sleepMode, shown.days.length], [true, 'dim', 7]);
});

test('"Paksa kunci" turns the lock back on when the tablet turns it off', async () => {
  const d = await enroll();
  await admin('POST', `/admin/devices/${d.id}/enforce`, { on: true });
  let r = (await d.beat()).body;
  assert.deepEqual(r.config, { security: { kioskEnabled: true } });
  r = (await d.beat({ config_version: r.config_version, config: { security: { kioskEnabled: true } } })).body;
  assert.equal(r.sync_action, 'none');
  // Someone with the PIN switches it off on the tablet: it is switched back on.
  r = (await d.beat({ config_version: r.config_version, config: { security: { kioskEnabled: false } } })).body;
  assert.deepEqual(r.config, { security: { kioskEnabled: true } });
  await admin('POST', `/admin/devices/${d.id}/enforce`, { on: false });
  r = (await d.beat({ config_version: r.config_version + 1, config: { security: { kioskEnabled: false } } })).body;
  assert.equal(r.sync_action, 'none');
});

test('a lost tablet is locked on a page asking for it back, announces itself, and is restored', async () => {
  const d = await enroll();
  const config = { general: { url: 'https://absen.test/' }, display: { defaultBrightness: 0.5, keepScreenOn: false, screenScheduler: { enabled: true } } };
  const fix = { latitude: -6.33, longitude: 108.32, accuracy: 20, time: clock - 60_000, provider: 'network' };
  await d.beat({ config, location: fix });
  assert.equal((await admin('POST', `/admin/devices/${d.id}/lost`, { message: 'Kembalikan <ke TU>' })).status, 200);

  let r = (await d.beat({ config })).body;
  assert.equal(r.config.general.url, `${base}/lost/${d.id}`);
  assert.deepEqual(r.config.security, { kioskEnabled: true });
  assert.equal(r.config.display.defaultBrightness, 1);
  assert.equal(r.pending_commands, 1);
  const { body: { commands } } = await call('GET', `/api/v1/devices/${d.id}/commands/`, null, d.auth);
  assert.deepEqual([commands[0].type, commands[0].params.text], ['speak', 'Kembalikan <ke TU>']);
  const page = await (await fetch(`${base}/lost/${d.id}`)).text();
  assert.ok(page.includes('Kembalikan &#60;ke TU&#62;'));

  // The last fix is kept when a heartbeat brings none.
  const shown = (await admin('GET', '/admin/overview')).body.devices.find((x) => x.id === d.id);
  assert.deepEqual([shown.lost, shown.location.latitude, shown.location.accuracy], [true, -6.33, 20]);

  await admin('DELETE', `/admin/devices/${d.id}/lost`);
  r = (await d.beat({ config })).body;
  assert.equal(r.config.general.url, 'https://absen.test/');
  assert.equal(r.config.display.defaultBrightness, 0.5);
  assert.equal(r.config.display.screenScheduler.enabled, true);
  assert.equal(r.config.security.kioskEnabled, true); // still locked once found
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


// ─── Monitoring ──────────────────────────────────────────────────────────────

const MIN = 60_000;
/** The next moment after the current clock that is this weekday and time in Jakarta. */
function jakarta(day, hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  let t = Math.ceil((clock + 1) / MIN) * MIN;
  for (;;) {
    const d = new Date(t + 7 * 3600_000);
    if (d.getUTCDay() === day && d.getUTCHours() === h && d.getUTCMinutes() === m) return t;
    t += MIN;
  }
}
const SYSTEM = { utc_offset_minutes: 420 };
/** Moves the clock, possibly by days: the admin session would have run out by then. */
async function jumpTo(t) {
  clock = t;
  const login = await call('POST', '/admin/login', { password: app.initialPassword });
  cookie = login.headers.get('set-cookie').split(';')[0];
}
const openAlerts = async (id) =>
  (await admin('GET', '/admin/overview')).body.alerts.open.filter((a) => a.device_id === id);
const settle = () => app.monitor.flush();

test('telegram is set up with a test message and a chat lookup', async () => {
  const bad = await admin('POST', '/admin/notify', { token: 'abc', chat_id: '12345' });
  assert.equal(bad.status, 400);
  const found = await admin('POST', '/admin/notify/chats', { token: '123456:' + 'A'.repeat(35) });
  assert.deepEqual(found.body.chats, [{ id: '12345', name: 'Admin Sekolah' }]);
  const ok = await admin('POST', '/admin/notify', { token: '123456:' + 'A'.repeat(35), chat_id: '12345', test: true });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.telegram.chat_id, '12345');
  assert.equal(ok.body.telegram.token, undefined); // never sent back to the browser
  assert.match(sent.at(-1).text, /tersambung/);
});

test('a draining battery warns, then warns harder, then says it is charging again', async () => {
  const d = await enroll();
  sent.length = 0;
  await d.beat({ battery: { level: 18, charging: false }, system: { ...SYSTEM, uptime_seconds: 1000 } });
  await settle();
  assert.deepEqual((await openAlerts(d.id)).map((a) => a.kind), ['battery_low']);
  assert.match(sent.at(-1).text, /Baterai 18% dan tidak dicas/);

  await d.beat({ battery: { level: 9, charging: false }, system: { ...SYSTEM, uptime_seconds: 1300 } });
  await settle();
  assert.deepEqual((await openAlerts(d.id)).map((a) => a.kind), ['battery_critical']);
  assert.match(sent.at(-1).text, /🔴 .*Baterai 9%/);

  await d.beat({ battery: { level: 10, charging: true }, system: { ...SYSTEM, uptime_seconds: 1600 } });
  await settle();
  assert.deepEqual(await openAlerts(d.id), []);
  assert.match(sent.at(-1).text, /✅ .*Baterai sudah dicas/);
});

test('a tablet that goes quiet with a flat battery is reported, then back online', async () => {
  const d = await enroll();
  await d.beat({ battery: { level: 6, charging: false }, system: { ...SYSTEM, uptime_seconds: 5000 } });
  clock += 6 * MIN;
  app.monitor.sweep();
  await settle();
  const offline = (await openAlerts(d.id)).find((a) => a.kind === 'offline');
  assert.match(offline.message, /Baterai terakhir 6%, kemungkinan habis/);
  assert.match(sent.at(-1).text, /Tidak terhubung sejak/);

  // It comes back from a cold start: a restart after the battery died, and back online.
  await d.beat({ battery: { level: 3, charging: true }, system: { ...SYSTEM, uptime_seconds: 40 } });
  await settle();
  assert.ok(!(await openAlerts(d.id)).some((a) => a.kind === 'offline'));
  const log = (await admin('GET', `/admin/devices/${d.id}/history`)).body.alerts;
  assert.match(log.find((a) => a.kind === 'restart').message, /setelah baterai habis/);
  assert.ok(sent.some((m) => /Terhubung lagi/.test(m.text)));
});

test('a screen on outside its schedule is reported only once it lasts', async () => {
  const d = await enroll();
  const schedule = {
    enabled: true, sleepMode: 'turn_off',
    dailySchedules: [1, 2, 3, 4, 5, 6, 0].map((day) => ({
      day, enabled: true, onTime: '06:00', offTime: '16:00', enableSession2: false, enableSession3: false,
    })),
  };
  const beat = (on) => d.beat({
    config: { general: { url: 'http://a' }, display: { screenScheduler: schedule } },
    display: { screen_on: on }, app: { kiosk_mode: true },
    battery: { level: 90, charging: true }, system: { ...SYSTEM, uptime_seconds: 9000 },
  });
  await jumpTo(jakarta(3, '21:00'));
  await beat(true);
  clock += 5 * MIN;
  await beat(true);
  assert.deepEqual(await openAlerts(d.id), []); // a touch, maybe: not yet
  clock += 20 * MIN;
  await beat(true);
  await settle();
  assert.deepEqual((await openAlerts(d.id)).map((a) => a.kind), ['screen_on_schedule']);

  // And the other way: dark in the morning when it should be on.
  await jumpTo(jakarta(4, '07:00'));
  await beat(false);
  assert.ok(!(await openAlerts(d.id)).some((a) => a.kind === 'screen_on_schedule'));
  clock += 11 * MIN;
  await beat(false);
  assert.ok((await openAlerts(d.id)).some((a) => a.kind === 'screen_off_schedule'));
});

test('an unlocked kiosk is reported, unless the lock was switched off on purpose', async () => {
  const d = await enroll();
  const beat = (kioskEnabled) => d.beat({
    config: { general: { url: 'http://a' }, security: { kioskEnabled } },
    app: { kiosk_mode: false }, battery: { level: 90, charging: true }, system: SYSTEM,
  });
  await beat(false);
  clock += 15 * MIN;
  await beat(false);
  assert.deepEqual(await openAlerts(d.id), []);
  await beat(true);
  clock += 15 * MIN;
  await beat(true);
  assert.deepEqual((await openAlerts(d.id)).map((a) => a.kind), ['kiosk_open']);
});

test('alerts switched off are not sent, and a failed send is tried again', async () => {
  const d = await enroll();
  await admin('POST', '/admin/notify/kinds', { kinds: ['offline'] });
  sent.length = 0;
  await d.beat({ battery: { level: 15, charging: false }, system: SYSTEM });
  await settle();
  assert.equal(sent.length, 0);
  assert.equal((await openAlerts(d.id))[0].kind, 'battery_low'); // still on the dashboard

  await admin('POST', '/admin/notify/kinds', { kinds: ['battery_critical'] });
  failSend = true;
  await d.beat({ battery: { level: 8, charging: false }, system: SYSTEM });
  await settle();
  assert.equal(sent.length, 0);
  assert.match((await admin('GET', '/admin/overview')).body.alerts.notify_error.message, /internet/);
  failSend = false;
  app.monitor.sweep();
  await settle();
  assert.match(sent.at(-1).text, /Baterai 8%/);
});

test('the battery history gives the time left at the current pace', async () => {
  const d = await enroll();
  for (const level of [80, 76, 72, 68]) {
    await d.beat({ battery: { level, charging: false }, system: SYSTEM });
    clock += 15 * MIN;
  }
  const device = (await admin('GET', '/admin/overview')).body.devices.find((x) => x.id === d.id);
  // 12% in 45 minutes: 68% lasts about 255 minutes.
  assert.ok(Math.abs(device.battery_eta_min - 255) <= 25, device.battery_eta_min);
  const history = (await admin('GET', `/admin/devices/${d.id}/history`)).body;
  assert.deepEqual(history.samples.map((x) => x.battery), [80, 76, 72, 68]);
});

test('behind Cloudflare the visitor is told apart by its own header', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-cf-'));
  const behind = createApp({ dataDir: dir, trustProxy: true, clientIpHeader: 'cf-connecting-ip' });
  await new Promise((resolve) => behind.server.listen(0, '127.0.0.1', resolve));
  try {
    const login = (password, ip) => fetch(`http://127.0.0.1:${behind.server.address().port}/admin/login`, {
      method: 'POST', body: JSON.stringify({ password }),
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '172.64.0.1', 'CF-Connecting-IP': ip },
    });
    let status;
    for (let i = 0; i < 12; i++) status = (await login('x', '5.5.5.5')).status;
    assert.equal(status, 429);
    assert.equal((await login(behind.initialPassword, '6.6.6.6')).status, 200);
  } finally {
    behind.server.closeAllConnections();
    await new Promise((resolve) => behind.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('proxy headers count only when the proxy is trusted', async () => {
  const proxied = (ip) => ({ 'X-Forwarded-For': ip, 'X-Forwarded-Proto': 'https' });
  const direct = await call('POST', '/admin/login', { password: app.initialPassword }, proxied('9.9.9.9'));
  assert.doesNotMatch(direct.headers.get('set-cookie'), /Secure/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-proxy-'));
  const behind = createApp({ dataDir: dir, trustProxy: true });
  await new Promise((resolve) => behind.server.listen(0, '127.0.0.1', resolve));
  try {
    const login = (password, ip) => fetch(`http://127.0.0.1:${behind.server.address().port}/admin/login`, {
      method: 'POST', body: JSON.stringify({ password }),
      headers: { 'Content-Type': 'application/json', ...proxied(ip) },
    });
    let status;
    // A forged first entry must not give the attacker a fresh address each time.
    for (let i = 0; i < 12; i++) status = (await login('x', `1.1.1.${i}, 5.5.5.5`)).status;
    assert.equal(status, 429);
    const other = await login(behind.initialPassword, '6.6.6.6');
    assert.equal(other.status, 200);
    assert.match(other.headers.get('set-cookie'), /; Secure/);
  } finally {
    behind.server.closeAllConnections();
    await new Promise((resolve) => behind.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Last: it blocks this address for everything after it.
test('repeated wrong passwords are blocked', async () => {
  let status;
  for (let i = 0; i < 12; i++) status = (await call('POST', '/admin/login', { password: 'x' })).status;
  assert.equal(status, 429);
});
