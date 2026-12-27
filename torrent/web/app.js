// Open Player Torrent: the download list. The engine (engine.js) does the actual downloading;
// this file only shows the list, refreshed once a second, and passes taps to the engine.
(function () {
  const $ = id => document.getElementById(id);
  const list = $('list'), msg = $('msg'), empty = $('empty');

  const ICON = {
    play: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>',
    pause: '<svg viewBox="0 0 24 24"><path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor"/></svg>',
    resume: '<svg viewBox="0 0 24 24"><path d="M12 4v10m0 0-4-4m4 4 4-4M5 19h14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3m-8 0 1 13h8l1-13" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>',
    files: '<svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    file: '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
    warn: '<svg viewBox="0 0 24 24"><path d="M12 3 2 20h20zM12 10v4m0 3v.01" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    check: '<svg viewBox="0 0 24 24"><path d="M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5zM8.5 12l2.5 2.5 4.5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    info: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 11v6m0-9.5v.01" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    video: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M10 9v6l5-3z" fill="currentColor"/></svg>',
  };

  const size = b => {
    if (!b) return '0 B';
    const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0;
    while (b >= 1000 && i < u.length - 1) { b /= 1000; i++; }
    return (b >= 100 || i === 0 ? Math.round(b) : b.toFixed(1)) + ' ' + u[i];
  };
  const time = s => {
    if (!s || !isFinite(s) || s <= 0) return '';
    if (s < 60) return 'less than a minute left';
    if (s < 3600) return Math.round(s / 60) + ' min left';
    const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
    return h + ' h ' + (m ? m + ' min ' : '') + 'left';
  };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /* ---------- safety check ----------
     Fake movie torrents usually hide a program next to (or instead of) the video: Setup.exe, a .lnk
     shortcut, a "codec installer", or a name like "Movie.mp4.exe". Real video files almost never carry
     viruses. So: when a download contains videos or music, its program files are skipped automatically
     (the person can still choose to download one), and each finished "video" is checked to really be
     a video (the engine reads its first bytes). */
  const RISKY = /\.(exe|msi|msix|appx|bat|cmd|com|scr|pif|lnk|url|vbs|vbe|js|jse|wsf|wsh|hta|ps1|psm1|jar|apk|xapk|dll|cpl|reg|msc|scf|chm|sh|run|command|app|desktop|appimage)$/i;
  const MEDIA_EXT = /\.(mp4|m4v|mkv|webm|mov|avi|flv|ts|m2ts|mts|mpg|mpeg|vob|wmv|3gp|ogv|mp3|m4a|aac|flac|wav|ogg|opus|ac3|dts|wma|srt|ass|ssa|sub|jpg|jpeg|png|pdf|txt|nfo)/i;
  const ARCHIVE = /\.(zip|rar|7z|tar|gz|bz2|xz|cab)$/i;
  const risky = f => RISKY.test(f.name) || /\u202e/.test(f.name);
  const disguised = f => /\u202e/.test(f.name) || (RISKY.test(f.name) && MEDIA_EXT.test(f.name.replace(/\.[^.]+$/, '')));
  const hasMedia = t => (t.files || []).some(f => f.video);

  // Ask the engine to skip risky files in video/music downloads (once per file; "Download anyway" sticks).
  const asked = new Set();
  function protect(t) {
    if (!hasMedia(t) || !engine.skip) return;
    const idx = t.files.filter(f => risky(f) && !f.skipped && !f.allowed).map(f => f.i)
      .filter(i => !asked.has(t.id + ':' + i));
    if (!idx.length) return;
    idx.forEach(i => asked.add(t.id + ':' + i));
    engine.skip(t.id, idx);
  }

  // The safety line under a download.
  function safety(t) {
    const files = t.files || [];
    if (!files.length) return '';
    const done = t.state === 'done' || t.state === 'seeding';
    const fakes = files.filter(f => f.fake);
    const progs = files.filter(risky);
    const out = [];
    if (fakes.length) out.push(`<p class="safe bad">${ICON.warn}<span><b>${esc(fakes[0].name)}</b> isn’t really a video: ${esc(fakes[0].fake)} Don’t open it. Remove this download.</span></p>`);
    if (progs.length && hasMedia(t)) {
      const names = progs.slice(0, 3).map(f => esc(f.name)).join(', ') + (progs.length > 3 ? ` and ${progs.length - 3} more` : '');
      const dis = progs.some(disguised);
      out.push(`<p class="safe bad">${ICON.warn}<span>${dis ? 'A program disguised as a video' : progs.length > 1 ? 'Programs' : 'A program'} came with this download: ${names}. Fake movies use these to install malware, so ${progs.some(f => f.allowed) ? 'only open it if you trust where it came from' : 'it won’t be downloaded'}.</span></p>`);
    } else if (progs.length) {
      out.push(`<p class="safe">${ICON.info}<span>This download contains programs. Only run programs from people you trust.</span></p>`);
    }
    if (!hasMedia(t) && files.some(f => ARCHIVE.test(f.name)) && /\b(19|20)\d\d\b|1080p|720p|2160p|4k|hdrip|web-?dl|bluray|x26[45]|hevc/i.test(t.name || ''))
      out.push(`<p class="safe bad">${ICON.warn}<span>This looks like a film, but there’s no video inside, only an archive. Fake torrents often hide malware this way.</span></p>`);
    if (t.scan) {
      const s = t.scan;
      if (s.state === 'scanning') out.push(`<p class="safe">${ICON.info}<span>Scanning for viruses with ClamAV…</span></p>`);
      else if (s.state === 'clean') out.push(`<p class="safe ok">${ICON.check}<span>ClamAV virus scan: nothing found.</span></p>`);
      else if (s.state === 'found') out.push(`<p class="safe bad">${ICON.warn}<span>ClamAV found a threat: ${esc(s.detail)}. Don’t open these files.</span></p>`);
      else if (s.state === 'error') out.push(`<p class="safe">${ICON.info}<span>The ClamAV scan didn’t finish: ${esc(s.detail)}</span></p>`);
    }
    if (done && INFO.platform && !['android', 'web'].includes(INFO.platform) && INFO.clamav === false && !t.scan)
      out.push(`<p class="safe">${ICON.info}<span>For a full virus scan too, install the free ClamAV antivirus${INFO.platform === 'linux' ? ' (<code>sudo apt install clamav</code>)' : ''}; it’s used automatically.</span></p>`);
    if (done && !progs.length && !out.some(x => x.includes('safe bad'))) out.unshift(`<p class="safe ok">${ICON.check}<span>Safety check passed: no programs, and the videos are real videos.</span></p>`);
    return out.join('');
  }

  function say(text, err) { msg.textContent = text || ''; msg.classList.toggle('err', !!err); }

  // What the status line says for each state.
  function statusLine(t) {
    const pct = Math.floor((t.progress || 0) * 100) + '%';
    const speeds = `<span class="sp" title="Download speed">↓ ${size(t.down || 0)}/s</span> <span class="sp" title="Upload speed">↑ ${size(t.up || 0)}/s</span>`;
    const peers = `${t.peers || 0} ${t.peers === 1 ? 'peer' : 'peers'}`;
    switch (t.state) {
      case 'meta': return `<span class="state">Finding the file details…</span> · ${peers}<br>${speeds}`;
      case 'checking': return `<span class="state">Checking files ${pct}</span>`;
      case 'paused': return `<span class="state paused">Paused</span> · ${pct} · ${size(t.size * (t.progress || 0))} of ${size(t.size)}`;
      case 'done': case 'seeding': return `<span class="state done">Downloaded</span> · ${size(t.size)}`;
      case 'error': return `<span class="state err">${esc(t.error || 'Something went wrong')}</span>`;
      default: return `<span class="state">${pct}</span> · ${size(t.size * (t.progress || 0))} of ${size(t.size)} · ${peers}${t.eta ? ' · ' + time(t.eta) : ''}<br>${speeds}`;
    }
  }

  const open = new Set();   // items whose file list is expanded
  function fileRow(f) {
    const bad = risky(f) || f.fake;
    const icon = bad ? ICON.warn : f.video ? ICON.video : ICON.file;
    const right = f.skipped ? `Skipped · <span class="link" data-act="allow" data-i="${f.i}" role="button" tabindex="0">Download anyway</span>`
      : f.fake ? 'Not a real video' : f.progress >= 1 ? size(f.size) : Math.floor(f.progress * 100) + '%';
    const openable = (f.progress >= 1 || (WEB() && f.video)) && !f.skipped && !f.fake;
    return `<div class="frow${bad ? ' bad' : ''}"><button data-act="openfile" data-i="${f.i}" ${openable ? '' : 'disabled'}>${icon}<span>${esc(f.name)}</span></button><small>${right}</small></div>`;
  }
  function render(items) {
    empty.hidden = items.length > 0;
    const html = items.map(t => {
      const done = t.state === 'done' || t.state === 'seeding';
      const videos = (t.files || []).filter(f => f.video && !f.fake && !f.skipped && (f.progress >= 1 || (WEB() && t.state === 'downloading')));
      const canPlay = videos.length > 0;
      const paused = t.state === 'paused';
      return `<article class="item${done ? ' done' : ''}" data-id="${esc(t.id)}">
        <h3>${esc(t.name || 'Getting file details…')}</h3>
        <div class="meta">${statusLine(t)}</div>
        <div class="track"><i style="width:${Math.min(100, (t.progress || 0) * 100).toFixed(1)}%"></i></div>
        ${safety(t)}
        <div class="acts">
          ${canPlay ? `<button class="play" data-act="play">${ICON.play}${done || !WEB() ? 'Play' : 'Play while downloading'}</button>` : ''}
          ${WEB() && done ? `<button data-act="save">${ICON.resume}Save to device</button>` : ''}
          ${done ? '' : paused ? `<button data-act="resume">${ICON.resume}Resume</button>` : `<button data-act="pause">${ICON.pause}Pause</button>`}
          ${(t.files || []).length > 1 ? `<button data-act="files" aria-expanded="${open.has(t.id)}">${ICON.files}${t.files.length} files</button>` : ''}
          <button class="rm" data-act="remove">${ICON.trash}Remove</button>
        </div>
        ${open.has(t.id) ? `<div class="files">${t.files.map(fileRow).join('')}</div>` : ''}
      </article>`;
    }).join('');
    if (html !== list.dataset.last) { list.innerHTML = html; list.dataset.last = html; }
  }

  let items = [], INFO = {};
  const WEB = () => INFO.platform === 'web';
  async function refresh() {
    try { items = await engine.list(); items.forEach(protect); render(items); } catch (e) { say(e.message, true); }
  }

  list.addEventListener('click', async e => {
    const b = e.target.closest('[data-act]'); if (!b || b.disabled) return;
    const id = b.closest('.item').dataset.id, t = items.find(x => x.id === id);
    const act = b.dataset.act;
    if (act === 'pause') await engine.pause(id);
    else if (act === 'save') { say('Preparing the file…'); const r = await engine.save(id, -1); say(r && r.ok ? 'Saved to your Downloads.' : (r && r.error) || 'Couldn’t save.', !(r && r.ok)); }
    else if (act === 'resume') await engine.resume(id);
    else if (act === 'allow') {
      const f = t && t.files.find(x => x.i === Number(b.dataset.i));
      if (f && confirm(`Download “${f.name}” anyway?\n\nThis is a program. Fake movies use programs like this to install malware. Only download it if you trust where the torrent came from.`)) await engine.unskip(id, f.i);
    }
    else if (act === 'files') { open.has(id) ? open.delete(id) : open.add(id); }
    else if (act === 'play' || act === 'openfile') {
      const r = await engine.open(id, act === 'openfile' ? Number(b.dataset.i) : null);
      if (r && !r.ok) say(r.error || 'No app could open this file.', true);
    } else if (act === 'remove') {
      $('confirmName').textContent = t ? t.name : '';
      $('alsoFiles').checked = false;
      const d = $('confirm');
      d.onclose = async () => { if (d.returnValue === 'ok') { await engine.remove(id, $('alsoFiles').checked); refresh(); } };
      d.showModal();
      return;
    }
    refresh();
  });

  $('addForm').addEventListener('submit', async e => {
    e.preventDefault();
    const text = $('link').value.trim();
    if (!text) { say('Paste a magnet link first.', true); return; }
    const r = await engine.addLink(text);
    if (r && r.ok) { $('link').value = ''; say('Added. It starts as soon as peers are found.'); refresh(); }
    else say((r && r.error) || 'Could not add that link.', true);
  });

  $('pickFile').addEventListener('click', () => $('file').click());
  $('file').addEventListener('change', () => {
    const f = $('file').files[0]; if (!f) return;
    const rd = new FileReader();
    rd.onload = async () => {
      const b64 = String(rd.result).split(',')[1] || '';
      const r = await engine.addTorrent(b64);
      if (r && r.ok) { say('Added ' + f.name + '.'); refresh(); } else say((r && r.error) || 'That file isn’t a valid .torrent file.', true);
      $('file').value = '';
    };
    rd.readAsDataURL(f);
  });

  // Paste a magnet link anywhere to add it.
  document.addEventListener('paste', e => {
    if (e.target === $('link')) return;
    const t = (e.clipboardData && e.clipboardData.getData('text')) || '';
    if (/^magnet:\?/i.test(t.trim())) { $('link').value = t.trim(); $('addForm').requestSubmit(); }
  });

  // Called by the Android app when a magnet link or .torrent file was opened from another app.
  window.onAdded = (ok, text) => { say(text || (ok ? 'Added.' : 'Could not add it.'), !ok); refresh(); };
  window.addEventListener('op-added', e => window.onAdded(e.detail.ok, e.detail.text));   // computer app

  // Crash details saved by the Android app last time it closed unexpectedly.
  if (engine.lastCrash) engine.lastCrash().then(text => {
    if (!text) return;
    $('crash').hidden = false;
    $('crashCopy').onclick = async () => {
      try { engine.copy ? await engine.copy(text) : await navigator.clipboard.writeText(text); say('Crash details copied.'); } catch { say('Couldn’t copy.', true); }
    };
    $('crashReport').href = 'https://github.com/adhil-bit/open-palyer/issues/new?title=' + encodeURIComponent('Torrent app crash') + '&body=' + encodeURIComponent('What were you doing when it closed?\n\n\n```\n' + text.slice(0, 6000) + '\n```');
    $('crashHide').onclick = () => { $('crash').hidden = true; };
  });

  engine.info().then(i => {
    INFO = i || {};
    if (INFO.where) $('where').textContent = WEB() ? 'In the browser, files stay in this tab until you save them.' : 'Finished files are saved in ' + INFO.where + '.';
    if (WEB()) $('webNote').hidden = false;
    render(items);
  });

  // Browser: a simple player that streams the file while it downloads.
  window.playInPage = (url, name) => {
    const d = $('player'), v = $('pv');
    $('pvName').textContent = name;
    v.src = url;
    d.showModal();
    v.play().catch(() => {});
    v.onerror = () => say('This browser can’t play this file’s format. Save it when it finishes and open it in Open Player.', true);
    d.onclose = () => { v.pause(); v.removeAttribute('src'); v.load(); };
  };
  refresh();
  setInterval(refresh, 1000);
})();
