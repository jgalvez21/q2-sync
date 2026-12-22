// An Android phone on the USB cable, in "File transfer" mode (MTP). Nothing to install on the phone. Linux reads it
// where GNOME mounts it and writes with gio, as Files does; on Windows wpd.cs asks Windows, as Explorer does.
// MTP doesn't let us set a song's date, so the sync record remembers the one the phone gave it (noTimes, in main.js).
// GNOME finds a phone's files by listing every folder on the way, file by file, whenever it's asked for a name it hasn't
// seen, such as a song that isn't there yet. In a big library that takes much longer than the song, so nothing here asks
// for one but the copy itself, which can't avoid it (test/gvfs-phone.js counts them).
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');
const { posix } = path;

const LINUX = process.platform === 'linux';
const problem = (message, code) => Object.assign(new Error(message), { code });
const CHOOSE = 'Unlock the phone, open its USB notification and choose File transfer.';
const GONE = 'The phone was disconnected.';
const STOP_MS = Number(process.env.Q2SYNC_STOP_MS) || 20000;
const blank = (id, label) => ({ letter: `android:${id}`, phone: true, android: true, id, label, root: '', fs: '', size: 0, free: 0, mounted: false, removable: true, apps: [], app: null });
const pick = (stores, chosen) => stores.find(s => s.id === chosen) || stores[0];

// ------------------------------------------------------------ Linux
const mountDir = () => process.env.Q2SYNC_GVFS || `/run/user/${process.getuid()}/gvfs`;
function gio(args, timeout = 60000) {
  return new Promise((resolve, reject) => execFile('gio', args, { timeout, env: { ...process.env, LC_ALL: 'C.UTF-8' } },
    (err, out, stderr) => (err ? reject(new Error(gioError(stderr) || err.message)) : resolve(out))));
}
// 'gio: /run/…/a.mp3: No space left' -> 'No space left'
const gioError = text => String(text).trim().split('\n').pop().replace(/^gio: (.*: )?/, '');

// The phones the USB port sees by these makers, mounted or not: [{serial, name}]. Google (and many others), OnePlus,
// Oppo and Realme, Xiaomi, Motorola, Samsung's phones, Sony, Huawei, Nothing and Fairphone.
const MAKERS = /^(18d1|2a70|22d9|2717|22b8|04e8:68|0fce|12d1:10|2b4c|2ae5|2970)/;
function onUsb(dir = '/sys/bus/usb/devices') {
  const read = (d, f) => { try { return fs.readFileSync(posix.join(dir, d, f), 'utf8').trim(); } catch { return ''; } };
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter(d => MAKERS.test(`${read(d, 'idVendor')}:${read(d, 'idProduct')}`))
    .map(d => ({ serial: read(d, 'serial'), name: read(d, 'product') || 'Android phone' })).filter(p => p.serial);
}
const mounts = () => { try { return fs.readdirSync(mountDir()).filter(n => n.startsWith('mtp:host=')); } catch { return []; } };
// 'mtp:host=OnePlus_GM1917_1a2b3c' has the serial in it, with _ for what a name can't hold
const same = (mount, usb) => decodeURIComponent(mount).includes(usb.serial.replace(/[^\w.-]/g, '_'));

async function listLinux(chosen) {
  const usb = onUsb(), mounted = mounts();
  const phones = mounted.map(name => {
    const known = usb.find(u => same(name, u));
    const d = blank(name.slice(9), known ? known.name : decodeURIComponent(name.slice(9)).split('_').slice(0, -1).join(' ') || 'Android phone');
    d.dir = posix.join(mountDir(), name);
    return d;
  });
  await Promise.all(phones.map(async d => {
    try {
      const stores = (await fs.promises.readdir(d.dir, { withFileTypes: true })).filter(e => e.isDirectory()).map(e => ({ id: e.name, name: e.name }));
      if (!stores.length) throw problem(CHOOSE);
      d.apps = stores;
      d.app = pick(stores, chosen);
      d.root = posix.join(d.dir, d.app.id);
      const s = await fs.promises.statfs(d.root);
      d.size = s.blocks * s.bsize; d.free = s.bavail * s.bsize;
      d.mounted = true;
    } catch (e) { d.problem = e.code ? `Couldn’t read the phone: ${e.message}` : e.message; d.waiting = true; }
  }));
  const rest = usb.filter(u => !mounted.some(m => same(m, u))).map(u => ({ ...blank(u.serial, u.name), problem: CHOOSE, waiting: true }));
  return [...phones, ...rest];
}

function openLinux(drive) {
  const fsp = fs.promises;
  const known = new Set(), whole = new Set();       // folders that are there, and those whose every folder is known
  let links = null;
  // Copying into a folder makes GNOME look for the song once, and copying to a name, twice. The song takes its
  // name on the phone from a link to it.
  const named = (src, name) => {
    if (!links) links = fs.mkdtempSync(posix.join(os.tmpdir(), 'q2sync-'));
    const dir = fs.mkdtempSync(posix.join(links, 'l')), link = posix.join(dir, name);
    fs.symlinkSync(posix.resolve(src), link);
    return { link, drop: () => fs.rmSync(dir, { recursive: true, force: true }) };
  };
  return {
    // direct: an Android phone removes what arrives incomplete, and GNOME the song it replaces
    path: posix, noTimes: true, direct: true,
    get lost() { return !fs.existsSync(drive.dir); },
    exists: async p => fs.existsSync(p),
    async list(dir) {
      const out = [], entries = await fsp.readdir(dir, { withFileTypes: true });
      for (let i = 0; i < entries.length; i += 16) {
        out.push(...await Promise.all(entries.slice(i, i + 16).map(async e => {
          const f = { name: e.name, dir: e.isDirectory(), file: e.isFile() };
          if (f.file) { try { const st = await fsp.stat(posix.join(dir, e.name)); f.size = st.size; f.mtimeMs = st.mtimeMs; } catch { f.failed = true; } }
          return f;
        })));
      }
      for (const f of out) if (f.dir) known.add(posix.join(dir, f.name));
      known.add(dir); whole.add(dir);
      return out;
    },
    async mkdir(p) {
      if (known.has(p)) return;
      const up = posix.dirname(p);
      if (up.startsWith(drive.root + '/')) await this.mkdir(up);
      if (whole.has(up) || !fs.existsSync(p)) {
        try { await gio(['mkdir', p]); whole.add(p); } catch (e) { if (!fs.existsSync(p)) throw e; }
      }
      known.add(p);
    },
    async remove(p) { if (fs.existsSync(p)) await gio(['remove', p]); },
    removeDir(p) { known.delete(p); whole.delete(p); return gio(['remove', p]); },        // main.js only asks for empty ones
    rename: (a, b) => gio(['rename', a, posix.basename(b)]),
    async setTime() { },
    copyIn(src, dst, onBytes) {
      const { link, drop } = named(src, posix.basename(dst));
      const child = spawn('gio', ['copy', '-p', link, posix.dirname(dst)], { env: { ...process.env, LC_ALL: 'C.UTF-8' } });
      let stopped = null, errors = '', told = 0;
      const total = fs.statSync(src).size;
      const upTo = n => { if (n > told) { onBytes(n - told); told = n; } };
      child.stdout.on('data', d => { const n = transferred(String(d), total); if (n) upTo(n); });
      child.stderr.on('data', d => { errors += d; });
      const done = new Promise((resolve, reject) => {
        child.on('error', e => { drop(); reject(e); });
        child.on('close', code => {
          drop();
          if (stopped) reject(stopped);
          else if (code === 0) { upTo(total); resolve(); } else reject(new Error(fs.existsSync(drive.dir) ? gioError(errors) || 'gio couldn’t copy it.' : GONE));
        });
      });
      // A song cut midway can leave the phone's MTP waiting for the rest, so stopping lets it finish; only one that hangs is cut.
      return { stream: { destroy(e) { const t = setTimeout(() => { stopped = e || new Error('Stopped'); child.kill(); }, STOP_MS); child.on('close', () => clearTimeout(t)); } }, done };
    },
    readText: p => fsp.readFile(p, 'utf8'),
    async writeText(p, text) {
      const tmp = posix.join(await fsp.mkdtemp(posix.join(os.tmpdir(), 'q2sync-')), 'record');
      try { await fsp.writeFile(tmp, text); await gio(['copy', '-T', tmp, p]); } finally { await fsp.rm(posix.dirname(tmp), { recursive: true, force: true }); }
    },
    close() { if (links) fs.rmSync(links, { recursive: true, force: true }); },
  };
}
// gio's progress, 'Transferred 1.2 MB out of 4.0 MB (3 MB/s)', in bytes of total. It's rounded, so never quite all.
function transferred(text, total) {
  const m = [...text.matchAll(/Transferred ([\d.,]+)\s*(\S+) out of ([\d.,]+)\s*(\S+)/g)].pop();
  if (!m) return 0;
  const unit = { bytes: 1, kb: 1e3, mb: 1e6, gb: 1e9 };
  const bytes = (n, u) => Number(n.replace(',', '')) * (unit[u.toLowerCase()] || 1);
  const all = bytes(m[3], m[4]);
  return all ? Math.min(Math.floor(total * bytes(m[1], m[2]) / all), Math.floor(total * .99)) : 0;
}

// ------------------------------------------------------------ Windows
// wpd.cs, running. ask() gives a command's answer lines; one at a time.
function helper() {
  const file = path.join(__dirname, 'wpd.cs').replace('app.asar', 'app.asar.unpacked');
  const custom = process.env.Q2SYNC_WPD;        // the tests' pretend one
  const child = custom ? spawn(process.execPath, [custom], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true })
    : spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-ExecutionPolicy', 'Bypass', '-Command',
      `$ErrorActionPreference='Stop'; Add-Type -TypeDefinition ([IO.File]::ReadAllText('${file.replace(/'/g, "''")}')); [Q2.Wpd]::Run()`], { windowsHide: true });
  const waiting = [];
  let rest = '', errors = '', ended = false;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', d => {
    const lines = (rest + d).split('\n');
    rest = lines.pop();
    for (const line of lines) {
      const f = line.replace(/\r$/, '').split('\t'), w = waiting[0];
      if (!w) continue;
      if (f[0] === 'OK') { waiting.shift(); w.resolve(w.lines); }
      else if (f[0] === 'ERR') { waiting.shift(); w.reject(wpdError(f[1], f[2])); }
      else if (f[0] === 'P') { if (w.onBytes) w.onBytes(Number(f[1])); }
      else w.lines.push(f);
    }
  });
  child.stderr.on('data', d => { errors += d; });
  child.stdin.on('error', () => { });
  const end = () => { ended = true; for (const w of waiting.splice(0)) w.reject(problem(errors.trim().split('\n')[0] || 'Windows’ phone service stopped.', 'LOST')); };
  child.on('error', end);
  child.on('close', end);
  return {
    get ended() { return ended; },
    ask(fields, onBytes) {
      if (ended) return Promise.reject(problem('Windows’ phone service stopped.', 'LOST'));
      return new Promise((resolve, reject) => { waiting.push({ resolve, reject, onBytes, lines: [] }); child.stdin.write(fields.join('\t') + '\n'); });
    },
    stop() { if (!ended) child.stdin.write('stop\n'); },
    end() { child.stdin.end(); setTimeout(() => { if (!ended) child.kill(); }, 3000).unref(); },
  };
}
function wpdError(code, text) {
  const LOST = ['0x8007001F', '0x80070015', '0x800710DF', '0x8007048F', '0x802A0002', '0x80070037', '0x800706BA'];     // not working, not ready, not connected…
  if (LOST.includes(code)) return problem(GONE, 'LOST');
  if (code === '0x80070070') return problem('The phone is full.', 'ENOSPC');
  if (code === '0x80070005') return problem('The phone doesn’t allow it. Unlock it and try again.', 'EACCES');
  return problem(text || `Windows answered ${code}.`, code);
}
const entries = lines => lines.filter(f => f[0] === 'F').map(([, id, kind, size, ms, free, name]) =>
  ({ id, name, kind, dir: kind === 'd', file: kind === 'f', size: Number(size), mtimeMs: Number(ms), free: Number(free) }));

let watcher = null;       // finds phones; each sync has a helper of its own
const watch = () => { if (!watcher || watcher.ended) watcher = helper(); return watcher; };
// Phones only: not memory cards and USB sticks (swd#wpdbusenum), nor iPhones (vid_05ac), which iphone.js does.
async function usbDevices() {
  return (await watch().ask(['devices'])).filter(f => f[0] === 'V' && /^\\\\\?\\usb#vid_/i.test(f[1]) && !/vid_05ac/i.test(f[1])).map(([, id, name]) => ({ id, name }));
}
async function listWindows(chosen) {
  const out = [];
  for (const { id, name } of await usbDevices()) {
    const d = blank(id, name || 'Android phone');
    out.push(d);
    try {
      await watch().ask(['open', id]);
      const stores = entries(await watch().ask(['list', 'DEVICE'])).filter(e => e.kind === 's');
      if (!stores.length) throw problem(CHOOSE);
      d.apps = stores.map(s => ({ id: s.id, name: s.name }));
      d.app = pick(d.apps, chosen);
      const s = stores.find(x => x.id === d.app.id);
      Object.assign(d, { size: s.size, free: s.free, root: '/', mounted: true });
    } catch (e) { d.problem = e.message; d.waiting = true; }
  }
  return out;
}

// WPD knows files by id, not by path: folders are read once and remembered.
async function openWindows(drive) {
  const w = helper();
  let lost = false;
  const ask = async (fields, onBytes) => { try { return await w.ask(fields, onBytes); } catch (e) { if (e.code === 'LOST') lost = true; throw e; } };
  try { await ask(['open', drive.id]); } catch (e) { w.end(); throw e; }
  const folders = new Map();      // path -> Map of name in lower case -> entry
  const ids = new Map([['/', drive.app.id]]);
  const low = name => name.normalize('NFC').toLowerCase();
  async function read(dir) {
    if (!folders.has(dir)) {
      const id = ids.get(dir) || (await find(dir) || {}).id;
      if (!id) throw problem('No such folder on the phone.', 'ENOENT');
      const found = entries(await ask(['list', id]));
      for (const e of found) if (e.dir) ids.set(posix.join(dir, e.name), e.id);
      folders.set(dir, new Map(found.map(e => [low(e.name), e])));
    }
    return folders.get(dir);
  }
  async function find(p) {
    if (p === '/') return { id: drive.app.id, dir: true };
    const up = posix.dirname(p);
    if (up !== '/' && !folders.has(up) && !await find(up)) return null;
    return (await read(up)).get(low(posix.basename(p))) || null;
  }
  const idOf = async p => { const e = await find(p); if (!e) throw problem('No such file on the phone.', 'ENOENT'); return e.id; };
  async function put(src, dst, onBytes) {
    const up = posix.dirname(dst), name = posix.basename(dst), size = fs.statSync(src).size;
    const parent = up === '/' ? drive.app.id : await idOf(up);
    const [[, id]] = await ask(['put', parent, name, src], onBytes);
    (await read(up)).set(low(name), { id, name, kind: 'f', dir: false, file: true, size, mtimeMs: 0 });
  }
  const temp = async use => { const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'q2sync-')); try { return await use(path.join(dir, 'record')); } finally { await fs.promises.rm(dir, { recursive: true, force: true }); } };
  const drop = p => { folders.delete(p); ids.delete(p); const up = folders.get(posix.dirname(p)); if (up) up.delete(low(posix.basename(p))); };
  return {
    path: posix, noTimes: true,
    get lost() { return lost; },
    exists: async p => !!await find(p),
    list: async dir => [...(await read(dir)).values()],
    async mkdir(p) {
      if (await find(p)) return;
      const up = posix.dirname(p), name = posix.basename(p);
      await this.mkdir(up);
      const [[, id]] = await ask(['mkdir', up === '/' ? drive.app.id : await idOf(up), name]);
      (await read(up)).set(low(name), { id, name, kind: 'd', dir: true, file: false, size: 0, mtimeMs: 0 });
      ids.set(p, id); folders.set(p, new Map());
    },
    async remove(p) { const e = await find(p); if (e) { await ask(['delete', e.id]); drop(p); } },
    async removeDir(p) { await ask(['delete', await idOf(p)]); drop(p); },
    async rename(a, b) {
      const e = await find(a);
      await ask(['rename', await idOf(a), posix.basename(b)]);
      drop(a);
      (await read(posix.dirname(b))).set(low(posix.basename(b)), { ...e, name: posix.basename(b) });
    },
    async setTime() { },
    copyIn(src, dst, onBytes) {
      let stopped = null;
      const done = put(src, dst, onBytes).catch(e => {
        if (stopped) throw stopped;
        // An unfinished file may be there: look again before anything else
        folders.delete(posix.dirname(dst));
        throw e;
      });
      return { stream: { destroy(e) { stopped = e || new Error('Stopped'); folders.delete(posix.dirname(dst)); w.stop(); } }, done };
    },
    readText: async p => { const id = await idOf(p); return temp(async f => { await ask(['get', id, f]); return fs.promises.readFile(f, 'utf8'); }); },
    writeText: (p, text) => temp(async f => { await fs.promises.writeFile(f, text); await put(f, p); }),
    close: () => w.end(),
  };
}

// ------------------------------------------------------------ what main.js uses
const windows = () => process.platform === 'win32' || !!process.env.Q2SYNC_WPD;
const supported = LINUX || windows();
async function listDrives(chosen) { if (!supported) return []; return windows() ? listWindows(chosen) : listLinux(chosen); }
async function signature() {
  if (!supported) return '';
  try { return windows() ? (await usbDevices()).map(d => d.id).join(' ') : [...mounts(), '|', ...onUsb().map(u => u.serial)].join(' '); } catch { return ''; }
}
const open = drive => (windows() ? openWindows(drive) : openLinux(drive));
const join = (root, folder) => posix.join(root, folder.replace(/\\/g, '/'));
const end = () => { if (watcher) watcher.end(); };

module.exports = { listDrives, signature, open, join, end, helper, onUsb, transferred };
