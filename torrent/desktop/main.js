// Open Player Torrent for Windows, Mac and Linux.
// The window shows the shared download screen (../web). Downloading is done here, in the main
// process, by WebTorrent. Each download is known by its info hash. The list is saved in the
// app's data folder so it comes back after a restart; finished files go to Downloads/OpenPlayer Torrent.
'use strict';
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

const SAVE = path.join(app.getPath('downloads'), 'OpenPlayer Torrent');
const DATA = app.getPath('userData');
const LIST = path.join(DATA, 'downloads.json');
const TORRENTS = path.join(DATA, 'torrents');
const MEDIA = /\.(mp4|m4v|mkv|webm|mov|avi|flv|ts|m2ts|mts|mpg|mpeg|vob|wmv|3gp|ogv|mp3|m4a|aac|flac|wav|ogg|opus|ac3|dts|wma)$/i;

let client = null;        // WebTorrent, loaded on start (it's an ES module)
let win = null;
const entries = new Map(); // hash → { hash, magnet, name, paused, done, error, files: [{name, path, length}] }
const pending = [];        // links/files opened before the window was ready

/* ---------------- helpers ---------------- */

function magnetHash(link) {
  const m = /xt=urn:btih:([a-z0-9]+)/i.exec(link);
  if (!m) return null;
  const h = m[1];
  if (/^[0-9a-f]{40}$/i.test(h)) return h.toLowerCase();
  if (h.length === 32) {
    const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, buf = 0; const out = [];
    for (const c of h.toUpperCase()) { const v = A.indexOf(c); if (v < 0) return null; buf = (buf << 5) | v; bits += 5; if (bits >= 8) { out.push((buf >> (bits - 8)) & 255); bits -= 8; } }
    return Buffer.from(out).toString('hex');
  }
  return null;
}
function magnetName(link) { try { return decodeURIComponent((/[?&]dn=([^&]+)/.exec(link) || [])[1] || '').replace(/\+/g, ' '); } catch { return ''; } }

// SHA-1 of the bencoded "info" dictionary = the torrent's info hash.
function infoHash(buf) {
  let p = 0;
  const str = () => { const c = buf.indexOf(0x3a, p); const n = Number(buf.toString('latin1', p, c)); const s = buf.subarray(c + 1, c + 1 + n); p = c + 1 + n; return s; };
  const skip = () => {
    const c = buf[p];
    if (c === 0x69) { p = buf.indexOf(0x65, p) + 1; }
    else if (c === 0x6c || c === 0x64) { p++; while (buf[p] !== 0x65) { if (c === 0x64) str(); skip(); } p++; }
    else str();
  };
  try {
    if (buf[0] !== 0x64) return null;
    p = 1;
    while (p < buf.length && buf[p] !== 0x65) {
      const key = str().toString(); const start = p; skip();
      if (key === 'info') return crypto.createHash('sha1').update(buf.subarray(start, p)).digest('hex');
    }
  } catch { }
  return null;
}

const ok = () => ({ ok: true });
const fail = error => ({ ok: false, error });

function save() {
  const list = [...entries.values()].map(({ hash, magnet, name, paused, done, files }) => ({ hash, magnet, name, paused, done, files }));
  try { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(LIST, JSON.stringify(list)); } catch { }
}

/* ---------------- engine ---------------- */

function start(e) {
  if (!client || e.paused || e.done || client.get(e.hash)) return;
  const tf = path.join(TORRENTS, e.hash + '.torrent');
  const id = fs.existsSync(tf) ? fs.readFileSync(tf) : e.magnet;
  e.error = null;
  try {
    const t = client.add(id, { path: SAVE });
    t.on('error', err => { e.error = String(err && err.message || err); });
    t.on('metadata', () => {
      e.name = t.name || e.name;
      e.files = t.files.map(f => ({ name: f.name, path: f.path, length: f.length }));
      try { if (t.torrentFile && !fs.existsSync(tf)) { fs.mkdirSync(TORRENTS, { recursive: true }); fs.writeFileSync(tf, t.torrentFile); } } catch { }
      save();
    });
    t.on('done', () => {
      e.done = true; save();
      // Stop sharing once finished, like the Android app.
      setTimeout(() => { try { t.destroy(); } catch { } }, 1500);
      if (win && !win.isFocused()) win.flashFrame(true);
    });
  } catch (err) { e.error = 'Couldn’t start: ' + (err && err.message || err); }
}

function addLink(text) {
  const link = String(text || '').trim();
  if (!/^magnet:/i.test(link)) return fail('That isn’t a magnet link. It should start with “magnet:”.');
  const hash = magnetHash(link);
  if (!hash) return fail('This magnet link has no valid info hash.');
  if (entries.has(hash)) return fail('That download is already in the list.');
  const e = { hash, magnet: link, name: magnetName(link), paused: false, done: false, files: [] };
  entries.set(hash, e); start(e); save();
  return ok();
}

function addTorrent(buf) {
  const hash = infoHash(buf);
  if (!hash) return fail('That file isn’t a valid .torrent file.');
  if (entries.has(hash)) return fail('That download is already in the list.');
  fs.mkdirSync(TORRENTS, { recursive: true });
  fs.writeFileSync(path.join(TORRENTS, hash + '.torrent'), buf);
  const e = { hash, magnet: 'magnet:?xt=urn:btih:' + hash, name: '', paused: false, done: false, files: [] };
  entries.set(hash, e); start(e); save();
  return ok();
}

function list() {
  return [...entries.values()].map(e => {
    const t = client && client.get(e.hash);
    const base = { id: e.hash, name: e.name, error: e.error };
    const files = (t && t.files && t.files.length ? t.files.map((f, i) => ({ i, name: f.name, size: f.length, progress: f.progress, video: MEDIA.test(f.name) }))
      : (e.files || []).map((f, i) => ({ i, name: f.name, size: f.length, progress: e.done ? 1 : 0, video: MEDIA.test(f.name) })));
    const size = files.reduce((s, f) => s + f.size, 0);
    if (e.done) return { ...base, state: 'done', progress: 1, size, files };
    if (e.error && !t) return { ...base, state: 'error', progress: 0, size, files };
    if (e.paused || !t) {
      const have = files.reduce((s, f) => s + f.size * (f.progress || 0), 0);
      return { ...base, state: 'paused', progress: size ? have / size : 0, size, files };
    }
    return {
      ...base, state: t.ready ? 'downloading' : 'meta', progress: t.progress || 0, size: t.length || size,
      down: t.downloadSpeed || 0, up: t.uploadSpeed || 0, peers: t.numPeers || 0,
      eta: t.timeRemaining && isFinite(t.timeRemaining) ? t.timeRemaining / 1000 : 0, files,
    };
  });
}

async function destroyTorrent(hash, destroyStore) {
  const t = client && client.get(hash);
  if (!t) return;
  await new Promise(res => { try { t.destroy({ destroyStore }, () => res()); } catch { res(); } });
}

/* ---------------- screen calls ---------------- */

ipcMain.handle('t:list', () => list());
ipcMain.handle('t:addLink', (_e, text) => addLink(text));
ipcMain.handle('t:addTorrent', (_e, b64) => { try { return addTorrent(Buffer.from(String(b64), 'base64')); } catch { return fail('That file isn’t a valid .torrent file.'); } });
ipcMain.handle('t:pause', async (_e, id) => { const e = entries.get(id); if (!e) return; e.paused = true; save(); await destroyTorrent(id, false); });
ipcMain.handle('t:resume', (_e, id) => { const e = entries.get(id); if (!e) return; e.paused = false; save(); start(e); });
ipcMain.handle('t:remove', async (_e, id, files) => {
  const e = entries.get(id); if (!e) return;
  entries.delete(id); save();
  await destroyTorrent(id, files);
  if (files) {
    // Paused or finished downloads aren't loaded, so delete their files here (only inside the save folder).
    for (const f of e.files || []) {
      const p = path.resolve(SAVE, f.path);
      if (p.startsWith(SAVE + path.sep)) try { fs.rmSync(p, { force: true }); } catch { }
    }
    const top = e.name && path.resolve(SAVE, e.name);
    if (top && top.startsWith(SAVE + path.sep)) try { fs.rmSync(top, { recursive: true, force: true }); } catch { }
  }
  try { fs.rmSync(path.join(TORRENTS, id + '.torrent'), { force: true }); } catch { }
});
ipcMain.handle('t:open', async (_e, id, i) => {
  const e = entries.get(id); if (!e) return fail('This download isn’t ready yet.');
  const t = client && client.get(id);
  const files = (t && t.files && t.files.length ? t.files.map(f => ({ name: f.name, path: f.path, length: f.length })) : e.files) || [];
  if (i < 0) {
    let best = -1;
    files.forEach((f, k) => { if (MEDIA.test(f.name) && (best < 0 || f.length > files[best].length)) best = k; });
    if (best < 0) return fail('There’s no video or music file in this download.');
    i = best;
  }
  const f = files[i]; if (!f) return fail('That file isn’t in this download.');
  const p = path.resolve(SAVE, f.path);
  if (!fs.existsSync(p)) return fail('The file isn’t there any more. It may have been moved or deleted.');
  const err = await shell.openPath(p);   // opens in the default app: Open Player if it's set for videos
  return err ? fail('No app could open this file: ' + err) : ok();
});
ipcMain.handle('t:info', () => ({ where: SAVE, platform: process.platform }));

/* ---------------- links and files from the system ---------------- */

function incoming(arg) {
  if (!arg) return;
  if (!client || !win) { pending.push(arg); return; }
  let r = null;
  if (/^magnet:/i.test(arg)) r = addLink(arg);
  else if (/\.torrent$/i.test(arg) && fs.existsSync(arg)) { try { r = addTorrent(fs.readFileSync(arg)); } catch { r = fail('Couldn’t read that .torrent file.'); } }
  if (!r) return;
  win.webContents.send('added', r.ok, r.ok ? 'Added. It starts as soon as peers are found.' : r.error);
  if (win.isMinimized()) win.restore();
  win.focus();
}

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', (_e, argv) => argv.slice(1).forEach(incoming));
app.on('open-url', (e, url) => { e.preventDefault(); incoming(url); });       // Mac: magnet links
app.on('open-file', (e, file) => { e.preventDefault(); incoming(file); });    // Mac: .torrent files

app.whenReady().then(async () => {
  fs.mkdirSync(SAVE, { recursive: true });
  try { JSON.parse(fs.readFileSync(LIST, 'utf8')).forEach(e => entries.set(e.hash, { files: [], ...e })); } catch { }
  // Offer to handle magnet links, without taking over from an app the person already chose.
  try { if (!app.getApplicationNameForProtocol('magnet://')) app.setAsDefaultProtocolClient('magnet'); } catch { }

  win = new BrowserWindow({
    width: 900, height: 720, minWidth: 380, minHeight: 480, backgroundColor: '#0f1115', title: 'Open Player Torrent',
    icon: path.join(__dirname, 'www', 'icon.svg'), autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.loadFile(path.join(__dirname, 'www', 'index.html'));

  const { default: WebTorrent } = await import('webtorrent');
  client = new WebTorrent();
  client.on('error', err => console.error('WebTorrent:', err && err.message));
  for (const e of entries.values()) start(e);
  const later = [...process.argv.slice(1), ...pending.splice(0)];
  const go = () => later.forEach(incoming);
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', go); else go();
});

app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { try { client && client.destroy(); } catch { } });
