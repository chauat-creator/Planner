/* Home Screen app storage. Gives the planner page the same save/load interface it uses inside Claude
   (window.claude.use), but keeps everything in this phone's own database. sync.js can also share it between
   the owner's devices, through their own private GitHub repository, but only after they turn that on. */
(() => {
  const PREFIX = 'data/users/me/lists/';
  const docs = new Map();      // 'days/2027-01-05' -> what the planner shows
  const times = new Map();     // same key -> { x: when deleted, f: { 'habits/h1': when last changed } }, used to combine devices
  const photos = new Map();    // photo id -> address the page can show
  const info = new Map();      // sync settings and progress
  const watchers = new Set();
  let base, clock = 0;
  const STORES = ['docs', 'times', 'photos', 'info'];
  const open = () => new Promise((yes, no) => {
    const q = indexedDB.open('planner', 1);
    q.onupgradeneeded = () => STORES.forEach(n => q.result.createObjectStore(n));
    q.onsuccess = () => yes(q.result);
    q.onerror = () => no(q.error);
  });
  const all = store => new Promise((yes, no) => {
    const out = [], q = base.transaction(store).objectStore(store).openCursor();
    q.onsuccess = () => { const c = q.result; if (c) { out.push([c.key, c.value]); c.continue(); } else yes(out); };
    q.onerror = () => no(q.error);
  });
  /* rows: [store, key, value]; no value deletes. All rows are saved together or not at all. */
  const write = rows => new Promise((yes, no) => {
    if (!rows.length) return yes();
    const t = base.transaction([...new Set(rows.map(r => r[0]))], 'readwrite');
    for (const [store, key, value] of rows) value === undefined ? t.objectStore(store).delete(key) : t.objectStore(store).put(value, key);
    t.oncomplete = () => yes();
    t.onerror = t.onabort = () => no({ code: t.error?.name === 'QuotaExceededError' ? 'quota_exceeded' : 'unavailable', message: String(t.error) });
  });
  const sniff = b => b[0] === 0x89 ? 'image/png' : b[0] === 0x47 ? 'image/gif' : b[0] === 0x52 ? 'image/webp' : 'image/jpeg';
  const showPhoto = (id, v) => photos.set(id, URL.createObjectURL(new Blob([v.bytes], { type: v.type })));
  const started = (async () => {
    base = await open();
    for (const [k, v] of await all('docs')) docs.set(k, v);
    for (const [k, v] of await all('times')) { times.set(k, v); clock = Math.max(clock, v.x || 0, ...Object.values(v.f)); }
    for (const [k, v] of await all('info')) info.set(k, v);
    for (const [k, v] of await all('photos')) showPhoto(k, v);
    navigator.storage?.persist?.().catch(() => {});
  })();
  const now = () => clock = Math.max(Date.now(), clock + 1);
  const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
  const merge = (a, b) => { const o = { ...a }; for (const k in b) o[k] = isObj(b[k]) ? merge(isObj(o[k]) ? o[k] : {}, b[k]) : b[k]; return o; };
  const flat = (o, at = '', out = {}) => { for (const k in o) isObj(o[k]) && Object.keys(o[k]).length ? flat(o[k], at + k + '/', out) : out[at + k] = o[k]; return out; };
  const list = path => { const p = path.slice(PREFIX.length) + '/'; return { docs: [...docs].filter(([k]) => k.startsWith(p)).map(([k, v]) => ({ id: k.slice(p.length), exists: true, data: () => v })), metadata: { fromCache: false, hasPendingWrites: false } }; };
  const tell = names => { for (const w of watchers) if (names.has(w.path.slice(PREFIX.length))) w.next(list(w.path)); };
  /* Days are kept in one file a month, everything else in one file a list. */
  const fileOf = k => k.startsWith('days/') ? 'days-' + k.slice(5, 12) : k.split('/')[0];
  const put = async (key, value) => {
    const t = now(), old = flat(docs.get(key) || {}), was = times.get(key) || { f: {} }, next = value && flat(value);
    const time = value ? { ...was, f: { ...was.f } } : { x: t, f: {} };
    if (value) for (const k of new Set([...Object.keys(old), ...Object.keys(next), ...Object.keys(was.f)]))
      if (!(k in time.f) || (k in old) !== (k in next) || JSON.stringify(old[k]) !== JSON.stringify(next[k])) time.f[k] = t;
    if (value && was.x && !docs.has(key)) for (const k in next) time.f[k] = t;
    await write([['docs', key, value], ['times', key, time], ['info', 'dirty/' + fileOf(key), t]]);
    value ? docs.set(key, value) : docs.delete(key);
    times.set(key, time); info.set('dirty/' + fileOf(key), t);
    tell(new Set([key.split('/')[0]]));
    window.plannerChanged?.();
  };
  const db = {
    collection: path => ({
      doc: id => {
        const p = path.slice(PREFIX.length) + '/' + id;
        return {
          set: d => put(p, structuredClone(d)),
          update: d => docs.has(p) ? put(p, merge(docs.get(p), structuredClone(d))) : Promise.reject({ code: 'invalid_argument', message: 'missing' }),
          delete: () => put(p, undefined)
        };
      },
      onSnapshot: next => { const w = { path, next }; watchers.add(w); queueMicrotask(() => next(list(path))); return () => watchers.delete(w); }
    })
  };
  const assets = {
    upload: async blob => {
      const id = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      const v = { type: blob.type, bytes: await blob.arrayBuffer() };
      await write([['photos', id, v]]);
      showPhoto(id, v);
      return { id };
    },
    delete: async id => { await write([['photos', id], ['info', 'gone/' + id, 1]]); info.set('gone/' + id, 1); window.plannerChanged?.(); URL.revokeObjectURL(photos.get(id)); photos.delete(id); }
  };
  const TYPES = { ics: 'text/calendar', json: 'application/json' };
  const downloads = {
    save: async ({ filename, data }) => {
      const type = TYPES[filename.split('.').pop()] || 'application/octet-stream', file = new File([data], filename, { type });
      if (navigator.maxTouchPoints > 0 && navigator.canShare?.({ files: [file] })) {
        try { await navigator.share({ files: [file] }); return { status: 'saved' }; }
        catch (e) { if (e.name === 'AbortError') throw { code: 'declined' }; }
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file); a.download = filename; document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      return { status: 'saved' };
    }
  };
  const caps = { db, assets, downloads, user: { id: async () => 'me' } };
  window.plannerStore = { started, docs, times, photos, info, write, all, flat, fileOf, tell, showPhoto, sniff, isObj, tick: t => clock = Math.max(clock, t) };
  window.plannerPhoto = id => photos.get(id) || '';
  window.claude = { use: async name => { try { await started; } catch { return null; } return caps[name] || null; } };

  /* Updates. Look for a new version when the app opens, when it comes back to the front and every half hour.
     A new version shows by itself only if nothing has been touched since; otherwise a button offers it,
     so nothing half typed is ever lost. */
  if ('serviceWorker' in navigator) {
    const sw = navigator.serviceWorker, had = !!sw.controller, q = s => document.querySelector(s);
    const DRAFTS = ['newTodo', 'newNeed'], KEY = 'planner-drafts';
    let reg = null, used = !had, ready = false, going = false;
    const typing = () => !!q('dialog[open]') || !!document.activeElement?.matches?.('textarea, input:not([type=checkbox])') || [...DRAFTS, 'syCode'].some(i => q('#' + i)?.value);
    const say = t => { const e = q('#upSay'); if (e) e.textContent = t; };
    const go = async () => {
      if (going) return; going = true;
      document.activeElement?.blur?.();
      try { sessionStorage.setItem(KEY, JSON.stringify(DRAFTS.map(i => q('#' + i)?.value || ''))); } catch {}
      await new Promise(r => setTimeout(r, 300));
      for (let i = 0; i < 40 && /Saving/.test(q('[data-status]')?.textContent || ''); i++) await new Promise(r => setTimeout(r, 100));
      location.reload();
    };
    const offer = () => {
      if (!ready || going) return;
      if (!used && !typing()) { go(); return; }
      say('A new version is ready.');
      if (q('#newVer') || !document.body) return;
      const b = document.createElement('button'); b.id = 'newVer'; b.innerHTML = 'New version ready. <b>Tap to update</b>'; b.onclick = go; document.body.append(b);
    };
    const found = () => { if (had && !ready) { ready = true; offer(); } };
    let last = 0;
    const check = async () => { if (!reg) return false; last = Date.now(); await reg.update(); return !!(reg.installing || reg.waiting); };
    for (const e of ['pointerdown', 'keydown']) addEventListener(e, () => used = true, { capture: true, passive: true });
    sw.addEventListener('controllerchange', found);
    const front = () => { if (document.visibilityState !== 'visible') return; used = !had; if (ready) offer(); else if (Date.now() - last > 20000) check().catch(() => {}); };
    document.addEventListener('visibilitychange', front); addEventListener('pageshow', e => { if (e.persisted) front(); }); addEventListener('online', () => check().catch(() => {}));
    setInterval(() => { if (document.visibilityState === 'visible') check().catch(() => {}); }, 30 * 60000);
    sw.register('sw.js', { updateViaCache: 'none' }).then(r => { reg = r; last = Date.now(); }).catch(() => {});
    addEventListener('DOMContentLoaded', () => {
      try { const d = JSON.parse(sessionStorage.getItem(KEY) || 'null'); sessionStorage.removeItem(KEY); d?.forEach((v, i) => { const e = q('#' + DRAFTS[i]); if (v && e && !e.value) e.value = v; }); } catch {}
      const box = q('#p-my-settings .blocks'); if (!box) return;
      const c = document.createElement('div'); c.className = 'card';
      c.innerHTML = '<div class="row sp"><h2>App updates</h2><button class="btn" id="upGo">Check for updates</button></div><p class="quiet" id="upSay" role="status">New versions arrive by themselves. What you typed stays put.</p>';
      box.append(c);
      q('#upGo').onclick = async () => {
        if (ready) { go(); return; }
        say('Checking…');
        try { if (!reg || navigator.onLine === false) throw 0; if (await check()) { say('Getting the new version…'); } else if (!ready) say('You have the newest version.'); }
        catch { say('Couldn’t check. Make sure you’re online, then try again.'); }
      };
    });
  }

  /* iPhone keeps a Home Screen app's data apart from Safari's, so ask people to install before they type anything. */
  const ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const installed = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  addEventListener('DOMContentLoaded', () => {
    if (!ios || installed) return;
    const d = document.createElement('div');
    d.id = 'install'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true'); d.setAttribute('aria-labelledby', 'installTitle');
    d.innerHTML = `<div class="card"><img src="icon-180.png" width="84" height="84" alt=""><h2 id="installTitle">Put the planner on your Home Screen</h2>
      <ol><li>Tap the Share button <svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V3M8 7l4-4 4 4M6 11H5v10h14V11h-1"/></svg> in Safari. If you don’t see it, tap the three dots first.</li><li>Scroll down and tap <b>Add to Home Screen</b>.</li><li>Tap <b>Add</b>, then open the planner from its new icon.</li></ol>
      <p class="quiet">Do this before you type anything. What you type here in Safari doesn’t carry over to the app.</p><button class="btn" type="button">Use it in Safari anyway</button></div>`;
    d.querySelector('button').onclick = () => d.remove();
    document.body.append(d);
  });
})();
