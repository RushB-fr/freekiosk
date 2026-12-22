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

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAX_JSON = 4 * 1024 * 1024; // a heartbeat carries the whole app config
const MAX_SCREENSHOT = 25 * 1024 * 1024;
const COMMAND_TTL_MS = 10 * 60_000;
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
  launch_app: { package_name: (v) => (/^[A-Za-z]\w*(\.\w+)+$/.test(v) ? v : undefined) },
};

const boolean = (v) => (typeof v === 'boolean' ? v : undefined);

/** Settings the dashboard may push: field -> [path in the app's config, validator]. */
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

export function createApp({ dataDir, now = Date.now }) {
  const shots = path.join(dataDir, 'screenshots');
  fs.mkdirSync(shots, { recursive: true });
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
    fs.rmSync(path.join(shots, `${id}.png`), { force: true });
  }

  function expireCommands() {
    run(`UPDATE commands SET status = 'expired', finished_at = ?
         WHERE status = 'pending' AND expires_at < ?`, now(), now());
  }

  async function enroll(req) {
    const ip = req.socket.remoteAddress;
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

  async function heartbeat(req, id) {
    authDevice(req, id);
    const body = await readJson(req);
    const device = authDevice(req, id); // re-read: it may have changed while the body arrived
    const reported = Number.isInteger(body.config_version) ? body.config_version : 0;

    if (device.removing) {
      deleteDevice(id);
      return {
        status: 'ok', pending_commands: 0, server_time: iso(now()), sync_action: 'none',
        config: null, sensitive_config: null, config_version: device.config_version,
        force_unenroll: true,
      };
    }

    // body.sensitive_config (MQTT password, REST key...) is deliberately not stored.
    const { battery, network, display, app, system } = body;
    run('UPDATE devices SET last_seen = ?, telemetry = ?, config = ? WHERE id = ?',
      now(),
      // The app omits telemetry when it could not read it: keep the last known values.
      app || system ? JSON.stringify({ battery, network, display, app, system }) : device.telemetry,
      body.config ? JSON.stringify(body.config) : device.config,
      id);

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
      `SELECT * FROM commands WHERE device_id = ? AND status = 'pending' ORDER BY created_at, rowid`, id);
    run(`UPDATE commands SET status = 'sent' WHERE device_id = ? AND status = 'pending'`, id);
    return {
      commands: rows.map((c) => ({
        id: c.id, type: c.type, params: JSON.parse(c.params),
        created_at: iso(c.created_at), expires_at: iso(c.expires_at),
      })),
    };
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
    const ip = req.socket.remoteAddress;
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
      `sid=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_MS / 1000}`);
    return { ok: true };
  }

  function overview() {
    expireCommands();
    return {
      addresses: lanAddresses(),
      pending_commands: get(`SELECT COUNT(*) AS n FROM commands WHERE status = 'pending'`).n,
      devices: all('SELECT * FROM devices ORDER BY created_at, rowid').map((d) => {
        const t = JSON.parse(d.telemetry);
        const config = d.config ? JSON.parse(d.config) : {};
        return {
          id: d.id, name: d.name, group: d.grp,
          online: Boolean(d.last_seen && now() - d.last_seen < ONLINE_MS),
          last_seen: iso(d.last_seen),
          battery: t.battery ?? null,
          ip: t.network?.ip_address ?? null,
          wifi: t.network?.wifi_ssid ?? null,
          screen_on: t.display?.screen_on ?? null,
          url: config.general?.url ?? null,
          kiosk_mode: t.app?.kiosk_mode ?? null,
          device_owner: t.app?.device_owner ?? null,
          model: t.system?.model ?? null,
          app_version: t.system?.app_version ?? null,
          android_version: t.system?.android_version ?? null,
          settings_pending: Boolean(d.pending_config),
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
    return { updated: devices.length };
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
    return { ok: true };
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
    if (at === 'GET /demo') { // stand-in page while the real site is offline
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return fs.readFileSync(path.join(HERE, 'public', 'demo.html'));
    }

    if (at === 'POST /api/v1/devices/enroll/') return enroll(req);
    if ((m = /^POST \/api\/v1\/commands\/([\w-]+)\/result\/$/.exec(at))) return commandResult(req, m[1]);
    if ((m = /^(GET|POST) \/api\/v1\/devices\/([\w-]+)\/(\w+)\/$/.exec(at))) {
      const id = m[2];
      switch (`${m[1]} ${m[3]}`) {
        case 'POST heartbeat': return heartbeat(req, id);
        case 'GET commands': return takeCommands(req, id);
        case 'GET updates': authDevice(req, id); return []; // the app only installs APKs over HTTPS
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
      if (at === 'POST /admin/settings') return pushSettings(req);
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
    if (!Buffer.isBuffer(body)) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      body = JSON.stringify(body);
    }
    res.end(body);
  });
  server.on('close', () => db.close());

  return { server, initialPassword, setPassword };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = createApp({ dataDir: process.env.DATA_DIR ?? path.join(HERE, 'data') });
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
