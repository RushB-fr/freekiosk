/**
 * Watching the tablets: a battery history, and alerts for what needs someone to walk
 * over to a tablet (a dying battery, a tablet gone quiet, a screen on or off against its
 * schedule, an unlocked kiosk, a restart).
 *
 * An alert is a condition with a start and an end, stored in `alerts`. A condition only
 * becomes visible, and is only sent, once it has lasted its `delay`: a charger wiggled
 * back in or a touch outside the schedule passes unnoticed. A restart is a one-off event.
 */

const MINUTE = 60_000;
export const OFFLINE_ALERT_MS = 5 * MINUTE;
const SAMPLE_MS = 5 * MINUTE;
const KEEP_SAMPLES_MS = 8 * 24 * 60 * MINUTE;
const KEEP_ALERTS_MS = 60 * 24 * 60 * MINUTE;
/** A notification that cannot be sent (no internet) is retried this long, then dropped. */
const GIVE_UP_MS = 60 * MINUTE;
const NIGHT = { from: 22 * 60, to: 5 * 60 };

/** What each kind of alert is, as the admin sees it in the dashboard. */
export const KINDS = {
  offline: 'Tablet tidak terhubung',
  battery_critical: 'Baterai hampir habis (10% atau kurang)',
  battery_low: 'Baterai lemah (20% atau kurang)',
  unplugged: 'Charger dicabut lebih dari 10 menit',
  restart: 'Tablet menyala ulang',
  kiosk_open: 'Kunci kiosk terbuka di tablet',
  screen_off_schedule: 'Layar mati di jam jadwal menyala',
  screen_on_schedule: 'Layar menyala di luar jadwal',
  screen_night: 'Layar menyala tengah malam tanpa jadwal',
};

const clock = (ms, offsetMin) => {
  const d = new Date(ms + offsetMin * MINUTE);
  return `${String(d.getUTCHours()).padStart(2, '0')}.${String(d.getUTCMinutes()).padStart(2, '0')}`;
};
const minutes = (t) => {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(t ?? '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/**
 * Whether the app's weekly schedule has the screen on at this moment: the same rule as
 * getDaySessions and shouldScreenBeOnDailySchedule in src/types/screenScheduler.ts.
 */
export function scheduledOn(days, ms, offsetMin) {
  const d = new Date(ms + offsetMin * MINUTE);
  const day = days.find((x) => x.day === d.getUTCDay());
  if (!day) return false;
  const sessions = [];
  if (day.enabled) {
    sessions.push([day.onTime, day.offTime]);
    if (day.enableSession2) sessions.push([day.onTime2, day.offTime2]);
  }
  if (day.enableSession3) sessions.push([day.onTime3, day.offTime3]);
  const now = d.getUTCHours() * 60 + d.getUTCMinutes();
  return sessions.some(([a, b]) => {
    const on = minutes(a);
    const off = minutes(b);
    if (on === null || off === null || on === off) return false;
    return on < off ? now >= on && now < off : now >= on || now < off;
  });
}

/**
 * The conditions a heartbeat shows. `open` holds the kinds already open, for the
 * hysteresis of the battery alerts.
 */
export function conditions({ telemetry: t, config, at, open }) {
  const found = [];
  const add = (kind, level, message, delay = 0) => found.push({ kind, level, message, delay });
  const offset = t.system?.utc_offset_minutes ?? 420;
  const battery = t.battery;

  if (battery && !battery.charging) {
    if (battery.level <= 10) {
      add('battery_critical', 'critical', `Baterai ${battery.level}% dan tidak dicas. Segera colokkan charger.`);
    } else if (battery.level <= 20 || (open.has('battery_low') && battery.level < 25)) {
      add('battery_low', 'warning', `Baterai ${battery.level}% dan tidak dicas.`);
    }
    // Once the battery is low, its own alert says the same and more.
    if (!found.length) add('unplugged', 'warning', `Charger tidak tersambung, baterai ${battery.level}%.`, 10 * MINUTE);
  }

  // Only when the lock is meant to be on: switching it off from the dashboard is not an alert.
  if (t.app?.kiosk_mode === false && config?.security?.kioskEnabled !== false) {
    add('kiosk_open', 'warning', 'Kunci kiosk terbuka, seseorang keluar dari kiosk di tablet.', 10 * MINUTE);
  }

  const screenOn = t.display?.screen_on;
  const schedule = config?.display?.screenScheduler;
  if (typeof screenOn === 'boolean') {
    if (schedule?.enabled && Array.isArray(schedule.dailySchedules)) {
      const shouldBeOn = scheduledOn(schedule.dailySchedules, at, offset);
      if (shouldBeOn && !screenOn) {
        add('screen_off_schedule', 'warning', 'Layar mati padahal jadwalnya menyala.', 10 * MINUTE);
      }
      // Dimming keeps the screen on by design.
      if (!shouldBeOn && screenOn && schedule.sleepMode === 'turn_off') {
        add('screen_on_schedule', 'warning', 'Layar menyala di luar jadwal.', 20 * MINUTE);
      }
    } else if (screenOn) {
      const d = new Date(at + offset * MINUTE);
      const now = d.getUTCHours() * 60 + d.getUTCMinutes();
      if (now >= NIGHT.from || now < NIGHT.to) {
        add('screen_night', 'warning',
          'Layar menyala tengah malam dan jadwal layar tidak aktif.', 30 * MINUTE);
      }
    }
  }
  return found;
}

/** Text for a notification: one line per alert. */
const LEVEL_MARK = { critical: '🔴', warning: '🟠', info: '🔵', ok: '✅' };

export function createMonitor({ get, all, run, now, send, startedAt = now() }) {
  run(`CREATE TABLE IF NOT EXISTS alerts (
         id INTEGER PRIMARY KEY, device_id TEXT NOT NULL, kind TEXT NOT NULL,
         level TEXT NOT NULL, message TEXT NOT NULL, started_at INTEGER NOT NULL,
         ended_at INTEGER, delay_ms INTEGER NOT NULL DEFAULT 0, one_shot INTEGER NOT NULL DEFAULT 0,
         notified INTEGER NOT NULL DEFAULT 0)`);
  run('CREATE INDEX IF NOT EXISTS alerts_open ON alerts(device_id, ended_at)');
  run(`CREATE TABLE IF NOT EXISTS samples (
         device_id TEXT NOT NULL, at INTEGER NOT NULL, battery INTEGER, charging INTEGER,
         screen_on INTEGER)`);
  run('CREATE INDEX IF NOT EXISTS samples_device ON samples(device_id, at)');

  const lastSample = new Map();

  function settings() {
    const raw = get(`SELECT value FROM meta WHERE key = 'notify'`)?.value;
    const s = raw ? JSON.parse(raw) : {};
    return { telegram: s.telegram ?? null, kinds: s.kinds ?? Object.keys(KINDS) };
  }

  const openAlerts = (id) => all('SELECT * FROM alerts WHERE device_id = ? AND ended_at IS NULL', id);

  /** Brings the open alerts of one tablet in line with what is true now. */
  function reconcile(id, found) {
    const open = openAlerts(id);
    for (const c of found) {
      const current = open.find((a) => a.kind === c.kind);
      if (current) {
        if (current.message !== c.message) run('UPDATE alerts SET message = ? WHERE id = ?', c.message, current.id);
      } else {
        run(`INSERT INTO alerts (device_id, kind, level, message, started_at, delay_ms)
             VALUES (?, ?, ?, ?, ?, ?)`, id, c.kind, c.level, c.message, now(), c.delay);
      }
    }
    for (const a of open) {
      if (found.some((c) => c.kind === a.kind)) continue;
      run('UPDATE alerts SET ended_at = ? WHERE id = ?', now(), a.id);
      // Told about the problem, told it is over: only for those worth a second message.
      if (a.notified && (a.kind === 'offline' || a.kind === 'battery_critical')) {
        const d = get('SELECT name, telemetry FROM devices WHERE id = ?', id);
        const battery = d && JSON.parse(d.telemetry).battery;
        const text = a.kind === 'offline'
          ? `Terhubung lagi${battery ? `, baterai ${battery.level}%` : ''}.`
          : `Baterai sudah dicas${battery ? ` (${battery.level}%)` : ''}.`;
        run(`INSERT INTO alerts (device_id, kind, level, message, started_at, ended_at, one_shot)
             VALUES (?, ?, 'ok', ?, ?, ?, 1)`, id, a.kind, text, now(), now());
      }
    }
  }

  /** Called with every heartbeat, after the tablet's row is updated. */
  function observe(id, before, after, config) {
    const at = now();
    const offlineAlert = openAlerts(id).find((a) => a.kind === 'offline');

    const up = after.system?.uptime_seconds;
    const upBefore = before.system?.uptime_seconds;
    if (Number.isFinite(up) && Number.isFinite(upBefore) && up + 60 < upBefore) {
      const last = before.battery;
      const died = offlineAlert && last && !last.charging && last.level <= 15;
      run(`INSERT INTO alerts (device_id, kind, level, message, started_at, ended_at, one_shot)
           VALUES (?, 'restart', 'warning', ?, ?, ?, 1)`, id,
      died ? `Menyala lagi setelah baterai habis (terakhir ${last.level}%).`
        : `Menyala ulang sekitar pukul ${clock(at - up * 1000, after.system?.utc_offset_minutes ?? 420)}.`,
      at, at);
    }

    const open = new Set(openAlerts(id).map((a) => a.kind));
    reconcile(id, conditions({ telemetry: after, config, at, open }));

    const battery = after.battery;
    const screen = after.display?.screen_on;
    const last = lastSample.get(id);
    if (!last || at - last.at >= SAMPLE_MS || last.charging !== battery?.charging || last.screen !== screen) {
      run('INSERT INTO samples VALUES (?, ?, ?, ?, ?)', id, at,
        battery?.level ?? null, battery ? Number(battery.charging) : null,
        typeof screen === 'boolean' ? Number(screen) : null);
      lastSample.set(id, { at, charging: battery?.charging, screen });
    }
    flush();
  }

  /** Every 30 s: tablets gone quiet, notifications due, old rows. */
  function sweep() {
    const at = now();
    // Right after the server itself was down, every tablet looks silent.
    if (at - startedAt >= OFFLINE_ALERT_MS) {
      for (const d of all('SELECT id, last_seen, telemetry FROM devices WHERE removing = 0 AND last_seen IS NOT NULL')) {
        if (at - d.last_seen < OFFLINE_ALERT_MS) continue;
        if (openAlerts(d.id).some((a) => a.kind === 'offline')) continue;
        const t = JSON.parse(d.telemetry);
        const offset = t.system?.utc_offset_minutes ?? 420;
        const b = t.battery;
        const reason = b && !b.charging && b.level <= 15
          ? ` Baterai terakhir ${b.level}%, kemungkinan habis.`
          : ' Periksa listrik dan WiFi-nya.';
        run(`INSERT INTO alerts (device_id, kind, level, message, started_at)
             VALUES (?, 'offline', 'critical', ?, ?)`,
        d.id, `Tidak terhubung sejak pukul ${clock(d.last_seen, offset)}.${reason}`, d.last_seen);
      }
    }
    // A tablet back online closes its offline alert on its next heartbeat; one removed does here.
    for (const a of all(`SELECT a.id FROM alerts a LEFT JOIN devices d ON d.id = a.device_id
                         WHERE a.ended_at IS NULL AND d.id IS NULL`)) {
      run('UPDATE alerts SET ended_at = ?, notified = 1 WHERE id = ?', at, a.id);
    }
    run('DELETE FROM samples WHERE at < ?', at - KEEP_SAMPLES_MS);
    run('DELETE FROM alerts WHERE ended_at IS NOT NULL AND ended_at < ?', at - KEEP_ALERTS_MS);
    flush();
  }

  /** Alerts that are due and not sent yet: open ones past their delay, and one-off events. */
  function due() {
    return all(`SELECT a.*, d.name FROM alerts a JOIN devices d ON d.id = a.device_id
                WHERE a.notified = 0 AND a.started_at + a.delay_ms <= ?
                  AND (a.ended_at IS NULL OR a.one_shot = 1)
                ORDER BY a.started_at, a.id`, now());
  }

  let sending = null;
  let lastError = null;
  function flush() {
    if (sending) return sending;
    const rows = due();
    if (!rows.length) return Promise.resolve();
    const { telegram, kinds } = settings();
    const wanted = rows.filter((a) => kinds.includes(a.kind));
    const markAll = () => {
      for (const a of rows) run('UPDATE alerts SET notified = 1 WHERE id = ?', a.id);
    };
    if (!telegram || !wanted.length) {
      markAll(); // nothing to send them to: the dashboard still shows them
      return Promise.resolve();
    }
    const text = wanted.map((a) => `${LEVEL_MARK[a.level] ?? ''} ${a.name}: ${a.message}`).join('\n');
    sending = send(telegram, text)
      .then(() => { lastError = null; markAll(); })
      .catch((error) => {
        lastError = { at: now(), message: error.message };
        // Kept for the next sweep, but not forever.
        for (const a of rows) if (now() - a.started_at > GIVE_UP_MS) run('UPDATE alerts SET notified = 1 WHERE id = ?', a.id);
      })
      .finally(() => { sending = null; });
    return sending;
  }

  const view = (a) => ({
    id: a.id, device_id: a.device_id, device: a.name, kind: a.kind, level: a.level,
    message: a.message, started_at: new Date(a.started_at).toISOString(),
    ended_at: a.ended_at && !a.one_shot ? new Date(a.ended_at).toISOString() : null,
    event: Boolean(a.one_shot),
  });

  /** For the dashboard: alerts open now, and the recent log. Both only past their delay. */
  function summary() {
    const at = now();
    return {
      open: all(`SELECT a.*, d.name FROM alerts a JOIN devices d ON d.id = a.device_id
                 WHERE a.ended_at IS NULL AND a.started_at + a.delay_ms <= ?
                 ORDER BY CASE a.level WHEN 'critical' THEN 0 ELSE 1 END, a.started_at DESC`, at).map(view),
      recent: all(`SELECT a.*, d.name FROM alerts a JOIN devices d ON d.id = a.device_id
                   WHERE a.started_at + a.delay_ms <= ? AND (a.one_shot = 1 OR a.delay_ms = 0
                     OR a.ended_at IS NULL OR a.ended_at >= a.started_at + a.delay_ms)
                   ORDER BY a.started_at DESC, a.id DESC LIMIT 40`, at).map(view),
      notify_error: lastError && { ...lastError, at: new Date(lastError.at).toISOString() },
    };
  }

  /**
   * Minutes until the battery is empty at the pace of the last few hours, or null when
   * charging or when there is too little to go on.
   */
  function batteryEta(id) {
    const rows = all(`SELECT at, battery, charging FROM samples
                      WHERE device_id = ? AND at >= ? AND battery IS NOT NULL ORDER BY at`,
    id, now() - 3 * 60 * MINUTE);
    let start = 0;
    rows.forEach((r, i) => { if (r.charging) start = i + 1; });
    const discharging = rows.slice(start);
    if (discharging.length < 2) return null;
    const first = discharging[0];
    const last = discharging[discharging.length - 1];
    const drop = first.battery - last.battery;
    const span = last.at - first.at;
    if (drop < 2 || span < 20 * MINUTE) return null;
    return Math.round((last.battery / drop) * span / MINUTE);
  }

  function history(id, hours = 24) {
    return {
      samples: all(`SELECT at, battery, charging, screen_on FROM samples
                    WHERE device_id = ? AND at >= ? ORDER BY at`, id, now() - hours * 60 * MINUTE)
        .map((s) => ({ ...s, at: new Date(s.at).toISOString(), charging: s.charging === null ? null : Boolean(s.charging), screen_on: s.screen_on === null ? null : Boolean(s.screen_on) })),
      alerts: all(`SELECT a.*, d.name FROM alerts a JOIN devices d ON d.id = a.device_id
                   WHERE a.device_id = ? AND a.started_at + a.delay_ms <= ?
                   ORDER BY a.started_at DESC, a.id DESC LIMIT 15`, id, now()).map(view),
    };
  }

  function forget(id) {
    run('DELETE FROM alerts WHERE device_id = ?', id);
    run('DELETE FROM samples WHERE device_id = ?', id);
    lastSample.delete(id);
  }

  return { observe, sweep, flush, summary, batteryEta, history, forget, settings };
}

/** Sends a message through a Telegram bot. */
export async function telegramSend({ token, chat_id }, text) {
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id, text, disable_web_page_preview: true }),
    signal: AbortSignal.timeout(10_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!body.ok) throw new Error(body.description || `Telegram menjawab ${res.status}`);
}

/** The chats that wrote to the bot lately, so the admin does not have to look up an ID. */
export async function telegramChats(token) {
  const res = await fetch(`https://api.telegram.org/bot${token}/getUpdates`, {
    signal: AbortSignal.timeout(10_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!body.ok) throw new Error(body.description || `Telegram menjawab ${res.status}`);
  const chats = new Map();
  for (const u of body.result ?? []) {
    const chat = (u.message ?? u.channel_post ?? u.my_chat_member)?.chat;
    if (chat) chats.set(chat.id, { id: String(chat.id), name: chat.title || [chat.first_name, chat.last_name].filter(Boolean).join(' ') || chat.username || String(chat.id) });
  }
  return [...chats.values()];
}
