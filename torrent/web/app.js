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

  function say(text, err) { msg.textContent = text || ''; msg.classList.toggle('err', !!err); }

  // What the status line says for each state.
  function statusLine(t) {
    const pct = Math.floor((t.progress || 0) * 100) + '%';
    switch (t.state) {
      case 'meta': return `<span class="state">Finding the file details…</span> ${t.peers ? `· ${t.peers} peers` : ''}`;
      case 'checking': return `<span class="state">Checking files ${pct}</span>`;
      case 'paused': return `<span class="state paused">Paused</span> · ${pct} · ${size(t.size * (t.progress || 0))} of ${size(t.size)}`;
      case 'done': case 'seeding': return `<span class="state done">Downloaded</span> · ${size(t.size)}`;
      case 'error': return `<span class="state err">${esc(t.error || 'Something went wrong')}</span>`;
      default: return `<span class="state">${pct}</span> · ${size(t.down)}/s · ${t.peers || 0} peers · ${size(t.size * (t.progress || 0))} of ${size(t.size)}${t.eta ? ' · ' + time(t.eta) : ''}`;
    }
  }

  const open = new Set();   // items whose file list is expanded
  function render(items) {
    empty.hidden = items.length > 0;
    const html = items.map(t => {
      const done = t.state === 'done' || t.state === 'seeding';
      const videos = (t.files || []).filter(f => f.video && f.progress >= 1);
      const canPlay = videos.length > 0;
      const paused = t.state === 'paused';
      return `<article class="item${done ? ' done' : ''}" data-id="${esc(t.id)}">
        <h3>${esc(t.name || 'Getting file details…')}</h3>
        <div class="meta">${statusLine(t)}</div>
        <div class="track"><i style="width:${Math.min(100, (t.progress || 0) * 100).toFixed(1)}%"></i></div>
        <div class="acts">
          ${canPlay ? `<button class="play" data-act="play">${ICON.play}Play</button>` : ''}
          ${done ? '' : paused ? `<button data-act="resume">${ICON.resume}Resume</button>` : `<button data-act="pause">${ICON.pause}Pause</button>`}
          ${(t.files || []).length > 1 ? `<button data-act="files" aria-expanded="${open.has(t.id)}">${ICON.files}${t.files.length} files</button>` : ''}
          <button class="rm" data-act="remove">${ICON.trash}Remove</button>
        </div>
        ${open.has(t.id) ? `<div class="files">${t.files.map(f => `<button data-act="openfile" data-i="${f.i}" ${f.progress >= 1 ? '' : 'disabled'}>${f.video ? ICON.video : ICON.file}<span>${esc(f.name)}</span><small>${f.progress >= 1 ? size(f.size) : Math.floor(f.progress * 100) + '%'}</small></button>`).join('')}</div>` : ''}
      </article>`;
    }).join('');
    if (html !== list.dataset.last) { list.innerHTML = html; list.dataset.last = html; }
  }

  let items = [];
  async function refresh() {
    try { items = await engine.list(); render(items); } catch (e) { say('Could not read the downloads: ' + e.message, true); }
  }

  list.addEventListener('click', async e => {
    const b = e.target.closest('button[data-act]'); if (!b) return;
    const id = b.closest('.item').dataset.id, t = items.find(x => x.id === id);
    const act = b.dataset.act;
    if (act === 'pause') await engine.pause(id);
    else if (act === 'resume') await engine.resume(id);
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

  engine.info().then(i => { if (i && i.where) $('where').textContent = 'Finished files are saved in ' + i.where + '.'; });
  refresh();
  setInterval(refresh, 1000);
})();
