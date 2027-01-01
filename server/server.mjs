/**
 * Local management server for FreeKiosk tablets.
 *
 * Speaks the protocol the app already has (src/utils/CloudSyncService.ts and
 * CloudCommandService.ts), so the app needs no change: enrol it with `cloud_url`
 * pointing here. No npm dependency: Node's own HTTP server and SQLite.
 */
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createMonitor, telegramChats, telegramSend, scheduledOn, KINDS } from './monitor.mjs';
import { readApk } from './apk.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAX_JSON = 4 * 1024 * 1024; // a heartbeat carries the whole app config
const MAX_SCREENSHOT = 25 * 1024 * 1024;
const MAX_APK = 95 * 1024 * 1024; // Cloudflare refuses uploads over 100 MB
const COMMAND_TTL_MS = 10 * 60_000;
const APP_PACKAGE = 'com.freekiosk';
const INSTALL_TIMEOUT_MS = 30 * 60_000; // no word this long after an install started: the tablet is in trouble
const INSTALL_RETRY_MS = 3600_000;
const MAX_INSTALLS = 3; // per tablet and version
const NO_RETURN = 'Tablet tidak melapor lagi setelah mulai memasang update';
const TOKEN_TTL_MS = 24 * 3600_000;
const SESSION_TTL_MS = 12 * 3600_000;
const ONLINE_MS = 120_000; // four missed heartbeats
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 15 * 60_000;

const text = (max) => (v) =>
  typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : undefined;

/** Command types the dashboard may send, with their params. Mirrors COMMAND_MAP in the app. */
const COMMANDS = {
  screen_on: {},
  screen_off: {},
  wake: {},
  reload: {},
  clear_cache: {},
  screenshot: {},
  reboot: {},
  toast: { message: text(300) },
  speak: { text: text(500) },
  // Full volume on the alarm stream, to find a tablet in a room or a bag (app 'ring')
  ring: { seconds: (v) => (Number.isInteger(v) && v >= 10 && v <= 300 ? v : undefined) },
  audio_stop: {},
  launch_app: { package_name: (v) => (/^[A-Za-z]\w*(\.\w+)+$/.test(v) ? v : undefined) },
};

const boolean = (v) => (typeof v === 'boolean' ? v : undefined);

/** Settings the dashboard may push: field -> [path in the app's config, validator]. */
const DAY_NAMES = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const isTime = (v) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

/**
 * The app's weekly screen schedule (src/types/screenScheduler.ts, DaySchedule): one entry
 * per weekday, up to two sessions, plus the short midnight session that keeps the app from
 * sitting idle for more than 12 hours. The day names are the server's, not the browser's.
 */
function scheduleDays(v) {
  if (!Array.isArray(v) || v.length !== 7) return undefined;
  const days = [];
  for (const d of v) {
    if (!d || !Number.isInteger(d.day) || d.day < 0 || d.day > 6) return undefined;
    if (days.some((x) => x.day === d.day)) return undefined;
    const flags = ['enabled', 'enableSession2', 'enableSession3'];
    const times = ['onTime', 'offTime', 'onTime2', 'offTime2', 'onTime3', 'offTime3'];
    if (!flags.every((k) => typeof d[k] === 'boolean') || !times.every((k) => isTime(d[k]))) return undefined;
    days.push({ day: d.day, name: DAY_NAMES[d.day], ...Object.fromEntries([...flags, ...times].map((k) => [k, d[k]])) });
  }
  return days;
}

const LOST_ALARM_MS = 2 * 60_000; // how often a lost tablet announces itself
const DEFAULT_LOST_MESSAGE =
  'Tablet ini milik sekolah dan sedang dilaporkan hilang. Jika Anda menemukannya, harap serahkan ke bagian Tata Usaha.';

/** A location fix as the app reports it (SystemInfoModule.getLocation), or undefined. */
function locationFix(l) {
  if (!l || ![l.latitude, l.longitude, l.accuracy, l.time].every(Number.isFinite)) return undefined;
  if (Math.abs(l.latitude) > 90 || Math.abs(l.longitude) > 180) return undefined;
  return {
    latitude: l.latitude, longitude: l.longitude, accuracy: l.accuracy, time: l.time,
    provider: typeof l.provider === 'string' ? l.provider.slice(0, 20) : '',
  };
}

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const SETTINGS = {
  url: [['general', 'url'], (v) => {
    try {
      return ['http:', 'https:'].includes(new URL(v).protocol) ? String(v) : undefined;
    } catch {
      return undefined;
    }
  }],
  brightness: [['display', 'defaultBrightness'], (v) =>
    typeof v === 'number' && v >= 0 && v <= 1 ? v : undefined],
  keepScreenOn: [['display', 'keepScreenOn'], boolean],
  schedulerEnabled: [['display', 'screenScheduler', 'enabled'], boolean],
  autoReload: [['general', 'autoReload'], boolean],
  autoLaunch: [['security', 'autoLaunch'], boolean],
  kioskEnabled: [['security', 'kioskEnabled'], boolean],
  allowRemoteScreenshot: [['security', 'allowRemoteScreenshot'], boolean],
  scheduleDays: [['display', 'screenScheduler', 'dailySchedules'], scheduleDays],
  scheduleSleepMode: [['display', 'screenScheduler', 'sleepMode'], (v) =>
    (v === 'dim' || v === 'turn_off' ? v : undefined)],
  scheduleWakeOnTouch: [['display', 'screenScheduler', 'wakeOnTouch'], boolean],
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const iso = (ms) => (ms ? new Date(ms).toISOString() : null);

function safeEqual(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function randomCode(length) {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L: typed by hand
  return Array.from({ length }, () => alphabet[crypto.randomInt(alphabet.length)]).join('');
}

function setPath(target, keys, value) {
  let node = target;
  for (const key of keys.slice(0, -1)) node = node[key] ??= {};
  node[keys.at(-1)] = value;
}

function lanAddresses() {
  return Object.entries(os.networkInterfaces())
    .filter(([name]) => !/vmware|virtualbox|vethernet|wsl|docker/i.test(name))
    .flatMap(([, list]) => list)
    .filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'))
    .map((a) => a.address);
}

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'Data terlalu besar');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  // Requiring JSON also keeps plain cross-site form posts out.
  if (!/^application\/json/i.test(req.headers['content-type'] ?? '')) {
    throw new HttpError(415, 'Content-Type harus application/json');
  }
  let body;
  try {
    body = JSON.parse((await readBody(req, MAX_JSON)).toString('utf8'));
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, 'JSON tidak valid');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'JSON tidak valid');
  }
  return body;
}

/**
 * @param holdMs how long a heartbeat with nothing to deliver is held open. The app only
 *   heartbeats every 30 s, so without this an action waits up to 30 s; held, it reaches
 *   the tablet as soon as it is sent. Kept below the app's 30 s interval so heartbeats
 *   never overlap.
 */
export function createApp({
  dataDir, now = Date.now, holdMs = 25_000, send = telegramSend, chats = telegramChats, trustProxy = false,
  clientIpHeader = 'x-forwarded-for',
}) {
  const shots = path.join(dataDir, 'screenshots');
  fs.mkdirSync(shots, { recursive: true });
  const apkFile = path.join(dataDir, 'app.apk');
  const db = new DatabaseSync(path.join(dataDir, 'kiosk.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS tokens (
      hash TEXT PRIMARY KEY, grp TEXT NOT NULL, uses_left INTEGER NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY, key_hash TEXT NOT NULL, name TEXT NOT NULL, grp TEXT NOT NULL,
      created_at INTEGER NOT NULL, last_seen INTEGER, telemetry TEXT NOT NULL DEFAULT '{}',
      config TEXT, config_version INTEGER NOT NULL DEFAULT 0,
      pending_config TEXT, pending_pin TEXT,
      screenshot_at INTEGER, removing INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS commands (
      id TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
      type TEXT NOT NULL, params TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
      error TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      finished_at INTEGER);
    CREATE INDEX IF NOT EXISTS commands_device ON commands(device_id, status);
  `);

  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);

  // Columns added after the first release: a database from then is brought up to date.
  const columns = new Set(all('PRAGMA table_info(devices)').map((c) => c.name));
  for (const [name, type] of [
    ['origin', 'TEXT'], // the address the tablet reaches this server at
    ['enforce_kiosk', 'INTEGER NOT NULL DEFAULT 0'],
    ['lost', 'INTEGER NOT NULL DEFAULT 0'],
    ['lost_message', "TEXT NOT NULL DEFAULT ''"],
    ['lost_restore', 'TEXT'], // the settings to put back once it is found
    ['lost_alarm_at', 'INTEGER'],
  ]) {
    if (!columns.has(name)) db.exec(`ALTER TABLE devices ADD COLUMN ${name} ${type}`);
  }
  const monitor = createMonitor({ get, all, run, now, send });
  const sweeper = setInterval(() => {
    try { monitor.sweep(); } catch (error) { console.error(error); }
  }, 30_000);
  sweeper.unref();

  const transaction = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };

  // ─── Admin account ─────────────────────────────────────────────────────────

  const sessions = new Map();

  function setPassword(password) {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(password, salt, 32).toString('hex');
    run(`INSERT INTO meta VALUES ('password', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`, `${salt}:${hash}`);
    sessions.clear();
  }

  function checkPassword(password) {
    const [salt, hash] = get(`SELECT value FROM meta WHERE key = 'password'`).value.split(':');
    return safeEqual(crypto.scryptSync(password, salt, 32).toString('hex'), hash);
  }

  let initialPassword = null;
  if (!get(`SELECT 1 FROM meta WHERE key = 'password'`)) {
    initialPassword = randomCode(12);
    setPassword(initialPassword);
  }

  /**
   * Behind a reverse proxy every request comes from the proxy's own address, so the real one
   * is the last X-Forwarded-For entry (the proxy appends it; earlier ones can be forged).
   * Only with TRUST_PROXY=1: without a proxy, a client could write these headers itself.
   * Behind Cloudflare that last entry is Cloudflare's: set CLIENT_IP_HEADER=cf-connecting-ip,
   * and let only Cloudflare's addresses reach the proxy, or the header can be forged.
   */
  const clientIp = (req) =>
    (trustProxy && req.headers[clientIpHeader]?.split(',').at(-1).trim()) || req.socket.remoteAddress;
  const scheme = (req) =>
    (trustProxy && req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http');

  /** Failed logins and enrolments, per address. */
  const failures = new Map();
  function assertNotBlocked(ip) {
    const entry = failures.get(ip);
    if (entry && now() - entry.since > FAILURE_WINDOW_MS) failures.delete(ip);
    else if (entry?.count >= MAX_FAILURES) {
      throw new HttpError(429, 'Terlalu banyak percobaan, coba lagi 15 menit lagi');
    }
  }
  function recordFailure(ip) {
    const entry = failures.get(ip) ?? { since: now(), count: 0 };
    entry.count += 1;
    failures.set(ip, entry);
  }

  function sessionId(req) {
    const id = /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.cookie ?? '')?.[1];
    return id && sessions.get(id) > now() ? id : null;
  }

  // ─── Device side ───────────────────────────────────────────────────────────

  function authDevice(req, id) {
    const key = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    const device = key && get('SELECT * FROM devices WHERE key_hash = ?', sha256(key));
    if (!device || (id && device.id !== id)) throw new HttpError(401, 'Perangkat tidak dikenal');
    return device;
  }

  function deleteDevice(id) {
    run('DELETE FROM devices WHERE id = ?', id);
    monitor.forget(id);
    fs.rmSync(path.join(shots, `${id}.png`), { force: true });
  }

  function expireCommands() {
    run(`UPDATE commands SET status = 'expired', finished_at = ?
         WHERE status = 'pending' AND expires_at < ?`, now(), now());
    run(`UPDATE commands SET status = 'error', error = ?, finished_at = ?
         WHERE type = 'install_apk' AND status = 'sent' AND created_at < ?`,
    NO_RETURN, now(), now() - INSTALL_TIMEOUT_MS);
  }

  async function enroll(req) {
    const ip = clientIp(req);
    assertNotBlocked(ip);
    const body = await readJson(req);
    const hash = sha256(String(body.token ?? '').trim().toUpperCase());
    const info = body.device_info && typeof body.device_info === 'object' ? body.device_info : {};

    const result = transaction(() => {
      const token = get(
        'SELECT * FROM tokens WHERE hash = ? AND uses_left > 0 AND expires_at > ?', hash, now());
      if (!token) return null;
      run('UPDATE tokens SET uses_left = uses_left - 1 WHERE hash = ?', hash);
      const id = crypto.randomUUID();
      const apiKey = crypto.randomBytes(32).toString('hex');
      const number = Number(get(`SELECT value FROM meta WHERE key = 'counter'`)?.value ?? 0) + 1;
      run(`INSERT INTO meta VALUES ('counter', ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`, String(number));
      run(`INSERT INTO devices (id, key_hash, name, grp, created_at, telemetry)
           VALUES (?, ?, ?, ?, ?, ?)`,
      id, sha256(apiKey), `Tablet ${number}`, token.grp, now(), JSON.stringify({ system: info }));
      return { device_id: id, api_key: apiKey, organization_name: 'Server Lokal' };
    });
    if (!result) {
      recordFailure(ip);
      throw new HttpError(400, 'Token salah, kedaluwarsa, atau sudah habis dipakai');
    }
    return result;
  }

  /** Heartbeats held open per tablet, each a function that releases its own. */
  const waiters = new Map();
  let closed = false;

  function waitForWork(id, res) {
    return new Promise((resolve) => {
      const set = waiters.get(id) ?? new Set();
      waiters.set(id, set);
      let timer;
      const release = () => {
        if (!set.delete(release)) return;
        if (!set.size) waiters.delete(id);
        clearTimeout(timer);
        resolve();
      };
      set.add(release);
      timer = setTimeout(release, holdMs);
      res.on('close', release); // the tablet gave up or lost WiFi
    });
  }

  /** Something is waiting for this tablet: answer its held heartbeat now. */
  function wake(id) {
    for (const release of [...(waiters.get(id) ?? [])]) release();
  }

  async function heartbeat(req, res, id) {
    authDevice(req, id);
    const body = await readJson(req);
    authDevice(req, id); // re-check: it may have been removed while the body arrived
    const reported = Number.isInteger(body.config_version) ? body.config_version : 0;

    // body.sensitive_config (MQTT password, REST key...) is deliberately not stored.
    const { battery, network, display, app, system } = body;
    const before = authDevice(req, id);
    // A heartbeat without a fix keeps the last one: where a lost tablet was last seen matters most.
    const location = locationFix(body.location) ?? JSON.parse(before.telemetry).location;
    const fresh = Boolean(app || system);
    run('UPDATE devices SET last_seen = ?, telemetry = ?, config = ?, origin = ? WHERE id = ?',
      now(),
      // The app omits telemetry when it could not read it: keep the last known values.
      fresh ? JSON.stringify({ battery, network, display, app, system, location }) : before.telemetry,
      body.config ? JSON.stringify(body.config) : before.config,
      `${scheme(req)}://${req.headers.host}`,
      id);
    guard(id, body.config);
    autoInstall(id);
    if (fresh) {
      try {
        monitor.observe(id, JSON.parse(before.telemetry), { battery, display, app, system },
          body.config ?? (before.config ? JSON.parse(before.config) : {}));
      } catch (error) {
        console.error(error); // watching must never cost the tablet its heartbeat
      }
    }

    let reply = answer(req, id, reported);
    const idle = !reply.force_unenroll && reply.sync_action === 'none' && reply.pending_commands === 0;
    if (holdMs > 0 && idle) {
      const heldFrom = now();
      await waitForWork(id, res);
      if (closed || res.destroyed) return reply;
      reply = answer(req, id, reported);
      // The app reads its clock offset from server_time against the round trip's midpoint;
      // a held reply would skew that by half the hold.
      reply.server_time = iso(heldFrom + (now() - heldFrom) / 2);
    }
    return reply;
  }

  /** Merge changes into what the tablet has yet to apply, as an admin push would. */
  function queueChanges(id, changes) {
    const d = get('SELECT pending_config FROM devices WHERE id = ?', id);
    const pending = d.pending_config ? JSON.parse(d.pending_config) : {};
    for (const [keys, value] of changes) setPath(pending, keys, value);
    run('UPDATE devices SET pending_config = ?, config_version = config_version + 1 WHERE id = ?',
      JSON.stringify(pending), id);
    wake(id);
  }

  /**
   * What the server insists on whatever was done on the tablet: the kiosk lock while
   * "Paksa kunci" or the lost mode is on, and the lost tablet's periodic announcement.
   */
  function guard(id, reported) {
    const d = get('SELECT * FROM devices WHERE id = ?', id);
    if ((d.enforce_kiosk || d.lost) && reported?.security?.kioskEnabled === false) {
      const pending = d.pending_config ? JSON.parse(d.pending_config) : {};
      if (pending.security?.kioskEnabled !== true) queueChanges(id, [[['security', 'kioskEnabled'], true]]);
    }
    if (d.lost && (!d.lost_alarm_at || now() - d.lost_alarm_at >= LOST_ALARM_MS)) {
      run('UPDATE devices SET lost_alarm_at = ? WHERE id = ?', now(), id);
      run(`INSERT INTO commands (id, device_id, type, params, created_at, expires_at)
           VALUES (?, ?, 'speak', ?, ?, ?)`,
      crypto.randomUUID(), id, JSON.stringify({ text: d.lost_message }), now(), now() + LOST_ALARM_MS);
    }
  }

  function answer(req, id, reported) {
    const device = authDevice(req, id);
    if (device.removing) {
      deleteDevice(id);
      return {
        status: 'ok', pending_commands: 0, server_time: iso(now()), sync_action: 'none',
        config: null, sensitive_config: null, config_version: device.config_version,
        force_unenroll: true,
      };
    }

    // Only what the admin changed is pushed, and only until the device confirms that
    // version, so later edits made on the tablet itself are not reverted.
    let apply = Boolean(device.pending_config);
    if (apply && reported >= device.config_version) {
      run('UPDATE devices SET pending_config = NULL, pending_pin = NULL WHERE id = ?', id);
      apply = false;
    }

    expireCommands();
    const pending = get(
      `SELECT COUNT(*) AS n FROM commands WHERE device_id = ? AND status = 'pending'`, id).n;
    return {
      status: 'ok',
      pending_commands: pending,
      server_time: iso(now()),
      sync_action: apply ? 'apply' : 'none',
      config: apply ? JSON.parse(device.pending_config) : null,
      sensitive_config: apply && device.pending_pin ? { pin: device.pending_pin } : null,
      config_version: device.config_version,
      force_unenroll: false,
    };
  }

  function takeCommands(req, id) {
    authDevice(req, id);
    expireCommands();
    const rows = all(
      `SELECT * FROM commands WHERE device_id = ? AND status = 'pending' AND type <> 'install_apk'
       ORDER BY created_at, rowid`, id);
    run(`UPDATE commands SET status = 'sent'
         WHERE device_id = ? AND status = 'pending' AND type <> 'install_apk'`, id);
    return {
      commands: rows.map((c) => ({
        id: c.id, type: c.type, params: JSON.parse(c.params),
        created_at: iso(c.created_at), expires_at: iso(c.expires_at),
      })),
    };
  }

  // ─── App updates ───────────────────────────────────────────────────────────

  /** The uploaded APK: { version_name, version_code, sha256, size, uploaded_at, auto }, or null. */
  function appRelease() {
    const row = get(`SELECT value FROM meta WHERE key = 'app_release'`);
    return row ? JSON.parse(row.value) : null;
  }

  function saveRelease(release) {
    run(`INSERT INTO meta VALUES ('app_release', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      JSON.stringify(release));
  }

  function queueInstall(id, release) {
    run(`INSERT INTO commands (id, device_id, type, params, created_at, expires_at)
         VALUES (?, ?, 'install_apk', ?, ?, ?)`,
    crypto.randomUUID(), id,
    JSON.stringify({ version_name: release.version_name, sha256: release.sha256 }), now(), now() + COMMAND_TTL_MS);
  }

  /** Why this tablet cannot install an update at all, or null. The app refuses these itself. */
  function installBlocker(d) {
    if (!JSON.parse(d.telemetry).app?.device_owner) return 'belum Device Owner';
    if (!d.origin?.startsWith('https://')) return 'tidak tersambung lewat HTTPS';
    return null;
  }

  /**
   * Queue the uploaded version for a tablet still on another one, when nobody is using it.
   * Until one tablet has come back on the new version the others wait, and if that first
   * one does not come back they keep waiting: a bad build must not take down the fleet.
   */
  function autoInstall(id) {
    const release = appRelease();
    if (!release?.auto) return;
    const d = get('SELECT * FROM devices WHERE id = ?', id);
    const { battery, system } = JSON.parse(d.telemetry);
    if (!system?.app_version || system.app_version === release.version_name) return;
    if (d.removing || d.lost || installBlocker(d)) return;
    if (!battery?.charging && !(battery?.level >= 30)) return;
    const days = JSON.parse(d.config ?? 'null')?.display?.screenScheduler?.dailySchedules;
    // The hours are respected even with the schedule itself switched off.
    if (Array.isArray(days) && scheduledOn(days, now(), system.utc_offset_minutes ?? 420)) return;

    expireCommands();
    const installs = all(`SELECT device_id, status, error, finished_at FROM commands
      WHERE type = 'install_apk' AND json_extract(params, '$.sha256') = ?`, release.sha256);
    const own = installs.filter((c) => c.device_id === id && c.status !== 'expired');
    if (own.some((c) => c.status === 'pending' || c.status === 'sent')) return;
    if (own.length >= MAX_INSTALLS) return;
    if (own.some((c) => now() - c.finished_at < INSTALL_RETRY_MS)) return;
    const proven = get(`SELECT 1 FROM devices WHERE json_extract(telemetry, '$.system.app_version') = ?`,
      release.version_name);
    if (!proven && installs.some((c) => c.device_id !== id
      && (['pending', 'sent', 'success'].includes(c.status) || c.error === NO_RETURN))) return;
    queueInstall(id, release);
  }

  /** The app asks here whenever commands are waiting; it downloads, checks the package and installs. */
  function takeUpdates(req, id) {
    const d = authDevice(req, id);
    expireCommands();
    const release = appRelease();
    const rows = all(`SELECT * FROM commands WHERE device_id = ? AND type = 'install_apk'
                      AND status = 'pending' ORDER BY created_at DESC, rowid DESC`, id);
    if (!rows.length || !release) return [];
    // One install is enough, and it is always the version uploaded last.
    run(`UPDATE commands SET status = 'expired', finished_at = ?
         WHERE device_id = ? AND type = 'install_apk' AND status = 'pending' AND id <> ?`, now(), id, rows[0].id);
    run(`UPDATE commands SET status = 'sent', params = ? WHERE id = ?`,
      JSON.stringify({ version_name: release.version_name, sha256: release.sha256 }), rows[0].id);
    return [{
      command_id: rows[0].id, package_name: APP_PACKAGE, version_name: release.version_name,
      download_url: `${d.origin}/api/v1/devices/${id}/apk/`,
    }];
  }

  function sendApk(req, res, id) {
    authDevice(req, id);
    if (!appRelease() || !fs.existsSync(apkFile)) throw new HttpError(404, 'Belum ada APK');
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Length', fs.statSync(apkFile).size);
    return fs.createReadStream(apkFile);
  }

  async function uploadApk(req) {
    // Not a type a plain cross-site form can send.
    if (!/^application\/vnd\.android\.package-archive/i.test(req.headers['content-type'] ?? '')) {
      throw new HttpError(415, 'Kirim berkas APK');
    }
    const body = await readBody(req, MAX_APK);
    const apk = readApk(body);
    if (!apk) throw new HttpError(400, 'Berkas ini bukan APK yang utuh');
    if (apk.package !== APP_PACKAGE) throw new HttpError(400, `APK ini milik ${apk.package}, bukan FreeKiosk`);
    // A tablet already downloading keeps reading the old file.
    fs.writeFileSync(`${apkFile}.new`, body);
    fs.renameSync(`${apkFile}.new`, apkFile);
    saveRelease({
      version_name: apk.versionName, version_code: apk.versionCode, sha256: sha256(body),
      size: body.length, uploaded_at: now(), auto: appRelease()?.auto ?? false,
    });
    return { release: appRelease() };
  }

  async function editRelease(req) {
    const auto = boolean((await readJson(req)).auto);
    if (auto === undefined) throw new HttpError(400, 'Isian "auto" tidak valid');
    const release = appRelease();
    if (!release) throw new HttpError(400, 'Unggah APK dulu');
    saveRelease({ ...release, auto });
    return { release: appRelease() };
  }

  /** Install now on the chosen tablets, whatever the hour: the admin decided. */
  async function installNow(req) {
    const devices = targets(await readJson(req));
    const release = appRelease();
    if (!release) throw new HttpError(400, 'Unggah APK dulu');
    const able = devices.filter((d) => !installBlocker(d));
    if (!able.length) throw new HttpError(400, `Tidak bisa dipasang: ${installBlocker(devices[0])}`);
    transaction(() => able.forEach((d) => queueInstall(d.id, release)));
    able.forEach((d) => wake(d.id));
    return { sent: able.length, skipped: devices.length - able.length };
  }

  async function commandResult(req, commandId) {
    const device = authDevice(req);
    const body = await readJson(req);
    const { changes } = run(
      'UPDATE commands SET status = ?, error = ?, finished_at = ? WHERE id = ? AND device_id = ?',
      body.status === 'success' ? 'success' : 'error',
      String(body.error_message ?? '').slice(0, 500), now(), commandId, device.id);
    if (!changes) throw new HttpError(404, 'Perintah tidak ditemukan');
    return { status: 'ok' };
  }

  async function saveScreenshot(req, id) {
    authDevice(req, id);
    const body = await readBody(req, MAX_SCREENSHOT);
    let image;
    try {
      const form = await new Response(body, {
        headers: { 'content-type': req.headers['content-type'] ?? '' },
      }).formData();
      image = Buffer.from(await form.get('image').arrayBuffer());
    } catch {
      throw new HttpError(400, 'Unggahan tidak valid');
    }
    if (image.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
      throw new HttpError(400, 'Gambar harus PNG');
    }
    fs.writeFileSync(path.join(shots, `${id}.png`), image);
    run('UPDATE devices SET screenshot_at = ? WHERE id = ?', now(), id);
    return { status: 'ok' };
  }

  // ─── Dashboard side ────────────────────────────────────────────────────────

  function targets(body) {
    const ids = Array.isArray(body.device_ids) ? [...new Set(body.device_ids)] : [];
    const devices = ids.map((id) => get(
      'SELECT * FROM devices WHERE id = ? AND removing = 0', String(id)));
    if (!devices.length || devices.some((d) => !d)) throw new HttpError(400, 'Pilih tablet yang valid');
    return devices;
  }

  async function login(req, res) {
    const ip = clientIp(req);
    assertNotBlocked(ip);
    const body = await readJson(req);
    if (!checkPassword(String(body.password ?? ''))) {
      recordFailure(ip);
      throw new HttpError(401, 'Kata sandi salah');
    }
    failures.delete(ip);
    for (const [id, expires] of sessions) if (expires <= now()) sessions.delete(id);
    const id = crypto.randomBytes(32).toString('hex');
    sessions.set(id, now() + SESSION_TTL_MS);
    res.setHeader('Set-Cookie',
      `sid=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_MS / 1000}${scheme(req) === 'https' ? '; Secure' : ''}`);
    return { ok: true };
  }

  function overview() {
    expireCommands();
    return {
      addresses: lanAddresses(),
      pending_commands: get(`SELECT COUNT(*) AS n FROM commands WHERE status = 'pending'`).n,
      alerts: monitor.summary(),
      notify: notifyView(),
      release: appRelease(),
      devices: all('SELECT * FROM devices ORDER BY created_at, rowid').map((d) => {
        const t = JSON.parse(d.telemetry);
        const config = d.config ? JSON.parse(d.config) : {};
        return {
          id: d.id, name: d.name, group: d.grp,
          online: Boolean(d.last_seen && now() - d.last_seen < ONLINE_MS),
          last_seen: iso(d.last_seen),
          battery: t.battery ?? null,
          battery_eta_min: monitor.batteryEta(d.id),
          ip: t.network?.ip_address ?? null,
          wifi: t.network?.wifi_ssid ?? null,
          screen_on: t.display?.screen_on ?? null,
          url: config.general?.url ?? null,
          kiosk_mode: t.app?.kiosk_mode ?? null,
          device_owner: t.app?.device_owner ?? null,
          model: t.system?.model ?? null,
          app_version: t.system?.app_version ?? null,
          android_version: t.system?.android_version ?? null,
          schedule: config.display?.screenScheduler ? {
            enabled: Boolean(config.display.screenScheduler.enabled),
            sleepMode: config.display.screenScheduler.sleepMode ?? 'dim',
            wakeOnTouch: config.display.screenScheduler.wakeOnTouch ?? true,
            days: config.display.screenScheduler.dailySchedules ?? null,
          } : null,
          settings_pending: Boolean(d.pending_config),
          enforce_kiosk: Boolean(d.enforce_kiosk),
          lost: Boolean(d.lost),
          lost_message: d.lost_message,
          location: t.location ? { ...t.location, time: iso(t.location.time) } : null,
          removing: Boolean(d.removing),
          screenshot_at: d.screenshot_at,
        };
      }),
      commands: all(`SELECT c.*, d.name FROM commands c JOIN devices d ON d.id = c.device_id
                     ORDER BY c.created_at DESC, c.rowid DESC LIMIT 30`).map((c) => ({
        id: c.id, device: c.name, type: c.type, status: c.status, error: c.error,
        created_at: iso(c.created_at),
      })),
    };
  }

  async function createToken(req) {
    const body = await readJson(req);
    const uses = body.uses ?? 1;
    if (!Number.isInteger(uses) || uses < 1 || uses > 500) {
      throw new HttpError(400, 'Jumlah tablet harus 1 sampai 500');
    }
    run('DELETE FROM tokens WHERE expires_at < ? OR uses_left < 1', now());
    const token = randomCode(12);
    run('INSERT INTO tokens VALUES (?, ?, ?, ?)',
      sha256(token), text(60)(body.group) ?? '', uses, now() + TOKEN_TTL_MS);
    return { token, uses, expires_at: iso(now() + TOKEN_TTL_MS) };
  }

  async function sendCommand(req) {
    const body = await readJson(req);
    if (!Object.hasOwn(COMMANDS, body.type)) throw new HttpError(400, 'Perintah tidak dikenal');
    const params = {};
    for (const [key, validate] of Object.entries(COMMANDS[body.type])) {
      params[key] = validate(body.params?.[key]);
      if (params[key] === undefined) throw new HttpError(400, `Isian "${key}" tidak valid`);
    }
    const devices = targets(body);
    transaction(() => devices.forEach((d) => run(
      `INSERT INTO commands (id, device_id, type, params, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      crypto.randomUUID(), d.id, body.type, JSON.stringify(params), now(), now() + COMMAND_TTL_MS)));
    devices.forEach((d) => wake(d.id));
    return { sent: devices.length };
  }

  async function pushSettings(req) {
    const body = await readJson(req);
    const changes = [];
    for (const [key, value] of Object.entries(body.settings ?? {})) {
      if (!Object.hasOwn(SETTINGS, key)) throw new HttpError(400, `Pengaturan "${key}" tidak dikenal`);
      const [keys, validate] = SETTINGS[key];
      const clean = validate(value);
      if (clean === undefined) throw new HttpError(400, `Nilai "${key}" tidak valid`);
      changes.push([keys, clean]);
    }
    const pin = body.pin ? String(body.pin) : null;
    if (pin && !/^\d{4,6}$/.test(pin)) throw new HttpError(400, 'PIN harus 4 sampai 6 angka');
    if (!changes.length && !pin) throw new HttpError(400, 'Tidak ada yang diubah');

    const devices = targets(body);
    transaction(() => devices.forEach((d) => {
      const pending = d.pending_config ? JSON.parse(d.pending_config) : {};
      for (const [keys, value] of changes) setPath(pending, keys, value);
      run(`UPDATE devices SET pending_config = ?, pending_pin = COALESCE(?, pending_pin),
           config_version = config_version + 1 WHERE id = ?`, JSON.stringify(pending), pin, d.id);
    }));
    devices.forEach((d) => wake(d.id));
    return { updated: devices.length };
  }

  function deviceOr404(id) {
    const d = get('SELECT * FROM devices WHERE id = ? AND removing = 0', id);
    if (!d) throw new HttpError(404, 'Tablet tidak ditemukan');
    return d;
  }

  async function setEnforce(req, id) {
    const d = deviceOr404(id);
    const on = boolean((await readJson(req)).on);
    if (on === undefined) throw new HttpError(400, 'Isian "on" tidak valid');
    run('UPDATE devices SET enforce_kiosk = ? WHERE id = ?', on ? 1 : 0, id);
    if (on) queueChanges(d.id, [[['security', 'kioskEnabled'], true]]);
    return { ok: true };
  }

  /** Lock the tablet on a page asking for it back, bright, awake, and announcing itself. */
  async function reportLost(req, id) {
    const d = deviceOr404(id);
    if (!d.origin) throw new HttpError(400, 'Tablet ini belum pernah melapor ke server');
    const message = text(300)((await readJson(req)).message) ?? DEFAULT_LOST_MESSAGE;
    const config = d.config ? JSON.parse(d.config) : {};
    const restore = d.lost ? d.lost_restore : JSON.stringify({
      url: config.general?.url,
      brightness: config.display?.defaultBrightness,
      keepScreenOn: config.display?.keepScreenOn,
      scheduler: config.display?.screenScheduler?.enabled,
    });
    run('UPDATE devices SET lost = 1, lost_message = ?, lost_restore = ?, lost_alarm_at = NULL WHERE id = ?',
      message, restore, id);
    queueChanges(id, [
      [['general', 'url'], `${d.origin}/lost/${id}`],
      [['display', 'defaultBrightness'], 1],
      [['display', 'keepScreenOn'], true],
      [['display', 'screenScheduler', 'enabled'], false],
      [['security', 'kioskEnabled'], true],
    ]);
    return { ok: true };
  }

  /** Found: put back what the lost mode changed. The kiosk lock stays on. */
  function foundLost(id) {
    const d = deviceOr404(id);
    if (!d.lost) return { ok: true };
    const r = JSON.parse(d.lost_restore ?? '{}');
    run('UPDATE devices SET lost = 0, lost_restore = NULL WHERE id = ?', id);
    run(`UPDATE commands SET status = 'expired' WHERE device_id = ? AND type = 'speak' AND status = 'pending'`, id);
    queueChanges(id, [
      [['general', 'url'], r.url],
      [['display', 'defaultBrightness'], r.brightness],
      [['display', 'keepScreenOn'], r.keepScreenOn],
      [['display', 'screenScheduler', 'enabled'], r.scheduler],
    ].filter(([, value]) => value !== undefined && value !== null));
    return { ok: true };
  }

  function lostPage(id) {
    const d = get('SELECT name, lost, lost_message FROM devices WHERE id = ?', id);
    const message = d?.lost ? d.lost_message : 'Tablet ini tidak sedang dilaporkan hilang.';
    return Buffer.from(`<!DOCTYPE html>
<html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Tablet hilang</title><link rel="stylesheet" href="/lost.css"></head>
<body><main><p class="tag">${escapeHtml(d?.name ?? 'Tablet')}</p><h1>${escapeHtml(message)}</h1></main></body></html>`);
  }

  async function editDevice(req, id) {
    const body = await readJson(req);
    const name = text(60)(body.name);
    if (!name) throw new HttpError(400, 'Nama wajib diisi');
    const { changes } = run('UPDATE devices SET name = ?, grp = ? WHERE id = ?',
      name, text(60)(body.group) ?? '', id);
    if (!changes) throw new HttpError(404, 'Tablet tidak ditemukan');
    return { ok: true };
  }

  function removeDevice(id, force) {
    const device = get('SELECT * FROM devices WHERE id = ?', id);
    if (!device) throw new HttpError(404, 'Tablet tidak ditemukan');
    // Normally the tablet is told to leave at its next heartbeat; force is for one that is gone.
    if (force) deleteDevice(id);
    else run('UPDATE devices SET removing = 1 WHERE id = ?', id);
    wake(id);
    return { ok: true };
  }

  // ─── Notifications ─────────────────────────────────────────────────────────

  function notifyView() {
    const { telegram, kinds } = monitor.settings();
    return {
      telegram: telegram ? { chat_id: telegram.chat_id } : null,
      kinds,
      all_kinds: KINDS,
    };
  }

  const TELEGRAM_TOKEN = /^\d{5,15}:[\w-]{30,60}$/;
  const CHAT_ID = /^(-?\d{1,20}|@\w{5,32})$/;

  async function saveNotify(req) {
    const body = await readJson(req);
    const current = monitor.settings();
    const token = body.token ? String(body.token).trim() : current.telegram?.token;
    const chatId = String(body.chat_id ?? '').trim();
    if (!token || !TELEGRAM_TOKEN.test(token)) throw new HttpError(400, 'Token bot Telegram tidak valid');
    if (!CHAT_ID.test(chatId)) throw new HttpError(400, 'Chat ID tidak valid');
    const kinds = Array.isArray(body.kinds) ? body.kinds.filter((k) => k in KINDS) : current.kinds;
    const next = { telegram: { token, chat_id: chatId }, kinds };
    if (body.test) {
      try {
        await send(next.telegram, '✅ Notifikasi server kiosk tersambung. Peringatan tablet akan dikirim ke sini.');
      } catch (error) {
        throw new HttpError(400, `Pesan uji gagal: ${error.message}`);
      }
    }
    run(`INSERT INTO meta VALUES ('notify', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      JSON.stringify(next));
    return notifyView();
  }

  async function saveKinds(req) {
    const body = await readJson(req);
    if (!Array.isArray(body.kinds)) throw new HttpError(400, 'Pilihan peringatan tidak valid');
    const next = { ...monitor.settings(), kinds: body.kinds.filter((k) => k in KINDS) };
    run(`INSERT INTO meta VALUES ('notify', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      JSON.stringify(next));
    return notifyView();
  }

  async function findChats(req) {
    const body = await readJson(req);
    const token = body.token ? String(body.token).trim() : monitor.settings().telegram?.token;
    if (!token || !TELEGRAM_TOKEN.test(token)) throw new HttpError(400, 'Token bot Telegram tidak valid');
    try {
      return { chats: await chats(token) };
    } catch (error) {
      throw new HttpError(400, `Telegram tidak bisa dihubungi: ${error.message}`);
    }
  }

  function stopNotify() {
    const { kinds } = monitor.settings();
    run(`INSERT INTO meta VALUES ('notify', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      JSON.stringify({ telegram: null, kinds }));
    return notifyView();
  }

  async function changePassword(req) {
    const body = await readJson(req);
    if (!checkPassword(String(body.current ?? ''))) throw new HttpError(400, 'Kata sandi lama salah');
    const next = String(body.next ?? '');
    if (next.length < 8 || next.length > 200) throw new HttpError(400, 'Kata sandi baru minimal 8 karakter');
    setPassword(next);
    return { ok: true };
  }

  // ─── Routing ───────────────────────────────────────────────────────────────

  async function route(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const at = `${req.method} ${url.pathname}`;
    let m;

    if (at === 'GET /') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Security-Policy',
        "default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self' data:; " +
        "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
      return fs.readFileSync(path.join(HERE, 'public', 'index.html'));
    }
    if (at === 'GET /app.js') {
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      return fs.readFileSync(path.join(HERE, 'public', 'app.js'));
    }

    if (at === 'GET /app.css') {
      res.setHeader('Content-Type', 'text/css; charset=utf-8');
      return fs.readFileSync(path.join(HERE, 'public', 'app.css'));
    }
    if ((m = /^GET \/lost\/([a-f0-9-]{36})$/.exec(at))) { // shown by a tablet in lost mode
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return lostPage(m[1]);
    }
    if (at === 'GET /lost.css') {
      res.setHeader('Content-Type', 'text/css; charset=utf-8');
      return fs.readFileSync(path.join(HERE, 'public', 'lost.css'));
    }
    if (at === 'GET /demo') { // stand-in page while the real site is offline
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return fs.readFileSync(path.join(HERE, 'public', 'demo.html'));
    }

    if (at === 'POST /api/v1/devices/enroll/') return enroll(req);
    if ((m = /^POST \/api\/v1\/commands\/([\w-]+)\/result\/$/.exec(at))) return commandResult(req, m[1]);
    if ((m = /^(GET|POST) \/api\/v1\/devices\/([\w-]+)\/(\w+)\/$/.exec(at))) {
      const id = m[2];
      switch (`${m[1]} ${m[3]}`) {
        case 'POST heartbeat': return heartbeat(req, res, id);
        case 'GET commands': return takeCommands(req, id);
        case 'GET updates': return takeUpdates(req, id);
        case 'GET apk': return sendApk(req, res, id);
        case 'POST screenshot': return saveScreenshot(req, id);
        case 'POST unenroll': authDevice(req, id); deleteDevice(id); return { status: 'ok' };
      }
    }

    if (at === 'POST /admin/login') return login(req, res);
    if (url.pathname.startsWith('/admin/')) {
      const sid = sessionId(req);
      if (!sid) throw new HttpError(401, 'Silakan masuk');
      if (at === 'GET /admin/overview') return overview();
      if (at === 'POST /admin/logout') { sessions.delete(sid); return { ok: true }; }
      if (at === 'POST /admin/password') return changePassword(req);
      if (at === 'POST /admin/tokens') return createToken(req);
      if (at === 'POST /admin/commands') return sendCommand(req);
      if (at === 'PUT /admin/app') return uploadApk(req);
      if (at === 'POST /admin/app') return editRelease(req);
      if (at === 'POST /admin/app/install') return installNow(req);
      if (at === 'POST /admin/settings') return pushSettings(req);
      if (at === 'POST /admin/notify') return saveNotify(req);
      if (at === 'POST /admin/notify/kinds') return saveKinds(req);
      if (at === 'POST /admin/notify/chats') return findChats(req);
      if (at === 'DELETE /admin/notify') return stopNotify();
      if ((m = /^GET \/admin\/devices\/([\w-]+)\/history$/.exec(at))) {
        if (!get('SELECT 1 FROM devices WHERE id = ?', m[1])) throw new HttpError(404, 'Tablet tidak ditemukan');
        return monitor.history(m[1]);
      }
      if ((m = /^POST \/admin\/devices\/([\w-]+)\/enforce$/.exec(at))) return setEnforce(req, m[1]);
      if ((m = /^(POST|DELETE) \/admin\/devices\/([\w-]+)\/lost$/.exec(at))) {
        return m[1] === 'POST' ? reportLost(req, m[2]) : foundLost(m[2]);
      }
      if ((m = /^(PUT|DELETE) \/admin\/devices\/([\w-]+)$/.exec(at))) {
        return m[1] === 'PUT' ? editDevice(req, m[2])
          : removeDevice(m[2], url.searchParams.get('force') === '1');
      }
      if ((m = /^GET \/admin\/screenshots\/([a-f0-9-]{36})$/.exec(at))) {
        const file = path.join(shots, `${m[1]}.png`);
        if (!fs.existsSync(file)) throw new HttpError(404, 'Belum ada screenshot');
        res.setHeader('Content-Type', 'image/png');
        return fs.readFileSync(file);
      }
    }
    throw new HttpError(404, 'Tidak ditemukan');
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    let body;
    try {
      body = await route(req, res);
    } catch (error) {
      if (!(error instanceof HttpError)) console.error(error);
      res.statusCode = error instanceof HttpError ? error.status : 500;
      // An oversized upload is not read to the end, so the connection cannot be reused.
      if (res.statusCode === 413) res.setHeader('Connection', 'close');
      body = { error: error instanceof HttpError ? error.message : 'Kesalahan server' };
    }
    if (body instanceof fs.ReadStream) {
      body.on('error', () => res.destroy());
      res.on('close', () => body.destroy());
      body.pipe(res);
      return;
    }
    if (!Buffer.isBuffer(body)) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      body = JSON.stringify(body);
    }
    res.end(body);
  });
  server.on('close', () => {
    closed = true;
    clearInterval(sweeper);
    for (const id of [...waiters.keys()]) wake(id);
    db.close();
  });

  return { server, initialPassword, setPassword, monitor };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = createApp({
    dataDir: process.env.DATA_DIR ?? path.join(HERE, 'data'),
    trustProxy: process.env.TRUST_PROXY === '1',
    clientIpHeader: process.env.CLIENT_IP_HEADER?.toLowerCase() || undefined,
  });
  let password = app.initialPassword;
  if (process.argv.includes('--reset-password')) {
    password = randomCode(12);
    app.setPassword(password);
  }
  const port = Number(process.env.PORT ?? 8090);
  app.server.on('error', (error) => {
    console.error(`Server gagal jalan: ${error.message}`);
    process.exit(1);
  });
  app.server.listen(port, '0.0.0.0', () => {
    console.log('Server kiosk berjalan:');
    for (const address of ['localhost', ...lanAddresses()]) console.log(`  http://${address}:${port}`);
    if (password) console.log(`\nKata sandi admin (hanya tampil sekali): ${password}`);
  });
}
