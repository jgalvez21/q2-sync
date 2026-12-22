// The Q2 Pod firmware (DiamondBond/q2-pod) for the card: gets the latest release's update.tar, checks
// it and puts it at the card's root, where the Q2's System Update → TF card update looks for it.
// Nothing is flashed from here: that is started on the Q2.
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const AUTHOR = 'DiamondBond';
const REPO = AUTHOR + '/q2-pod';
const NAME = 'update.tar';
const PART = NAME + '.q2part';
const MB = 1024 * 1024;
const MAX = 300 * MB;            // the tar is about 50 MB
const HOUR = 3600 * 1000;
const INFO = 'firmware_v20.info';
const IMAGES = ['recovery-update/xImage', 'recovery-update/rootfs.squashfs'];

const hash = (kind, data) => crypto.createHash(kind).update(data).digest('hex');
const offline = e => new Error(e.name === 'TimeoutError' ? 'GitHub took too long to answer. Try again' : 'couldn’t reach GitHub. Check the internet connection');

// The latest release (never a beta: GitHub leaves those out), as GitHub recorded its update.tar:
// {version, url, size, sha256, notes, published}. Asked at most once an hour.
let cached = null;
async function latest({ fetchImpl = fetch, now = Date.now() } = {}) {
  if (cached && now - cached.at < HOUR) return cached.release;
  let res;
  try {
    res = await fetchImpl(`https://api.github.com/repos/${REPO}/releases/latest`,
      { headers: { 'User-Agent': 'Q2-Sync', Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(20000) });
  } catch (e) { throw offline(e); }
  if (res.status === 403 || res.status === 429) throw new Error('GitHub is busy. Try again in an hour');
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const release = parseRelease(await res.json());
  cached = { at: now, release };
  return release;
}

// Two records of the file have to agree: the SHA-256 the author writes in the release's notes, and the
// one GitHub made of what was uploaded. A file swapped later changes only GitHub's. The author signs
// nothing, so someone in control of the author's account could still change both.
function parseRelease(r) {
  const version = String(r.tag_name || '');
  const asset = (r.assets || []).find(a => a.name === NAME);
  const sha256 = /^sha256:([0-9a-f]{64})$/.exec((asset && asset.digest) || '');
  if (!/^\d+\.\d+\.\d+$/.test(version) || !asset || !sha256 || !(asset.size > 0 && asset.size <= MAX)) {
    throw new Error('the latest Q2 Pod release has no update this app can check');
  }
  const by = u => u && u.login;
  if (by(r.author) !== AUTHOR || by(asset.uploader) !== AUTHOR) throw new Error('the latest Q2 Pod update wasn’t published by its author, so it isn’t used');
  const listed = String(r.body || '').toLowerCase().match(/\b[0-9a-f]{64}\b/g) || [];
  if (!listed.length) throw new Error('the latest Q2 Pod release doesn’t list its author’s checksum, so it can’t be verified');
  if (!listed.includes(sha256[1])) throw new Error('the latest Q2 Pod update doesn’t match its author’s checksum: it may have been changed, so it isn’t used');
  return {
    version, size: asset.size, sha256: sha256[1], published: r.published_at,
    url: `https://github.com/${REPO}/releases/download/${version}/${NAME}`,
    notes: `https://github.com/${REPO}/releases/tag/${version}`,
  };
}

// The plain files and folders of a tar, as {name, data}.
function untar(buf) {
  const out = [];
  for (let at = 0; at + 512 <= buf.length && buf[at];) {
    const text = (from, len) => buf.toString('latin1', at + from, at + from + len).replace(/\0.*$/s, '').trim();
    const size = parseInt(text(124, 12) || '0', 8);
    if (!(size >= 0) || at + 512 + size > buf.length) throw new Error('it’s cut short');
    out.push({ name: text(0, 100).replace(/\/$/, ''), data: buf.subarray(at + 512, at + 512 + size) });
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

// The version an update carries: V2070 is Q2 Pod 2.0.7, V2071 its beta 1. Anything else (Shanling's
// own V1.39, say) as it's written.
function versionName(v) {
  const m = /^V(\d)(\d)(\d)(\d)$/.exec(v);
  return m ? `${m[1]}.${m[2]}.${m[3]}${m[4] === '0' ? '' : ` beta ${m[4]}`}` : v;
}

// What the Q2 checks before it flashes, checked here first: that this is an update for a Q2, with
// its two images whole. Returns its version.
function check(tar) {
  const files = new Map(untar(tar).map(f => [f.name, f.data]));
  const info = files.has(INFO) ? files.get(INFO).toString('latin1').trim().split('\n') : [];
  if (info[0] !== 'Shanling Q2') throw new Error('it isn’t an update for the Shanling Q2');
  const sums = new Map(info.slice(2).map(l => l.trim().split(/\s+/).reverse()));
  for (const name of IMAGES) {
    if (!files.has(name) || !files.get(name).length || hash('md5', files.get(name)) !== sums.get(name)) throw new Error(`its ${path.posix.basename(name)} is damaged`);
  }
  return versionName(info[1].trim());
}

async function download(release, { fetchImpl = fetch, signal, onBytes = () => { } }) {
  const chunks = [];
  let got = 0;
  // Ends a download that stops moving, however long a slow one takes
  const stall = new AbortController();
  let timer;
  const alive = () => { clearTimeout(timer); timer = setTimeout(() => stall.abort(), 45000); };
  try {
    alive();
    const res = await fetchImpl(release.url, { headers: { 'User-Agent': 'Q2-Sync' }, signal: AbortSignal.any([stall.signal, ...(signal ? [signal] : [])]) });
    if (!res.ok) throw Object.assign(new Error(`GitHub answered ${res.status}`), { ours: true });
    for await (const c of res.body) {
      alive();
      got += c.length;
      if (got > release.size) break;
      chunks.push(c);
      onBytes(got);
    }
  } catch (e) { throw e.ours || (signal && signal.aborted) ? e : new Error('the download was interrupted. Try again'); } finally { clearTimeout(timer); }
  const tar = Buffer.concat(chunks);
  if (got !== release.size || hash('sha256', tar) !== release.sha256) throw new Error('the download was damaged. Try again');
  return tar;
}

// Puts release on the card. The card's old update.tar stays until the new one is whole.
async function install(cardRoot, release, { fetchImpl, signal, onProgress = () => { } } = {}) {
  // The Q2 unpacks the update next to it, and wants 100 MB free to start
  const s = await fsp.statfs(cardRoot);
  const need = release.size * 2 + 100 * MB, free = s.bavail * s.bsize;
  if (free < need) throw new Error(`the card needs ${Math.ceil(need / MB)} MB free and has ${Math.floor(free / MB)} MB`);

  const tar = await download(release, { fetchImpl, signal, onBytes: n => onProgress('download', n) });
  let version;
  try { version = check(tar); } catch (e) { throw new Error(`this update can’t be used: ${e.message}`); }
  if (version !== release.version) throw new Error(`this update can’t be used: it says it’s ${version}, not ${release.version}`);

  const dst = path.join(cardRoot, NAME), part = path.join(cardRoot, PART);
  try {
    const f = await fsp.open(part, 'w');
    try {
      for (let at = 0; at < tar.length; at += 4 * MB) {
        if (signal) signal.throwIfAborted();
        await f.writeFile(tar.subarray(at, at + 4 * MB));
        await f.sync();     // the progress is the card's, not the memory's
        onProgress('copy', Math.min(at + 4 * MB, tar.length));
      }
    } finally { await f.close(); }
    if (hash('sha256', await fsp.readFile(part)) !== release.sha256) throw new Error('the card didn’t keep the update as it was written. Check the card');
    if (signal) signal.throwIfAborted();
    await fsp.rename(part, dst);
  } catch (e) {
    await fsp.rm(part, { force: true }).catch(() => { });
    throw e;
  }
  return { version };
}

// Is the card's update.tar exactly release's? Read whole once, then again only when the file changes.
const read = new Map();
async function matches(cardRoot, release) {
  const file = path.join(cardRoot, NAME);
  try {
    const st = await fsp.stat(file);
    if (st.size !== release.size) return false;
    const seen = read.get(file), stamp = `${st.size} ${st.mtimeMs}`;
    if (seen && seen.stamp === stamp) return seen.sha256 === release.sha256;
    const sha256 = hash('sha256', await fsp.readFile(file));
    read.set(file, { stamp, sha256 });
    return sha256 === release.sha256;
  } catch { return false; }
}

// The update.tar at the card's root: {version, size}, version null when it can't be told, or null
// without one. Reads only its start. Says nothing of the firmware the Q2 runs: the card doesn't know.
async function onCard(cardRoot) {
  let f;
  try { f = await fsp.open(path.join(cardRoot, NAME), 'r'); } catch { return null; }
  try {
    const buf = Buffer.alloc(1024);
    await f.read(buf, 0, 1024, 0);
    const lines = buf.toString('latin1', 512).split('\n');
    const ours = buf.toString('latin1', 0, INFO.length) === INFO && lines[0] === 'Shanling Q2';
    return { version: ours ? versionName(lines[1].trim()) : null, size: (await f.stat()).size };
  } catch { return null; } finally { await f.close(); }
}

module.exports = { latest, parseRelease, check, download, install, onCard, matches, versionName, forget: () => { cached = null; read.clear(); } };
