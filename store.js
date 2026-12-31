// Q2 Store: Q2 Pod's own App Store list (apps, games and themes, each from its author's GitHub release),
// installed straight on the card. Files, folders and records are the ones the Q2's App Store makes, so
// the Q2 lists, updates and removes them as its own. How it does it: patch/netupdate.c in DiamondBond/q2-pod.
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const zlib = require('zlib');
const { promisify } = require('util');
const crypto = require('crypto');
const { download } = require('./firmware');

const RAW = 'https://raw.githubusercontent.com/DiamondBond/';
const THEMES = 'DiamondBond/q2-pod-themes';
const MB = 1024 * 1024;
const MAX_ZIP = 512 * MB, MAX_FILES = 1024 * MB, SPARE = 64 * MB;
const FRESH = 10 * 60 * 1000;
const STORE = '.q2/store', STAGING = STORE + '/staging', APPS = '.q2/apps', THEME_DIRS = ['.q2/themes', 'Q2Pod/themes'];
// Folders of the firmware's own: no app may be called that (CARD_RESERVED in q2-pod's patch/peq.h)
const RESERVED = ['coverflow', 'downpic', 'q2', 'sldp', 'tidal', 'art-file', 'bt', 'log', 'player', 'playing', 'scan-file'];
// Rockbox and its themes live in one folder, whose settings are the person's
const SPECIAL = {
  'q2-rockbox': { id: 'rockbox', dir: '.rockbox', bin: '.rockbox/rockbox', keep: ['.rockbox/config.cfg'], shared: true },
  'q2-rockbox-themes': { id: 'themes', dir: '.rockbox', bin: '', keep: ['.rockbox/config.cfg'], shared: true },
};
const ID = /^[a-z0-9-]{1,15}$/;

const inflate = promisify(zlib.inflateRaw);
const sha256 = d => crypto.createHash('sha256').update(d).digest('hex');
const exists = async p => { try { await fsp.lstat(p); return true; } catch { return false; } };
const isFile = async p => { try { return (await fsp.stat(p)).isFile(); } catch { return false; } };
const text = async (p, max = 1 << 20) => { try { return (await fsp.readFile(p)).subarray(0, max).toString('utf8'); } catch { return ''; } };
const rm = p => fsp.rm(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

// Windows' antivirus holds a file for a moment after it's written
async function rename(from, to) {
  for (let left = process.platform === 'win32' ? 12 : 0; ; left--) {
    try { return await fsp.rename(from, to); } catch (e) {
      if (left <= 0 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e;
      await new Promise(r => setTimeout(r, 250));
    }
  }
}

// ------------------------------------------------------------ GitHub
async function ask(url, { fetchImpl = fetch, ...o } = {}) {
  let res;
  try { res = await fetchImpl(url, { headers: { 'User-Agent': 'Q2-Sync' }, signal: AbortSignal.timeout(20000), ...o }); } catch (e) {
    throw Object.assign(new Error(e.name === 'TimeoutError' ? 'GitHub took too long to answer. Try again' : 'couldn’t reach GitHub. Check the internet connection'), { offline: true });
  }
  if (res.status === 403 || res.status === 429) throw Object.assign(new Error('GitHub is busy. Try again in an hour'), { offline: true });
  return res;
}
async function get(url, o) {
  const res = await ask(url, o);
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  try { return Buffer.from(await res.arrayBuffer()); } catch { throw Object.assign(new Error('the download was interrupted. Try again'), { offline: true }); }
}

// ------------------------------------------------------------ the lists
// "owner/repo Name" a line, under [Games] the games; a "-" before it: taken off the store. Lines the Q2
// would skip are skipped, and so are the language packs (chosen on the Q2) and YouTube Music, which Q2
// Sync brings itself.
function parseSources(list) {
  const items = [];
  let kind = 'app';
  for (const line of list.split('\n')) {
    const s = line.trim();
    if (s[0] === '[') { kind = s.startsWith('[Games]') ? 'game' : s.startsWith('[Languages]') ? 'lang' : 'app'; continue; }
    const m = /^(-?)([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]+)(?:[ \t]+(.+))?$/.exec(s);
    if (!m || kind === 'lang') continue;
    const [, dropped, owner, repo, name] = m;
    const special = Object.hasOwn(SPECIAL, repo) ? SPECIAL[repo] : null;
    const id = special ? special.id : repo.length > 3 && repo.startsWith('q2-') ? repo.slice(3) : repo;
    if (!special && (!ID.test(id) || RESERVED.includes(id) || id === 'ytmusic' || Object.values(SPECIAL).some(x => x.id === id))) continue;
    if (items.some(i => i.id === id)) continue;
    items.push({ key: id, id, kind, name: name || repo, owner, repo: `${owner}/${repo}`, dropped: !!dropped,
      ...(special || { dir: '.' + id, bin: `.${id}/q2-${id}`, keep: [] }) });
  }
  return items;
}

// "id  version  level  Name", two or more spaces between. The level says how new a firmware the theme needs: an
// older one leaves it off its list. The card doesn't say which firmware the Q2 has, so here every level is
// listed, the ones still to come too, and needs says what to look for on the Q2.
const NEEDS = { 6: 'Q2 Pod 2.1.3 or later' };
const needsOf = level => NEEDS[level] || (level > 6 ? 'the newest Q2 Pod' : undefined);
function parseThemes(list) {
  const items = [];
  for (const line of list.split('\n')) {
    const m = /^([a-z0-9-]{1,15}) {2,}([A-Za-z0-9._-]{1,7}) {2,}([1-9][0-9]?) {2,}(\S.*?)\s*$/.exec(line);
    if (!m || RESERVED.includes(m[1]) || items.some(i => i.id === m[1])) continue;
    items.push({ key: 't:' + m[1], id: m[1], kind: 'theme', name: m[4], version: m[2], owner: 'DiamondBond', repo: THEMES, needs: needsOf(+m[3]) });
  }
  return items;
}

// Q2 Pod's own page about its apps, as {'owner/repo': {short, desc}}: what new ones do, until store-text.json
// has them. short is the start, for the lists.
function parseTexts(page) {
  const texts = {};
  const plain = s => s.replace(/<[^>]*>/g, '').replace(/&(lt|gt|quot|#39|nbsp|amp);/g, (_, e) => ({ lt: '<', gt: '>', quot: '"', '#39': '’', nbsp: ' ', amp: '&' }[e])).replace(/\s+/g, ' ').trim();
  for (const m of page.matchAll(/<td[^>]*><b><a href="https:\/\/github\.com\/([\w-]+\/[\w.-]+)">[^<]*<\/a><\/b><\/td>\s*<td[^>]*>(.*?)<\/td>/gs)) {
    const desc = plain(m[2]).slice(0, 600);
    if (desc && !Object.hasOwn(texts, m[1])) texts[m[1]] = { short: desc.split(/(?<=[.!?:]) /)[0].replace(/[.:]$/, ''), desc };
  }
  return texts;
}

// What there is to install: {items, sheet, offline}. item.icon is its square in sheet, a picture of 40 px
// squares, 8 across (0: the one for apps without their own). Kept in cacheDir for when there's no internet:
// then offline says why.
let cached = null;
async function catalogue({ cacheDir, fetchImpl, force, now = Date.now() }) {
  if (cached && !force && now - cached.at < FRESH) return cached.catalogue;
  await fsp.mkdir(cacheDir, { recursive: true });
  const at = n => path.join(cacheDir, n);
  let offline;
  const load = async (name, url, good) => {
    try {
      const data = await get(url, { fetchImpl });
      if (!good(data.toString('utf8'))) throw new Error('GitHub’s answer isn’t the store’s list');
      await fsp.writeFile(at(name), data);
      return data.toString('utf8');
    } catch (e) { offline = offline || e.message; return text(at(name)); }
  };
  const [sources, themes] = await Promise.all([
    load('sources.list', RAW + 'q2-pod/main/sources.list', t => parseSources(t).length),
    load('themes.list', `https://raw.githubusercontent.com/${THEMES}/main/themes.list`, () => true),
  ]);
  const items = [...parseSources(sources), ...parseThemes(themes)];
  if (!items.length) throw new Error(offline || 'the store’s list is empty');
  const [icons, page] = await Promise.all([loadIcons(at, fetchImpl),
    // Only texts: without them the store works the same
    get(RAW + 'q2-pod/main/docs/app-catalogue.md', { fetchImpl }).then(async d => { await fsp.writeFile(at('texts.md'), d); return String(d); }).catch(() => text(at('texts.md')))]);
  const texts = parseTexts(page);
  for (const i of items) if (i.kind !== 'theme' && Object.hasOwn(texts, i.repo)) Object.assign(i, texts[i.repo]);
  for (const i of items) i.icon = i.kind === 'theme' ? 0 : icons.repos.indexOf(i.repo) + 1;
  const c = { items, sheet: icons.sheet, ...(offline ? { offline } : {}) };
  if (!offline) cached = { at: now, catalogue: c };
  return c;
}

// The last line of the icons' list is the picture's SHA-256: they go together or not at all.
async function loadIcons(at, fetchImpl) {
  const none = { repos: [], sheet: null };
  try {
    let list, png = await fsp.readFile(at('icons.png')).catch(() => null);
    try {
      list = await get(RAW + 'q2-pod/main/assets/icons/store.list', { fetchImpl });
      if (!png || !String(list).trim().endsWith(sha256(png))) png = await get(RAW + 'q2-pod/main/assets/icons/store.png', { fetchImpl });
      await fsp.writeFile(at('icons.png'), png);
      await fsp.writeFile(at('icons.list'), list);
    } catch { list = await fsp.readFile(at('icons.list')); png = await fsp.readFile(at('icons.png')); }
    const repos = String(list).trim().split('\n').map(s => s.trim());
    if (repos.pop() !== sha256(png)) return none;
    return { repos, sheet: 'data:image/png;base64,' + png.toString('base64') };
  } catch { return none; }
}

// A theme's picture, or one of its looks', as a data: address
async function screenshot(item, { cacheDir, fetchImpl, look }) {
  const file = path.join(cacheDir, `theme-${item.id}-${item.version}${look ? '.' + look : ''}.png`);
  let png = await fsp.readFile(file).catch(() => null);
  if (!png) {
    png = await get(`https://raw.githubusercontent.com/${THEMES}/main/screenshots/${item.id}${look ? '/' + look : ''}.png`, { fetchImpl });
    if (png.toString('latin1', 0, 4) !== '\x89PNG') throw new Error('not a picture');
    await fsp.mkdir(cacheDir, { recursive: true });
    await fsp.writeFile(file, png);
  }
  return 'data:image/png;base64,' + png.toString('base64');
}

// The looks a theme's one download has, as [{id, name}]: its variants, the first being the one it starts with
// (id ''), and Light when it has both modes. [] for a theme with a single look.
function parseLooks(raw) {
  const looks = [];
  for (const m of raw.matchAll(/^variant ([a-z0-9-]{1,15}) (\S.{0,26}?)\s*$/gm)) if (looks.length < 16) looks.push({ id: looks.length ? m[1] : '', name: m[2] });
  if (/^bundle /m.test(raw)) looks.splice(1, 0, ...(looks.length ? [] : [{ id: '', name: 'Dark' }]), { id: 'light', name: 'Light' });
  return looks;
}
async function looks(item, { cacheDir, fetchImpl }) {
  const file = path.join(cacheDir, `theme-${item.id}-${item.version}.txt`);
  let raw = await text(file);
  if (!raw) {
    raw = String(await get(`https://raw.githubusercontent.com/${THEMES}/main/themes/${item.id}/theme.txt`, { fetchImpl }));
    await fsp.mkdir(cacheDir, { recursive: true });
    await fsp.writeFile(file, raw);
  }
  const found = await Promise.all(parseLooks(raw).map(async l => ({ name: l.name, src: await screenshot(item, { cacheDir, fetchImpl, look: l.id }).catch(() => null) })));
  return found.filter(l => l.src);
}

// ------------------------------------------------------------ the card
// A line of an app's q2app: key=value
const field = (raw, key) => { const m = new RegExp(`^${key}=(.*)$`, 'm').exec(raw); return m ? m[1].replace(/\r$/, '').trim() : ''; };
// Where the Q2 lists it: its row, or what the firmware takes for one without
const rowOf = raw => (['streaming', 'games', 'library', 'network'].includes(field(raw, 'row')) ? field(raw, 'row') : field(raw, 'game') === '1' ? 'games' : 'streaming');
const themeVersion = raw => { const m = /^version (\S+)/m.exec(raw); return m ? m[1] : null; };

// Where item is on the card, or would go. The Q2 moves apps that allow it to .q2/apps by itself.
async function dirOf(root, item) {
  if (item.kind === 'theme') {
    const [now, old] = THEME_DIRS.map(d => `${d}/${item.id}`);
    return !await exists(path.join(root, now, 'theme.txt')) && await exists(path.join(root, old, 'theme.txt')) ? old : now;
  }
  const nested = `${APPS}/${item.id}`;
  if (!item.shared && await isFile(path.join(root, nested, `q2-${item.id}`)) && field(await text(path.join(root, nested, 'q2app'), 510), 'relocatable') === '1') return nested;
  return item.dir;
}
// The App Store's records: which version, and which files it brought. Older cards have them in .q2/apps.
async function record(root, item, ext) {
  const now = `${STORE}/apps/${item.id}${ext}`, old = `${APPS}/${item.id}${ext}`;
  return !await exists(path.join(root, now)) && await exists(path.join(root, old)) ? old : now;
}

// {key: {version, row, root}} of the items on the card. version is null for an app copied by hand.
async function installed(root, items) {
  const found = {};
  await Promise.all(items.map(async item => {
    const dir = await dirOf(root, item);
    if (item.kind === 'theme') {
      const raw = await text(path.join(root, dir, 'theme.txt'), 510);
      if (raw) found[item.key] = { version: themeVersion(raw) };
      return;
    }
    const tag = (await text(path.join(root, await record(root, item, '.tag')), 64)).trim();
    if (!tag && !(item.bin && await isFile(path.join(root, dir, path.posix.basename(item.bin))))) return;
    const raw = await text(path.join(root, dir, 'q2app'), 510);
    found[item.key] = { version: tag || null, row: rowOf(raw), root: field(raw, 'root') === '1' };
  }));
  return found;
}

// The latest release's tag, from where GitHub's page for it leads: its API allows few questions an hour.
const tags = new Map();
async function latestTag(repo, { fetchImpl, now = Date.now() }) {
  const had = tags.get(repo);
  if (had && now - had.at < FRESH) return had.tag;
  const res = await ask(`https://github.com/${repo}/releases/latest`, { fetchImpl, redirect: 'manual' });
  const m = /\/releases\/tag\/([^/?#]+)$/.exec(res.headers.get('location') || '');
  const tag = m ? decodeURIComponent(m[1]) : null;
  tags.set(repo, { at: now, tag });
  return tag;
}

// installed()'s answer, with update: the version waiting for each one that has one.
async function updates(found, items, { fetchImpl } = {}) {
  const queue = items.filter(i => found[i.key] && !i.dropped);
  const result = { ...found };
  let lost = 0;
  await Promise.all([1, 2, 3, 4].map(async () => {
    for (let i; lost < 2 && (i = queue.shift());) {
      let latest = i.version;
      if (i.kind !== 'theme') { try { latest = await latestTag(i.repo, { fetchImpl }); } catch { lost++; continue; } }
      if (latest && latest !== found[i.key].version) result[i.key] = { ...found[i.key], update: latest };
    }
  }));
  return result;
}

// ------------------------------------------------------------ installing
// The release to install: the file as GitHub recorded it when its author uploaded it.
async function release(item, { fetchImpl } = {}) {
  const theme = item.kind === 'theme';
  if (!theme) {
    // Asked for again each time: taking an app off the list is how Q2 Pod stops a bad one
    const now = parseSources(String(await get(RAW + 'q2-pod/main/sources.list', { fetchImpl }))).find(i => i.id === item.id);
    if (!now || now.dropped || now.repo !== item.repo) throw new Error('it was taken off the store');
  }
  const res = await ask(`https://api.github.com/repos/${item.repo}/releases/${theme ? `tags/${item.id}-${item.version}` : 'latest'}`, { fetchImpl });
  if (res.status !== 404 && !res.ok) throw new Error(`GitHub answered ${res.status}`);
  const r = res.ok ? await res.json() : {};
  const asset = (r.assets || []).find(a => (theme ? a.name === item.id + '.zip' : /\.zip$/.test(a.name)));
  const digest = /^sha256:([0-9a-f]{64})$/.exec((asset && asset.digest) || '');
  if (!asset || !digest || !(asset.size > 0 && asset.size <= MAX_ZIP) || !/^https:\/\/github\.com\//.test(asset.browser_download_url)) throw new Error('it has no download this app can check');
  return { version: theme ? item.version : String(r.tag_name), url: asset.browser_download_url, size: asset.size, sha256: digest[1] };
}

// The files of a ZIP under folder/, as {name, size, data()}. Only names every card can hold, once each.
function entries(buf, folder) {
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('not a ZIP file');
  const files = [], seen = new Set();
  let at = buf.readUInt32LE(end + 16);
  for (let n = buf.readUInt16LE(end + 10); n > 0; n--) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('not a ZIP file');
    const flags = buf.readUInt16LE(at + 8), method = buf.readUInt16LE(at + 10), crc = buf.readUInt32LE(at + 16);
    const packed = buf.readUInt32LE(at + 20), size = buf.readUInt32LE(at + 24), nameLen = buf.readUInt16LE(at + 28);
    const type = (buf.readUInt32LE(at + 38) >>> 28), local = buf.readUInt32LE(at + 42);
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen);
    at += 46 + nameLen + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
    // Notes for people and macOS's leftovers stay off the card
    if (!name.startsWith(folder + '/') || name.endsWith('/') || /(^|\/)\._[^/]*$/.test(name)) continue;
    const parts = name.split('/'), same = name.toLowerCase();
    if (parts.some(p => !p || p === '.' || p === '..' || /[. ]$/.test(p) || p.length > 255) || /[\\\x00-\x1f"*:<>?|]/.test(name) || seen.has(same) || (type && type !== 8) || flags & 1 || ![0, 8].includes(method)) {
      throw new Error(`it has an unsafe file (${name.replace(/[\x00-\x1f]/g, '?')})`);
    }
    seen.add(same);
    files.push({ name, size, data: async () => {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const raw = buf.subarray(start, start + packed);
      let data;
      try { data = method ? await inflate(raw, { maxOutputLength: Math.max(size, 1) }) : raw; } catch { }
      if (!data || data.length !== size || zlib.crc32(data) !== crc) throw new Error(`its ${parts.at(-1)} is damaged`);
      return data;
    } });
  }
  return files;
}

// Puts item's latest release on the card, over the one there or as a new one. The card's app isn't touched
// until everything is on the card, read back and right; if a step after that fails, it goes back as it was.
async function install(root, item, { fetchImpl, signal, statfs = fsp.statfs, onProgress = () => { } } = {}) {
  const theme = item.kind === 'theme', folder = theme ? `Q2Pod/themes/${item.id}` : item.dir;
  const at = p => path.join(root, p);
  const backup = `${STORE}/${item.id}.${theme ? 'theme' : 'app'}-old`;
  if (await exists(at(backup))) throw new Error(`an update that was interrupted left the old files in ${backup} on the card. Move that folder somewhere else and try again`);
  if (item.id === 'themes' && !theme && !await isFile(at('.rockbox/rockbox'))) throw new Error('it needs Rockbox. Install Rockbox first');

  const rel = await release(item, { fetchImpl });
  const zip = await download(rel, { fetchImpl, signal, onBytes: n => onProgress('download', n, rel.size) });
  let files;
  try { files = entries(zip, folder); } catch (e) { throw /unsafe/.test(e.message) ? e : new Error('the download isn’t an app for the Q2'); }
  const main = (theme ? folder + '/theme.txt' : item.bin).toLowerCase();
  if (!files.length || (main && !files.some(f => f.name.toLowerCase() === main))) throw new Error(theme ? 'the download isn’t the theme it should be' : 'the download isn’t an app for the Q2');
  if (theme) {
    const raw = String(await files.find(f => f.name.toLowerCase() === main).data());
    if (themeVersion(raw.slice(0, 510)) !== item.version) throw new Error('the download isn’t the theme it should be');
  }
  const mine = [];      // the person's own settings, which a release never replaces
  for (const k of item.keep || []) if (await exists(at(k))) mine.push(k);
  files = files.filter(f => !mine.includes(f.name));

  const total = files.reduce((n, f) => n + f.size, 0), s = await statfs(root), free = s.bavail * s.bsize;
  if (total > MAX_FILES) throw new Error('it’s too big');
  if (free < total + SPARE) throw new Error(`the card needs ${Math.ceil((total + SPARE) / MB)} MB free and has ${Math.floor(free / MB)} MB`);

  // What wasn't there before goes again if this fails
  const had = [];
  for (const d of ['.q2', STORE, STORE + '/apps', APPS, ...THEME_DIRS]) had.push([d, await exists(at(d))]);
  const staged = `${STAGING}/${item.id}`;
  try {
    await rm(at(STAGING));      // the leftovers of an install that was cut
    let done = 0;
    const queue = files.slice();
    onProgress('copy', 0, total);
    let failed = null;
    const copy = async f => {
      if (signal) signal.throwIfAborted();
      const data = await f.data(), p = at(`${staged}/${f.name}`);
      await fsp.mkdir(path.dirname(p), { recursive: true });
      await fsp.writeFile(p, data, { flush: true });
      if (!data.equals(await fsp.readFile(p))) throw new Error('the card didn’t keep the files as they were written. Check the card');
      done += f.size;
      onProgress('copy', done, total);
    };
    // All of them have to have ended before the folder goes, whatever happens to one
    await Promise.all([1, 2, 3, 4, 5, 6].map(async () => {
      for (let f; !failed && (f = queue.shift());) await copy(f).catch(e => { failed = failed || e; });
    }));
    if (failed) throw failed;
    if (signal) signal.throwIfAborted();
    if (theme) await placeTheme(at, `${staged}/${folder}`, await dirOf(root, item), backup);
    else await placeApp(root, item, files.map(f => f.name), staged, backup, rel.version);
  } finally {
    await rm(at(STAGING)).catch(() => { });
    for (const [d, was] of had.reverse()) if (!was) await fsp.rmdir(at(d)).catch(() => { });
  }
  if (theme) return { version: rel.version };
  const raw = await text(at(`${await dirOf(root, item)}/q2app`), 510);
  return { version: rel.version, row: rowOf(raw), root: field(raw, 'root') === '1', needs: field(raw, 'needs').split(',').map(x => x.trim()).filter(x => ID.test(x)) };
}

async function placeTheme(at, from, to, backup) {
  await fsp.mkdir(path.dirname(at(to)), { recursive: true });
  const old = await exists(at(to));
  if (old) await rename(at(to), at(backup));
  try { await rename(at(from), at(to)); } catch (e) { if (old) await rename(at(backup), at(to)); throw e; }
  if (old) await rm(at(backup));
}

async function placeApp(root, item, names, staged, backup, version) {
  const at = p => path.join(root, p);
  const undo = [];
  const move = async (from, to) => { await rename(at(from), at(to)); undo.push(() => rename(at(to), at(from))); };
  const list = await record(root, item, '.files'), tag = await record(root, item, '.tag');
  try {
    let dir = await dirOf(root, item);
    if (dir !== item.dir && field(await text(at(`${staged}/${item.dir}/q2app`), 510), 'relocatable') !== '1') {
      // This release only works from the card's root
      if (await exists(at(item.dir))) throw new Error(`the card already has a ${item.dir} folder`);
      await move(dir, item.dir);
      dir = item.dir;
    }
    if (!await exists(at(dir))) await move(`${staged}/${item.dir}`, dir);
    else {
      // The program goes last: cut before that, the Q2 still starts the old one
      const late = n => n.toLowerCase() === item.bin;
      for (const name of [...names.filter(n => !late(n)), ...names.filter(late)]) {
        const to = dir + name.slice(item.dir.length), old = `${backup}/${name}`;
        const there = await fsp.lstat(at(to)).catch(() => null);
        if (there && !there.isFile()) throw new Error(`${to} on the card is in the way`);
        await fsp.mkdir(path.dirname(at(there ? old : to)), { recursive: true });
        if (there) await move(to, old);
        await move(`${staged}/${name}`, to);
      }
    }
    for (const [file, data] of [[list, names.join('\n') + '\n'], [tag, version]]) {
      const before = await fsp.readFile(at(file)).catch(() => null);
      await fsp.mkdir(path.dirname(at(file)), { recursive: true });
      undo.push(() => (before ? fsp.writeFile(at(file), before, { flush: true }) : rm(at(file))));
      await fsp.writeFile(at(file) + '.tmp', data, { flush: true });
      await rename(at(file) + '.tmp', at(file));
    }
  } catch (e) {
    let lost = false;
    for (const f of undo.reverse()) await f().catch(() => { lost = true; });
    if (lost) throw new Error(`${e.message}. Some of the old files stayed in ${backup} on the card`);
    await rm(at(backup)).catch(() => { });
    throw e;
  }
  await rm(at(backup));
}

// ------------------------------------------------------------ removing
// The app's folder goes whole, with what it saved in it, and its records last: cut before that, it still
// shows as installed and can be removed again.
async function remove(root, item, items) {
  const at = p => path.join(root, p);
  const records = async () => {
    for (const ext of ['.files', '.tag']) for (const d of [STORE + '/apps', APPS]) await rm(at(`${d}/${item.id}${ext}`));
    for (const d of [STORE + '/apps', STORE, APPS, THEME_DIRS[0], '.q2', THEME_DIRS[1], 'Q2Pod']) await fsp.rmdir(at(d)).catch(() => { });      // only when empty
  };
  if (item.kind === 'theme') {
    for (const d of THEME_DIRS) await rm(at(`${d}/${item.id}`));
    return records();
  }
  if (item.shared) {
    if (item.id === 'rockbox') {
      const themes = items.find(i => i.shared && i.id === 'themes');
      if (themes) await remove(root, themes, items);
      await rm(at(item.bin));
    }
    const listOf = async i => (await text(at(await record(root, i, '.files')), 4 * MB)).split('\n').filter(Boolean);
    const others = new Set((await Promise.all(items.filter(i => i.shared && i.id !== item.id).map(listOf))).flat());
    for (const name of await listOf(item)) {
      // The list is a file on the card, which anything can write: nothing outside the folder
      if (others.has(name) || !name.startsWith(item.dir + '/') || name.split('/').includes('..') || name.includes('\\')) continue;
      await rm(at(name));
      for (let d = path.posix.dirname(name); d.startsWith(item.dir); d = path.posix.dirname(d)) if (!await fsp.rmdir(at(d)).then(() => true, () => false)) break;
    }
    return records();
  }
  const dir = await dirOf(root, item);
  const extra = field(await text(at(`${dir}/q2app`), 510), 'removes');      // a second folder of its own
  if (ID.test(extra) && extra.startsWith(item.id + '-') && !items.some(i => i.id === extra)) await rm(at('.' + extra));
  await rm(at(dir));
  await records();
}

module.exports = { parseSources, parseThemes, parseTexts, parseLooks, catalogue, screenshot, looks, installed, updates, release, install, remove, entries, forget: () => { cached = null; tags.clear(); } };
