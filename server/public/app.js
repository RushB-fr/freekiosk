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

const commandLabel = (type) =>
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
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('Server tidak terjangkau. Periksa apakah server masih berjalan di PC.');
  }
  const data = await res.json();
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
  }, batteryIcon(d.battery.level), `${d.battery.level}%${d.battery.charging ? ' mengisi' : ''}`);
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
      pending && el('span', { className: 'pill wait' }, icon('spinner', 'spin'), pending)));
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
  $('stat-total').textContent = devices.length;
  $('stat-online').textContent = devices.length - offline.length;
  $('stat-offline').textContent = offline.length;
  $('stat-pending').textContent = state.pending_commands;
  $('trouble').textContent = [
    offline.length && `${describe(offline)} tidak terhubung.`,
    low.length && `Baterai ${describe(low)} hampir habis.`,
  ].filter(Boolean).join(' ') || (devices.length ? 'Ketuk tablet untuk memilih, lalu pilih aksinya di bawah.' : '');

  renderGroups();
  for (const id of tiles.keys()) if (!devices.some((d) => d.id === id)) tiles.delete(id);
  sync($('devices'), visible().map(tile));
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
      ? await ask({ ...question, body: `${question.body ?? ''} Untuk ${describe(devices)}.`.trim() }) : {};
    if (!params) return;
    act(async () => {
      await api('POST', '/admin/commands', { type, params, device_ids: devices.map((d) => d.id) });
      notice(`${commandLabel(type)}: dijalankan dalam sekitar 30 detik`);
    });
  };
}

// ─── Settings ────────────────────────────────────────────────────────────────

let settingsTargets = [];

/** A tablet cannot reach "localhost": give it the address of this PC on the network. */
function serverUrl() {
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  const host = local && state.addresses[0] ? state.addresses[0] : location.hostname;
  return `http://${host}:${location.port || 80}`;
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
    notice(`Pengaturan diterapkan ke ${describe(settingsTargets)} dalam sekitar 30 detik`);
  });
};

// ─── One tablet ──────────────────────────────────────────────────────────────

function openDetail(id) {
  const d = state.devices.find((x) => x.id === id);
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
  ].filter(([, value]) => value);
  $('detail-info').replaceChildren(...rows.flatMap(([label, value]) =>
    [el('dt', { textContent: label }), el('dd', { textContent: value })]));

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
setInterval(() => {
  if (!$('app').hidden && !document.hidden) poll();
}, 5000);
