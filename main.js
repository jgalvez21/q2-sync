const { app, BrowserWindow, ipcMain, dialog, shell, systemPreferences, nativeTheme, utilityProcess } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const { execFile } = require('child_process');
const os = require('os');
const crypto = require('crypto');
const card = require('./card');
const LINUX = process.platform === 'linux';
const linux = LINUX ? require('./linux') : null;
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
  source: LINUX ? linux.defaultLibrary(app.getPath('home'), app.getPath('music')) : path.join(app.getPath('home'), 'iCloudDrive', 'Music'),
  drive: '',
  subFolder: 'Music',
  musicOnly: true,
  mirror: false,
  allDrives: false,
  ytmAuto: true,
  glass: true,
});
function loadSettings() {
  try { return { ...defaults(), ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) }; }
  catch { return defaults(); }
}
// This computer, in the record each sync leaves on the card (card.js).
function computer() {
  let { computerId } = loadSettings();
  if (!computerId) { computerId = crypto.randomUUID(); saveSettings({ computerId }); }
  return { id: computerId, name: `${os.hostname()} (${LINUX ? 'Linux' : 'Windows'})` };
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

// The drives the window shows. letter names a drive between here and the window (E: on Windows, the
// file system's id on Linux), root is where its files are (E:\ or /media/you/CARD).
let known = [];
async function listDrives(all) {
  known = LINUX ? await linux.listDrives(all) : (await windowsDrives(all)).map(d => ({ ...d, root: d.letter + '\\', mounted: true }));
  return known;
}
const driveOf = letter => known.find(d => d.letter === letter && d.mounted);

async function windowsDrives(all) {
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

// Cheap check for drives coming and going, so we only ask the system for details when something changes.
let lastLetters = '';
function presentLetters() {
  if (LINUX) return linux.signature();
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
async function walk(root, onFile, onDir, onError) {
  const stack = [root];
  while (stack.length) {
    if (cancelled) return;
    const dir = stack.pop();
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { if (onError) onError(dir); continue; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === 'System Volume Information' || e.name === '$RECYCLE.BIN' || e.name.startsWith('.')) continue;
        stack.push(full); if (onDir) onDir(full);
      } else if (e.isFile()) {
        let st; try { st = await fsp.stat(full); } catch { if (onError) onError(full); continue; }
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
function send(channel, data) { if (win && !win.isDestroyed()) win.webContents.send(channel, data); }

// Compares the library with the card. copy: to copy; back: removed from the card on another computer
// but still here; del: deleted from this library; foreign: on the card, but never in this library.
async function buildPlan({ srcRoot, cardRoot, dstRoot, musicOnly, mirror, fsType, state, me }) {
  const plan = { copy: [], back: [], del: [], foreign: [], seen: [], skipped: [], notes: [], unread: 0, same: 0, libraryFiles: 0 };
  const onCard = new Map();
  const keyOf = full => card.cardKey(path.relative(cardRoot, full));

  if (fs.existsSync(dstRoot)) {
    send('status', { text: 'Reading the card…' });
    await walk(dstRoot, async (full, name, st) => {
      if (name.endsWith(PART)) { plan.del.push({ path: full, leftover: true }); return; }
      onCard.set(keyOf(full), { full, size: st.size, mtimeMs: st.mtimeMs, name });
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
    const target = path.join(dstRoot, card.cardName(rel));
    const key = keyOf(target);
    if (keep.has(key)) { plan.skipped.push(`${rel} — the card can’t tell its name from another file’s`); return; }
    keep.add(key);
    if (fsType === 'FAT32' && st.size >= GB4) { plan.skipped.push(`${rel} — over 4 GB, too big for a FAT32 card`); return; }
    const existing = onCard.get(key);
    const file = { key, rel, src: full, dst: existing ? existing.full : target, size: st.size, mtimeMs: st.mtimeMs, mtime: st.mtime, freed: existing ? existing.size : 0 };
    switch (card.decide(st, existing, state, key, me)) {
      case 'same': plan.same++; plan.seen.push({ key, card: existing }); break;
      case 'copy': plan.copy.push(file); break;
      case 'ask': plan.back.push(file); break;
      case 'left-off': plan.notes.push(`${rel} — left off the card, as you chose`); break;
      case 'keep-newer': plan.seen.push({ key, card: existing }); plan.notes.push(`${rel} — the card has a newer one from another computer: kept`); break;
    }
  }, null, () => plan.unread++);
  if (cancelled) return null;

  // Files that can't be read now (iCloud or a network folder that's offline) aren't deleted ones.
  if (mirror && (plan.unread || !plan.libraryFiles)) {
    plan.skipped.push('Nothing was removed from the card: part of your library couldn’t be read, or it’s empty');
  } else if (mirror) {
    const downloads = path.relative(cardRoot, dstRoot) === '' ? path.join(dstRoot, 'YouTube Music') + path.sep : null;
    for (const [key, f] of onCard) {
      if (keep.has(key)) continue;
      if (downloads && f.full.startsWith(downloads)) continue;   // songs downloaded on the Q2
      if (musicOnly && !isMusic(f.name)) continue;   // leave non-music things on the card alone
      const extra = { key, path: f.full, rel: path.relative(dstRoot, f.full), size: f.size, mtimeMs: f.mtimeMs };
      const kind = card.decideExtra(state, key, me);
      if (kind === 'mine') plan.del.push(extra);
      else if (kind === 'foreign') plan.foreign.push(extra);
    }
  }
  return plan;
}

function summarize(plan) {
  const realDel = plan.del.filter(d => !d.leftover);
  return {
    libraryFiles: plan.libraryFiles, same: plan.same,
    copyCount: plan.copy.length, copyBytes: sum(plan.copy, 'size'),
    deleteCount: realDel.length,
    skipped: plan.skipped,
    notes: [
      ...plan.notes,
      ...plan.back.map(f => `${f.rel} — removed from the card on another computer, still in this library`),
      ...plan.foreign.map(f => `${f.rel} — on the card, but not from this library`),
    ].slice(0, 500),
    copyList: plan.copy.slice(0, 500).map(c => c.rel),
    deleteList: realDel.slice(0, 500).map(d => d.rel),
  };
}
const sum = (list, field) => list.reduce((n, x) => n + (x[field] || 0), 0);
const songs = n => `${n.toLocaleString()} song file${n === 1 ? '' : 's'}`;
const listed = list => list.slice(0, 3).map(f => f.rel).join('\n') + (list.length > 3 ? `\n…and ${(list.length - 3).toLocaleString()} more` : '');

// Asks what the record can't settle, and turns the answers into copies and removals. False: cancelled.
async function settle(plan, state, me) {
  if (plan.back.length) {
    const who = card.names(state, plan.back.map(f => state.removed[f.key].by), me).join(' and ') || 'another computer';
    const r = await ask({
      type: 'question', buttons: ['Leave them off', 'Put them back', 'Cancel'], defaultId: 0, cancelId: 2, title: 'Q2 Sync',
      message: `Put ${songs(plan.back.length)} back on the card?`,
      detail: `Removed on ${who}, but still in this library:\n${listed(plan.back)}`,
    });
    if (r.response === 2) return false;
    if (r.response === 1) plan.copy.push(...plan.back);
    else for (const f of plan.back) card.noteLeftOff(state, f.key, me);
    plan.back = [];
  }

  const mine = plan.del.filter(d => !d.leftover);
  if (mine.length) {
    const others = card.names(state, mine.flatMap(d => Object.keys((state.files[d.key] || {}).in || {})), me);
    const r = await ask({
      type: 'question', buttons: ['Remove them', 'Keep them', 'Cancel'], defaultId: 0, cancelId: 2, title: 'Q2 Sync',
      message: `Remove ${songs(mine.length)} from the card?`,
      detail: `No longer in your library:\n${listed(mine)}` + (others.length ? `\n\nSome were also in the library of ${others.join(' and ')} when it last synced.` : ''),
    });
    if (r.response === 2) return false;
    if (r.response === 1) { plan.del = plan.del.filter(d => d.leftover); for (const f of mine) card.noteKept(state, f.key, f, me); }
  }

  if (plan.foreign.length) {
    const who = card.names(state, plan.foreign.flatMap(f => Object.keys((state.files[f.key] || {}).in || {})), me);
    const r = await ask({
      type: 'question', buttons: ['Keep them', 'Remove them', 'Cancel'], defaultId: 0, cancelId: 2, title: 'Q2 Sync',
      message: `Keep ${songs(plan.foreign.length)} that didn’t come from this library?`,
      detail: `${who.length ? `Synced from ${who.join(' and ')}, or copied by hand` : 'Synced by an older Q2 Sync or another computer, or copied by hand'}:\n${listed(plan.foreign)}`,
    });
    if (r.response === 2) return false;
    if (r.response === 1) plan.del.push(...plan.foreign);
    else for (const f of plan.foreign) card.noteKept(state, f.key, f, me);
    plan.foreign = [];
  }
  return true;
}

// ------------------------------------------------------------ copying
function copyWithProgress(src, dst, onBytes) {
  return new Promise((resolve, reject) => {
    const r = fs.createReadStream(src, { highWaterMark: 1 << 20 });
    const w = fs.createWriteStream(dst, { flush: LINUX });   // Linux would keep it in memory and show the copy done too soon
    activeStream = r;
    const fail = e => { r.destroy(); w.destroy(); reject(e); };
    r.on('data', c => onBytes(c.length));
    r.on('error', fail);
    w.on('error', fail);
    w.on('finish', resolve);
    r.pipe(w);
  });
}

function resolveTarget(root, subFolder) {
  return path.join(root, card.cardFolder(subFolder));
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
    const drive = drives.find(d => d.letter === opts.drive && d.mounted);
    if (!drive) return { error: 'The SD card isn’t connected. Insert it (or plug in the Q2) and try again.' };
    if (drive.readOnly && !previewOnly) return { error: 'The card is read-only. Check the lock switch on its adapter, or the card for errors.' };
    const dstRoot = resolveTarget(drive.root, opts.subFolder);

    const withSep = p => (p.endsWith(path.sep) ? p : p + path.sep);
    const a = withSep(srcRoot.toLowerCase()), b = withSep(dstRoot.toLowerCase());
    if (a.startsWith(b) || b.startsWith(a)) return { error: 'The music folder and the card folder overlap.' };

    saveSettings({ source: opts.source, drive: opts.drive, subFolder: opts.subFolder, musicOnly: opts.musicOnly, mirror: opts.mirror, allDrives: opts.allDrives });

    const { id: me, name } = computer();
    const state = await card.load(drive.root);
    const plan = await buildPlan({ srcRoot, cardRoot: drive.root, dstRoot, musicOnly: opts.musicOnly, mirror: opts.mirror, fsType: drive.fs, state, me });
    if (!plan) return { cancelled: true };
    if (previewOnly) return { preview: true, summary: summarize(plan) };
    if (!await settle(plan, state, me)) return { cancelled: true };
    const summary = summarize(plan);

    const needed = summary.copyBytes - sum(plan.copy, 'freed') - sum(plan.del, 'size');
    if (needed > drive.free - 50 * 1024 * 1024 && plan.copy.length) {
      return { error: `Not enough space on the card. You need about ${fmt(needed)} but only ${fmt(drive.free)} is free.`, summary };
    }

    state.computers[me] = { name, last: new Date().toISOString() };
    for (const f of plan.seen) card.noteSeen(state, f.key, f.card, me);
    if (!plan.copy.length && !plan.del.length) {
      await card.save(drive.root, state);
      return { done: true, upToDate: true, summary };
    }

    const errors = [];
    let removed = 0;
    for (const d of plan.del) {
      if (cancelled) break;
      try { await fsp.unlink(d.path); if (!d.leftover) { card.noteRemoved(state, d.key, d, me); removed++; } } catch (e) { errors.push(`Couldn’t remove ${d.rel || d.path}: ${e.message}`); }
    }

    let done = 0, copied = 0, lastSend = 0;
    const started = Date.now();
    const total = summary.copyBytes;
    let saved = Date.now();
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
        card.noteCopied(state, c.key, c, me);
        copied++;
        // Now and then, so a card pulled out midway still has a record of most of it
        if (Date.now() - saved > 30000) { saved = Date.now(); await card.save(drive.root, state); }
      } catch (e) {
        try { await fsp.rm(tmp, { force: true }); } catch { }
        if (!cancelled) errors.push(`${c.rel}: ${e.message}`);
      }
    }
    activeStream = null;
    if (opts.mirror) await removeEmptyDirs(dstRoot);
    try { await card.save(drive.root, state); } catch (e) { errors.push(`Couldn’t write the sync record: ${e.message}`); }
    send('progress', { index: plan.copy.length, count: plan.copy.length, file: '', done: total, total, speed: 0, eta: 0 });
    return { done: true, copied, removed, errors, stopped: cancelled, summary };
  } catch (e) {
    return { error: e.message };
  } finally {
    busy = false; activeStream = null;
  }
}

// A question. On Linux the window shows it in its own style (ui/app.js); on Windows it's a native box.
function ask(o) {
  if (!LINUX) return dialog.showMessageBox(win, o);
  return new Promise(resolve => {
    ipcMain.once('answer', (_e, n) => resolve({ response: Number.isInteger(n) && n >= 0 && n < o.buttons.length ? n : o.cancelId }));
    send('ask', { message: o.message, detail: o.detail, buttons: o.buttons, defaultId: o.defaultId, cancelId: o.cancelId });
  });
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
  const drive = driveOf(letter);
  if (!drive) return Promise.resolve({ error: 'No card chosen.' });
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
    child.postMessage({ cardRoot: drive.root, force: !!force });
  });
}

async function ytmStatus(letter) {
  const drive = driveOf(letter);
  if (!drive) return { present: false };
  try { return await require('./ytmusic-core').status(drive.root); } catch { return { present: false }; }
}

async function ytmFix(letter) {
  const drive = driveOf(letter);
  if (!drive) return { error: 'No card selected' };
  try { return await require('./ytmusic-core').fixMisplaced(drive.root); } catch (e) { return { error: e.message }; }
}

async function ytmInstall(letter) {
  const drive = driveOf(letter);
  if (!drive) return { error: 'no card chosen' };
  if (drive.readOnly) return { error: 'the card is read-only' };
  if (busy || ytmBusy) return { error: 'wait for the current task to finish' };
  ytmBusy = true;
  try { return await require('./ytmusic-core').install(drive.root); } catch (e) { return { error: e.message }; } finally { ytmBusy = false; }
}

// ------------------------------------------------------------ window
function accent() {
  try { const a = systemPreferences.getAccentColor(); if (a) return '#' + a.slice(0, 6); } catch { }
  return '#0078d4';
}

function createWindow() {
  const dark = nativeTheme.shouldUseDarkColors;
  const query = { platform: process.platform };
  if (LINUX) return createLinuxWindow(query);
  win = new BrowserWindow({
    width: 820, height: 720, minWidth: 640, minHeight: 600,
    title: 'Q2 Sync',
    icon: path.join(__dirname, 'build', 'icon.ico'),
    backgroundColor: HAS_MICA ? '#00000000' : (dark ? '#202020' : '#f3f3f3'),
    ...(HAS_MICA ? { backgroundMaterial: 'mica' } : {}),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: dark ? '#ffffff' : '#1a1a1a', height: 44 },
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, spellcheck: false },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'ui', 'index.html'), { query });
  win.once('ready-to-show', () => win.show());
  nativeTheme.on('updated', () => {
    try { win.setTitleBarOverlay({ symbolColor: nativeTheme.shouldUseDarkColors ? '#ffffff' : '#1a1a1a' }); } catch { }
  });
}

// Frameless and see-through, so ui/linux.css draws the whole window: round corners, glass and buttons.
function createLinuxWindow(query) {
  win = new BrowserWindow({
    width: 920, height: 640, minWidth: 760, minHeight: 520,
    title: 'Q2 Sync',
    icon: path.join(__dirname, 'build', 'icon.png'),
    frame: false, transparent: true, backgroundColor: '#00000000',
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, spellcheck: false },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'ui', 'index.html'), { query });
  win.once('ready-to-show', () => win.show());
  for (const e of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) {
    win.on(e, () => send('maximized', win.isMaximized() || win.isFullScreen()));
  }
}

if (LINUX) nativeTheme.themeSource = 'dark';
if (!app.requestSingleInstanceLock()) { app.quit(); }
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    app.setAppUserModelId('com.jgalvez21.q2sync');
    ipcMain.handle('init', async () => ({
      settings: loadSettings(), accent: LINUX ? null : accent(), version: app.getVersion(), mica: HAS_MICA,
      desktop: LINUX ? await linux.desktop() : null,
    }));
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
      if (busy || ytmBusy) return false;
      if (LINUX) { const d = driveOf(letter); return d ? linux.eject(d) : false; }
      if (!/^[A-Z]:$/i.test(letter)) return false;
      try {
        await powershell(`(New-Object -ComObject Shell.Application).Namespace(17).ParseName('${letter}\\').InvokeVerb('Eject')`);
        await new Promise(r => setTimeout(r, 1500));
        return !fs.existsSync(letter + '\\');
      } catch { return false; }
    });
    ipcMain.handle('open-path', (_e, p) => shell.openPath(p));
    ipcMain.handle('mount', async (_e, letter) => {
      const d = known.find(x => x.letter === letter);
      if (!LINUX || !d) return { error: 'That card isn’t connected any more.' };
      try { await linux.mount(d); return {}; } catch (e) { return { error: e.message }; }
    });
    ipcMain.handle('forget-answers', async (_e, letter) => {
      const d = driveOf(letter);
      if (!d || busy) return { error: 'No card to change right now.' };
      try {
        const state = await card.load(d.root);
        const count = card.forgetAnswers(state, computer().id);
        if (count) await card.save(d.root, state);
        return { count };
      } catch (e) { return { error: e.message }; }
    });
    ipcMain.handle('window-button', (_e, action) => {
      if (action === 'close') win.close();
      else if (action === 'minimize') win.minimize();
      else if (action === 'maximize') { if (win.isMaximized()) win.unmaximize(); else win.maximize(); }
    });
    ipcMain.handle('ytm-install', (_e, letter) => ytmInstall(letter));
    ipcMain.handle('ytm-status', (_e, letter) => ytmStatus(letter));
    ipcMain.handle('ytm-update', (_e, letter, force) => ytmPrepare(letter, force));
    ipcMain.handle('ytm-fix', (_e, letter) => ytmFix(letter));
    createWindow();
    startDriveWatch();
  });
  app.on('window-all-closed', () => { cancelled = true; app.quit(); });
}
