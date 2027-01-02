// Signs the card's YouTube Music and YouTube apps in from this computer: takes YouTube's cookies, and
// no others, from a Firefox opened for it (own-firefox.js), asks YouTube Music whose they are, and leaves them on the card in each app's
// cookies.txt, which the app takes, checks and deletes when it's opened on the Q2. Nothing is kept on the computer, and the
// cookies never reach the window or a log.
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');

const MUSIC = 'https://music.youtube.com';
// A desktop browser's, as q2-ytmusic's own
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';

// Where Firefox keeps its profiles: the installer and the Microsoft Store's; on Linux the usual ones,
// Flatpak's and Ubuntu's snap (the list yt-dlp has).
function profileFolders({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  if (platform === 'win32') {
    const roaming = env.APPDATA || path.join(home, 'AppData', 'Roaming'), localData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return [path.join(roaming, 'Mozilla', 'Firefox', 'Profiles'),
      path.join(localData, 'Packages', 'Mozilla.Firefox_n80bbvh6b1yt2', 'LocalCache', 'Roaming', 'Mozilla', 'Firefox', 'Profiles')];
  }
  return [path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'mozilla/firefox'), path.join(home, '.mozilla/firefox'),
    path.join(home, 'snap/firefox/common/.mozilla/firefox'),
    path.join(home, '.var/app/org.mozilla.firefox/config/mozilla/firefox'), path.join(home, '.var/app/org.mozilla.firefox/.mozilla/firefox')];
}

function databases(folders) {
  const found = [];
  for (const dir of folders) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const n of names) { const f = path.join(dir, n, 'cookies.sqlite'); if (fs.existsSync(f)) found.push(f); }
  }
  return found;
}

// YouTube's cookies in one profile. Firefox may be open and keeps the file to itself, so a copy is
// read, with its -wal, where the newest cookies are. The copy goes at once.
async function rowsOf(file) {
  const { DatabaseSync } = require('node:sqlite');
  const work = await fsp.mkdtemp(path.join(os.tmpdir(), 'q2signin-'));
  try {
    const copy = path.join(work, 'c.sqlite');
    await fsp.copyFile(file, copy);
    await fsp.copyFile(file + '-wal', copy + '-wal').catch(e => { if (e.code !== 'ENOENT') throw e; });
    const db = new DatabaseSync(copy);
    try {
      const ms = db.prepare('PRAGMA user_version').get().user_version >= 16;      // expiry is in milliseconds since Firefox 142
      return db.prepare(`SELECT host, name, value, path, isSecure, lastAccessed, originAttributes AS origin, CAST(expiry AS REAL) AS expiry FROM moz_cookies
        WHERE host IN ('.youtube.com', 'music.youtube.com', '.music.youtube.com') AND path = '/'`).all()
        .map(r => ({ ...r, lastAccessed: Number(r.lastAccessed), expiry: Math.floor(ms ? r.expiry / 1000 : r.expiry) }));
    } finally { db.close(); }
  } finally { await fsp.rm(work, { recursive: true, force: true, maxRetries: 3 }); }
}

// The YouTube sign-ins in Firefox, the last used first: each {cookies, id}. A profile can have several,
// one in each container. Cookies kept for other sites' pages (partitionKey) aren't a sign-in.
// firefox: whether it was ever used here. unread: a profile that couldn't be read, and why.
async function sessions(folders = profileFolders(), now = Date.now()) {
  const files = databases(folders), found = [];
  let unread = null;
  for (const f of files) {
    let rows;
    try { rows = await rowsOf(f); } catch (e) { unread = e.message; continue; }
    const groups = new Map();
    for (const r of rows) {
      if (r.origin.includes('partitionKey') || r.expiry * 1000 < now || /[\t\r\n]/.test(r.name + r.value)) continue;
      if (!groups.has(r.origin)) groups.set(r.origin, []);
      groups.get(r.origin).push(r);
    }
    for (const cookies of groups.values()) {
      const key = cookies.find(c => c.name === 'SAPISID') || cookies.find(c => c.name === '__Secure-3PAPISID');
      if (!key) continue;      // signed out
      found.push({ cookies, id: crypto.createHash('sha256').update(key.value).digest('hex'), used: Math.max(...cookies.map(c => c.lastAccessed)) });
    }
  }
  found.sort((a, b) => b.used - a.used);
  return { firefox: files.length > 0, unread, list: found };
}

function authorization(values, seconds) {
  const sid = { SAPISIDHASH: values.SAPISID || values['__Secure-3PAPISID'], SAPISID1PHASH: values['__Secure-1PAPISID'], SAPISID3PHASH: values['__Secure-3PAPISID'] };
  return Object.entries(sid).filter(([, v]) => v)
    .map(([k, v]) => `${k} ${seconds}_${crypto.createHash('sha1').update(`${seconds} ${v} ${MUSIC}`).digest('hex')}`).join(' ');
}

function accountName(o) {
  if (!o || typeof o !== 'object') return '';
  const n = o.accountName;
  if (n) { const t = n.simpleText || (n.runs || []).map(r => r.text).join(''); if (t) return t; }
  for (const v of Object.values(o)) { const t = accountName(v); if (t) return t; }
  return '';
}

// Asks YouTube Music, as q2-ytmusic does: {ok, name}, or {ok: false} when it refuses the cookies.
// Throws when it can't be asked.
async function account(cookies, fetchImpl = fetch) {
  const values = Object.fromEntries(cookies.map(c => [c.name, c.value]));
  const now = new Date(), version = `1.${now.toISOString().slice(0, 10).replace(/-/g, '')}.01.00`;
  const r = await fetchImpl(`${MUSIC}/youtubei/v1/account/account_menu?prettyPrint=false`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA, Origin: MUSIC, 'X-Origin': MUSIC, Referer: MUSIC + '/',
      'X-YouTube-Client-Name': '67', 'X-YouTube-Client-Version': version, 'X-Goog-AuthUser': '0',
      Cookie: Object.entries(values).map(([k, v]) => `${k}=${v}`).join('; '), Authorization: authorization(values, Math.floor(now / 1000)) },
    body: JSON.stringify({ context: { client: { clientName: 'WEB_REMIX', clientVersion: version, hl: 'en' }, user: {} } }),
  });
  if (r.status === 401 || r.status === 403) return { ok: false };
  if (!r.ok) throw new Error(`YouTube Music answered HTTP ${r.status}`);
  const body = await r.json();
  const flag = ((body.responseContext || {}).serviceTrackingParams || []).flatMap(p => p.params || []).find(p => p.key === 'logged_in');
  const name = accountName(body);
  return (flag ? flag.value === '1' : !!name) ? { ok: true, name } : { ok: false };
}

// Whether a sign-in is whole. YouTube takes one a moment before the browser has all of it: LOGIN_INFO comes
// with the last page of signing in, and the SIDTS that Google's newer sign-ins need a little later.
const whole = cookies => ['LOGIN_INFO', '__Secure-1PSIDTS'].every(n => cookies.some(c => c.name === n && c.value));

const netscape = cookies => '# Netscape HTTP Cookie File\n' + cookies.map(c =>
  [c.host, c.host.startsWith('.') ? 'TRUE' : 'FALSE', c.path, c.isSecure ? 'TRUE' : 'FALSE', c.expiry, c.name, c.value].join('\t') + '\n').join('');

// The apps on the card that sign in this way: q2-ytmusic, and the YouTube app made from it
// (lampsonlnguyen/q2-youtube, in the Q2's App Store), which may be in either of the store's folders.
const APPS = [{ name: 'YouTube Music', bin: 'q2-ytmusic', dirs: ['.ytmusic'], auth: 'auth.json' },
  { name: 'YouTube', bin: 'q2-youtube', dirs: ['.youtube', '.q2/apps/youtube'], auth: 'userdata/auth.json' }];
function appsOn(cardRoot) {
  return APPS.flatMap(a => a.dirs.map(d => path.join(cardRoot, d)).filter(d => fs.existsSync(path.join(d, a.bin)) || fs.existsSync(path.join(d, 'q2app')))
    .map(dir => ({ name: a.name, dir, auth: path.join(dir, a.auth) })));
}

// Leaves the sign-in for each app, and gives their names. An app only takes cookies.txt when it's
// signed out, so its earlier sign-in goes, after the new one is written.
async function put(cardRoot, cookies) {
  const text = netscape(cookies), apps = appsOn(cardRoot);
  if (!apps.length) throw new Error('YouTube Music isn’t on this card');
  for (const a of apps) {
    const dst = path.join(a.dir, 'cookies.txt'), tmp = dst + '.tmp';
    try {
      await fsp.writeFile(tmp, text, { mode: 0o600, flush: true });
      if (await fsp.readFile(tmp, 'utf8') !== text) throw new Error('the sign-in didn’t copy correctly: check the card');
      await fsp.rm(dst, { force: true });
      await fsp.rename(tmp, dst);
    } catch (e) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw e; }
    await fsp.rm(a.auth, { force: true });
  }
  return apps.map(a => a.name);
}

// The apps there, by name, each 'waiting' (the Q2 has yet to take the sign-in), 'in' or 'out'.
function onCard(cardRoot) {
  return Object.fromEntries(appsOn(cardRoot).map(a => [a.name, fs.existsSync(a.auth) ? 'in' : fs.existsSync(path.join(a.dir, 'cookies.txt')) ? 'waiting' : 'out']));
}

// The sign-in Firefox has now that YouTube takes: {cookies, name}, with unchecked when YouTube can't be
// asked, or null cookies with firefox and unread. refused remembers the ones YouTube said no to, so they
// aren't asked about again.
async function look({ folders, refused = new Set(), fetchImpl } = {}) {
  const s = await sessions(folders);
  let offline = null;
  for (const one of s.list) {
    if (refused.has(one.id)) continue;
    let who;
    try { who = await account(one.cookies, fetchImpl); } catch { offline = offline || one; continue; }
    if (!who.ok) { refused.add(one.id); continue; }
    return { cookies: one.cookies, name: who.name };
  }
  if (offline) return { cookies: offline.cookies, name: '', unchecked: true };
  return { cookies: null, firefox: s.firefox, unread: s.unread };
}

// Signs the card in with it. {done, name, apps, unchecked} or {done: false, firefox, unread}.
async function signIn(cardRoot, o) {
  const { cookies, ...r } = await look(o);
  return cookies ? { done: true, ...r, apps: await put(cardRoot, cookies) } : { done: false, ...r };      // unchecked: the Q2 checks it anyway
}

module.exports = { profileFolders, rowsOf, sessions, account, put, onCard, appsOn, whole, look, signIn, MUSIC };
