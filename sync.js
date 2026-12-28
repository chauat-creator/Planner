/* Keeps the planner the same on two or more devices, through a private GitHub repository that belongs to the owner.
   Off until the owner pastes their own access code in Settings. The code stays on the device and is never in these files.
   Every field carries the time it last changed, so edits made on both devices, even offline, are combined; if the same
   field changed on both, the later one wins. */
(() => {
  const { started, docs, times, photos, info, write, all, flat, fileOf, tell, showPhoto, sniff, isObj, tick } = window.plannerStore;
  const API = window.PLANNER_SYNC_API || 'https://api.github.com', REPO = 'planner-data';
  const NEW_REPO = `https://github.com/new?name=${REPO}&visibility=private&description=My+planner+sync`;
  const NEW_CODE = 'https://github.com/settings/personal-access-tokens/new?name=Planner+sync&description=Lets+my+planner+app+sync&contents=write&expires_in=none';
  const CODES = 'https://github.com/settings/personal-access-tokens';
  const ID = /^(?!__proto__$)[\w-]{1,80}$/;
  let state = 'off', running = false, again = false, timer = 0;

  /* ---------- combining two copies ---------- */
  const build = f => {                                  // fields [time, value] back into one item, oldest first so newer ones win
    const o = {};
    for (const [k, [, ...v]] of Object.entries(f).sort((a, b) => a[1][0] - b[1][0] || (a[0] < b[0] ? -1 : 1))) {
      if (!v.length) continue;
      const p = k.split('/'), last = p.pop(); let at = o;
      if ([...p, last].includes('__proto__')) continue;
      for (const s of p) at = at[s] = isObj(at[s]) ? at[s] : {};
      at[last] = v[0];
    }
    return o;
  };
  const mine = key => {
    const t = times.get(key), v = flat(docs.get(key) || {}), out = { f: {} };
    if (t?.x) out.x = t.x;
    for (const k in t?.f) out.f[k] = k in v ? [t.f[k], v[k]] : [t.f[k]];
    return out;
  };
  const newer = (a, b) => !a ? b : !b ? a : a[0] !== b[0] ? (a[0] > b[0] ? a : b) : JSON.stringify(a) >= JSON.stringify(b) ? a : b;
  const combine = (a, b) => {
    const f = {}, x = Math.max(a.x || 0, b.x || 0);
    for (const k of new Set([...Object.keys(a.f), ...Object.keys(b.f)])) f[k] = newer(a.f[k], b.f[k]);
    const alive = Object.values(f).some(e => e[0] > x);   // changed after it was deleted: keep it
    return { ...(x ? { x } : {}), f: alive ? f : {} };
  };
  const same = (a, b) => (a.x || 0) === (b.x || 0) && Object.keys(a.f).length === Object.keys(b.f).length && Object.keys(a.f).every(k => JSON.stringify(a.f[k]) === JSON.stringify(b.f[k]));
  const keysOf = file => [...times.keys()].filter(k => fileOf(k) === file);
  const pack = file => { const list = file.startsWith('days-') ? 'days' : file; return JSON.stringify({ v: 1, list, docs: Object.fromEntries(keysOf(file).sort().map(k => [k.slice(list.length + 1), mine(k)])) }); };
  const clean = d => ({ ...(d?.x > 0 ? { x: +d.x } : {}), f: Object.fromEntries(Object.entries(isObj(d?.f) ? d.f : {}).filter(([, e]) => Array.isArray(e) && e[0] > 0)) });

  /* Bring in one file from the other device. Says whether this device has anything the file lacks. */
  const take = async (file, text, sha) => {
    const j = JSON.parse(text), list = file.startsWith('days-') ? 'days' : file, rows = [], next = [];
    let extra = false;
    for (const id of new Set([...Object.keys(j.docs || {}), ...keysOf(file).map(k => k.slice(list.length + 1))])) {
      const key = list + '/' + id;
      if (!ID.test(id) || fileOf(key) !== file) continue;
      const a = mine(key), b = clean(j.docs?.[id]), c = combine(a, b);
      if (!same(c, b)) extra = true;
      if (same(c, a)) continue;
      const value = Object.keys(c.f).length ? build(c.f) : undefined, t = { ...(c.x ? { x: c.x } : {}), f: Object.fromEntries(Object.entries(c.f).map(([k, e]) => [k, e[0]])) };
      next.push([key, value, t]); rows.push(['docs', key, value], ['times', key, t]);
      tick(Math.max(t.x || 0, ...Object.values(t.f)));
    }
    /* Apply in memory first, in one go, so an edit made while saving builds on the combined copy. */
    for (const [key, value, t] of next) { value ? docs.set(key, value) : docs.delete(key); times.set(key, t); }
    info.set('sha/' + file, sha); rows.push(['info', 'sha/' + file, sha]);
    if (extra && !info.has('dirty/' + file)) { info.set('dirty/' + file, 1); rows.push(['info', 'dirty/' + file, 1]); }
    await write(rows);
    return next.length ? list : '';
  };

  /* ---------- talking to GitHub ---------- */
  class Trouble extends Error { constructor(kind) { super(kind); this.kind = kind; } }
  const call = async (path, o = {}) => {
    const { code = info.get('code'), raw, ...rest } = o;
    let r;
    try {
      r = await fetch(API + path, { ...rest, cache: 'no-store', headers: { Authorization: 'Bearer ' + code, Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', ...(rest.body ? { 'Content-Type': 'application/json' } : {}) } });
    } catch { throw new Trouble('offline'); }
    if (r.status === 401) throw new Trouble('code');
    if (r.status === 429 || (r.status === 403 && (r.headers.get('x-ratelimit-remaining') === '0' || r.headers.get('retry-after')))) throw new Trouble('busy');
    if (r.status === 403) throw new Trouble('permission');
    if (r.status >= 500) throw new Trouble('busy');
    return r;
  };
  const at = p => `/repos/${info.get('owner')}/${REPO}/${p}`;
  const listing = async dir => {
    const r = await call(at('contents/' + dir));
    if (r.status === 404) return new Map();
    if (!r.ok) throw new Trouble('busy');
    return new Map((await r.json()).map(f => [f.name, f.sha]));
  };
  const base64 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768)); return btoa(s); };
  const send = async (path, bytes, sha) => {
    const r = await call(at('contents/' + path), { method: 'PUT', body: JSON.stringify({ message: 'Planner sync', content: base64(bytes), ...(sha ? { sha } : {}) }) });
    if (r.status === 409 || r.status === 422) return null;   // the other device saved first
    if (r.status === 404) throw new Trouble('repo');
    if (!r.ok) throw new Trouble('busy');
    return (await r.json()).content.sha;
  };
  /* The space must stay private: never send anything to a public one. */
  const checkSpace = async (owner, code) => {
    const r = await call(`/repos/${owner}/${REPO}`, { code });
    if (!r.ok) throw new Trouble('repo');
    if ((await r.json()).private !== true) throw new Trouble('public');
  };

  const pause = ms => new Promise(r => setTimeout(r, ms));
  const round = async () => {
    await checkSpace(info.get('owner'));
    const remote = await listing('data'), lists = new Set();
    for (const [name, sha] of remote) {
      const file = name.replace(/\.json$/, '');
      if (!/^[a-z]+(-\d{4}-\d{2})?$/.test(file) || info.get('sha/' + file) === sha) continue;
      const r = await call(at('git/blobs/' + sha), { raw: true });
      if (!r.ok) throw new Trouble('busy');
      const list = await take(file, await r.text(), sha);
      if (list) lists.add(list);
    }
    /* Photos: fetch the ones this device lacks before showing the board, and send ours before the list that names them. */
    const used = [...docs].filter(([k]) => k.startsWith('board/')).map(([, d]) => d.asset).filter(id => ID.test(id || ''));
    const gone = [...info.keys()].filter(k => k.startsWith('gone/')).map(k => k.slice(5));
    if (gone.length || used.some(id => !photos.has(id) || !info.has('sent/' + id))) {
      const there = await listing('photos');
      for (const id of used) {
        if (!photos.has(id) && there.has(id)) {
          const r = await call(at('git/blobs/' + there.get(id)), { raw: true });
          if (!r.ok) continue;
          const bytes = await r.arrayBuffer(), v = { type: sniff(new Uint8Array(bytes)), bytes };
          await write([['photos', id, v]]); showPhoto(id, v); lists.add('board');
        } else if (photos.has(id) && !there.has(id)) {
          await send('photos/' + id, new Uint8Array(await (await fetch(photos.get(id))).arrayBuffer()));
        }
        if (photos.has(id)) { info.set('sent/' + id, 1); await write([['info', 'sent/' + id, 1]]); }
      }
      for (const id of gone) {
        if (there.has(id) && !used.includes(id)) await call(at('contents/photos/' + id), { method: 'DELETE', body: JSON.stringify({ message: 'Planner sync', sha: there.get(id) }) });
        info.delete('gone/' + id); info.delete('sent/' + id); await write([['info', 'gone/' + id], ['info', 'sent/' + id]]);
      }
    }
    tell(lists);
    for (const k of [...info.keys()].filter(k => k.startsWith('dirty/'))) {
      const file = k.slice(6), mark = info.get(k), sha = await send(`data/${file}.json`, new TextEncoder().encode(pack(file)), remote.get(file + '.json'));
      if (!sha) return false;
      info.set('sha/' + file, sha);
      const rows = [['info', 'sha/' + file, sha]];
      if (info.get(k) === mark) { info.delete(k); rows.push(['info', k]); }   // unless it changed again while sending
      await write(rows);
    }
    return true;
  };
  const sync = async () => {
    await started;
    if (!info.has('code')) return;
    if (running) { again = true; return; }
    running = true; again = false; clearTimeout(timer); show(state === 'on' ? 'on' : 'working');
    try {
      let done = false;
      for (let i = 0; i < 6 && !done && info.has('code'); i++) { if (i) await pause(400 * i + Math.random() * 600); done = await round(); }
      if (!done) throw new Trouble('busy');
      info.set('when', Date.now()); await write([['info', 'when', Date.now()]]); show('on');
    } catch (e) { show(e.kind || 'busy'); }
    running = false;
    later(again ? 1500 : 30000);
  };
  const later = ms => { clearTimeout(timer); if (info.has('code') && document.visibilityState === 'visible') timer = setTimeout(sync, ms); };
  window.plannerChanged = () => { if (running) again = true; else later(1500); };
  addEventListener('online', sync);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync(); else setTimeout(sync, 60); });

  /* ---------- turning it on and off ---------- */
  const connect = async code => {
    if (!/^[\w-]{20,300}$/.test(code)) throw new Trouble('paste');
    const u = await call('/user', { code });
    if (!u.ok) throw new Trouble('code');
    const owner = (await u.json()).login;
    await checkSpace(owner, code);
    const rows = [...info.keys()].filter(k => /^(sha|sent)\//.test(k)).map(k => ['info', k]);
    for (const [, k] of rows) info.delete(k);
    for (const file of new Set([...times.keys()].map(fileOf))) rows.push(['info', 'dirty/' + file, 1]);
    rows.push(['info', 'code', code], ['info', 'owner', owner]);
    await write(rows);
    for (const [, k, v] of rows) if (v !== undefined) info.set(k, v);
  };
  const stop = async () => { swapping = false; info.delete('code'); info.delete('when'); clearTimeout(timer); await write([['info', 'code'], ['info', 'when']]); show('off'); };

  const SAY = {
    working: 'Syncing…', offline: 'No internet right now. Your changes are saved here and will sync when you’re back online.',
    busy: 'GitHub isn’t answering right now. Your changes are saved here, and this will try again by itself.',
    code: 'GitHub didn’t accept that code. It may have expired, or it wasn’t copied in full. Copy it again, or make a new one with step 2.',
    expired: 'Your sync code has expired or was deleted, so this device stopped syncing. Everything you typed is still safe here. Make a new code with step 2 and paste it in the box, on both devices.',
    permission: 'Your code can read your space but can’t save to it. You can fix the code you already have.',
    repo: `Your code is real, but it isn’t allowed into “${REPO}” yet. You can fix the code you already have.`,
    public: `Your “${REPO}” space is public, so nothing was sent. Change it to private on GitHub, then try again.`,
    paste: 'That doesn’t look like a sync code. It’s one long line that starts with github_pat_.'
  };
  const FIX = {
    repo: `<li><a href="${CODES}" target="_blank" rel="noopener">Open your codes on GitHub</a> and tap <b>Planner sync</b>, then <b>Edit</b>.</li><li>Under <b>Repository access</b>, pick <b>Only select repositories</b> and choose <b>${REPO}</b>. If it isn’t in the list, do step 1 above first.</li><li>Under <b>Permissions</b>, check that <b>Contents</b> says <b>Read and write</b>.</li><li>Save it, come back here and tap <b>Connect</b> again. The code stays the same.</li>`,
    permission: `<li><a href="${CODES}" target="_blank" rel="noopener">Open your codes on GitHub</a> and tap <b>Planner sync</b>, then <b>Edit</b>.</li><li>Under <b>Permissions</b>, set <b>Contents</b> to <b>Read and write</b> and save.</li><li>Come back here and try again. The code stays the same.</li>`
  };
  const STUCK = ['expired', 'permission', 'repo', 'public'];
  let card, swapping = false;
  const ago = t => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : new Date(t).toLocaleString('en-CA', { weekday: 'short', hour: 'numeric', minute: '2-digit' }); };
  const $ = s => card.querySelector(s);
  const show = s => {
    if (s === 'code' && info.has('code') && !swapping) s = 'expired';
    state = s; if (!card) return;
    const on = info.has('code'), form = !on || swapping || s === 'expired';
    $('#syOff').hidden = !form; $('#syOn').hidden = form;
    $('#sySay').textContent = s === 'on' ? 'Synced ' + ago(info.get('when') || Date.now()) + '.' : SAY[s] || '';
    $('#syFix').innerHTML = FIX[s] || ''; $('#syFix').hidden = !FIX[s];
    $('#sySay').classList.toggle('bad', !!SAY[s] && !['working', 'offline', 'busy'].includes(s));
    go.textContent = on ? (STUCK.includes(s) ? 'Fix syncing' : 'Syncing is on') : 'Sync my devices';
    alarm.hidden = !(on && STUCK.includes(s));
  };
  const openCard = () => { location.hash = 'my-settings'; document.getElementById('app').classList.remove('open'); document.getElementById('openMenu').setAttribute('aria-expanded', 'false'); setTimeout(() => card.scrollIntoView({ block: 'start' }), 100); };
  const go = document.createElement('button');
  go.id = 'syGo'; go.type = 'button'; go.className = 'say'; go.textContent = 'Sync my devices'; go.onclick = openCard;
  const alarm = document.createElement('button');
  alarm.id = 'syAlarm'; alarm.type = 'button'; alarm.className = 'btn'; alarm.hidden = true; alarm.textContent = 'Your devices stopped syncing. Tap to fix it.';
  alarm.onclick = openCard;
  addEventListener('DOMContentLoaded', async () => {
    card = document.createElement('div'); card.className = 'card'; card.id = 'syncCard';
    card.innerHTML = `<div class="row"><h2>Sync my devices</h2></div>
      <p class="quiet" style="margin-bottom:14px">Keep this planner the same on your iPhone and iPad.</p>
      <div id="syOff"><p style="margin-bottom:10px"><b>First device:</b></p><ol>
        <li><a href="${NEW_REPO}" target="_blank" rel="noopener">Make a private space</a> on GitHub. It’s already filled in, so scroll down and tap <b>Create repository</b>.</li>
        <li><a href="${NEW_CODE}" target="_blank" rel="noopener">Make a sync code</a>. Under <b>Repository access</b>, pick <b>Only select repositories</b> and choose <b>${REPO}</b>. Check that <b>Expiration</b> says <b>No expiration</b>. Tap <b>Generate token</b>, then copy the code.</li>
        <li>Paste the code here and tap <b>Connect</b>.</li></ol>
        <p style="margin:14px 0"><b>Second device:</b> on the first one, tap <b>Copy my sync code</b>. Then paste it here.</p>
        <form class="addrow" id="syForm"><input id="syCode" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Paste your sync code" aria-label="Sync code"><button class="btn main">Connect</button></form>
        <p class="quiet" style="margin-top:12px">Treat the code like a password. Anyone who has it can read your planner.</p></div>
      <div id="syOn" class="chips" hidden><button type="button" id="syNow">Sync now</button><button type="button" id="syCopy">Copy my sync code</button><button type="button" id="sySwap">Use a new code</button><button type="button" id="syStop">Stop syncing here</button></div>
      <p class="say" id="sySay" role="status"></p><ol id="syFix" hidden></ol>`;
    document.querySelector('#p-my-settings .blocks').prepend(card);
    document.querySelector('#menu footer').append(go);
    document.body.append(alarm);
    $('#syForm').onsubmit = async e => {
      e.preventDefault(); const b = $('#syForm button'); b.disabled = true; show('working');
      try { await started; await connect($('#syCode').value.trim()); $('#syCode').value = ''; swapping = false; await sync(); if (state === 'on' && docs.has('me/profile')) window.scrollTo(0, 0); }
      catch (x) { show(x.kind || 'busy'); }
      b.disabled = false;
    };
    $('#syNow').onclick = () => { show('working'); sync(); };
    $('#syCopy').onclick = async () => { try { await navigator.clipboard.writeText(info.get('code')); $('#sySay').textContent = 'Copied. Paste it into Settings on your other device.'; } catch { $('#sySay').textContent = 'Copying didn’t work. Try again.'; } };
    $('#sySwap').onclick = () => { swapping = true; show('swap'); $('#syCode').focus(); };
    $('#syStop').onclick = stop;
    const other = document.createElement('button'); other.type = 'button'; other.textContent = 'Sync from my other device';
    other.onclick = openCard;
    document.querySelector('#welcome .chips').append(other);
    try { await started; } catch { return; }
    show(info.has('code') ? 'working' : 'off'); sync();
  });
})();
