// One small interface over the two download engines, so the screen code is the same everywhere:
//   Android  → window.TNative  (libtorrent, synchronous calls that return JSON text)
//   Computer → window.TDesktop (WebTorrent in Electron, calls that return promises)
//   Browser  → a demo engine, only used to preview the screen while developing.
// Every method returns a promise.
(function () {
  const parse = s => { try { return JSON.parse(s); } catch { return null; } };

  if (window.TNative) {
    const N = window.TNative;
    window.engine = {
      list: async () => parse(N.list()) || [],
      addLink: async text => parse(N.addLink(text)) || { ok: false, error: 'Could not add the link.' },
      addTorrent: async b64 => parse(N.addTorrent(b64)) || { ok: false, error: 'Could not read the file.' },
      pause: async id => N.pause(id),
      resume: async id => N.resume(id),
      remove: async (id, files) => N.remove(id, !!files),
      skip: async (id, idx) => N.skip(id, JSON.stringify(idx)),
      unskip: async (id, i) => N.unskip(id, i),
      open: async (id, i) => parse(N.open(id, i == null ? -1 : i)) || { ok: false },
      info: async () => parse(N.info()) || {},
      lastCrash: async () => (N.lastCrash ? N.lastCrash() : ''),
      copy: async text => N.copy(text),
    };
    return;
  }
  if (window.TDesktop) { window.engine = window.TDesktop; return; }


  if (!/[?&]demo\b/.test(location.search)) { window.engine = browserEngine(); return; }

  // Demo engine (?demo): previews the screen without downloading anything.
  const items = [
    { id: 'a', name: 'Big Buck Bunny (2008) 1080p', progress: 0.42, state: 'downloading', down: 2.4e6, up: 3.1e5, peers: 38, size: 928e6, eta: 210,
      files: [{ i: 0, name: 'Big Buck Bunny 1080p.mp4', size: 928e6, progress: 0.42, video: true }] },
    { id: 'b', name: 'Sintel open movie', progress: 1, state: 'done', down: 0, up: 0, peers: 0, size: 1.3e9, eta: 0,
      files: [{ i: 0, name: 'sintel.mkv', size: 1.25e9, progress: 1, video: true }, { i: 1, name: 'sintel.en.srt', size: 4e4, progress: 1, video: false }] },
    { id: 'd', name: 'Avengers Endgame (2019) 1080p WEB-DL', progress: 1, state: 'done', down: 0, up: 0, peers: 0, size: 2.1e9, eta: 0,
      files: [{ i: 0, name: 'Avengers.Endgame.2019.1080p.mkv', size: 2.1e9, progress: 1, video: true, fake: 'it’s a Windows program.' },
              { i: 1, name: 'Codec Setup.exe', size: 1.2e6, progress: 0, video: false, skipped: true },
              { i: 2, name: 'Watch me.mp4.lnk', size: 2e3, progress: 0, video: false, skipped: true }], scan: { state: 'clean' } },
    { id: 'c', name: 'Linux ISO', progress: 0, state: 'meta', down: 0, up: 0, peers: 3, size: 0, eta: 0, files: [] },
  ];
  window.engine = {
    list: async () => JSON.parse(JSON.stringify(items)),
    addLink: async t => /^magnet:|^https?:/.test(t) ? (items.push({ id: String(Date.now()), name: 'New download', progress: 0, state: 'meta', down: 0, up: 0, peers: 0, size: 0, files: [] }), { ok: true }) : { ok: false, error: 'That isn’t a magnet link.' },
    addTorrent: async () => ({ ok: true }),
    pause: async id => { const x = items.find(i => i.id === id); if (x) x.state = 'paused'; },
    resume: async id => { const x = items.find(i => i.id === id); if (x) x.state = 'downloading'; },
    remove: async id => { const k = items.findIndex(i => i.id === id); if (k >= 0) items.splice(k, 1); },
    skip: async (id, idx) => { const x = items.find(i => i.id === id); idx.forEach(k => { x.files[k].skipped = true; }); },
    unskip: async (id, k) => { const x = items.find(i => i.id === id); x.files[k].skipped = false; x.files[k].allowed = true; },
    open: async () => ({ ok: true }),
    info: async () => ({ where: 'Downloads › OpenPlayer Torrent' }),
  };

  /* ---------- Browser: WebTorrent ----------
     Browsers can only reach peers over WebRTC (web connections), so this works with torrents shared
     by WebTorrent-compatible apps. Files are kept by the browser while the tab is open; "Save" puts a
     finished file on the device, and "Play" streams it while it downloads (through sw.js). */
  function browserEngine() {
    const VER = '2';
    const CDN = `https://cdn.jsdelivr.net/npm/webtorrent@${VER}/dist/`;
    const MEDIA = /\.(mp4|m4v|mkv|webm|mov|avi|ts|mpg|mpeg|wmv|3gp|ogv|mp3|m4a|aac|flac|wav|ogg|opus|wma)$/i;
    const KEY = 'opt-browser-list';
    // Trackers browsers can talk to (web sockets); normal udp:// trackers don't work in a browser.
    const WSS = ['wss://tracker.webtorrent.dev', 'wss://tracker.openwebtorrent.com', 'wss://tracker.btorrent.xyz', 'wss://tracker.files.fm:7073/announce'];
    const meta = new Map();   // hash → { magnet, name, paused, skip:[], allow:[], added, fake:{} }
    let client = null, ready = null, loadError = '';
    const TOR = new Map();   // hash → torrent (client.get() is async in WebTorrent 2)

    const store = () => { try { localStorage.setItem(KEY, JSON.stringify([...meta].map(([h, m]) => ({ h, m: m.magnet, n: m.name, p: m.paused, s: m.skip, a: m.allow })))); } catch { } };
    const ok = () => ({ ok: true }), fail = error => ({ ok: false, error });

    function boot() {
      if (ready) return ready;
      ready = (async () => {
        try {
          const mod = await import(CDN + 'webtorrent.min.js');
          client = new mod.default();
          client.on('error', e => { loadError = String(e && e.message || e); });
          if ('serviceWorker' in navigator) {
            try {
              const reg = await navigator.serviceWorker.register('sw.js', { scope: './' });
              await navigator.serviceWorker.ready;
              client.createServer({ controller: reg });
            } catch (e) { console.warn('Streaming not available:', e); }
          }
          try { JSON.parse(localStorage.getItem(KEY) || '[]').forEach(x => { meta.set(x.h, { magnet: x.m, name: x.n || '', paused: !!x.p, skip: x.s || [], allow: x.a || [], added: Date.now(), fake: {} }); }); } catch { }
          for (const [h, m] of meta) if (!m.paused) start(h, m.magnet);
        } catch (e) { loadError = 'Couldn’t load the download engine. Check your internet connection and reload.'; }
      })();
      return ready;
    }

    function hashOf(link) {
      const m = /xt=urn:btih:([a-z0-9]+)/i.exec(link); if (!m) return null;
      const h = m[1];
      if (/^[0-9a-f]{40}$/i.test(h)) return h.toLowerCase();
      if (h.length !== 32) return null;
      const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, buf = 0, out = '';
      for (const c of h.toUpperCase()) { const v = A.indexOf(c); if (v < 0) return null; buf = (buf << 5) | v; bits += 5; if (bits >= 8) { out += ((buf >> (bits - 8)) & 255).toString(16).padStart(2, '0'); bits -= 8; } }
      return out;
    }

    function applySkips(h, t) {
      const m = meta.get(h); if (!m || !t.files || !t.files.length) return;
      try { t.deselect(0, t.pieces.length - 1, false); } catch { }
      t.files.forEach((f, i) => { try { m.skip.includes(i) ? f.deselect() : f.select(); } catch { } });
    }

    function start(h, id) {
      if (TOR.has(h)) return;
      const t = client.add(id, { announce: WSS });
      TOR.set(h, t);
      t.on('close', () => { if (TOR.get(h) === t) TOR.delete(h); });
      t.on('ready', () => { const m = meta.get(h); if (m) { m.name = t.name; store(); } applySkips(h, t); });
      t.on('error', e => { const m = meta.get(h); if (m) m.error = String(e && e.message || e); });
    }

    // First bytes of a finished "video": is it really one?
    function check(h, i, f) {
      const m = meta.get(h); if (!m || m.fake[i] !== undefined) return;
      m.fake[i] = '';
      try {
        const s = f.createReadStream({ start: 0, end: 15 });
        s.on('data', b => {
          const t = String.fromCharCode(...b.slice(0, 4));
          m.fake[i] = t.startsWith('MZ') ? 'it’s a Windows program.' : t === '\x7fELF' ? 'it’s a Linux program.' : t === 'PK\x03\x04' ? 'it’s a zip archive.'
            : t === 'Rar!' ? 'it’s a RAR archive.' : t === 'L\0\0\0' ? 'it’s a Windows shortcut.' : t.startsWith('<') ? 'it’s a web page.' : '';
          s.destroy && s.destroy();
        });
      } catch { }
    }

    return {
      async list() {
        await boot();
        if (loadError && !client) throw new Error(loadError);
        return [...meta].map(([h, m]) => {
          const t = TOR.get(h);
          const files = t && t.files && t.files.length ? t.files.map((f, i) => {
            const o = { i, name: f.name, size: f.length, progress: m.skip.includes(i) ? 0 : f.progress, video: MEDIA.test(f.name) };
            if (m.skip.includes(i)) o.skipped = true;
            if (m.allow.includes(i)) o.allowed = true;
            if (o.progress >= 1 && o.video) { check(h, i, f); if (m.fake[i]) o.fake = m.fake[i]; }
            return o;
          }) : [];
          const wanted = files.filter(f => !f.skipped);
          const size = wanted.reduce((s, f) => s + f.size, 0);
          const prog = size ? wanted.reduce((s, f) => s + f.size * f.progress, 0) / size : 0;
          const base = { id: h, name: m.name || (t && t.name) || '', files, size, progress: prog };
          if (m.paused || !t) return { ...base, state: 'paused' };
          if (m.error) return { ...base, state: 'error', error: m.error };
          if (prog >= 1 && size) return { ...base, state: 'done' };
          if (!t.ready) {
            const waited = (Date.now() - m.added) / 1000;
            if (waited > 45 && !t.numPeers) return { ...base, state: 'error', error: 'No one is sharing this torrent with browsers yet (still trying). Most torrents only work in the Android or computer app.' };
            return { ...base, state: 'meta', peers: t.numPeers, down: t.downloadSpeed, up: t.uploadSpeed };
          }
          return { ...base, state: 'downloading', down: t.downloadSpeed, up: t.uploadSpeed, peers: t.numPeers,
            eta: t.downloadSpeed ? (size - size * prog) / t.downloadSpeed : 0 };
        });
      },
      async addLink(text) {
        await boot(); if (!client) return fail(loadError);
        const link = String(text || '').trim();
        if (!/^magnet:/i.test(link)) return fail('That isn’t a magnet link. It should start with “magnet:”.');
        const h = hashOf(link); if (!h) return fail('This magnet link has no valid info hash.');
        if (meta.has(h)) return fail('That download is already in the list.');
        let name = ''; try { name = decodeURIComponent((/[?&]dn=([^&]+)/.exec(link) || [])[1] || '').replace(/\+/g, ' '); } catch { }
        meta.set(h, { magnet: link, name, paused: false, skip: [], allow: [], added: Date.now(), fake: {} });
        store(); start(h, link);
        return ok();
      },
      async addTorrent(b64) {
        await boot(); if (!client) return fail(loadError);
        const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
        return new Promise(res => {
          try {
            const t = client.add(bytes, { announce: WSS });
            const h = t.infoHash;
            const done = hh => {
              if (meta.has(hh)) { res(fail('That download is already in the list.')); return; }
              meta.set(hh, { magnet: 'magnet:?xt=urn:btih:' + hh, name: t.name || '', paused: false, skip: [], allow: [], added: Date.now(), fake: {} });
              TOR.set(hh, t);
              t.on('close', () => { if (TOR.get(hh) === t) TOR.delete(hh); });
              store();
              t.on('ready', () => { const m = meta.get(hh); if (m) { m.name = t.name; store(); } applySkips(hh, t); });
              res(ok());
            };
            if (h) done(h); else t.once('infoHash', () => done(t.infoHash));
            t.once('error', e => res(fail('That file isn’t a valid .torrent file.')));
          } catch { res(fail('That file isn’t a valid .torrent file.')); }
        });
      },
      async pause(h) { const m = meta.get(h); if (!m) return; m.paused = true; store(); const t = TOR.get(h); if (t) t.destroy({ destroyStore: false }); },
      async resume(h) { const m = meta.get(h); if (!m) return; m.paused = false; m.added = Date.now(); store(); start(h, m.magnet); },
      async remove(h) { meta.delete(h); store(); const t = TOR.get(h); if (t) t.destroy({ destroyStore: true }); },
      async skip(h, idx) { const m = meta.get(h); if (!m) return; m.skip = [...new Set([...m.skip, ...idx])]; store(); const t = TOR.get(h); if (t && t.ready) applySkips(h, t); },
      async unskip(h, i) { const m = meta.get(h); if (!m) return; m.skip = m.skip.filter(k => k !== i); m.allow = [...new Set([...m.allow, i])]; store(); const t = TOR.get(h); if (t && t.ready) applySkips(h, t); },
      // Play: stream into the page's player, even before the download finishes.
      async open(h, i) {
        const t = TOR.get(h); if (!t || !t.files.length) return fail('This download isn’t ready yet.');
        if (i == null || i < 0) { let best = -1; t.files.forEach((f, k) => { if (MEDIA.test(f.name) && !(meta.get(h).fake || {})[k] && (best < 0 || f.length > t.files[best].length)) best = k; }); i = best; }
        const f = t.files[i]; if (!f) return fail('There’s no video or music file in this download.');
        if (!f.streamURL) return fail('Streaming isn’t available in this browser. Wait for the download to finish, then save the file.');
        window.playInPage && window.playInPage(f.streamURL, f.name);
        return ok();
      },
      // Save a finished file to the device.
      async save(h, i) {
        const t = TOR.get(h); if (!t) return fail('This download isn’t ready yet.');
        const list = i == null || i < 0 ? t.files.filter((f, k) => !meta.get(h).skip.includes(k)) : [t.files[i]];
        for (const f of list) {
          const blob = await f.blob();
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob); a.download = f.name; document.body.appendChild(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(a.href), 60000);
        }
        return ok();
      },
      async info() { return { where: 'your browser (use “Save” to keep a file)', platform: 'web' }; },
    };
  }
})();
