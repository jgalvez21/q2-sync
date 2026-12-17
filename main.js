const { app, BrowserWindow, ipcMain, dialog, shell, systemPreferences, nativeTheme, utilityProcess } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const { execFile } = require('child_process');
const os = require('os');
const HAS_MICA = process.platform === 'win32' && Number(os.release().split('.')[2] || 0) >= 22000;

const MUSIC_EXT = new Set(['.flac', '.mp3', '.m4a', '.aac', '.alac', '.wav', '.aif', '.aiff', '.ogg', '.oga', '.opus',
  '.ape', '.wv', '.dsf', '.dff', '.wma', '.cue', '.lrc', '.m3u', '.m3u8', '.jpg', '.jpeg', '.png', '.bmp']);
const SKIP_NAMES = new Set(['desktop.ini', 'thumbs.db', '.ds_store']);
const PART = '.q2part';
const GB4 = 4 * 1024 * 1024 * 1024;

let win = null;
let busy = false;
let cancelled = false;
let activeStream = null;

// ------------------------------------------------------------ settings
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const defaults = () => ({
  source: path.join(app.getPath('home'), 'iCloudDrive', 'Music'),
  drive: '',
  subFolder: 'Music',
  musicOnly: true,
  mirror: false,
  allDrives: false,
  ytmAuto: true,
});
function loadSettings() {
  try { return { ...defaults(), ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) }; }
  catch { return defaults(); }
}
function saveSettings(s) {
  try {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify({ ...loadSettings(), ...s }, null, 2));
  } catch { /* not fatal */ }
}

// ------------------------------------------------------------ drives
function powershell(script) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

async function listDrives(all) {
  if (process.platform !== 'win32') return [];
  const filter = all ? 'DriveType=2 OR DriveType=3' : 'DriveType=2';
  const out = await powershell(
    `Get-CimInstance Win32_LogicalDisk -Filter '${filter}' | Select-Object DeviceID,VolumeName,FileSystem,FreeSpace,Size,DriveType | ConvertTo-Json -Compress`);
  if (!out.trim()) return [];
  let rows = JSON.parse(out);
  if (!Array.isArray(rows)) rows = [rows];
  const sys = (process.env.SystemDrive || 'C:').toUpperCase();
  return rows
    .filter(r => r.Size > 0 && String(r.DeviceID).toUpperCase() !== sys)
    .map(r => ({
      letter: r.DeviceID, label: r.VolumeName || '', fs: r.FileSystem || '',
      free: Number(r.FreeSpace) || 0, size: Number(r.Size) || 0, removable: r.DriveType === 2,
    }));
}

// Cheap check for drive letters coming and going, so we only ask Windows for details when something changes.
let lastLetters = '';
function presentLetters() {
  if (process.platform !== 'win32') return '';
  let s = '';
  for (let c = 68; c <= 90; c++) { const L = String.fromCharCode(c); try { if (fs.existsSync(L + ':\\')) s += L; } catch { } }
  return s;
}
function startDriveWatch() {
  lastLetters = presentLetters();
  setInterval(() => {
    if (!win || busy) return;
    const now = presentLetters();
    if (now !== lastLetters) { lastLetters = now; win.webContents.send('drives-changed'); }
  }, 2000);
}

// ------------------------------------------------------------ scanning
async function walk(root, onFile, onDir) {
  const stack = [root];
  while (stack.length) {
    if (cancelled) return;
    const dir = stack.pop();
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === 'System Volume Information' || e.name === '$RECYCLE.BIN' || e.name.startsWith('.')) continue;
        stack.push(full); if (onDir) onDir(full);
      } else if (e.isFile()) {
        let st; try { st = await fsp.stat(full); } catch { continue; }
        await onFile(full, e.name, st);
      }
    }
  }
}

const isMusic = name => MUSIC_EXT.has(path.extname(name).toLowerCase());
function wanted(name, musicOnly) {
  const n = name.toLowerCase();
  if (SKIP_NAMES.has(n) || n.startsWith('.')) return false;
  return !musicOnly || isMusic(n);
}
function sameFile(src, dst) {
  if (src.size !== dst.size) return false;
  const diff = Math.abs(src.mtimeMs - dst.mtimeMs) / 1000;
  if (diff <= 2) return true;                       // FAT stores 2-second times
  if (Math.abs(diff - 3600) <= 2) return true;      // daylight-saving shift on FAT
  return dst.mtimeMs > src.mtimeMs;
}

function send(channel, data) { if (win && !win.isDestroyed()) win.webContents.send(channel, data); }

async function buildPlan({ srcRoot, dstRoot, musicOnly, mirror, fsType }) {
  const plan = { copy: [], del: [], skipped: [], copyBytes: 0, freedBytes: 0, same: 0, libraryFiles: 0 };
  const onCard = new Map();

  if (fs.existsSync(dstRoot)) {
    send('status', { text: 'Reading the card…' });
    await walk(dstRoot, async (full, name, st) => {
      if (name.endsWith(PART)) { plan.del.push({ path: full, leftover: true }); return; }
      onCard.set(path.relative(dstRoot, full).toLowerCase(), { full, size: st.size, mtimeMs: st.mtimeMs, name });
    });
  }
  if (cancelled) return null;

  send('status', { text: 'Reading your library…' });
  const keep = new Set();
  let n = 0;
  await walk(srcRoot, async (full, name, st) => {
    if (++n % 250 === 0) send('status', { text: `Reading your library… ${n.toLocaleString()} files` });
    if (!wanted(name, musicOnly)) return;
    plan.libraryFiles++;
    const rel = path.relative(srcRoot, full);
    const key = rel.toLowerCase();
    keep.add(key);
    if (fsType === 'FAT32' && st.size >= GB4) { plan.skipped.push(`${rel} — over 4 GB, too big for a FAT32 card`); return; }
    const existing = onCard.get(key);
    if (existing && sameFile(st, existing)) { plan.same++; return; }
    plan.copy.push({ rel, src: full, dst: path.join(dstRoot, rel), size: st.size, mtime: st.mtime });
    plan.copyBytes += st.size;
    if (existing) plan.freedBytes += existing.size;
  });
  if (cancelled) return null;

  if (mirror) {
    for (const [key, f] of onCard) {
      if (keep.has(key)) continue;
      if (musicOnly && !isMusic(f.name)) continue;   // leave non-music things on the card alone
      plan.del.push({ path: f.full, rel: path.relative(dstRoot, f.full) });
      plan.freedBytes += f.size;
    }
  }
  return plan;
}

function summarize(plan) {
  const realDel = plan.del.filter(d => !d.leftover);
  return {
    libraryFiles: plan.libraryFiles, same: plan.same,
    copyCount: plan.copy.length, copyBytes: plan.copyBytes,
    deleteCount: realDel.length,
    skipped: plan.skipped,
    copyList: plan.copy.slice(0, 500).map(c => c.rel),
    deleteList: realDel.slice(0, 500).map(d => d.rel),
  };
}

// ------------------------------------------------------------ copying
function copyWithProgress(src, dst, onBytes) {
  return new Promise((resolve, reject) => {
    const r = fs.createReadStream(src, { highWaterMark: 1 << 20 });
    const w = fs.createWriteStream(dst);
    activeStream = r;
    const fail = e => { r.destroy(); w.destroy(); reject(e); };
    r.on('data', c => onBytes(c.length));
    r.on('error', fail);
    w.on('error', fail);
    w.on('finish', resolve);
    r.pipe(w);
  });
}

function resolveTarget(drive, subFolder) {
  const sub = String(subFolder || '').trim().replace(/^[\\/]+|[\\/]+$/g, '');
  return sub ? path.join(drive + '\\', sub) : drive + '\\';
}

async function removeEmptyDirs(root) {
  const dirs = [];
  await walk(root, async () => { }, d => dirs.push(d));
  dirs.sort((a, b) => b.length - a.length);
  for (const d of dirs) { try { if ((await fsp.readdir(d)).length === 0) await fsp.rmdir(d); } catch { } }
}

async function run(opts, previewOnly) {
  if (busy) return { error: 'Already running.' };
  busy = true; cancelled = false;
  try {
    const src = String(opts.source || '').trim();
    if (!src || !fs.existsSync(src) || !fs.statSync(src).isDirectory()) return { error: `Music folder not found:\n${src}` };
    const srcRoot = path.resolve(src);

    const drives = await listDrives(opts.allDrives);
    const drive = drives.find(d => d.letter === opts.drive);
    if (!drive) return { error: 'The SD card isn’t connected. Insert it (or plug in the Q2) and try again.' };
    const dstRoot = resolveTarget(drive.letter, opts.subFolder);

    const a = srcRoot.toLowerCase() + '\\', b = dstRoot.toLowerCase().replace(/\\?$/, '\\');
    if (a.startsWith(b) || b.startsWith(a)) return { error: 'The music folder and the card folder overlap.' };

    saveSettings({ source: opts.source, drive: opts.drive, subFolder: opts.subFolder, musicOnly: opts.musicOnly, mirror: opts.mirror, allDrives: opts.allDrives });

    if (opts.mirror && !previewOnly && dstRoot.length <= 3) {
      const r = await dialog.showMessageBox(win, {
        type: 'warning', buttons: ['Continue', 'Cancel'], defaultId: 1, cancelId: 1, title: 'Q2 Sync',
        message: 'Mirror will manage the whole card',
        detail: `"Folder on card" is empty, so music files anywhere on ${drive.letter} that aren’t in your library will be removed.`,
      });
      if (r.response !== 0) return { cancelled: true };
    }

    const plan = await buildPlan({ srcRoot, dstRoot, musicOnly: opts.musicOnly, mirror: opts.mirror, fsType: drive.fs });
    if (!plan) return { cancelled: true };
    const summary = summarize(plan);
    if (previewOnly) return { preview: true, summary };

    if (!plan.copy.length && !plan.del.length) return { done: true, upToDate: true, summary };

    const needed = plan.copyBytes - plan.freedBytes;
    if (needed > drive.free - 50 * 1024 * 1024) {
      return { error: `Not enough space on the card. You need about ${fmt(needed)} but only ${fmt(drive.free)} is free.`, summary };
    }

    if (summary.deleteCount > 0) {
      const r = await dialog.showMessageBox(win, {
        type: 'question', buttons: ['Remove them', 'Keep them', 'Cancel'], defaultId: 0, cancelId: 2, title: 'Q2 Sync',
        message: `Remove ${summary.deleteCount} song file${summary.deleteCount === 1 ? '' : 's'} from the card?`,
        detail: 'These are no longer in your library. Use Preview to see the list.',
      });
      if (r.response === 2) return { cancelled: true };
      if (r.response === 1) plan.del = plan.del.filter(d => d.leftover);
    }

    const errors = [];
    let removed = 0;
    for (const d of plan.del) {
      if (cancelled) break;
      try { await fsp.unlink(d.path); if (!d.leftover) removed++; } catch (e) { errors.push(`Couldn’t remove ${d.rel || d.path}: ${e.message}`); }
    }

    let done = 0, copied = 0, lastSend = 0;
    const started = Date.now();
    const total = plan.copyBytes;
    for (let i = 0; i < plan.copy.length; i++) {
      if (cancelled) break;
      const c = plan.copy[i];
      const tmp = c.dst + PART;
      const tick = force => {
        const now = Date.now();
        if (!force && now - lastSend < 120) return;
        lastSend = now;
        const secs = (now - started) / 1000;
        const speed = secs > 0.5 ? done / secs : 0;
        send('progress', { index: i + 1, count: plan.copy.length, file: c.rel, done, total, speed, eta: speed > 0 ? (total - done) / speed : null });
      };
      tick(true);
      try {
        await fsp.mkdir(path.dirname(c.dst), { recursive: true });
        await copyWithProgress(c.src, tmp, n => { done += n; tick(false); });
        await fsp.rm(c.dst, { force: true });
        await fsp.rename(tmp, c.dst);
        try { await fsp.utimes(c.dst, new Date(), c.mtime); } catch { }
        copied++;
      } catch (e) {
        try { await fsp.rm(tmp, { force: true }); } catch { }
        if (!cancelled) errors.push(`${c.rel}: ${e.message}`);
      }
    }
    activeStream = null;
    if (opts.mirror) await removeEmptyDirs(dstRoot);
    send('progress', { index: plan.copy.length, count: plan.copy.length, file: '', done: total, total, speed: 0, eta: 0 });
    return { done: true, copied, removed, errors, stopped: cancelled, summary };
  } catch (e) {
    return { error: e.message };
  } finally {
    busy = false; activeStream = null;
  }
}

function fmt(b) {
  if (b >= 1024 ** 3) return (b / 1024 ** 3).toFixed(1) + ' GB';
  if (b >= 1024 ** 2) return (b / 1024 ** 2).toFixed(1) + ' MB';
  return Math.max(0, Math.round(b / 1024)) + ' KB';
}

// ------------------------------------------------------------ YouTube Music (q2-ytmusic)
// Prepares YouTube's player for q2-ytmusic's 256 kbps Premium audio (ytmusic-core.js) in a utility
// process, and puts it on the card's .ytmusic/player/.
let ytmBusy = false;
function ytmPrepare(letter, force) {
  if (ytmBusy) return Promise.resolve({ error: 'Already updating.' });
  if (!/^[A-Z]:$/i.test(letter || '')) return Promise.resolve({ error: 'No card chosen.' });
  ytmBusy = true;
  return new Promise(resolve => {
    let settled = false;
    const child = utilityProcess.fork(path.join(__dirname, 'ytmusic-job.js'), [], { serviceName: 'Q2 Sync YouTube Music' });
    const finish = r => { if (settled) return; settled = true; ytmBusy = false; clearTimeout(timer); resolve(r); };
    const timer = setTimeout(() => { child.kill(); finish({ error: 'Preparing the player took too long. Try again.' }); }, 180000);
    child.on('message', m => {
      if (m.log) send('status', { text: m.log });
      if (m.done) finish(m.done);
      if (m.error) finish({ error: m.error });
    });
    child.on('exit', code => finish({ error: `Preparing the player stopped unexpectedly (${code}).` }));
    child.postMessage({ cardRoot: letter + '\\', force: !!force });
  });
}

async function ytmStatus(letter) {
  if (!/^[A-Z]:$/i.test(letter || '')) return { present: false };
  try { return await require('./ytmusic-core').status(letter + '\\'); } catch { return { present: false }; }
}

async function ytmFix(letter) {
  if (!/^[A-Z]:$/i.test(letter || '')) return { error: 'No card selected' };
  try { return await require('./ytmusic-core').fixMisplaced(letter + '\\'); } catch (e) { return { error: e.message }; }
}

// ------------------------------------------------------------ window
function accent() {
  try { const a = systemPreferences.getAccentColor(); if (a) return '#' + a.slice(0, 6); } catch { }
  return '#0078d4';
}

function createWindow() {
  const dark = nativeTheme.shouldUseDarkColors;
  win = new BrowserWindow({
    width: 820, height: 720, minWidth: 640, minHeight: 600,
    title: 'Q2 Sync',
    icon: path.join(__dirname, 'build', 'icon.ico'),
    backgroundColor: HAS_MICA ? '#00000000' : (dark ? '#202020' : '#f3f3f3'),
    ...(HAS_MICA ? { backgroundMaterial: 'mica' } : {}),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: dark ? '#ffffff' : '#1a1a1a', height: 44 },
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  win.once('ready-to-show', () => win.show());
  nativeTheme.on('updated', () => {
    try { win.setTitleBarOverlay({ symbolColor: nativeTheme.shouldUseDarkColors ? '#ffffff' : '#1a1a1a' }); } catch { }
  });
}

if (!app.requestSingleInstanceLock()) { app.quit(); }
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    app.setAppUserModelId('com.jgalvez21.q2sync');
    ipcMain.handle('init', () => ({ settings: loadSettings(), accent: accent(), version: app.getVersion(), mica: HAS_MICA }));
    ipcMain.handle('save-settings', (_e, s) => saveSettings(s));
    ipcMain.handle('drives', async (_e, all) => { try { return await listDrives(all); } catch { return []; } });
    ipcMain.handle('pick-folder', async (_e, current) => {
      const r = await dialog.showOpenDialog(win, { title: 'Choose your music library', defaultPath: current || undefined, properties: ['openDirectory'] });
      return r.canceled ? null : r.filePaths[0];
    });
    ipcMain.handle('preview', (_e, opts) => run(opts, true));
    ipcMain.handle('sync', (_e, opts) => run(opts, false));
    ipcMain.handle('cancel', () => { cancelled = true; if (activeStream) activeStream.destroy(new Error('Stopped')); });
    ipcMain.handle('eject', async (_e, letter) => {
      if (!/^[A-Z]:$/i.test(letter)) return false;
      try {
        await powershell(`(New-Object -ComObject Shell.Application).Namespace(17).ParseName('${letter}\\').InvokeVerb('Eject')`);
        await new Promise(r => setTimeout(r, 1500));
        return !fs.existsSync(letter + '\\');
      } catch { return false; }
    });
    ipcMain.handle('open-path', (_e, p) => shell.openPath(p));
    ipcMain.handle('ytm-status', (_e, letter) => ytmStatus(letter));
    ipcMain.handle('ytm-update', (_e, letter, force) => ytmPrepare(letter, force));
    ipcMain.handle('ytm-fix', (_e, letter) => ytmFix(letter));
    createWindow();
    startDriveWatch();
  });
  app.on('window-all-closed', () => { cancelled = true; app.quit(); });
}
