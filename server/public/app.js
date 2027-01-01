/* eslint-env browser */
'use strict';

const $ = (id) => document.getElementById(id);
const selected = new Set();
const tiles = new Map(); // device id -> { key, node }, so an unchanged tablet is not redrawn
let state = { devices: [], commands: [], addresses: [] };
let group = '';
let historyFilter = '';

const TOGGLES = {
  keepScreenOn: 'Layar selalu menyala',
  schedulerEnabled: 'Jadwal layar',
  autoReload: 'Muat ulang otomatis',
  autoLaunch: 'Jalan saat tablet dinyalakan',
  allowRemoteScreenshot: 'Izinkan screenshot',
  kioskEnabled: 'Kunci kiosk',
};
const STATUS = {
  pending: 'Menunggu tablet', sent: 'Sedang dijalankan', success: 'Berhasil', error: 'Gagal', expired: 'Tidak terkirim',
};
/** Commands that need something from the admin first. */
const QUESTIONS = {
  toast: {
    title: 'Kirim pesan', ok: 'Kirim pesan',
    fields: [{ name: 'message', label: 'Pesan yang muncul di layar', required: true, maxLength: 300 }],
  },
  speak: {
    title: 'Ucapkan teks', ok: 'Ucapkan teks',
    fields: [{ name: 'text', label: 'Teks yang dibacakan tablet', required: true, maxLength: 500 }],
  },
  launch_app: {
    title: 'Buka aplikasi', ok: 'Buka aplikasi',
    fields: [{ name: 'package_name', label: 'Nama paket aplikasi', placeholder: 'com.android.chrome', required: true }],
  },
  reboot: {
    title: 'Reboot tablet?', ok: 'Reboot tablet', danger: true,
    body: 'Tablet tidak bisa dipakai selama menyala ulang. Perintah ini hanya jalan di tablet dengan Device Owner.',
  },
};

/** Commands sent as they are, with fixed parameters. */
const PRESETS = {
  ring: { seconds: 60 },
};

const commandLabel = (type) => (type === 'install_apk' ? 'Pasang update aplikasi' : null) ??
  document.querySelector(`[data-command="${CSS.escape(type)}"]`)?.textContent.trim() ?? type;
const time = (value) => new Date(value).toLocaleString('id-ID',
  new Date(value).toDateString() === new Date().toDateString()
    ? { hour: '2-digit', minute: '2-digit' }
    : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Build an element. Text always goes through textContent: tablets supply these strings. */
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
}

const SVG = 'http://www.w3.org/2000/svg';
function svg(tag, attributes, ...children) {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children);
  return node;
}
const icon = (name, extra = '') =>
  svg('svg', { class: `i ${extra}`, 'aria-hidden': 'true' }, svg('use', { href: `#i-${name}` }));
const batteryIcon = (level) => svg('svg', { class: 'i', viewBox: '0 0 24 24', 'aria-hidden': 'true' },
  svg('path', { d: 'M4 7h13a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2zM22 11v2' }),
  svg('rect', { x: 4.5, y: 9.5, height: 5, width: Math.max(1, 12 * Math.min(100, level) / 100), rx: 0.5 }));

function notice(message, failed = false) {
  const box = $('notice');
  box.textContent = message;
  box.className = failed ? 'failed' : '';
  // Reopening puts it back on top of a dialog opened in the meantime.
  if (box.matches(':popover-open')) box.hidePopover();
  box.showPopover();
  clearTimeout(notice.timer);
  notice.timer = setTimeout(() => box.hidePopover(), 5000);
}

function showLogin() {
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  $('app').hidden = true;
  $('login').hidden = false;
  $('password').focus();
}

async function api(method, url, body) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: body instanceof File ? { 'Content-Type': 'application/vnd.android.package-archive' }
        : body ? { 'Content-Type': 'application/json' } : {},
      body: body instanceof File ? body : body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('Server tidak terjangkau. Periksa apakah server masih berjalan di PC.');
  }
  const data = await res.json().catch(() => {
    throw new Error(`Server membalas dengan galat ${res.status}`); // a proxy's own error page
  });
  if (res.status === 401 && url !== '/admin/login') showLogin();
  if (!res.ok) throw new Error(data.error ?? 'Terjadi kesalahan di server');
  return data;
}

/** Run an action, show its failure, then refresh. */
async function act(fn) {
  try {
    await fn();
    await refresh();
  } catch (error) {
    notice(error.message, true);
  }
}

/** Ask for confirmation or a few fields. Resolves to the values, or null when cancelled. */
function ask({ title, body = '', fields = [], ok, danger = false }) {
  const dialog = $('ask');
  $('ask-title').textContent = title;
  $('ask-body').textContent = body;
  $('ask-ok').textContent = ok;
  $('ask-ok').className = danger ? 'primary danger' : 'primary';
  const inputs = fields.map(({ label, ...props }) => [label, el('input', props)]);
  $('ask-fields').replaceChildren(...inputs.map(([label, input]) =>
    el('label', { className: 'field' }, label, input)));
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.onclose = () => resolve(dialog.returnValue === 'ok'
      ? Object.fromEntries(inputs.map(([, input]) => [input.name, input.value])) : null);
  });
}

const visible = () => state.devices.filter((d) => !group || d.group === group);
const selectable = () => visible().filter((d) => !d.removing);
const chosen = () => selectable().filter((d) => selected.has(d.id));
const describe = (devices) => (devices.length === 1 ? devices[0].name : `${devices.length} tablet`);

function hostOf(url) {
  try { return new URL(url).host; } catch { return url; }
}

// ─── The tablets ─────────────────────────────────────────────────────────────

function screenContent(d) {
  if (d.screenshot_at && (d.screen_on !== false || !d.online)) {
    return el('img', { src: `/admin/screenshots/${d.id}?t=${d.screenshot_at}`, alt: '' });
  }
  if (!d.last_seen) return 'Menunggu laporan pertama';
  if (!d.online) return 'Tidak terhubung';
  if (d.screen_on === false) return 'Layar mati';
  return d.url ? 'Belum ada screenshot' : 'Belum ada alamat web';
}

function buildTile(d) {
  const tablet = el('button', {
    className: 'tablet',
    disabled: d.removing,
    onclick: () => {
      if (selected.has(d.id)) selected.delete(d.id); else selected.add(d.id);
      updateSelection();
    },
  }, el('span', { className: 'screen' }, screenContent(d)));
  tablet.setAttribute('aria-label', `Pilih ${d.name}`);

  const battery = d.battery && el('span', {
    className: `battery ${d.battery.level <= 20 && !d.battery.charging ? 'bad' : ''}`,
    title: 'Baterai',
  }, batteryIcon(d.battery.level), `${d.battery.level}%${d.battery.charging ? ' mengisi' : ''}`,
  !d.battery.charging && d.battery_eta_min ? el('small', { textContent: ` · habis ${about(d.battery_eta_min)}` }) : null);
  const pending = d.removing ? 'Menunggu dikeluarkan' : d.settings_pending ? 'Pengaturan sedang dikirim' : null;
  const detail = el('button', { className: 'small', textContent: 'Detail', onclick: () => openDetail(d.id) });
  detail.setAttribute('aria-label', `Detail ${d.name}`);

  return el('li', { className: !d.online ? 'offline' : d.screen_on === false ? 'asleep' : '' },
    tablet,
    el('div', { className: 'under' },
      el('div', { className: 'who' },
        el('p', { className: 'name', textContent: d.name }),
        el('p', { className: 'meta', textContent: [d.model, d.url && hostOf(d.url)].filter(Boolean).join(' · ') })),
      detail),
    el('div', { className: 'status' },
      el('span', { className: `pill ${d.online ? 'good' : 'bad'}` },
        el('span', { className: 'dot' }), d.online ? 'Online' : 'Offline'),
      d.online ? battery : d.last_seen ? `sejak ${time(d.last_seen)}` : null,
      pending && el('span', { className: 'pill wait' }, icon('spinner', 'spin'), pending),
      d.lost ? el('span', { className: 'pill bad' }, el('span', { className: 'dot' }), 'Dilaporkan hilang') : null,
      d.alert ? el('span', { className: `pill ${d.alert.level === 'critical' ? 'bad' : 'wait'}`, title: d.alert.message },
        icon(LEVEL[d.alert.level]?.icon ?? 'warning'), SHORT[d.alert.kind] ?? d.alert.kind) : null));
}

function tile(d) {
  const key = JSON.stringify({ ...d, last_seen: d.online ? true : d.last_seen });
  const known = tiles.get(d.id);
  if (known?.key === key) return known.node;
  const node = buildTile(d);
  // Redrawing must not lose the keyboard position.
  const at = known ? [...known.node.querySelectorAll('button')].indexOf(document.activeElement) : -1;
  if (at >= 0) {
    known.node.replaceWith(node);
    node.querySelectorAll('button')[at].focus();
  }
  tiles.set(d.id, { key, node });
  return node;
}

/** Update a list in place: moving a node already in the right spot would drop its focus. */
function sync(list, nodes) {
  nodes.forEach((node, i) => {
    if (list.children[i] !== node) list.insertBefore(node, list.children[i] ?? null);
  });
  while (list.children.length > nodes.length) list.lastElementChild.remove();
}

function updateSelection() {
  const devices = chosen();
  for (const d of state.devices) {
    tiles.get(d.id)?.node.querySelector('.tablet').setAttribute('aria-pressed', selected.has(d.id));
  }
  $('dock').hidden = devices.length === 0;
  $('count').textContent = `${describe(devices)} dipilih`;
  const everything = devices.length > 0 && devices.length === selectable().length;
  $('all').textContent = everything ? 'Batal pilih semua' : 'Pilih semua';
  $('all').hidden = selectable().length < 2;
}

function renderGroups() {
  const names = [...new Set(state.devices.map((d) => d.group).filter(Boolean))].sort();
  if (!names.includes(group)) group = '';
  const buttons = names.length ? ['', ...names] : [];
  const key = JSON.stringify([buttons, group]);
  if ($('groups').dataset.key === key) return;
  $('groups').dataset.key = key;
  $('groups').replaceChildren(...buttons.map((name) => {
    const button = el('button', {
      textContent: name || 'Semua',
      onclick: () => {
        group = name;
        selected.clear();
        render();
        $('groups').querySelector('[aria-pressed=true]').focus();
      },
    });
    button.setAttribute('aria-pressed', name === group);
    return button;
  }));
}

function commandRow(c) {
  const tone = { success: 'good', error: 'bad', expired: 'bad' }[c.status] ?? 'wait';
  return el('li', {},
    el('span', { className: 'type' }, icon(c.type)),
    el('div', { className: 'what' }, commandLabel(c.type),
      el('small', { textContent: `${c.device} · ${time(c.created_at)}` }),
      c.error ? el('small', { className: 'bad', textContent: c.error }) : null),
    el('span', { className: `pill ${tone}` },
      tone === 'wait' ? icon('spinner', 'spin') : null, STATUS[c.status] ?? c.status));
}

function renderHistory() {
  const rows = state.commands.filter((c) => !historyFilter || c.status === historyFilter);
  // Left alone while nothing changed, so the scroll position and the spinners carry on.
  const key = JSON.stringify([rows, historyFilter]);
  if ($('commands').dataset.key === key) return;
  $('commands').dataset.key = key;
  $('commands').replaceChildren(...(rows.length ? rows.map(commandRow) : [el('li', {
    className: 'none',
    textContent: { success: 'Belum ada perintah yang berhasil.', pending: 'Tidak ada perintah yang menunggu.' }[historyFilter]
      ?? 'Perintah yang Anda kirim akan muncul di sini.',
  })]));
}

function render() {
  const { devices } = state;
  const offline = devices.filter((d) => !d.online);
  const low = devices.filter((d) => d.online && d.battery && d.battery.level <= 20 && !d.battery.charging);
  const attention = (state.alerts?.open ?? []).filter((a) => a.kind !== 'offline');
  $('stat-total').textContent = devices.length;
  $('stat-online').textContent = devices.length - offline.length;
  $('stat-offline').textContent = offline.length;
  $('stat-pending').textContent = state.pending_commands;
  $('trouble').textContent = [
    offline.length && `${describe(offline)} tidak terhubung.`,
    low.length && `Baterai ${describe(low)} hampir habis.`,
    !low.length && attention.length && `${attention.length} hal perlu perhatian.`,
  ].filter(Boolean).join(' ') || (devices.length ? 'Ketuk tablet untuk memilih, lalu pilih aksinya di bawah.' : '');

  renderGroups();
  for (const id of tiles.keys()) if (!devices.some((d) => d.id === id)) tiles.delete(id);
  sync($('devices'), visible().map((d) => tile({ ...d, alert: worstAlert(d.id) })));
  renderAlerts();
  renderRelease();
  browserNotify();
  $('empty').hidden = devices.length > 0;
  $('layout').hidden = $('stats').hidden = devices.length === 0;
  renderHistory();
  updateSelection();
}

/** Says whether the figures on screen are current, and since when they are not. */
let updatedAt = null;
function showLive(ok, reason = '') {
  if (ok) updatedAt = new Date();
  const label = ok ? 'Server tersambung' : 'Server terputus';
  $('live').className = `pill ${ok ? 'good' : 'bad'}`;
  $('live').title = `${reason} Data terakhir pukul ${updatedAt?.toLocaleTimeString('id-ID') ?? '-'}`.trim();
  if ($('live-text').textContent !== label) $('live-text').textContent = label;
  if (!ok) $('trouble').textContent = reason;
}

async function refresh() {
  state = await api('GET', '/admin/overview');
  showLive(true);
  $('login').hidden = true;
  $('app').hidden = false;
  render();
}

// ─── Alerts ──────────────────────────────────────────────────────────────────

const LEVEL = {
  critical: { icon: 'critical', label: 'Penting' },
  warning: { icon: 'warning', label: 'Peringatan' },
  ok: { icon: 'ok', label: 'Pulih' },
};
/** The few words a tablet card has room for. */
const SHORT = {
  battery_critical: 'Baterai kritis', battery_low: 'Baterai lemah', unplugged: 'Tidak dicas',
  kiosk_open: 'Kiosk terbuka', screen_off_schedule: 'Layar mati di jam jadwal',
  screen_on_schedule: 'Layar nyala di luar jadwal', screen_night: 'Layar nyala tengah malam',
};
/** Rounded so an estimate does not read more precise than it is. */
function about(min) {
  if (min < 60) return `dalam ±${Math.max(5, Math.round(min / 5) * 5)} menit`;
  const hours = Math.round(min / 30) / 2;
  return `dalam ±${String(hours).replace('.', ',')} jam`;
}
const worstAlert = (id) => (state.alerts?.open ?? []).find((a) => a.device_id === id && a.kind !== 'offline') ?? null;

function alertRow(a, { log = false, name = true } = {}) {
  const level = LEVEL[a.level] ?? LEVEL.warning;
  const when = log
    ? `${time(a.started_at)}${a.ended_at ? ` sampai ${time(a.ended_at)}` : a.event ? '' : ', masih berlangsung'}`
    : `sejak ${time(a.started_at)}`;
  return el('li', { className: `alert lv-${a.level}` },
    el('span', { className: 'mark' }, icon(level.icon), el('span', { className: 'sr', textContent: level.label })),
    el('div', { className: 'what' },
      name ? el('strong', { textContent: a.device }) : null, name ? ' ' : null, a.message,
      el('small', { textContent: when })),
    log ? null : el('button', {
      className: 'small', textContent: 'Detail', ariaLabel: `Detail ${a.device}`, onclick: () => openDetail(a.device_id),
    }));
}

let logOpen = false;
function renderAlerts() {
  const { open = [], recent = [], notify_error: failed = null } = state.alerts ?? {};
  const key = JSON.stringify([open, recent, failed, logOpen]);
  if ($('alerts').dataset.key === key) return;
  $('alerts').dataset.key = key;
  $('alerts').hidden = !open.length && !recent.length;
  $('alert-list').replaceChildren(...(open.length ? open.map((a) => alertRow(a))
    : [el('li', { className: 'none', textContent: 'Tidak ada masalah saat ini.' })]));
  $('alert-log').hidden = !logOpen;
  $('alert-log').replaceChildren(...recent.map((a) => alertRow(a, { log: true })));
  $('alert-log-toggle').setAttribute('aria-expanded', logOpen);
  $('alert-log-toggle').textContent = logOpen ? 'Sembunyikan riwayat' : 'Riwayat peringatan';
  $('notify-error').hidden = !failed;
  if (failed) {
    $('notify-error').textContent =
      `Notifikasi Telegram gagal terkirim pukul ${time(failed.at)}: ${failed.message}. Server mencobanya lagi setiap 30 detik.`;
  }
}
$('alert-log-toggle').onclick = () => { logOpen = !logOpen; renderAlerts(); };

/** Alerts this browser has already shown, so a reload does not show them again. */
const SEEN_KEY = 'kiosk-alerts-seen';
let seen = null;
function browserNotify() {
  const recent = state.alerts?.recent ?? [];
  if (seen === null) {
    const stored = JSON.parse(localStorage.getItem(SEEN_KEY) ?? 'null');
    // The first visit shows nothing: those alerts are on the page already.
    seen = new Set(stored ?? recent.map((a) => a.id));
  }
  const fresh = recent.filter((a) => !seen.has(a.id)).reverse();
  for (const a of fresh) seen.add(a.id);
  localStorage.setItem(SEEN_KEY, JSON.stringify([...seen].slice(-300)));
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  for (const a of fresh.filter((x) => state.notify?.kinds.includes(x.kind)).slice(-3)) {
    const n = new Notification(`${a.device}: ${(LEVEL[a.level] ?? LEVEL.warning).label}`, { body: a.message, tag: `alert-${a.id}` });
    n.onclick = () => { window.focus(); openDetail(a.device_id); };
  }
}

// ─── Notifications ───────────────────────────────────────────────────────────

const notifyForm = $('notify-form');
function notifyFailed(message = '') {
  $('notify-form-error').hidden = !message;
  $('notify-form-error').textContent = message;
}
function browserNotifyState() {
  const supported = 'Notification' in window && window.isSecureContext;
  const granted = supported && Notification.permission === 'granted';
  $('browser-notify-on').hidden = !supported || granted || Notification.permission === 'denied';
  $('browser-notify-state').textContent = !supported
    ? `Browser hanya mengizinkan notifikasi dari alamat aman. Buka dashboard lewat http://localhost:${location.port || 80} di PC server untuk memakainya.`
    : granted ? 'Aktif. Peringatan muncul sebagai notifikasi selama dashboard terbuka di browser ini, juga di tab lain.'
      : Notification.permission === 'denied' ? 'Diblokir di browser ini. Izinkan lewat ikon gembok di samping alamat.'
        : 'Belum aktif.';
}
function openNotify() {
  const n = state.notify;
  notifyForm.reset();
  notifyFailed();
  $('chat-found').hidden = true;
  notifyForm.token.placeholder = n.telegram ? 'Tersimpan. Isi hanya kalau ingin mengganti bot.' : '123456789:AA...';
  notifyForm.token.required = !n.telegram;
  notifyForm.chat_id.value = n.telegram?.chat_id ?? '';
  $('notify-state').textContent = n.telegram
    ? `Telegram aktif, dikirim ke chat ${n.telegram.chat_id}.`
    : 'Telegram belum diatur. Untuk sekarang peringatan hanya tampil di dashboard.';
  $('notify-kinds').replaceChildren(...Object.entries(n.all_kinds).map(([kind, label]) =>
    el('label', { className: 'check' }, el('input', { type: 'checkbox', name: 'kind', value: kind, checked: n.kinds.includes(kind) }), label)));
  $('notify-off').hidden = !n.telegram;
  $('notify-kinds-save').hidden = !n.telegram;
  browserNotifyState();
  $('notify-dialog').showModal();
}
$('open-notify').onclick = () => {
  $('account').open = false;
  openNotify();
};
const chosenKinds = () => [...notifyForm.querySelectorAll('[name=kind]:checked')].map((x) => x.value);

$('find-chats').onclick = async () => {
  notifyFailed();
  try {
    const { chats } = await api('POST', '/admin/notify/chats', { token: notifyForm.token.value.trim() });
    $('chat-options').replaceChildren(...chats.map((c) => el('option', { value: c.id, label: c.name })));
    if (chats.length === 1) notifyForm.chat_id.value = chats[0].id;
    $('chat-found').hidden = false;
    $('chat-found').textContent = chats.length
      ? `Ditemukan: ${chats.map((c) => `${c.name} (${c.id})`).join(', ')}.${chats.length > 1 ? ' Pilih salah satu di kolom chat.' : ''}`
      : 'Belum ada pesan ke bot ini. Kirim pesan apa saja ke bot, lalu tekan Cari chat lagi.';
  } catch (error) {
    notifyFailed(error.message);
  }
};
notifyForm.onsubmit = async (event) => {
  event.preventDefault();
  notifyFailed();
  try {
    state.notify = await api('POST', '/admin/notify', {
      token: notifyForm.token.value.trim() || undefined,
      chat_id: notifyForm.chat_id.value.trim(),
      kinds: chosenKinds(),
      test: true,
    });
    $('notify-dialog').close();
    notice('Tersimpan. Pesan uji sudah dikirim ke Telegram.');
  } catch (error) {
    notifyFailed(error.message);
  }
};
$('notify-kinds-save').onclick = async () => {
  try {
    state.notify = await api('POST', '/admin/notify/kinds', { kinds: chosenKinds() });
    $('notify-dialog').close();
    notice('Pilihan peringatan disimpan');
  } catch (error) {
    notifyFailed(error.message);
  }
};
$('notify-off').onclick = async () => {
  if (!await ask({
    title: 'Berhenti kirim ke Telegram?', ok: 'Berhenti kirim', danger: true,
    body: 'Peringatan tetap tampil di dashboard. Token bot dihapus dari server.',
  })) return;
  act(async () => {
    state.notify = await api('DELETE', '/admin/notify');
    $('notify-dialog').close();
    notice('Notifikasi Telegram dimatikan');
  });
};
$('browser-notify-on').onclick = async () => {
  await Notification.requestPermission();
  browserNotifyState();
};

// ─── Account ─────────────────────────────────────────────────────────────────

$('login').onsubmit = async (event) => {
  event.preventDefault();
  $('login-error').textContent = '';
  try {
    await api('POST', '/admin/login', { password: $('password').value });
    $('password').value = '';
    await refresh();
  } catch (error) {
    $('login-error').textContent = error.message;
  }
};
$('logout').onclick = async () => {
  await api('POST', '/admin/logout').catch(() => {});
  showLogin();
};
$('change-password').onclick = async () => {
  const values = await ask({
    title: 'Ganti kata sandi',
    ok: 'Ganti kata sandi',
    fields: [
      { name: 'current', label: 'Kata sandi lama', type: 'password', autocomplete: 'current-password', required: true },
      { name: 'next', label: 'Kata sandi baru, minimal 8 karakter', type: 'password', autocomplete: 'new-password', minLength: 8, required: true },
    ],
  });
  if (!values) return;
  try {
    await api('POST', '/admin/password', values);
    showLogin();
    notice('Kata sandi diganti. Masuk lagi dengan yang baru.');
  } catch (error) {
    notice(error.message, true);
  }
};

// ─── App updates ─────────────────────────────────────────────────────────────

/** Tablets that can take the uploaded version: silent installs need Device Owner. */
const outdated = () => state.devices.filter((d) =>
  !d.removing && d.device_owner && d.app_version !== state.release?.version_name);

function renderRelease() {
  if (!$('app-dialog').open) return;
  const { release } = state;
  const count = new Map();
  for (const d of state.devices) {
    const label = `${d.app_version ?? 'Versi belum diketahui'}${d.device_owner === false ? ' (bukan Device Owner, pasang manual)' : ''}`;
    count.set(label, [...(count.get(label) ?? []), d.name]);
  }
  $('app-state').textContent = release
    ? `Di server: versi ${release.version_name} (kode ${release.version_code}), ${(release.size / 1e6).toFixed(1)} MB, diunggah ${time(release.uploaded_at)}.`
    : 'Belum ada APK di server.';
  $('app-versions').replaceChildren(...[...count].map(([label, names]) =>
    el('li', { textContent: `${label}: ${names.join(', ')}` })));
  const waiting = release ? outdated() : [];
  $('app-install').hidden = !waiting.length;
  $('app-install').textContent = `Pasang sekarang di ${describe(waiting)}`;
}

function appFailed(message = '') {
  $('app-error').textContent = message;
  $('app-error').hidden = !message;
}

$('open-app').onclick = () => {
  $('app-form').reset();
  $('app-auto').checked = state.release?.auto ?? false;
  appFailed();
  $('app-dialog').showModal();
  renderRelease();
};
$('app-auto').onchange = async () => {
  if (!state.release) return; // sent with the first upload
  const auto = $('app-auto').checked;
  try {
    await api('POST', '/admin/app', { auto });
    notice(auto ? 'Update otomatis aktif' : 'Update otomatis dimatikan');
    await refresh();
  } catch (error) {
    $('app-auto').checked = !auto;
    appFailed(error.message);
  }
};
$('app-form').onsubmit = async (event) => {
  event.preventDefault();
  const file = $('app-file').files[0];
  if (!file) { appFailed('Pilih berkas APK dulu.'); return; }
  const button = $('app-upload');
  button.disabled = true;
  button.textContent = 'Mengunggah…';
  appFailed();
  try {
    const { release } = await api('PUT', '/admin/app', file);
    const auto = $('app-auto').checked;
    if (auto !== release.auto) await api('POST', '/admin/app', { auto });
    $('app-file').value = '';
    await refresh();
    notice(outdated().length
      ? `Versi ${release.version_name} tersimpan di server`
      : `Versi ${release.version_name} tersimpan, tapi sama dengan yang sudah terpasang. Naikkan versinya supaya dianggap update.`);
  } catch (error) {
    appFailed(error.message);
  } finally {
    button.disabled = false;
    button.textContent = 'Unggah APK';
  }
};
$('app-install').onclick = async () => {
  const devices = outdated();
  const ok = await ask({
    title: 'Pasang update sekarang?', ok: 'Pasang sekarang',
    body: `Aplikasi di ${describe(devices)} menutup sebentar lalu terbuka lagi, juga kalau sedang dipakai.`,
  });
  if (!ok) return;
  act(async () => {
    const { sent, skipped } = await api('POST', '/admin/app/install', { device_ids: devices.map((d) => d.id) });
    notice(`Update dikirim ke ${sent} tablet${skipped ? `, ${skipped} dilewati` : ''}. Hasilnya muncul di Riwayat perintah.`);
  });
};

// ─── Actions on the selected tablets ─────────────────────────────────────────

$('all').onclick = () => {
  const everything = chosen().length === selectable().length;
  for (const d of selectable()) if (everything) selected.delete(d.id); else selected.add(d.id);
  updateSelection();
};
$('clear').onclick = () => { selected.clear(); updateSelection(); };
for (const button of document.querySelectorAll('[data-filter]')) {
  button.onclick = () => {
    historyFilter = button.dataset.filter;
    for (const b of document.querySelectorAll('[data-filter]')) b.setAttribute('aria-pressed', b === button);
    renderHistory();
  };
}

/** The account and "Lainnya" menus close on a choice, a click elsewhere, or Escape. */
const menus = [...document.querySelectorAll('.menu')];
document.addEventListener('click', (event) => {
  for (const menu of menus) {
    if (!menu.contains(event.target) || event.target.closest('button')) menu.open = false;
  }
});
document.addEventListener('keydown', (event) => {
  const menu = menus.find((m) => m.open);
  if (event.key === 'Escape' && menu) {
    menu.open = false;
    menu.querySelector('summary').focus();
  }
});

for (const button of document.querySelectorAll('[data-command]')) {
  button.onclick = async () => {
    const type = button.dataset.command;
    const devices = chosen();
    const question = QUESTIONS[type];
    const params = question
      ? await ask({ ...question, body: `${question.body ?? ''} Untuk ${describe(devices)}.`.trim() })
      : PRESETS[type] ?? {};
    if (!params) return;
    act(async () => {
      await api('POST', '/admin/commands', { type, params, device_ids: devices.map((d) => d.id) });
      notice(type === 'ring'
        ? 'Bunyikan: dikirim. Tablet berbunyi keras selama 1 menit, hentikan lewat Lainnya, Hentikan bunyi'
        : `${commandLabel(type)}: dikirim, biasanya sampai dalam beberapa detik`);
    });
  };
}

// ─── Settings ────────────────────────────────────────────────────────────────

let settingsTargets = [];

/** A tablet cannot reach "localhost": give it the address of this PC on the network. */
function serverUrl() {
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  return local && state.addresses[0]
    ? `http://${state.addresses[0]}:${location.port || 80}` : location.origin;
}

for (const [name, label] of Object.entries(TOGGLES)) {
  const row = el('fieldset', {},
    el('span', { textContent: label }),
    el('div', { className: 'choice' }, ...[['', 'Biarkan'], ['true', 'Aktif'], ['false', 'Nonaktif']].map(
      ([value, text]) => el('label', {},
        el('input', { type: 'radio', name, value, defaultChecked: value === '' }), text))));
  row.setAttribute('aria-label', label);
  $('toggles').append(row);
}

function syncBrightness() {
  $('brightness-row').hidden = !$('change-brightness').checked;
  $('brightness-value').textContent = `${$('settings-form').brightness.value}%`;
}
$('change-brightness').onchange = syncBrightness;
$('settings-form').brightness.oninput = syncBrightness;
$('use-demo').onclick = () => { $('settings-form').url.value = `${serverUrl()}/demo`; };

$('settings').onclick = () => {
  settingsTargets = chosen();
  $('settings-form').reset();
  syncBrightness();
  const [only] = settingsTargets;
  $('settings-target').textContent = settingsTargets.length === 1
    ? `${only.name}${only.url ? `, sekarang menampilkan ${only.url}` : ''}`
    : `Diterapkan ke ${settingsTargets.length} tablet sekaligus`;
  $('settings-dialog').showModal();
};
$('settings-form').onsubmit = async (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  const settings = {};
  if (form.get('url')) settings.url = form.get('url');
  if ($('change-brightness').checked) settings.brightness = Number(form.get('brightness')) / 100;
  for (const name of Object.keys(TOGGLES)) {
    if (form.get(name)) settings[name] = form.get(name) === 'true';
  }
  if (!Object.keys(settings).length && !form.get('pin')) {
    notice('Belum ada pengaturan yang diubah', true);
    return;
  }
  if (settings.kioskEnabled && !await ask({
    title: 'Kunci tablet di FreeKiosk?',
    body: 'Untuk membukanya lagi diperlukan PIN FreeKiosk. Pastikan Anda tahu PIN tablet ini, atau isi PIN baru sekarang.',
    ok: 'Kunci tablet',
  })) return;
  act(async () => {
    await api('POST', '/admin/settings',
      { settings, pin: form.get('pin'), device_ids: settingsTargets.map((d) => d.id) });
    $('settings-dialog').close();
    notice(`Pengaturan diterapkan ke ${describe(settingsTargets)}, biasanya dalam beberapa detik`);
  });
};

// ─── Screen schedule ─────────────────────────────────────────────────────────

const DAY_NAMES = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const WEEK = [1, 2, 3, 4, 5, 6, 0]; // shown Monday first
/** The app's own defaults (src/types/screenScheduler.ts), for a tablet that has not reported one. */
const DEFAULT_DAYS = WEEK.map((day) => ({
  day,
  enabled: day >= 1 && day <= 5,
  onTime: day >= 1 && day <= 5 ? '05:30' : '06:30',
  offTime: day >= 1 && day <= 5 ? '08:30' : day === 6 ? '13:00' : '16:00',
  enableSession2: day >= 1 && day <= 5,
  onTime2: day === 5 ? '11:30' : day >= 1 && day <= 4 ? '14:45' : '14:00',
  offTime2: day === 5 ? '15:30' : '17:00',
  enableSession3: true, onTime3: '00:00', offTime3: '00:05',
}));
let scheduleTargets = [];
let scheduleBase = [];

const timeInput = (name, label) => el('input', { type: 'time', name, required: true, ariaLabel: label });
for (const day of WEEK) {
  const name = DAY_NAMES[day];
  $('days').append(el('div', { className: 'day' },
    el('b', { textContent: name }),
    el('label', { className: 'check' }, el('input', { type: 'checkbox', name: `on-${day}` }), 'Menyala'),
    el('div', { className: 'span s1' },
      timeInput(`on1-${day}`, `${name}, sesi 1 menyala`), '–', timeInput(`off1-${day}`, `${name}, sesi 1 mati`)),
    el('label', { className: 'check s2' }, el('input', { type: 'checkbox', name: `s2-${day}` }), 'Sesi 2'),
    el('div', { className: 'span s2' },
      timeInput(`on2-${day}`, `${name}, sesi 2 menyala`), '–', timeInput(`off2-${day}`, `${name}, sesi 2 mati`))));
}

/** Times of a day that is off, or of a session that is off, are kept but not edited or checked. */
function syncDays() {
  const f = $('schedule-form');
  for (const day of WEEK) {
    const on = f[`on-${day}`].checked;
    const s2 = on && f[`s2-${day}`].checked;
    f[`s2-${day}`].disabled = !on;
    for (const n of ['on1', 'off1']) f[`${n}-${day}`].disabled = !on;
    for (const n of ['on2', 'off2']) f[`${n}-${day}`].disabled = !s2;
  }
}
$('schedule-form').onchange = syncDays;

function openSchedule() {
  scheduleTargets = chosen();
  const source = scheduleTargets.find((d) => d.schedule?.days?.length === 7);
  const s = source?.schedule ?? { enabled: false, sleepMode: 'dim', wakeOnTouch: true };
  scheduleBase = source ? s.days : DEFAULT_DAYS;
  const f = $('schedule-form');
  f.reset();
  f.enabled.checked = s.enabled;
  f.wakeOnTouch.checked = s.wakeOnTouch;
  f.sleepMode.value = s.sleepMode === 'turn_off' ? 'turn_off' : 'dim';
  f.midnight.checked = scheduleBase.some((d) => d.enableSession3);
  for (const day of WEEK) {
    const d = scheduleBase.find((x) => x.day === day) ?? DEFAULT_DAYS.find((x) => x.day === day);
    f[`on-${day}`].checked = d.enabled;
    f[`s2-${day}`].checked = Boolean(d.enableSession2);
    f[`on1-${day}`].value = d.onTime;
    f[`off1-${day}`].value = d.offTime;
    f[`on2-${day}`].value = d.onTime2 ?? '14:00';
    f[`off2-${day}`].value = d.offTime2 ?? '17:00';
  }
  syncDays();
  $('schedule-error').hidden = true;
  const differs = scheduleTargets.length > 1 && source;
  $('schedule-target').textContent = (scheduleTargets.length === 1
    ? `${scheduleTargets[0].name}`
    : `Diterapkan ke ${scheduleTargets.length} tablet sekaligus`)
    + (differs ? `. Isian diambil dari jadwal ${source.name}.` : source ? '' : '. Belum ada jadwal dari tablet, isian memakai jadwal bawaan.');
  $('schedule-dialog').showModal();
}
$('schedule').onclick = openSchedule;
$('open-schedule').onclick = () => { $('settings-dialog').close(); openSchedule(); };

$('schedule-form').onsubmit = (event) => {
  event.preventDefault();
  const f = event.target;
  const problems = [];
  const days = WEEK.map((day) => {
    const base = scheduleBase.find((x) => x.day === day) ?? {};
    const d = {
      day,
      enabled: f[`on-${day}`].checked,
      onTime: f[`on1-${day}`].value, offTime: f[`off1-${day}`].value,
      enableSession2: f[`s2-${day}`].checked,
      onTime2: f[`on2-${day}`].value, offTime2: f[`off2-${day}`].value,
      enableSession3: f.midnight.checked,
      onTime3: base.onTime3 ?? '00:00', offTime3: base.offTime3 ?? '00:05',
    };
    if (d.enabled && d.onTime === d.offTime) problems.push(`${DAY_NAMES[day]} sesi 1`);
    if (d.enabled && d.enableSession2 && d.onTime2 === d.offTime2) problems.push(`${DAY_NAMES[day]} sesi 2`);
    return d;
  });
  if (problems.length) {
    $('schedule-error').textContent = `Jam menyala dan mati tidak boleh sama: ${problems.join(', ')}.`;
    $('schedule-error').hidden = false;
    return;
  }
  act(async () => {
    await api('POST', '/admin/settings', {
      settings: {
        schedulerEnabled: f.enabled.checked,
        scheduleDays: days,
        scheduleSleepMode: f.sleepMode.value,
        scheduleWakeOnTouch: f.wakeOnTouch.checked,
      },
      device_ids: scheduleTargets.map((d) => d.id),
    });
    $('schedule-dialog').close();
    notice(`Jadwal layar diterapkan ke ${describe(scheduleTargets)}, biasanya dalam beberapa detik`);
  });
};

// ─── One tablet ──────────────────────────────────────────────────────────────

const LOST_MESSAGE =
  'Tablet ini milik sekolah dan sedang dilaporkan hilang. Jika Anda menemukannya, harap serahkan ke bagian Tata Usaha.';

/** Where the tablet last was, as a link to the map, with how precise and how old. */
function locationLink(l) {
  const at = `${l.latitude.toFixed(5)}, ${l.longitude.toFixed(5)}`;
  return el('span', {},
    el('a', {
      href: `https://www.openstreetmap.org/?mlat=${l.latitude}&mlon=${l.longitude}#map=18/${l.latitude}/${l.longitude}`,
      target: '_blank', rel: 'noopener', textContent: at,
    }),
    ` (±${Math.round(l.accuracy)} m, ${time(l.time)})`);
}

// ─── Battery history ─────────────────────────────────────────────────────────

const HOUR = 3600_000;
const GAP_MS = 12 * 60_000; // longer than two missed samples: the tablet was not reporting
const clockText = (ms) => new Date(ms).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });

/** Battery level over 24 hours: one line, broken where the tablet was not reporting. */
function drawBattery(plot, samples) {
  const W = Math.max(280, plot.clientWidth || 500);
  const H = 160;
  const m = { top: 10, right: 44, bottom: 30, left: 40 };
  const end = Date.now();
  const start = end - 24 * HOUR;
  const points = samples.filter((p) => p.battery !== null).map((p) => ({ ...p, t: Date.parse(p.at) }));
  const x = (t) => m.left + (t - start) / (end - start) * (W - m.left - m.right);
  const y = (v) => m.top + (100 - v) / 100 * (H - m.top - m.bottom);
  const base = H - m.bottom;

  const nodes = [];
  for (const v of [0, 50, 100]) {
    nodes.push(svg('line', { class: 'grid', x1: m.left, x2: W - m.right, y1: y(v), y2: y(v) }),
      svg('text', { class: 'tick', x: m.left - 8, y: y(v) + 4, 'text-anchor': 'end' }, `${v}%`));
  }
  nodes.push(svg('line', { class: 'threshold', x1: m.left, x2: W - m.right, y1: y(20), y2: y(20) }),
    svg('text', { class: 'tick', x: m.left - 8, y: y(20) + 4, 'text-anchor': 'end' }, '20%'));
  // Time ticks every 6 hours, on the hour.
  const first = new Date(start);
  first.setMinutes(0, 0, 0);
  for (let t = first.getTime() + HOUR; t < end; t += HOUR) {
    if (new Date(t).getHours() % 6) continue;
    nodes.push(svg('text', { class: 'tick', x: x(t), y: H - 10, 'text-anchor': 'middle' }, clockText(t)));
  }

  // Not reporting: shaded. Charging: a strip under the axis.
  const spans = [];
  points.forEach((p, i) => {
    const next = points[i + 1]?.t ?? end;
    if (next - p.t > GAP_MS) spans.push(['gap', p.t + GAP_MS / 2, next]);
    else if (p.charging) spans.push(['charging', p.t, next]);
  });
  for (const [kind, a, b] of spans) {
    const from = x(Math.max(a, start));
    const width = Math.max(1, x(b) - from);
    nodes.push(kind === 'gap'
      ? svg('rect', { class: 'gap', x: from, y: m.top, width, height: base - m.top })
      : svg('rect', { class: 'charging', x: from, y: base + 3, width, height: 4, rx: 1 }));
  }

  let path = '';
  points.forEach((p, i) => {
    const broken = i === 0 || p.t - points[i - 1].t > GAP_MS;
    path += `${broken ? 'M' : 'L'}${x(p.t).toFixed(1)},${y(p.battery).toFixed(1)}`;
  });
  nodes.push(svg('path', { class: 'line', d: path }));
  const last = points.at(-1);
  if (last) {
    nodes.push(svg('circle', { class: 'end', cx: x(last.t), cy: y(last.battery), r: 4 }),
      svg('text', { class: 'value', x: x(last.t) + 8, y: y(last.battery) + 4 }, `${last.battery}%`));
  }

  // Hover: a crosshair on the nearest reading, and what it was.
  const cross = svg('line', { class: 'cross', y1: m.top, y2: base, visibility: 'hidden' });
  const dot = svg('circle', { class: 'end', r: 4, visibility: 'hidden' });
  const hit = svg('rect', { class: 'hit', x: m.left, y: 0, width: W - m.left - m.right, height: H });
  nodes.push(cross, dot, hit);
  const chart = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img',
    'aria-label': last ? `Grafik baterai 24 jam, sekarang ${last.battery}%` : 'Belum ada catatan baterai' }, ...nodes);
  const tip = el('div', { className: 'tip', hidden: true });
  hit.onpointermove = (event) => {
    if (!points.length) return;
    const box = chart.getBoundingClientRect();
    const t = start + ((event.clientX - box.left) * (W / box.width) - m.left) / (W - m.left - m.right) * (end - start);
    const p = points.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
    for (const [node, attrs] of [[cross, { x1: x(p.t), x2: x(p.t) }], [dot, { cx: x(p.t), cy: y(p.battery) }]]) {
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
      node.setAttribute('visibility', 'visible');
    }
    tip.hidden = false;
    tip.textContent = `${clockText(p.t)}: ${p.battery}%, ${p.charging ? 'dicas' : 'tidak dicas'}${p.screen_on === null ? '' : p.screen_on ? ', layar nyala' : ', layar mati'}`;
    const left = x(p.t) * (box.width / W);
    tip.style.left = `${Math.min(Math.max(left, 80), box.width - 80)}px`;
  };
  hit.onpointerleave = () => {
    cross.setAttribute('visibility', 'hidden');
    dot.setAttribute('visibility', 'hidden');
    tip.hidden = true;
  };

  // The same readings as a table, one per hour, for whoever cannot use the chart.
  const hourly = new Map();
  for (const p of points) hourly.set(new Date(p.t).getHours() + new Date(p.t).toDateString(), p);
  const table = el('details', { className: 'table-view' }, el('summary', { textContent: 'Lihat angkanya' }),
    el('table', {},
      el('thead', {}, el('tr', {}, ...['Pukul', 'Baterai', 'Dicas', 'Layar'].map((h) => el('th', { textContent: h })))),
      el('tbody', {}, ...[...hourly.values()].reverse().map((p) => el('tr', {},
        el('td', { textContent: clockText(p.t) }), el('td', { textContent: `${p.battery}%` }),
        el('td', { textContent: p.charging ? 'Ya' : 'Tidak' }),
        el('td', { textContent: p.screen_on === null ? '-' : p.screen_on ? 'Nyala' : 'Mati' }))))));
  plot.replaceChildren(chart, tip, table);
}

let detailId = null;
async function loadHistory(d) {
  $('battery-chart').hidden = true;
  $('detail-events').hidden = true;
  let history;
  try {
    history = await api('GET', `/admin/devices/${d.id}/history`);
  } catch {
    return; // the rest of the dialog stands on its own
  }
  if (detailId !== d.id || !$('detail').open) return;
  if (d.battery && history.samples.length) {
    $('battery-chart').hidden = false;
    $('battery-eta').textContent = d.battery.charging ? 'Sedang dicas'
      : d.battery_eta_min ? `Habis ${about(d.battery_eta_min)}, sekitar pukul ${clockText(Date.now() + d.battery_eta_min * 60_000)}`
        : '';
    drawBattery($('battery-chart').querySelector('.plot'), history.samples);
  }
  $('detail-events').hidden = !history.alerts.length;
  $('detail-events').querySelector('ol').replaceChildren(
    ...history.alerts.map((a) => alertRow(a, { log: true, name: false })));
}

function openDetail(id) {
  const d = state.devices.find((x) => x.id === id);
  if (!d) return;
  detailId = id;
  const yesNo = (v) => (v === null ? 'Belum diketahui' : v ? 'Ya' : 'Tidak');
  $('detail-title').textContent = d.name;
  $('detail-shot').hidden = !d.screenshot_at;
  if (d.screenshot_at) $('detail-shot').src = `/admin/screenshots/${d.id}?t=${d.screenshot_at}`;
  const rows = [
    ['Grup', d.group],
    ['Laporan terakhir', d.last_seen ? time(d.last_seen) : 'Belum pernah'],
    ['Screenshot diambil', d.screenshot_at && time(d.screenshot_at)],
    ['Alamat web', d.url],
    ['Terkunci kiosk', yesNo(d.kiosk_mode)],
    ['Device Owner', yesNo(d.device_owner)],
    ['WiFi', d.wifi],
    ['Alamat IP', d.ip],
    ['Model', d.model],
    ['Android', d.android_version],
    ['Versi FreeKiosk', d.app_version],
    ['Paksa kunci', d.enforce_kiosk ? 'Aktif: kunci dinyalakan lagi kalau dimatikan di tablet' : null],
    ['Lokasi terakhir', d.location && locationLink(d.location)],
  ].filter(([, value]) => value);
  $('detail-info').replaceChildren(...rows.flatMap(([label, value]) =>
    [el('dt', { textContent: label }), el('dd', {}, value)]));

  $('detail-enforce').textContent = d.enforce_kiosk ? 'Lepas paksa kunci' : 'Paksa kunci';
  $('detail-ring').onclick = () => act(async () => {
    await api('POST', '/admin/commands', { type: 'ring', params: PRESETS.ring, device_ids: [id] });
    notice(`${d.name} berbunyi selama 1 menit`);
  });

  $('detail-enforce').onclick = async () => {
    const on = !d.enforce_kiosk;
    if (on && !await ask({
      title: `Paksa kunci ${d.name}?`,
      body: 'Kunci kiosk dinyalakan sekarang, dan setiap kali dimatikan di tablet, server menyalakannya lagi dalam beberapa detik.',
      ok: 'Paksa kunci',
    })) return;
    act(async () => {
      await api('POST', `/admin/devices/${id}/enforce`, { on });
      $('detail').close();
      notice(on ? `${d.name} dipaksa terkunci` : `Paksa kunci ${d.name} dilepas, kunci kiosk tetap seperti sekarang`);
    });
  };

  $('detail-lost').textContent = d.lost ? 'Tablet sudah ditemukan' : 'Laporkan hilang';
  $('detail-lost').className = d.lost ? '' : 'danger';
  $('detail-lost').onclick = async () => {
    if (d.lost) {
      act(async () => {
        await api('DELETE', `/admin/devices/${id}/lost`);
        $('detail').close();
        notice(`${d.name} kembali ke pengaturan sebelumnya. Kunci kiosk tetap aktif.`);
      });
      return;
    }
    const values = await ask({
      title: `Laporkan ${d.name} hilang?`,
      body: 'Tablet dikunci pada halaman merah berisi pesan ini, layar dibuat paling terang dan selalu menyala, dan pesannya diucapkan setiap 2 menit selama tablet tersambung ke server.',
      ok: 'Laporkan hilang',
      danger: true,
      fields: [{ name: 'message', label: 'Pesan di layar tablet', value: d.lost_message || LOST_MESSAGE, maxLength: 300, required: true }],
    });
    if (!values) return;
    act(async () => {
      await api('POST', `/admin/devices/${id}/lost`, values);
      $('detail').close();
      notice(`${d.name} dilaporkan hilang`);
    });
  };

  $('detail-rename').onclick = async () => {
    const values = await ask({
      title: 'Ubah nama dan grup',
      ok: 'Simpan',
      fields: [
        { name: 'name', label: 'Nama tablet', value: d.name, maxLength: 60, required: true },
        { name: 'group', label: 'Grup, boleh kosong', value: d.group, maxLength: 60 },
      ],
    });
    if (!values) return;
    act(async () => {
      await api('PUT', `/admin/devices/${id}`, values);
      $('detail').close();
    });
  };
  const label = d.removing ? 'Hapus sekarang' : 'Keluarkan tablet';
  $('detail-remove').textContent = label;
  $('detail-remove').onclick = async () => {
    const sure = await ask({
      title: `${label}?`,
      body: d.removing
        ? `${d.name} langsung hilang dari daftar tanpa diberi tahu. Pakai ini hanya kalau tabletnya rusak atau hilang.`
        : `Saat ${d.name} terhubung lagi, semua pengaturan FreeKiosk di dalamnya dihapus, termasuk PIN.`,
      ok: label,
      danger: true,
    });
    if (!sure) return;
    act(async () => {
      await api('DELETE', `/admin/devices/${id}${d.removing ? '?force=1' : ''}`);
      $('detail').close();
    });
  };
  $('detail').showModal();
  loadHistory(d);
}

// ─── Add a tablet ────────────────────────────────────────────────────────────

$('add').onclick = $('add-first').onclick = () => {
  $('token-form').reset();
  $('token-form').hidden = false;
  $('token-result').hidden = true;
  $('add-dialog').showModal();
};
$('token-form').onsubmit = (event) => {
  event.preventDefault();
  act(async () => {
    const { token } = await api('POST', '/admin/tokens',
      { uses: Number($('uses').value), group: $('token-group').value });
    const url = serverUrl();
    $('t-url').textContent = url;
    $('t-token').textContent = token;
    $('t-adb').textContent =
      `adb shell am start -n com.freekiosk/.MainActivity --es pin "1234" --es cloud_url "${url}" --es cloud_token "${token}"`;
    $('token-form').hidden = true;
    $('token-result').hidden = false;
  });
};
for (const button of document.querySelectorAll('[data-copy]')) {
  button.onclick = () => {
    // navigator.clipboard is unavailable over plain HTTP, except on localhost.
    getSelection().selectAllChildren($(button.dataset.copy));
    notice(document.execCommand('copy') ? 'Disalin' : 'Teks sudah disorot, tekan Ctrl+C untuk menyalin');
  };
}
for (const button of document.querySelectorAll('[data-close]')) {
  button.onclick = () => button.closest('dialog').close();
}

const poll = () => refresh().catch((error) => {
  if (!$('app').hidden) showLive(false, error.message);
});
poll();
let ticks = 0;
setInterval(() => {
  ticks += 1;
  // A tab in the background still checks every 30 s, for the browser notifications.
  if (!$('app').hidden && (!document.hidden || ticks % 6 === 0)) poll();
}, 5000);
