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
      open: async (id, i) => parse(N.open(id, i == null ? -1 : i)) || { ok: false },
      info: async () => parse(N.info()) || {},
    };
    return;
  }
  if (window.TDesktop) { window.engine = window.TDesktop; return; }

  // Demo engine for previewing the screen in a normal browser.
  const items = [
    { id: 'a', name: 'Big Buck Bunny (2008) 1080p', progress: 0.42, state: 'downloading', down: 2.4e6, up: 3.1e5, peers: 38, size: 928e6, eta: 210,
      files: [{ i: 0, name: 'Big Buck Bunny 1080p.mp4', size: 928e6, progress: 0.42, video: true }] },
    { id: 'b', name: 'Sintel open movie', progress: 1, state: 'done', down: 0, up: 0, peers: 0, size: 1.3e9, eta: 0,
      files: [{ i: 0, name: 'sintel.mkv', size: 1.25e9, progress: 1, video: true }, { i: 1, name: 'sintel.en.srt', size: 4e4, progress: 1, video: false }] },
    { id: 'c', name: 'Linux ISO', progress: 0, state: 'meta', down: 0, up: 0, peers: 3, size: 0, eta: 0, files: [] },
  ];
  window.engine = {
    list: async () => JSON.parse(JSON.stringify(items)),
    addLink: async t => /^magnet:|^https?:/.test(t) ? (items.push({ id: String(Date.now()), name: 'New download', progress: 0, state: 'meta', down: 0, up: 0, peers: 0, size: 0, files: [] }), { ok: true }) : { ok: false, error: 'That isn’t a magnet link.' },
    addTorrent: async () => ({ ok: true }),
    pause: async id => { const x = items.find(i => i.id === id); if (x) x.state = 'paused'; },
    resume: async id => { const x = items.find(i => i.id === id); if (x) x.state = 'downloading'; },
    remove: async id => { const k = items.findIndex(i => i.id === id); if (k >= 0) items.splice(k, 1); },
    open: async () => ({ ok: true }),
    info: async () => ({ where: 'Downloads › OpenPlayer Torrent' }),
  };
})();
