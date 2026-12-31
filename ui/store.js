// Q2 Store's pages (Discover, Apps, Games, Themes, Installed and one for each item) and its queue: one
// install at a time on each card. What's written on the card is main.js' and store.js' work.
'use strict';
const Store = (() => {
  const PAGES = { discover: 'Discover', apps: 'Apps', games: 'Games', themes: 'Themes', installed: 'Installed' };
  const FOR_YOU = ['librespot', 'radio', 'podcasts', 'videos', 'photos', 'doom'], LOOKS = ['zune', 'cassette', 'winamp'];
  const PLACES = { streaming: 'Streaming', library: 'Library → Apps', games: 'Library → Games', network: 'System settings → Network Services' };
  const CHIPS = [['', 'All'], ['streaming', 'Streaming'], ['library', 'Library'], ['system', 'System']];
  const YTM = { short: 'Your YouTube Music library with endless shuffle', row: 'streaming',
    desc: 'Shuffle your whole library with no limit, stream over Wi-Fi, or download songs to the card. Q2 Sync signs you in with the YouTube Music session in Firefox. Q2 Sync also prepares Premium audio at 256 kbps for it.' };
  let items = [], offline = null, loading = null, loaded = 0;
  let page = null, open = null, chip = '', words = '';
  let letter = '', card = {}, checked = {};       // what's on the chosen card, and when it was last checked for updates
  const queues = {};       // letter: the keys waiting, the one being installed first
  const pictures = {}, looks = {};

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const button = (cls, text, onClick) => { const b = el('button', cls, text); b.addEventListener('click', onClick); return b; };
  const by = key => items.find(i => i.key === key);
  const queue = () => queues[letter] || (queues[letter] = []);
  const usable = d => !!d && d.mounted && !d.phone && !isUsb(d);
  const placeOnQ2 = (i, on = card[i.key]) => (i.kind === 'theme' ? 'System settings → Appearance → Theme' : i.where || `${PLACES[(on && on.row) || i.row || (i.kind === 'game' ? 'games' : 'streaming')]} → ${i.name}`);
  const shown = i => !i.dropped || !!card[i.key];

  // ------------------------------------------------------------ one item's state
  // {text, act, accent, off, line, pct}: its button, what it does, and what is happening to it
  function stateOf(i) {
    const at = queue().indexOf(i.key), on = card[i.key];
    if (at === 0) {
      const p = queue().now || {};
      const pct = p.total ? (p.done / p.total) * 100 : 0;
      return { text: 'Cancel', act: 'cancel', off: i.key === 'ytmusic', pct, line: p.step === 'copy' ? 'Copying to the Q2…' : p.step ? (pct < 100 ? `Downloading ${Math.floor(pct)}%` : 'Checking the download…') : 'Getting ready…' };
    }
    if (at > 0) return { text: 'Cancel', act: 'cancel', line: 'Waiting…' };
    if (on && on.update) return { text: 'Update', act: 'install', accent: true, off: !usable(chosen()) };
    if (on) return { text: 'Installed', act: 'open' };
    return { text: 'Install', act: 'install', accent: true, off: !usable(chosen()) };
  }
  function press(i) {
    const { act } = stateOf(i);
    if (act === 'install') add([i.key]);
    else if (act === 'open') go(i.key);
    else {
      const q = queue();
      if (q[0] === i.key) window.q2.cancel(letter); else q.splice(q.indexOf(i.key), 1);
      tick();
    }
  }

  // ------------------------------------------------------------ the queue
  async function add(keys) {
    const q = queue(), at = letter;
    if (runOf(at).on && !q.length) { toast('Wait for the current task to finish.', true); return; }
    q.push(...keys.filter(k => !q.includes(k)));
    tick();
    if (q.running) return;
    q.running = true;
    const run = runOf(at);
    Object.assign(run, { on: true, summary: null, errors: null, act: null });
    let last = '';
    while (q.length) {
      const i = by(q[0]), was = at === letter ? card[i.key] : null;
      q.now = null;
      run.act = { title: `Getting ${i.name}`, file: `By ${i.owner}` };
      setStatus(`Installing ${i.name}…`, at);
      renderDevice(); tick();
      const r = i.key === 'ytmusic' ? await window.q2.ytmInstall(at) : await window.q2.storeInstall(at, i.key);
      // Without the player it still plays, at 128 kbps: updateYtm says what went wrong
      const player = !r.error && !r.cancelled && i.key === 'ytmusic' ? await updateYtm(false, true, at) : null;
      q.shift(); q.now = null;
      if (r.error) {
        toast(`Couldn’t install ${i.name}: ${r.error}.`, true);
        if (r.offline) q.length = 0;      // the rest would fail the same
      } else if (!r.cancelled) {
        last = i.name;
        if (!player || !player.error) toast(was ? `${i.name} is up to date on your Q2.${i.key === 'ytmusic' ? ' Turn the Q2 off and on again before you open it.' : ''}` : i.kind === 'theme' ? `${i.name} is on your Q2. Choose it in ${placeOnQ2(i)}.${i.needs ? ` It needs ${i.needs}.` : ''}` : `${i.name} is on your Q2. Find it in ${placeOnQ2(i, r)}.`);
        // What it needs to work goes after it
        for (const id of r.needs || []) { const n = items.find(x => x.id === id && x.kind !== 'theme' && !x.dropped); if (n && !(card[n.key]) && !q.includes(n.key)) q.unshift(n.key); }
      }
      if (at === letter) await readCard();
    }
    q.running = false;
    Object.assign(run, { on: false, act: null, status: last ? 'Eject the card before unplugging it.' : 'Ready' });
    renderDevice(); tick();
    await refreshDrives();
  }

  async function removeItem(i) {
    const at = letter, run = runOf(at);
    if (run.on) { toast('Wait for the current task to finish.', true); return; }
    Object.assign(run, { on: true, summary: null, errors: null, act: null, status: `Removing ${i.name}…` });
    renderDevice(); tick();
    const r = await window.q2.storeRemove(at, i.key);
    Object.assign(run, { on: false, status: r.removed ? 'Eject the card before unplugging it.' : 'Ready' });
    if (r.error) toast(`Couldn’t remove ${i.name}: ${r.error}.`, true);
    else if (r.removed) toast(`${i.name} was removed.`);
    renderDevice();
    await refreshDrives();
  }

  // ------------------------------------------------------------ the card and the catalogue
  async function readCard(check) {
    const at = letter;
    const got = await window.q2.storeState(at, check);
    if (at !== letter) return;
    // Without a check, what's already known to have an update keeps it
    if (!check) for (const [k, v] of Object.entries(got)) if (!v.update && card[k] && card[k].update && card[k].version === v.version) v.update = card[k].update;
    const changed = JSON.stringify(Object.keys(got).sort()) !== JSON.stringify(Object.keys(card).sort()) || (check && JSON.stringify(got) !== JSON.stringify(card));
    card = got;
    if (changed && page) render(true); else tick();
  }
  async function checkCard() {
    if (!usable(chosen()) || (checked[letter] && Date.now() - checked[letter] < 600000)) return;
    checked[letter] = Date.now();
    await readCard(true);
  }
  // Another device was chosen, or something was plugged in or out
  async function device() {
    const d = chosen(), now = usable(d) ? d.letter : '', other = now !== letter;
    if (other) { letter = now; card = {}; if (now) delete checked[now]; }
    if (now && !queue().running) await readCard();
    if (page && other) render();
    tick();
    if (page && now) checkCard();
  }
  async function load(force) {
    if (loading) return loading;
    loading = window.q2.storeCatalogue(force);
    const c = await loading;
    loading = null;
    loaded = Date.now();
    items = c.items.map(i => (i.key === 'ytmusic' ? { ...i, ...YTM } : i));
    if (offline && !c.offline) checked = {};      // the card couldn't be checked either
    offline = c.offline || null;
    if (c.sheet) document.documentElement.style.setProperty('--store-icons', `url("${c.sheet}")`);
    if (page) render(true);
    if (letter && !queue().running) await readCard();
    checkCard();
  }

  // What's new in the store shows by itself, without closing Q2 Sync
  function renew() {
    if (!page || !items.length || Date.now() - loaded < 600000 || Object.values(queues).some(q => q.running)) return false;
    load();
    return true;
  }

  // ------------------------------------------------------------ drawing
  function iconOf(i, big) {
    if (i.key === 'ytmusic') { const img = el('img', 's-icon'); img.src = 'ytmusic.svg'; img.alt = ''; if (big) img.classList.add('big'); return img; }
    const d = el('div', 's-icon s-square' + (big ? ' big' : ''));
    d.style.setProperty('--x', (i.icon || 0) % 8);
    d.style.setProperty('--y', Math.floor((i.icon || 0) / 8));
    return d;
  }
  function picture(i) {
    const d = el('div', 's-shot');
    d.setAttribute('role', 'img');
    d.setAttribute('aria-label', `${i.name}: Home and Now Playing`);
    const show = src => { if (src) d.style.backgroundImage = `url("${src}")`; };
    if (pictures[i.key]) show(pictures[i.key]);
    else window.q2.storePicture(i.key).then(src => { if (src) pictures[i.key] = src; show(src); });
    return d;
  }
  // Every look that comes in a theme's one download
  function looksOf(i) {
    const box = el('div', 's-looks');
    const show = list => {
      if (list.length < 2) return;
      const g = el('div', 's-grid s-themes');
      g.append(...list.map(l => {
        const c = el('div', 'card s-theme'), d = el('div', 's-shot'), foot = el('div', 's-theme-foot');
        d.style.backgroundImage = `url("${l.src}")`;
        foot.append(el('div', 's-name ellipsis grow', l.name));
        c.append(d, foot);
        return c;
      }));
      box.append(heading(`${list.length} looks in one download`), el('div', 'desc', 'Change them on the Q2 in System settings → Appearance: Variant for the colours, Light Mode for dark and light.'), g);
    };
    if (looks[i.key]) show(looks[i.key]);
    else window.q2.storeLooks(i.key).then(l => { if (l.length) looks[i.key] = l; show(l); });
    return box;
  }
  const pill = i => { const b = button('btn s-pill', '', e => { e.stopPropagation(); press(i); }); b.dataset.pill = i.key; return b; };
  const bar = i => { const b = el('div', 'progress s-bar hidden'); b.dataset.bar = i.key; b.append(el('div', 'progress-fill')); return b; };
  const line = (i, text) => { const l = el('div', 'desc ellipsis', text); l.dataset.line = i.key; l.dataset.text = text; return l; };
  function opener(i) { const b = button('s-open', '', () => go(i.key)); b.setAttribute('aria-label', `${i.name}: details`); return b; }
  function appCard(i) {
    const c = el('div', 'card s-app'), t = el('div', 'grow');
    t.append(el('div', 's-name ellipsis', i.name), line(i, i.short || `By ${i.owner}`));
    c.append(opener(i), iconOf(i), t, pill(i), bar(i));
    return c;
  }
  function themeCard(i) {
    const c = el('div', 'card s-theme'), foot = el('div', 's-theme-foot');
    foot.append(el('div', 's-name ellipsis grow', i.name), pill(i));
    c.append(opener(i), picture(i), foot, bar(i));
    return c;
  }
  const grid = list => { const themes = list.length && list[0].kind === 'theme', g = el('div', themes ? 's-grid s-themes' : 's-grid'); g.append(...list.map(themes ? themeCard : appCard)); return g; };
  const heading = (text, ...more) => { const h = el('div', 's-head'); h.append(el('h2', 'grow', text), ...more); return h; };
  const link = (text, to) => button('s-link', text, () => showView(to));
  const sorted = list => list.slice().sort((a, b) => a.name.localeCompare(b.name));
  // Apps and games, then themes, each kind in its own grid
  function groups(list) {
    const apps = sorted(list.filter(i => i.kind !== 'theme')), themes = sorted(list.filter(i => i.kind === 'theme'));
    return [...(apps.length ? [grid(apps)] : []), ...(apps.length && themes.length ? [heading('Themes')] : []), ...(themes.length ? [grid(themes)] : [])];
  }

  function connectCard() {
    const d = chosen(), c = el('div', 'card s-connect'), t = el('div', 'grow');
    t.append(el('h2', '', 'Connect your Q2 to install'), el('div', 'desc', d && !d.phone && !isUsb(d) && !d.mounted ? 'Your card is here but not mounted. Mount it to install on it.'
      : `${d ? `${cardLabel(d)} isn’t your Q2’s card. ` : ''}Plug it in with USB and turn on USB storage on the Q2, or put its microSD in this computer. You can look around meanwhile.`));
    c.append(t, d && !d.phone && !isUsb(d) && !d.mounted ? button('btn', 'Mount', ejectOrMount) : button('btn', 'Look again', () => refreshDrives()));
    return c;
  }

  function discover() {
    const yt = by('ytmusic'), f = el('div', 'card s-feature'), t = el('div', 'grow'), b = el('div', 's-buttons');
    t.append(el('div', 'eyebrow', 'Featured'), el('h1', '', yt.name), line(yt, yt.short), bar(yt));
    b.append(pill(yt), button('btn', 'Details', () => go(yt.key)));
    f.append(iconOf(yt, true), t, b);
    const apps = FOR_YOU.map(id => items.find(i => i.id === id && i.kind !== 'theme' && shown(i))).filter(Boolean), looks = LOOKS.map(id => by('t:' + id)).filter(Boolean);
    return [f, ...(apps.length ? [heading('For your Q2', link('All apps', 'apps')), grid(apps)] : []), ...(looks.length ? [heading('Themes', link('All themes', 'themes')), grid(looks)] : [])];
  }

  function list() {
    if (words) {
      const found = items.filter(i => shown(i) && words.toLowerCase().split(/\s+/).every(w => `${i.name} ${i.short || ''} ${i.desc || ''} ${i.owner} ${i.kind}`.toLowerCase().includes(w)));
      return [heading(`Results for “${words}”`), ...(found.length ? groups(found) : [el('div', 's-empty', 'Nothing matches. Try another word.')])];
    }
    if (page === 'installed') {
      const mine = items.filter(i => card[i.key]), waiting = mine.filter(i => card[i.key].update);
      const all = button('btn accent', 'Update all', () => add(mine.filter(i => card[i.key] && card[i.key].update).map(i => i.key)));
      all.id = 'storeUpdateAll';
      return [heading('Installed', ...(waiting.length > 1 ? [all] : [])),
        ...(mine.length ? groups(mine) : [el('div', 's-empty', letter ? 'Nothing from the store is on this card yet.' : 'Connect your Q2 to see what it has.')])];
    }
    const kind = { apps: 'app', games: 'game', themes: 'theme' }[page];
    const system = i => i.row === 'network' || !!i.where;
    const chips = page !== 'apps' ? [] : CHIPS.map(([id, name]) => { const b = button('btn s-chip', name, () => { chip = id; render(); }); b.setAttribute('aria-pressed', String(chip === id)); return b; });
    const those = items.filter(i => i.kind === kind && shown(i) && (page !== 'apps' || !chip || (chip === 'system' ? system(i) : !system(i) && (i.row || 'streaming') === chip)));
    return [heading(PAGES[page], ...chips), ...(those.length ? groups(those) : [el('div', 's-empty', 'Nothing to show without internet.')]),
      ...(page === 'themes' ? [el('div', 'desc', 'Classic, Minimal, Modern and Classic Modern are already on the Q2: System settings → Appearance → Theme.')] : [])];
  }

  function detail(i) {
    const on = card[i.key], top = el('div', 'card s-feature'), t = el('div', 'grow'), b = el('div', 's-buttons');
    t.append(el('h1', '', i.name), line(i, `By ${i.owner}${on && on.version ? ` · ${on.version}` : i.kind === 'theme' ? ` · version ${i.version}` : ''}${on && on.update ? ` · ${on.update} is out` : ''}`), bar(i));
    b.append(pill(i));
    if (on) { const r = button('btn', 'Remove', () => removeItem(i)); r.dataset.remove = ''; b.append(r); }
    top.append(...(i.kind === 'theme' ? [] : [iconOf(i, true)]), t, b);
    const facts = el('div', 'card settings');
    const fact = (name, value) => { const s = el('div', 'setting s-fact'); s.append(el('div', 'desc', name), typeof value === 'string' ? el('div', 'grow', value) : value); facts.append(s); };
    fact('On the Q2', placeOnQ2(i));
    if (i.needs) fact('Needs', `${i.needs[0].toUpperCase()}${i.needs.slice(1)}. The Q2’s own version is in System settings → About.`);
    if (i.kind !== 'theme') {
      fact('Access', i.root || (on && on.root) ? 'Runs as root: it can read and change anything on the Q2, not only the card.' : 'Like every Q2 app, it can read and change the card and use Wi-Fi. Install apps only from people you trust.');
    }
    fact('Source', button('s-link', `github.com/${i.repo}`, () => window.q2.storeSource(i.key)));
    fact('Safety', i.key === 'ytmusic' ? 'It comes with Q2 Sync and is checked before and after it’s copied.' : 'The download is checked against the size and SHA-256 that GitHub recorded, and read back from the card.');
    return [button('btn s-back', '‹ Back', () => go(null)), ...(i.kind === 'theme' ? [picture(i)] : []), top, ...(i.desc ? [el('div', 'card s-text', i.desc)] : []), facts, ...(i.kind === 'theme' ? [looksOf(i)] : [])];
  }

  function render(keep) {
    const main = document.querySelector('main'), top = main.scrollTop, i = open && by(open);
    $('store').replaceChildren(
      ...(usable(chosen()) ? [] : [connectCard()]),
      ...(offline ? [el('div', 'card s-note', `${offline[0].toUpperCase()}${offline.slice(1)}.${items.length > 1 ? ' This is the list from last time.' : ''}`)] : []),
      ...(!items.length ? [el('div', 's-empty', 'Opening the store…')] : i ? detail(i) : page === 'discover' && !words ? discover() : list()));
    if (offline) $('store').querySelector('.s-note').append(button('btn', 'Try again', () => load(true)));
    main.scrollTop = keep ? top : 0;
    tick();
  }

  // What changes while something is installed, without drawing the page again
  function tick() {
    if (!items.length) return;
    const root = $('store');
    for (const b of root.querySelectorAll('[data-pill]')) {
      const i = by(b.dataset.pill), s = stateOf(i);
      b.textContent = s.text;
      b.disabled = !!s.off || (s.act === 'install' && runOf(letter).on && !queue().length);
      b.classList.toggle('accent', !!s.accent);
      b.setAttribute('aria-label', `${s.text} ${i.name}`);
    }
    for (const b of root.querySelectorAll('[data-bar]')) {
      const s = stateOf(by(b.dataset.bar));
      b.classList.toggle('hidden', s.pct == null);
      b.firstChild.style.width = (s.pct || 0).toFixed(1) + '%';
    }
    for (const l of root.querySelectorAll('[data-line]')) l.textContent = stateOf(by(l.dataset.line)).line || l.dataset.text;
    for (const b of root.querySelectorAll('[data-remove]')) b.disabled = runOf(letter).on;
    const n = Object.values(card).filter(c => c.update).length;
    for (const b of document.querySelectorAll('.s-badge')) { b.textContent = n; b.classList.toggle('hidden', !n); }
  }

  function go(key) { open = key; render(); }
  // view: one of PAGES, or anything else when the store is left
  function show(view) {
    page = Object.hasOwn(PAGES, view) ? view : null;
    document.body.classList.toggle('store', !!page);
    open = null; words = ''; $('storeSearch').value = '';
    if (!page) return;
    render();
    if (!items.length || offline) load(!!offline); else if (!renew()) checkCard();
  }
  function start() {
    $('storeSearch').addEventListener('input', () => { words = $('storeSearch').value.trim(); open = null; render(); });
    $('storeSearch').addEventListener('keydown', e => { if (e.key === 'Escape') { $('storeSearch').value = ''; words = ''; render(); } });
    $('storeEject').addEventListener('click', ejectOrMount);
    window.addEventListener('focus', renew);
    window.q2.on('progress', p => {
      if (!p.store) return;
      const q = queues[p.letter];
      if (q && q[0] === p.store) q.now = p;
      if (p.letter === letter && page) tick();
    });
  }
  return { start, show, device, stop: () => queue().splice(1) };
})();
