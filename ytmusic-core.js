// YouTube Music on the Q2 (jgalvez21/q2-ytmusic): its 256 kbps Premium audio needs YouTube's player
// JavaScript prepared by yt-dlp's solver (EJS), which takes more memory than the Q2's 128 MB. This
// prepares the current player here, compiles it to QuickJS bytecode with the same QuickJS the Q2
// runs (as WebAssembly), checks the Q2's way of loading it gives the same answers, and writes it
// to the card's .ytmusic/player/. Runs in its own process (ytmusic-job.js), never Electron's main.
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');
const crypto = require('crypto');

const ASSETS = path.join(__dirname, 'ytmusic');
const VERSIONS = JSON.parse(fs.readFileSync(path.join(ASSETS, 'versions.json'), 'utf8'));
const YT = 'https://www.youtube.com';
// yt-dlp's tv_downgraded client, which the Q2 asks for Premium streams as: its player's STS must
// carry the suffix 001 (8 digits), which the "tcl" variants of the player have. Like yt-dlp
// (2026.12.12, default player_js_variant "001>tcl,75013312.001>tv_tcl"), a few players are taken
// from another 001 variant: VERSIONS.overrides lists them by player id.
const TV_UA = 'Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version';
const WEB_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
// Test challenges: what the Q2 will be asked is the same kind of string.
const TEST = {
  n: ['rYKKd90cGmViBQaX', 'ZdZIqFPQK-Ty8wId'],
  sig: [Array.from({ length: 107 }, (_, i) => (0x30 + i).toString(16).padStart(2, '0')).join('')],
};

async function fetchText(url, ua, fetchImpl) {
  const res = await (fetchImpl || fetch)(url, { headers: { 'User-Agent': ua, 'Accept-Language': 'en-US,en;q=0.9' }, redirect: 'follow' });
  if (!res.ok) throw new Error(`${new URL(url).pathname}: HTTP ${res.status}`);
  return res.text();
}

// The player YouTube serves now: the TV page's, else the embed API's.
async function currentPlayerId(fetchImpl) {
  const tries = [
    [`${YT}/tv`, TV_UA, /\/s\/player\/([0-9a-f]{8,})\//],
    [`${YT}/iframe_api`, WEB_UA, /\\?\/s\\?\/player\\?\/([0-9a-f]{8,})\\?\//],
  ];
  let last;
  for (const [url, ua, re] of tries) {
    try {
      const m = re.exec(await fetchText(url, ua, fetchImpl));
      if (m) return m[1];
      last = new Error(`no player in ${url}`);
    } catch (e) { last = e; }
  }
  throw new Error(`Couldn't find YouTube's current player (${last && last.message})`);
}

function extractSts(code) {
  const m = /(?:signatureTimestamp|sts)\s*:\s*([0-9]{5,8})/.exec(code);
  if (!m) throw new Error('No signature timestamp in the player');
  return Number(m[1]);
}

// Which variant of player id to prepare: {variant, variantPath}.
function playerVariant(id) {
  const o = (VERSIONS.overrides || {})[id];
  return o ? { variant: o.variant, variantPath: o.variantPath } : { variant: VERSIONS.variant, variantPath: VERSIONS.variantPath };
}

// The TV client rejects a 5-digit STS, so a player without the 001 suffix would only ever get 128k.
function checkSts(sts, id) {
  const s = String(sts);
  if (s.length !== 8 || !s.endsWith('001')) {
    throw new Error(`Player ${id} has STS ${s}, not an 8-digit one ending in 001: YouTube changed its player variants, not copied`);
  }
}

// yt-dlp's EJS solver, in a sandbox of its own.
function ejsContext() {
  const ctx = vm.createContext({ console: { log() { }, error() { }, warn() { } } });
  vm.runInContext(fs.readFileSync(path.join(ASSETS, 'ejs.js'), 'utf8'), ctx, { filename: 'ejs.js' });
  return ctx;
}

function preprocess(playerCode) {
  const ctx = ejsContext();
  ctx.__input = { type: 'player', player: playerCode, requests: [{ type: 'n', challenges: TEST.n }, { type: 'sig', challenges: TEST.sig }], output_preprocessed: true };
  const out = vm.runInContext('jsc.default(__input)', ctx);
  if (!out || out.type !== 'result' || !out.preprocessed_player) throw new Error(`The solver failed: ${JSON.stringify(out && (out.error || out)).slice(0, 300)}`);
  const answers = {};
  for (const [i, kind] of ['n', 'sig'].entries()) {
    const r = out.responses[i];
    if (!r || r.type !== 'result') throw new Error(`The solver couldn't solve ${kind}: ${r && r.error}`);
    answers[kind] = r.data;
  }
  return { preprocessed: out.preprocessed_player, answers };
}

// QuickJS (the Q2's version, as WebAssembly) on files in dir. Node's WASI calls are each wrapped in
// a plain function: V8's fast API path for them crashes its garbage collector under load.
function runQjs(dir, args) {
  const { WASI } = require('wasi');
  const wasi = new WASI({ version: 'preview1', args: ['qjs', ...args], env: {}, preopens: { '/w': dir }, returnOnExit: true });
  const imports = {};
  for (const [ns, fns] of Object.entries(wasi.getImportObject())) {
    imports[ns] = {};
    for (const [k, f] of Object.entries(fns)) imports[ns][k] = typeof f === 'function' ? function (...a) { return f.apply(this, a); } : f;
  }
  const mod = new WebAssembly.Module(fs.readFileSync(path.join(ASSETS, 'qjs.wasm')));
  const code = wasi.start(new WebAssembly.Instance(mod, imports));
  if (code !== 0) throw new Error(`QuickJS ${args[0].replace('/w/', '')} ended with ${code}`);
}

async function readJSON(p) { try { return JSON.parse(await fsp.readFile(p, 'utf8')); } catch { return null; } }

async function writeAtomic(dst, data) {
  const tmp = dst + '.tmp';
  await fsp.writeFile(tmp, data, { flush: true });
  await fsp.rm(dst, { force: true });
  await fsp.rename(tmp, dst);
}

// cardRoot is the card's root (E:\). log hears each step. Returns {status: 'no-app' | 'current' |
// 'updated', id, sts, made}.
async function prepare({ cardRoot, force = false, fetchImpl, log = () => { } }) {
  const appDir = path.join(cardRoot, '.ytmusic');
  if (!fs.existsSync(appDir)) return { status: 'no-app' };
  const outDir = path.join(appDir, 'player');
  const have = await readJSON(path.join(outDir, 'player.json'));

  log('Finding YouTube’s current player…');
  const id = await currentPlayerId(fetchImpl);
  const { variant, variantPath } = playerVariant(id);
  if (!force && have && have.id === id && (have.variant || VERSIONS.variant) === variant && have.qjs === VERSIONS.qjs && have.ejs === VERSIONS.ejs && fs.existsSync(path.join(outDir, 'player.qbc'))) {
    return { status: 'current', id, sts: have.sts, made: have.made };
  }

  log(`Downloading player ${id}…`);
  const code = await fetchText(`${YT}/s/player/${id}/${variantPath}`, WEB_UA, fetchImpl);
  if (code.length < 100000) throw new Error(`Player ${id} looks incomplete (${code.length} bytes)`);
  const sts = extractSts(code);
  checkSts(sts, id);

  log('Preparing the player…');
  const { preprocessed, answers } = preprocess(code);

  log('Compiling it for the Q2…');
  const work = await fsp.mkdtemp(path.join(os.tmpdir(), 'q2sync-ytm-'));
  try {
    await fsp.writeFile(path.join(work, 'pre.js'), preprocessed);
    await fsp.copyFile(path.join(ASSETS, 'compile.js'), path.join(work, 'compile.js'));
    await fsp.copyFile(path.join(ASSETS, 'verify.js'), path.join(work, 'verify.js'));
    await fsp.writeFile(path.join(work, 'test.json'), JSON.stringify(TEST));
    runQjs(work, ['/w/compile.js', '/w/pre.js', '/w/player.qbc']);

    log('Checking it…');
    runQjs(work, ['/w/verify.js', '/w/player.qbc', '/w/test.json', '/w/check.json']);
    const got = await readJSON(path.join(work, 'check.json'));
    for (const kind of ['n', 'sig']) {
      for (const c of TEST[kind]) {
        if (!got || got[kind][c] !== answers[kind][c] || !answers[kind][c]) {
          throw new Error(`The compiled player gives a different ${kind} answer than the solver: not copied`);
        }
      }
    }

    log('Copying it to the card…');
    const made = new Date().toISOString();
    await fsp.mkdir(outDir, { recursive: true });
    await writeAtomic(path.join(outDir, 'player.qbc'), await fsp.readFile(path.join(work, 'player.qbc')));
    // player.json last: the Q2 takes the player only once it names it
    await writeAtomic(path.join(outDir, 'player.json'), JSON.stringify({ id, variant, sts, made, qjs: VERSIONS.qjs, ejs: VERSIONS.ejs }, null, 2));
    return { status: 'updated', id, sts, made };
  } finally {
    await fsp.rm(work, { recursive: true, force: true });
  }
}

// Is this q2-ytmusic's folder (its manifest or its program), not just any folder of that name?
function isAppDir(dir) {
  return fs.existsSync(path.join(dir, 'q2app')) || fs.existsSync(path.join(dir, 'q2-ytmusic'));
}

// Where q2-ytmusic ended up when it isn't at the card's root: unzipping with Windows' Extract All
// puts it in a folder named after the zip (E:\q2-ytmusic-v1.2-…\.ytmusic), and some unzip into a
// .ytmusic folder of their own (E:\.ytmusic\.ytmusic). Returns that folder, or null.
function findMisplaced(cardRoot) {
  if (isAppDir(path.join(cardRoot, '.ytmusic'))) return null;      // the one the Q2 opens; others are only copies
  return copiesOf(cardRoot)[0] || null;
}
function copiesOf(cardRoot) {
  const nested = path.join(cardRoot, '.ytmusic', '.ytmusic'), found = isAppDir(nested) ? [nested] : [];
  let entries = [];
  try { entries = fs.readdirSync(cardRoot, { withFileTypes: true }); } catch { return found; }
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.') || /^(System Volume Information|\$RECYCLE\.BIN)$/i.test(e.name)) continue;
    const dir = path.join(cardRoot, e.name, '.ytmusic');
    if (isAppDir(dir)) found.push(dir);
  }
  return found;
}

// Takes away the copies the Q2 never opens, left by unzipping by hand: the program's own files, and the
// folders that leaves empty. Anything else in them stays.
async function removeCopies(cardRoot, names) {
  let removed = 0;
  for (const dir of copiesOf(cardRoot)) {
    for (const n of names) await fsp.rm(path.join(dir, n), { force: true });
    for (const d of [dir, path.dirname(dir)]) { if (d !== path.join(cardRoot, '.ytmusic')) await fsp.rmdir(d).catch(() => { }); }
    removed++;
  }
  return removed;
}

// present: q2-ytmusic is at the card's root. misplaced: it's in a folder instead (where). older: it's one
// of the releases before the one bundled here. One this doesn't know (a newer release, or a build of your
// own) isn't, so it is never replaced by an older one. version: the bundled one's, when it's that.
async function status(cardRoot) {
  const appDir = path.join(cardRoot, '.ytmusic');
  const misplaced = findMisplaced(cardRoot);
  if (misplaced) return { present: false, misplaced: path.relative(cardRoot, misplaced) };
  if (!fs.existsSync(appDir)) return { present: false };
  const p = await readJSON(path.join(appDir, 'player', 'player.json'));
  const program = await fsp.readFile(path.join(appDir, 'q2-ytmusic')).then(sha256, () => null);
  return { present: true, older: VERSIONS.app.older.includes(program), version: program === VERSIONS.app.program ? VERSIONS.app.version : null, player: p && { id: p.id, sts: p.sts, made: p.made, current: p.qjs === VERSIONS.qjs && p.ejs === VERSIONS.ejs && (p.variant || VERSIONS.variant) === playerVariant(p.id).variant } };
}

const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');

// The files of a ZIP as {name, data}: stored or deflated entries, which is what package.py writes.
function unzip(buf) {
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('not a ZIP file');
  const files = [];
  let at = buf.readUInt32LE(end + 16);
  for (let n = buf.readUInt16LE(end + 10); n > 0; n--) {
    const method = buf.readUInt16LE(at + 10), packed = buf.readUInt32LE(at + 20), nameLen = buf.readUInt16LE(at + 28);
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen);
    const local = buf.readUInt32LE(at + 42);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + packed);
    if (!name.endsWith('/')) files.push({ name, data: method === 8 ? zlib.inflateRawSync(raw) : raw });
    at += 46 + nameLen + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return files;
}

// Puts the q2-ytmusic that comes with Q2 Sync at the card's root, or updates the one there. Only its
// own files are written: the sign-in, the settings and the player on the card stay.
async function install(cardRoot) {
  const misplaced = findMisplaced(cardRoot);
  if (misplaced) throw new Error(`the card has q2-ytmusic in ${path.relative(cardRoot, misplaced)}: move it first`);
  const zip = await fsp.readFile(path.join(ASSETS, 'q2-ytmusic.zip'));
  if (sha256(zip) !== VERSIONS.app.sha256) throw new Error('the copy of q2-ytmusic in Q2 Sync is damaged: install Q2 Sync again');
  const files = unzip(zip);
  await fsp.mkdir(path.join(cardRoot, '.ytmusic'), { recursive: true });
  for (const f of files) {
    if (!/^\.ytmusic\/[\w.-]+$/.test(f.name)) throw new Error(`unexpected file ${f.name}`);
    const dst = path.join(cardRoot, f.name);
    await writeAtomic(dst, f.data);
    if (sha256(await fsp.readFile(dst)) !== sha256(f.data)) throw new Error(`${f.name} didn’t copy correctly: check the card`);
  }
  const copies = await removeCopies(cardRoot, files.map(f => path.basename(f.name))).catch(() => 0);      // the app is in place all the same
  return { installed: true, version: VERSIONS.app.version, copies };
}

// Moves a misplaced q2-ytmusic to the card's root (a rename: same card, nothing is copied). The
// folder it was unzipped into is removed when that leaves it empty.
async function fixMisplaced(cardRoot) {
  const from = findMisplaced(cardRoot);
  if (!from) return { moved: false };
  const to = path.join(cardRoot, '.ytmusic');
  if (path.dirname(from) === to) {
    // E:\.ytmusic\.ytmusic: lift the inner folder's contents up a level.
    const tmp = path.join(cardRoot, '.ytmusic-moving');
    fs.renameSync(from, tmp);
    for (const name of fs.readdirSync(tmp)) {
      const dst = path.join(to, name);
      if (fs.existsSync(dst)) fs.rmSync(dst, { recursive: true, force: true });
      fs.renameSync(path.join(tmp, name), dst);
    }
    fs.rmdirSync(tmp);
    return { moved: true, from: path.relative(cardRoot, from) };
  }
  if (fs.existsSync(to)) {
    if (fs.readdirSync(to).length) throw new Error('the card already has a .ytmusic folder');
    fs.rmdirSync(to);
  }
  fs.renameSync(from, to);
  const parent = path.dirname(from);
  try { if (!fs.readdirSync(parent).length) fs.rmdirSync(parent); } catch { }
  return { moved: true, from: path.relative(cardRoot, from) };
}

module.exports = { prepare, status, install, unzip, runQjs, fixMisplaced, currentPlayerId, extractSts, checkSts, playerVariant, preprocess, TEST, VERSIONS };
