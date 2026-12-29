// Ubuntu mounts FAT32 so that closing each file takes 0.1 s, on one of these threads. With the usual 4,
// small files (covers, lyrics) wait for them; with 16 they copy about 4 times faster.
if (process.platform === 'linux') process.env.UV_THREADPOOL_SIZE = '16';
const { app, BrowserWindow, ipcMain, dialog, shell, systemPreferences, nativeTheme, utilityProcess, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const { execFile } = require('child_process');
const os = require('os');
const crypto = require('crypto');
const card = require('./card');
const { findSame } = require('./same');
const { kindOf } = require('./kind');
const aac = require('./convert');
const { copyAll, BATCH_BYTES } = require('./copy');
const local = require('./files');
const iphone = require('./iphone');
const firmware = require('./firmware');
const store = require('./store');
const android = require('./android');
const LINUX = process.platform === 'linux';
const linux = LINUX ? require('./linux') : null;
const HAS_MICA = process.platform === 'win32' && Number(os.release().split('.')[2] || 0) >= 22000;

const MUSIC_EXT = new Set(['.flac', '.mp3', '.m4a', '.aac', '.alac', '.wav', '.aif', '.aiff', '.ogg', '.oga', '.opus',
  '.ape', '.wv', '.dsf', '.dff', '.wma', '.cue', '.lrc', '.m3u', '.m3u8', '.jpg', '.jpeg', '.png', '.bmp']);
const SKIP_NAMES = new Set(['desktop.ini', 'thumbs.db', '.ds_store']);
const PART = '.q2part';
const GB4 = 4 * 1024 * 1024 * 1024;

let win = null;
// The syncs and previews under way, by the device's letter: one each, so a card and an iPhone can go at once.
const jobs = new Map();

// ------------------------------------------------------------ settings
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const defaults = () => ({
  source: LINUX ? linux.defaultLibrary(app.getPath('home'), app.getPath('music')) : path.join(app.getPath('home'), 'iCloudDrive', 'Music'),
  drive: '',
  subFolder: 'Music',
  phoneFolder: 'Music',
  usbFolder: 'Music',
  kinds: {},      // 'card' or 'usb', by the drive's id, where you chose it
  aac: {},        // the FLAC to AAC choice for a device, by its id, until a sync writes it in the device's record
  phoneApp: '',
  phoneStorage: '',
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
let known = [], listing = 0;
async function listDrives(all) {
  const turn = ++listing;
  const { kinds, phoneApp, phoneStorage } = loadSettings();
  const [cards, iphones, androids] = await Promise.all([
    (LINUX ? linux.listDrives(all) : windowsDrives(all).then(l => l.map(d => ({ ...d, root: d.letter + '\\', mounted: true })))),
    iphone.listDrives(phoneApp), android.listDrives(phoneStorage)].map(p => p.catch(() => [])));
  for (const c of cards) c.kind = await kindOf(c, c.id && kinds[c.id]);
  cards.sort((a, b) => (a.kind === 'usb') - (b.kind === 'usb'));      // the Q2's card is the one shown first
  const found = [...cards, ...iphones, ...androids];
  if (turn === listing) known = found;      // a slow look started earlier mustn't undo a newer one
  return found;
}
const deviceOf = letter => known.find(d => d.letter === letter && d.mounted);
const driveOf = letter => { const d = deviceOf(letter); return d && !d.phone ? d : undefined; };
const phones = drive => (drive.android ? android : iphone);
const openFiles = drive => (drive.phone ? phones(drive).open(drive) : local);
const q2CardOf = letter => { const d = driveOf(letter); return d && d.kind !== 'usb' ? d : undefined; };
const nameOf = drive => (drive.android ? 'phone' : drive.phone ? 'iPhone' : drive.kind === 'usb' ? 'USB drive' : 'card');

async function windowsDrives(all) {
  if (process.platform !== 'win32') return [];
  const filter = all ? 'DriveType=2 OR DriveType=3' : 'DriveType=2';
  // The hardware behind each letter, to tell a USB drive from a card: letter -> partition -> disk
  const out = await powershell(`$hw = @{}
try {
  $disks = @{}; Get-CimInstance Win32_DiskDrive | ForEach-Object { $disks[$_.DeviceID] = $_ }
  $parts = @{}; Get-CimInstance Win32_DiskDriveToDiskPartition | ForEach-Object { $parts[$_.Dependent.DeviceID] = $disks[$_.Antecedent.DeviceID] }
  Get-CimInstance Win32_LogicalDiskToPartition | ForEach-Object { $hw[$_.Dependent.DeviceID] = $parts[$_.Antecedent.DeviceID] }
} catch { }
Get-CimInstance Win32_LogicalDisk -Filter '${filter}' | ForEach-Object { $d = $hw[$_.DeviceID]
  [pscustomobject]@{ DeviceID = $_.DeviceID; VolumeName = $_.VolumeName; FileSystem = $_.FileSystem; FreeSpace = $_.FreeSpace; Size = $_.Size; DriveType = $_.DriveType
    Serial = $_.VolumeSerialNumber; Model = "$($d.Model)"; Usb = ("$($d.InterfaceType)" -eq 'USB' -or "$($d.PNPDeviceID)" -like 'USB*') } } | ConvertTo-Json -Compress`);
  if (!out.trim()) return [];
  let rows = JSON.parse(out);
  if (!Array.isArray(rows)) rows = [rows];
  const sys = (process.env.SystemDrive || 'C:').toUpperCase();
  return rows
    .filter(r => r.Size > 0 && String(r.DeviceID).toUpperCase() !== sys)
    .map(r => ({
      letter: r.DeviceID, label: r.VolumeName || '', fs: r.FileSystem || '',
      free: Number(r.FreeSpace) || 0, size: Number(r.Size) || 0, removable: r.DriveType === 2,
      id: r.Serial || '', usb: !!r.Usb, model: r.Model || '',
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
async function startDriveWatch() {
  const present = async () => presentLetters() + '|' + await iphone.signature() + '|' + await android.signature();
  lastLetters = await present();
  let looking = false, ticks = 0;
  setInterval(async () => {
    if (!win || looking) return;
    looking = true;
    try {
      const now = await present();
      // Nothing tells us when an iPhone is unlocked or trusts this computer, so ask it again now and then.
      const again = !jobs.size && known.some(d => d.waiting) && ++ticks % 3 === 0;
      if (now !== lastLetters || again) { lastLetters = now; send('drives-changed'); }
    } finally { looking = false; }
  }, 2000);
}

// ------------------------------------------------------------ scanning
async function walk(job, files, root, onFile, onDir, onError) {
  const stack = [root];
  while (stack.length) {
    if (job.cancelled) return;
    const dir = stack.pop();
    let entries;
    try { entries = await files.list(dir); } catch (e) { if (files.lost) throw e; if (onError) onError(dir); continue; }
    for (const e of entries) {
      const full = files.path.join(dir, e.name);
      if (e.dir) {
        if (e.name === 'System Volume Information' || e.name === '$RECYCLE.BIN' || e.name.startsWith('.')) continue;
        stack.push(full); if (onDir) onDir(full);
      } else if (e.failed) { if (onError) onError(full); }
      else if (e.file) await onFile(full, e.name, e);
    }
  }
}

const inOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const isMusic = name => MUSIC_EXT.has(path.extname(name).toLowerCase());
function wanted(name, musicOnly) {
  const n = name.toLowerCase();
  if (SKIP_NAMES.has(n) || n.startsWith('.')) return false;
  return !musicOnly || isMusic(n);
}
function send(channel, data) { if (win && !win.isDestroyed()) win.webContents.send(channel, data); }

// Compares the library with the card, or the iPhone (files reads it, on names it). copy: to copy; old: the other form, FLAC or AAC, of songs already there; back:
// removed from the card on another computer but still here; renamed: on the card by another name; twins: second copies of a song (same.js); del: deleted from this library; foreign: on the card, but never in this library.
async function buildPlan({ job, files, on, srcRoot, cardRoot, dstRoot, musicOnly, mirror, usb, fsType, state, me }) {
  const plan = { copy: [], old: [], renamed: [], twins: [], back: [], del: [], foreign: [], seen: [], skipped: [], notes: [], unread: 0, same: 0, taken: 0, libraryFiles: 0 };
  const onCard = new Map();
  const keyOf = full => card.cardKey(files.path.relative(cardRoot, full));

  if (await files.exists(dstRoot)) {
    send('status', { letter: job.letter, late: true, text: `Reading the ${on}…` });
    await walk(job, files, dstRoot, async (full, name, st) => {
      if (name.endsWith(PART)) { plan.del.push({ path: full, leftover: true }); return; }
      onCard.set(keyOf(full), { full, size: st.size, mtimeMs: st.mtimeMs, name });
    });
  }
  if (job.cancelled) return null;

  send('status', { letter: job.letter, late: true, text: 'Reading your library…' });
  const keep = new Set(), library = [], keyFor = rel => keyOf(targetOf(rel));
  const targetOf = rel => files.path.join(dstRoot, ...card.cardName(rel).split(path.sep));
  let n = 0;
  await walk(job, local, srcRoot, async (full, name, st) => {
    if (++n % 250 === 0) send('status', { letter: job.letter, late: true, text: `Reading your library… ${n.toLocaleString()} files` });
    if (wanted(name, musicOnly)) library.push({ full, name, st, rel: path.relative(srcRoot, full) });
  }, null, () => plan.unread++);
  if (job.cancelled) return null;
  plan.libraryFiles = library.length;
  const byKey = new Map(), leftOff = [];
  const m4as = new Set(library.filter(f => /\.m4a$/i.test(f.name)).map(f => keyFor(f.rel)));

  for (const { full, name, st, rel } of library) {
    if (job.cancelled) return null;
    // convert: 'aac' for a FLAC this device gets as .m4a, 'list' for a playlist that names some
    let convert = '', m4a = null;
    if (aac.isFlac(name)) {
      m4a = aac.toM4a(rel);
      if (m4as.has(keyFor(m4a))) { m4a = null; if (state.aac) plan.notes.push(`${rel} — stays FLAC: your library has an M4A with the same name`); }
      else if (state.aac) convert = 'aac';
    } else if (state.aac && aac.isList(name)) { try { if (await aac.rewritten(full)) convert = 'list'; } catch { } }
    const target = targetOf(convert === 'aac' ? m4a : rel);
    const key = keyOf(target);
    if (keep.has(key)) { plan.skipped.push(`${rel} — the ${on} can’t tell its name from another file’s`); continue; }
    keep.add(key);
    if (!convert && fsType === 'FAT32' && st.size >= GB4) { plan.skipped.push(`${rel} — over 4 GB, too big for a FAT32 card`); continue; }
    const lib = { size: st.size, mtimeMs: st.mtimeMs, convert: !!convert };
    const existing = onCard.get(key);

    // The same song as it was before the option was changed: a FLAC, or an .m4a that Q2 Sync made of it
    let old = null;
    if (m4a) {
      const was = keyFor(convert ? rel : m4a), rec = state.files[was], gone = state.removed[was], there = onCard.get(was);
      if (there && (convert || (rec && rec.src))) {
        keep.add(was);
        if (files.noTimes) there.mtimeMs = card.realTime(state, was, there, st);
        if (card.decide({ ...lib, convert: false }, there, state, was, me) === 'keep-newer') {
          plan.seen.push({ key: was, card: there });
          plan.notes.push(`${rel} — the ${on} has a newer one from another computer: kept`);
          continue;
        }
        old = { key: was, path: there.full, size: there.size, rel };
      } else if (!there && !existing && !state.files[key] && !state.removed[key] && (convert || (rec && rec.src) || (gone && gone.size === st.size))) card.noteRenamed(state, was, key);
    }

    if (existing && files.noTimes) existing.mtimeMs = card.realTime(state, key, existing, st);
    const file = { key, rel, src: full, dst: existing ? existing.full : target, size: st.size, mtimeMs: st.mtimeMs, mtime: st.mtime,
      freed: (existing ? existing.size : 0) + (old ? old.size : 0), ...(convert ? { convert, original: st.size } : {}), ...(old ? { old } : {}) };
    byKey.set(key, file);
    let what = old && !existing ? 'copy' : card.decide(lib, existing, state, key, me, files.inApp);
    if (what === 'same' && aac.isList(name) && !!convert !== !!(state.files[key] || {}).src) what = 'copy';
    if (convert === 'aac' && (what === 'copy' || what === 'ask')) file.size = await aac.estimate(full, st.size);
    switch (what) {
      case 'same': plan.same++; plan.seen.push({ key, card: existing, src: convert ? st.size : 0 }); if (old) plan.old.push({ ...old, to: key }); break;
      case 'copy': plan.copy.push(file); break;
      case 'ask': plan.back.push(file); break;
      case 'taken': plan.taken++; plan.same++; card.noteTaken(state, key, me); break;
      case 'left-off': leftOff.push(file); break;
      case 'keep-newer': plan.seen.push({ key, card: existing }); plan.notes.push(`${rel} — the ${on} has a newer one from another computer: kept`); break;
    }
  }
  if (job.cancelled) return null;

  // A second copy stays off only while the song it's a copy of is in the library
  for (const f of leftOff) {
    const twin = card.twinOf(state, f.key);
    if (twin && !keep.has(twin)) plan.copy.push(f);
    else plan.notes.push(`${f.rel} — left off the ${on}, as you chose`);
  }
  // Songs about to be copied that the card has by another name. Only on cards and drives: reading songs back from a phone
  // takes long. Not when some of the library can't be read: an old name may be in that part.
  const downloads = files === local && path.relative(cardRoot, dstRoot) === '' ? path.join(dstRoot, 'YouTube Music') + path.sep : null;
  if (files === local && !plan.unread) {
    const isNew = f => !onCard.has(f.key) && !f.old;
    const fresh = plan.copy.filter(isNew), fixed = plan.copy.filter(f => !isNew(f));
    if (fresh.length) {
      send('status', { letter: job.letter, late: true, text: 'Looking for renamed songs…' });
      const gone = [...onCard].filter(([key, f]) => !keep.has(key) && wanted(f.name, true) && !(downloads && f.full.startsWith(downloads)))
        .map(([key, f]) => ({ key, path: f.full, rel: path.relative(dstRoot, f.full), size: f.size, mtimeMs: f.mtimeMs }));
      const there = [...byKey].filter(([key]) => onCard.has(key)).map(([, f]) => f);
      const found = await findSame({ fresh, gone, there, files: state.files, job });
      if (job.cancelled) return null;
      plan.copy = [...fixed, ...found.copy]; plan.renamed = found.renamed; plan.twins = found.twins;
    }
  }

  // Files that can't be read now (iCloud or a network folder that's offline) aren't deleted ones.
  if (mirror && (plan.unread || !plan.libraryFiles)) {
    plan.skipped.push(`Nothing was removed from the ${on}: part of your library couldn’t be read, or it’s empty`);
  } else if (mirror) {
    for (const [key, f] of onCard) {
      if (keep.has(key)) continue;
      if (downloads && f.full.startsWith(downloads)) continue;   // songs downloaded on the Q2
      if ((musicOnly || usb || files !== local) && !isMusic(f.name)) continue;   // leave non-music things alone, above all the iPhone app's own
      const extra = { key, path: f.full, rel: files.path.relative(dstRoot, f.full), size: f.size, mtimeMs: f.mtimeMs };
      if (files.noTimes) extra.mtimeMs = card.realTime(state, key, f);
      const kind = card.decideExtra(state, key, me);
      if (kind === 'mine') plan.del.push(extra);
      else if (kind === 'foreign') plan.foreign.push(extra);
    }
  }
  return plan;
}

function summarize(plan, on) {
  const realDel = plan.del.filter(d => !d.leftover);
  return {
    libraryFiles: plan.libraryFiles, same: plan.same,
    convertCount: plan.copy.filter(c => c.convert === 'aac').length,
    copyCount: plan.copy.length, copyBytes: sum(plan.copy, 'size'),
    deleteCount: realDel.length,
    renameCount: plan.renamed.length, twinCount: plan.twins.length,
    skipped: plan.skipped,
    notes: [
      ...(plan.taken ? [`${songs(plan.taken)} copied before and no longer in the app’s files: it imported or deleted them, so they aren’t copied again (Conflict answers → Reset copies them)`] : []),
      ...plan.notes,
      ...plan.renamed.map(r => `${r.file.rel} — the ${on} has it as ${r.was.rel}`),
      ...plan.twins.map(t => `${t.file.rel} — the same song as ${t.like.rel}`),
      ...plan.back.map(f => `${f.rel} — removed from the ${on} on another computer, still in this library`),
      ...plan.foreign.map(f => `${f.rel} — on the ${on}, but not from this library`),
    ].slice(0, 500),
    copyList: plan.copy.slice(0, 500).map(c => c.rel),
    deleteList: realDel.slice(0, 500).map(d => d.rel),
  };
}
const sum = (list, field) => list.reduce((n, x) => n + (x[field] || 0), 0);
const aacKey = drive => drive.id || drive.letter;
const songs = n => `${n.toLocaleString()} song file${n === 1 ? '' : 's'}`;
const listed = list => list.slice(0, 3).map(f => f.rel).join('\n') + (list.length > 3 ? `\n…and ${(list.length - 3).toLocaleString()} more` : '');

// Asks what the record can't settle, and turns the answers into copies and removals. False: cancelled.
async function settle(plan, state, me, on) {
  if (plan.renamed.length) {
    const r = await ask({
      type: 'question', buttons: ['Rename them', 'Copy them again', 'Cancel'], defaultId: 0, cancelId: 2, title: 'Q2 Sync',
      message: `Rename ${songs(plan.renamed.length)} on the ${on}?`,
      detail: `The ${on} already has them by another name. Copying them again would leave them there twice.\n${listed(plan.renamed.map(x => ({ rel: `${x.was.rel} → ${x.file.rel}` })))}`,
    });
    if (r.response === 2) return false;
    if (r.response === 1) { plan.copy.push(...plan.renamed.map(x => x.file)); plan.renamed = []; } else {
      const was = new Set(plan.renamed.map(x => x.was.key));
      plan.del = plan.del.filter(d => !was.has(d.key));
      plan.foreign = plan.foreign.filter(d => !was.has(d.key));
      // With other tags it's copied, and the old one goes once the new one is there
      for (const x of plan.renamed) if (!x.exact) plan.copy.push({ ...x.file, replaces: x.was, freed: x.file.freed + x.was.size });
      plan.renamed = plan.renamed.filter(x => x.exact);
    }
  }

  if (plan.twins.length) {
    const r = await ask({
      type: 'question', buttons: ['Leave them out', 'Copy them too', 'Cancel'], defaultId: 0, cancelId: 2, title: 'Q2 Sync',
      message: `Leave out ${songs(plan.twins.length)} you have twice?`,
      detail: `Your library has the same song by two names, and one is enough on the ${on}. Your library doesn’t change.\n${listed(plan.twins.map(t => ({ rel: `${t.file.rel} = ${t.like.rel}` })))}`,
    });
    if (r.response === 2) return false;
    if (r.response === 1) plan.copy.push(...plan.twins.map(t => t.file));
    else for (const t of plan.twins) card.noteTwin(state, t.file.key, { size: t.file.original || t.file.size, mtimeMs: t.file.mtimeMs }, t.like.key, me);
    plan.twins = [];
  }

  if (plan.back.length) {
    const who = card.names(state, plan.back.map(f => state.removed[f.key].by), me).join(' and ') || 'another computer';
    const r = await ask({
      type: 'question', buttons: ['Leave them off', 'Put them back', 'Cancel'], defaultId: 0, cancelId: 2, title: 'Q2 Sync',
      message: `Put ${songs(plan.back.length)} back on the ${on}?`,
      detail: `Removed on ${who}, but still in this library:\n${listed(plan.back)}`,
    });
    if (r.response === 2) return false;
    if (r.response === 1) plan.copy.push(...plan.back);
    else for (const f of plan.back) card.noteLeftOff(state, f.key, me);
    plan.back = [];
  }

  const olds = [...plan.old, ...plan.copy.filter(c => c.old).map(c => c.old)];
  if (olds.length) {
    const r = await ask({
      type: 'question', buttons: ['Replace them', 'Cancel'], defaultId: 0, cancelId: 1, title: 'Q2 Sync',
      message: state.aac ? `Replace ${songs(olds.length)} on the ${on} with AAC copies?` : `Replace ${songs(olds.length)} on the ${on} with your FLACs?`,
      detail: `Convert FLAC to AAC is ${state.aac ? 'on' : 'off'} for this ${on}. Each one is removed once its replacement is there. Your library doesn’t change.\n${listed(olds)}`,
    });
    if (r.response !== 0) return false;
  }

  const mine = plan.del.filter(d => !d.leftover);
  if (mine.length) {
    const others = card.names(state, mine.flatMap(d => Object.keys((state.files[d.key] || {}).in || {})), me);
    const r = await ask({
      type: 'question', buttons: ['Remove them', 'Keep them', 'Cancel'], defaultId: 0, cancelId: 2, title: 'Q2 Sync',
      message: `Remove ${songs(mine.length)} from the ${on}?`,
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

// A USB drive, or any disk that isn't a card, may be the wrong one or hold other things: never synced to
// for the first time without saying so.
async function firstTime(drive, folder, on) {
  const where = [drive.label || (LINUX ? drive.root : ''), LINUX ? '' : drive.letter].filter(Boolean).join(', ');
  const used = drive.size - drive.free;
  const r = await ask({
    type: 'question', buttons: ['Use this one', 'Cancel'], defaultId: 1, cancelId: 1, title: 'Q2 Sync',
    message: `Sync your music to ${drive.kind === 'usb' ? 'this USB drive' : 'this disk'}?`,
    detail: `${where} · ${fmt(drive.size)}, ${fmt(used)} in use.\n` +
      (folder ? `Your music goes to its ${folder} folder. Nothing outside it is changed, except for the sync record in .q2sync.` : 'Your music goes to the drive itself, not to a folder. Other files stay as they are.') +
      '\nQ2 Sync asks this only the first time.',
  });
  return r.response === 0;
}

// ------------------------------------------------------------ copying
async function removeEmptyDirs(job, files, root, removed, onlyLeft) {
  const dirs = [];
  if (!onlyLeft) await walk(job, files, root, async () => { }, d => dirs.push(d));
  else {
    // On an iPhone or a USB drive only the folders the removed songs leave empty: others aren't ours.
    const seen = new Set();
    for (const r of removed) for (let d = files.path.dirname(r.path); d.length > root.length; d = files.path.dirname(d)) seen.add(d);
    dirs.push(...seen);
  }
  dirs.sort((a, b) => b.length - a.length);
  for (const d of dirs) { try { if ((await files.list(d)).length === 0) await files.removeDir(d); } catch { } }
}

async function run(opts, previewOnly) {
  if (jobs.has(opts.drive)) return { error: 'Already running.' };
  const job = { letter: opts.drive, cancelled: false, stream: null };
  jobs.set(job.letter, job);
  let files = local;
  try {
    const src = String(opts.source || '').trim();
    if (!src || !fs.existsSync(src) || !fs.statSync(src).isDirectory()) return { error: `Music folder not found:\n${src}` };
    const srcRoot = path.resolve(src);

    const drives = await listDrives(opts.allDrives);
    const drive = drives.find(d => d.letter === opts.drive && d.mounted);
    if (!drive) {
      const phone = drives.find(d => d.letter === opts.drive && d.phone);
      if (phone || /^(iphone|android):/.test(opts.drive)) return { error: (phone && phone.problem) || `The ${/^iphone/.test(opts.drive) ? 'iPhone' : 'phone'} isn’t connected. Plug it in and try again.` };
      return { error: 'The card or USB drive isn’t connected. Insert it (or plug in the Q2) and try again.' };
    }
    const on = nameOf(drive), usb = drive.kind === 'usb';
    if (drive.readOnly && !previewOnly) return { error: drive.kind === 'usb' ? 'The USB drive is read-only.' : 'The card is read-only. Check the lock switch on its adapter, or the card for errors.' };
    const folder = card.cardFolder(opts.subFolder);
    const dstRoot = drive.phone ? phones(drive).join(drive.root, folder) : path.join(drive.root, folder);

    const withSep = p => (p.endsWith(path.sep) ? p : p + path.sep);
    const a = withSep(srcRoot.toLowerCase()), b = withSep(dstRoot.toLowerCase());
    if (!drive.phone && (a.startsWith(b) || b.startsWith(a))) return { error: `The music folder and the folder on the ${on} overlap.` };

    saveSettings({ source: opts.source, drive: opts.drive, [drive.phone ? 'phoneFolder' : usb ? 'usbFolder' : 'subFolder']: opts.subFolder, musicOnly: opts.musicOnly, mirror: opts.mirror, allDrives: opts.allDrives });

    const { id: me, name } = computer();
    files = await openFiles(drive);
    const state = await card.load(drive.root, files);
    if (!drive.phone && !previewOnly && (usb || !drive.removable) && !Object.keys(state.computers).length && !await firstTime(drive, folder, on)) return { cancelled: true };
    const chosenAac = loadSettings().aac[aacKey(drive)];
    if (chosenAac !== undefined) state.aac = chosenAac;
    const plan = await buildPlan({ job, files, on, usb, srcRoot, cardRoot: drive.root, dstRoot, musicOnly: opts.musicOnly, mirror: opts.mirror, fsType: drive.fs, state, me });
    if (!plan) return { cancelled: true };
    if (previewOnly) return { preview: true, summary: summarize(plan, on) };
    if (!await settle(plan, state, me, on)) return { cancelled: true };
    // Car stereos play a drive's files in the order they were written, so write them in order
    plan.copy.sort((x, y) => inOrder.compare(x.rel, y.rel));
    const summary = summarize(plan, on);
    if (files.how) summary.notes.unshift(files.how);

    const needed = summary.copyBytes - sum(plan.copy, 'freed') - sum(plan.del, 'size') - sum(plan.old, 'size');
    if (needed > drive.free - 50 * 1024 * 1024 && plan.copy.length) {
      return { error: `Not enough space on the ${on}. You need about ${fmt(needed)} but only ${fmt(drive.free)} is free.`, summary };
    }

    if (!drive.phone) state.kind = drive.kind;
    state.computers[me] = { name, last: new Date().toISOString() };
    for (const f of plan.seen) card.noteSeen(state, f.key, f.card, me, f.src);
    if (!plan.copy.length && !plan.del.length && !plan.old.length && !plan.renamed.length) {
      await card.save(drive.root, state, files);
      forgetAac(drive);
      return { done: true, upToDate: true, summary };
    }

    const errors = [];
    let removed = 0;
    // A song's other form goes, and what the record knew of it stays with the song
    const dropOld = async (old, key) => {
      try { await files.remove(old.path); card.noteRenamed(state, old.key, key); } catch (e) { errors.push(`Couldn’t remove the old copy of ${old.rel}: ${e.message}`); }
    };
    let renamed = 0;
    const moved = [];
    for (const { file, was } of plan.renamed) {
      if (job.cancelled || files.lost) break;
      try {
        await files.mkdir(files.path.dirname(file.dst));
        await files.rename(was.path, file.dst);
        try { await files.setTime(file.dst, file.mtime); } catch { }
        // Before noteRemoved: a converted song's record says what it was made from
        const { src } = state.files[was.key] || {};
        card.noteCopied(state, file.key, { size: was.size, mtimeMs: file.mtimeMs, src }, me);
        card.noteRemoved(state, was.key, was, me);
        moved.push(was); renamed++;
      } catch (e) { errors.push(`Couldn’t rename ${was.rel}: ${e.message}`); }
    }
    for (const old of plan.old) { if (job.cancelled || files.lost) break; await dropOld(old, old.to); }
    for (const d of plan.del) {
      if (job.cancelled || files.lost) break;
      try { await files.remove(d.path); if (!d.leftover) { card.noteRemoved(state, d.key, d, me); removed++; } } catch (e) { errors.push(`Couldn’t remove ${d.rel || d.path}: ${e.message}`); }
    }

    let done = 0, copied = 0, lastSend = 0, current = null;
    const started = Date.now();
    let total = summary.copyBytes;
    let saved = Date.now();
    const tick = force => {
      const now = Date.now();
      if (!force && now - lastSend < 120) return;
      lastSend = now;
      const secs = (now - started) / 1000;
      const speed = secs > 0.5 ? done / secs : 0;
      send('progress', { letter: job.letter, index: current.i + 1, count: plan.copy.length, file: current.c.rel, done, total, speed, eta: speed > 0 ? (total - done) / speed : null });
    };
    const conv = plan.copy.some(c => c.convert) ? aac.converter(plan.copy) : null;
    job.convert = conv;
    const time = await copyAll({
      convert: conv && { drop: c => conv.drop(c), ready: async c => { const out = await conv.ready(c); total += out.size - c.size; return out; } },
      files, root: drive.root, list: plan.copy, part: PART, job,
      tight: !drive.phone && drive.free - Math.max(needed, 0) < 4 * BATCH_BYTES,
      onFile: (c, i) => { current = { c, i }; tick(true); },
      onBytes: n => { done += n; tick(false); if (done >= total) send('status', { letter: job.letter, late: true, text: `Writing the last songs to the ${on}… don’t unplug it yet.` }); },
      onDone: async c => {
        if (c.old) await dropOld(c.old, c.key);
        card.noteCopied(state, c.key, { size: c.size, mtimeMs: c.mtimeMs, src: c.original }, me);
        copied++;
        if (c.replaces) {
          try { await files.remove(c.replaces.path); card.noteRemoved(state, c.replaces.key, c.replaces, me); moved.push(c.replaces); }
          catch (e) { errors.push(`Couldn’t remove ${c.replaces.rel}: ${e.message}`); }
        }
        // Now and then, so a card pulled out midway still has a record of most of it
        if (Date.now() - saved > 30000) { saved = Date.now(); await card.save(drive.root, state, files); }
      },
      onError: (c, e) => { if (!job.cancelled) errors.push(`${c.rel}: ${e.message}`); },
    });
    // Says which side was slow, when there was enough to tell
    if (copied && done > 100 * 1024 * 1024 && files.sync) {
      const speed = `${fmt(done / (time.totalMs / 1000))}/s on average`;
      summary.notes.unshift(time.convertMs > time.totalMs / 2 ? `${speed}, mostly waiting for songs to be converted` : time.waitMs > time.totalMs / 2 ? `${speed}, mostly waiting for the ${on} to write` : `${speed}, mostly waiting to read your library`);
    }
    if ((opts.mirror || moved.length) && !files.lost) await removeEmptyDirs(job, files, dstRoot, [...plan.del.filter(d => !d.leftover), ...moved], drive.phone || usb || !opts.mirror);
    try { if (!files.lost) { await card.save(drive.root, state, files); forgetAac(drive); } } catch (e) { errors.push(`Couldn’t write the sync record: ${e.message}`); }
    if (files.sync) { try { await files.sync(drive.root); } catch (e) { errors.push(`Couldn’t finish writing the ${on}: ${e.message}`); } }
    send('progress', { letter: job.letter, index: plan.copy.length, count: plan.copy.length, file: '', done: total, total, speed: 0, eta: 0 });
    return { done: true, app: files.inApp ? drive.app.name : null, copied, removed, renamed, errors, stopped: job.cancelled || files.lost, summary };
  } catch (e) {
    return { error: e.message };
  } finally {
    jobs.delete(job.letter); files.close();
    if (job.convert) await job.convert.close().catch(() => { });
  }
}

// Whether FLACs go to a device as AAC: what was last chosen here, or else what its record says, so every computer agrees.
async function aacOf(letter) {
  const d = deviceOf(letter);
  if (!d) return false;
  const chosen = loadSettings().aac[aacKey(d)];
  if (chosen !== undefined || jobs.has(letter)) return !!chosen;
  let files = local;
  // An Android phone on Linux is read where GNOME has it: opening it takes it from GNOME, too much for one look
  try { if (d.dir) await android.returned(); else files = await openFiles(d); return (await card.load(d.root, files)).aac; } catch { return false; } finally { files.close(); }
}
function forgetAac(drive) { const { [aacKey(drive)]: _, ...rest } = loadSettings().aac; saveSettings({ aac: rest }); }

// A question. On Linux the window shows it in its own style (ui/app.js); on Windows it's a native box.
// One at a time: a card and an iPhone syncing at once may both have something to ask.
let asking = Promise.resolve();
function ask(o) {
  const answer = asking.then(() => showQuestion(o));
  asking = answer.catch(() => { });
  return answer;
}
function showQuestion(o) {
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
  const drive = q2CardOf(letter);
  if (!drive) return Promise.resolve({ error: 'No Q2 card chosen.' });
  ytmBusy = true;
  return new Promise(resolve => {
    let settled = false;
    const child = utilityProcess.fork(path.join(__dirname, 'ytmusic-job.js'), [], { serviceName: 'Q2 Sync YouTube Music' });
    const finish = r => { if (settled) return; settled = true; ytmBusy = false; clearTimeout(timer); resolve(r); };
    const timer = setTimeout(() => { child.kill(); finish({ error: 'Preparing the player took too long. Try again.' }); }, 180000);
    child.on('message', m => {
      if (m.log) send('status', { letter, text: m.log });
      if (m.done) finish(m.done);
      if (m.error) finish({ error: m.error });
    });
    child.on('exit', code => finish({ error: `Preparing the player stopped unexpectedly (${code}).` }));
    child.postMessage({ cardRoot: drive.root, force: !!force });
  });
}

async function ytmStatus(letter) {
  const drive = q2CardOf(letter);
  if (!drive) return { present: false };
  try { return await require('./ytmusic-core').status(drive.root); } catch { return { present: false }; }
}

async function ytmFix(letter) {
  const drive = q2CardOf(letter);
  if (!drive) return { error: 'No card selected' };
  try { return await require('./ytmusic-core').fixMisplaced(drive.root); } catch (e) { return { error: e.message }; }
}

async function ytmInstall(letter) {
  const drive = q2CardOf(letter);
  if (!drive) return { error: 'no card chosen' };
  if (drive.readOnly) return { error: 'the card is read-only' };
  if (jobs.has(letter) || ytmBusy) return { error: 'wait for the current task to finish' };
  ytmBusy = true;
  try { return await require('./ytmusic-core').install(drive.root); } catch (e) { return { error: e.message }; } finally { ytmBusy = false; }
}

// ------------------------------------------------------------ Q2 Pod firmware (firmware.js)
// What the window shows: the card's update.tar and the latest release, or why that isn't known.
async function fwStatus(letter) {
  const drive = q2CardOf(letter);
  if (!drive) return { card: null };
  const [card, latest] = await Promise.all([firmware.onCard(drive.root), firmware.latest().catch(e => ({ error: e.message }))]);
  if (latest.error) return { card, latest: null, error: latest.error };
  if (card && jobs.has(letter)) return { card, latest, busy: true };      // not checked while the card is being written
  return { card, latest, ready: !!card && await firmware.matches(drive.root, latest) };
}

// A job like a sync, so the card isn't synced or ejected meanwhile, and Stop works.
async function fwInstall(letter) {
  const drive = q2CardOf(letter);
  if (!drive) return { error: 'no card chosen' };
  if (drive.readOnly) return { error: 'the card is read-only' };
  if (jobs.has(letter) || ytmBusy) return { error: 'wait for the current task to finish' };
  const stop = new AbortController();
  const job = { letter, cancelled: false, stream: { destroy: () => stop.abort() } };
  jobs.set(letter, job);
  try {
    const release = await firmware.latest();
    let step = '', started = 0, last = 0;
    return await firmware.install(drive.root, release, { signal: stop.signal, onProgress: (s, done) => {
      const now = Date.now();
      if (s !== step) { step = s; started = now; } else if (now - last < 120 && done < release.size) return;
      last = now;
      const secs = (now - started) / 1000, speed = secs > 0.5 ? done / secs : 0;
      send('progress', { letter, title: s === 'copy' ? 'Copying the update to the card' : 'Downloading the update', file: `Q2 Pod ${release.version}`,
        done, total: release.size, speed, eta: speed > 0 ? (release.size - done) / speed : null });
    } });
  } catch (e) { return job.cancelled ? { cancelled: true } : { error: e.message }; } finally { jobs.delete(letter); }
}

// ------------------------------------------------------------ Q2 Store (store.js)
const YTM = { key: 'ytmusic', id: 'ytmusic', kind: 'app', name: 'YouTube Music', owner: 'jgalvez21', repo: 'jgalvez21/q2-ytmusic', dir: '.ytmusic', bin: '.ytmusic/q2-ytmusic', keep: [] };
const storeDir = () => path.join(app.getPath('userData'), 'store');
const storeItems = async force => { const c = await store.catalogue({ cacheDir: storeDir(), force }); return { ...c, items: [YTM, ...c.items] }; };
async function storeItem(key) {
  const { items } = key === YTM.key ? { items: [YTM] } : await storeItems();
  const item = items.find(i => i.key === key);
  if (!item) throw new Error('it’s no longer in the store');
  return { item, items };
}
async function storeCatalogue(force) {
  const texts = require('./store-text.json');
  let c;
  try { c = await storeItems(force); } catch (e) { c = { items: [YTM], sheet: null, offline: e.message }; }
  return { ...c, items: c.items.map(({ key, id, kind, name, owner, repo, icon, version, dropped }) => ({ ...(kind === 'theme' ? {} : texts[id]), key, id, kind, name, owner, repo, icon, version, dropped })) };
}

// What's on the card: {key: {version, row, root, update}}. With check, GitHub is asked for what's new.
async function storeState(letter, check) {
  const drive = q2CardOf(letter);
  if (!drive) return {};
  const { items } = await storeItems().catch(() => ({ items: [YTM] }));
  const rest = items.filter(i => i !== YTM);
  let found = await store.installed(drive.root, rest);
  if (check) found = await store.updates(found, rest);
  const y = await ytmStatus(letter);
  if (y.present) found[YTM.key] = { version: null, row: 'streaming', ...(y.older ? { update: require('./ytmusic-core').VERSIONS.app.version } : {}) };
  return found;
}

// A job like a sync, so the card isn't synced or ejected meanwhile, and Stop works.
async function storeJob(letter, work) {
  const drive = q2CardOf(letter);
  if (!drive) return { error: 'no Q2 card chosen' };
  if (drive.readOnly) return { error: 'the card is read-only' };
  if (jobs.has(letter) || ytmBusy) return { error: 'wait for the current task to finish' };
  const stop = new AbortController();
  const job = { letter, cancelled: false, store: true, stream: { destroy: () => stop.abort() } };
  jobs.set(letter, job);
  try { return await work(drive.root, stop.signal); } catch (e) { return job.cancelled ? { cancelled: true } : { error: e.message, offline: !!e.offline }; } finally { jobs.delete(letter); }
}
const storeInstall = (letter, key) => storeJob(letter, async (root, signal) => {
  const { item } = await storeItem(key);
  let step = '', started = 0, last = 0;
  return store.install(root, item, { signal, onProgress: (s, done, total) => {
    const now = Date.now();
    if (s !== step) { step = s; started = now; } else if (now - last < 120 && done < total) return;
    last = now;
    const secs = (now - started) / 1000, speed = secs > 0.5 ? done / secs : 0;
    send('progress', { letter, store: key, step: s, title: s === 'copy' ? `Copying ${item.name} to the card` : `Downloading ${item.name}`, file: `By ${item.owner}`,
      done, total, speed, eta: speed > 0 ? (total - done) / speed : null });
  } });
});
async function storeRemove(letter, key) {
  let it;
  try { it = await storeItem(key); } catch (e) { return { error: e.message }; }
  const { item, items } = it, theme = item.kind === 'theme';
  const r = await ask({ type: 'warning', message: `Remove ${item.name} from the Q2?`, buttons: ['Remove', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
    detail: theme ? 'You can install it again whenever you like.'
      : item.shared ? 'Your Rockbox settings and your music stay.' : 'This deletes the app and everything saved in its folder on the card: sign-in, settings and downloads. Your music stays.' });
  if (r.response !== 0) return { cancelled: true };
  return storeJob(letter, async root => { await store.remove(root, item, items); return { removed: true }; });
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
// Closed during an install from the store: it's stopped, or ends if its files are already changing places.
// Closed during a copy to a phone: the song gets to its end, the record is written and the phone let go of, unseen.
// Cut midway, a phone can stay unusable until it's plugged in again. Opened again meanwhile, it starts when that's done.
let leaving = false, again = false;
async function leave() {
  leaving = true;
  const copying = [...jobs.values()].filter(j => (j.store || /^android:/.test(j.letter)) && j.stream);
  for (const job of jobs.values()) { job.cancelled = true; if (job.convert) job.convert.abandon(); }
  for (const job of copying) job.stream.destroy(new Error('Stopped'));
  const over = (async () => {
    while (copying.some(j => jobs.get(j.letter) === j)) await new Promise(r => setTimeout(r, 100));
    await android.returned();
  })();
  await Promise.race([over.catch(() => { }), new Promise(r => setTimeout(r, 30000))]);
  android.end();
  if (again) app.relaunch();
  app.quit();
}
if (!app.requestSingleInstanceLock()) { app.quit(); }
else {
  app.on('second-instance', () => { if (leaving) again = true; else if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    app.setAppUserModelId('com.jgalvez21.q2sync');
    ipcMain.handle('init', async () => ({
      settings: loadSettings(), accent: LINUX ? null : accent(), version: app.getVersion(), mica: HAS_MICA,
      desktop: LINUX ? await linux.desktop() : null,
    }));
    ipcMain.handle('save-settings', (_e, { aac: _, ...s }) => saveSettings(s));      // the window's copy of aac may be old
    ipcMain.handle('get-aac', (_e, letter) => aacOf(letter));
    ipcMain.handle('set-aac', (_e, letter, on) => { const d = deviceOf(letter); if (d && !jobs.has(letter)) saveSettings({ aac: { ...loadSettings().aac, [aacKey(d)]: !!on } }); });
    ipcMain.handle('drives', async (_e, all) => { try { return await listDrives(all); } catch { return []; } });
    ipcMain.handle('pick-folder', async (_e, current) => {
      const r = await dialog.showOpenDialog(win, { title: 'Choose your music library', defaultPath: current || undefined, properties: ['openDirectory'] });
      return r.canceled ? null : r.filePaths[0];
    });
    ipcMain.handle('preview', (_e, opts) => run(opts, true));
    ipcMain.handle('sync', (_e, opts) => run(opts, false));
    // What went wrong, to paste somewhere: the window's text, the versions and, on Linux, the last lines about the phone's USB
    ipcMain.handle('copy-report', (_e, text) => {
      let usb = '';
      if (LINUX) try { usb = fs.readFileSync(path.join(app.getPath('home'), '.cache/q2-sync-phone.log'), 'utf8').trim().split('\n').slice(-15).join('\n'); } catch { }
      const report = [`Q2 Sync ${app.getVersion()}, ${process.platform} ${os.release()}, ${new Date().toISOString()}`, String(text), usb && `Phone's USB:\n${usb}`].filter(Boolean).join('\n\n');
      clipboard.writeText(report);
      return report;
    });
    ipcMain.handle('cancel', (_e, letter) => { const job = jobs.get(letter); if (!job) return; job.cancelled = true; if (job.convert) job.convert.stop(); if (job.stream) job.stream.destroy(new Error('Stopped')); });
    ipcMain.handle('eject', async (_e, letter) => {
      if (jobs.has(letter) || ytmBusy) return false;
      if (LINUX) { const d = driveOf(letter); return d ? linux.eject(d) : false; }
      if (!/^[A-Z]:$/i.test(letter)) return false;
      try {
        await powershell(`(New-Object -ComObject Shell.Application).Namespace(17).ParseName('${letter}\\').InvokeVerb('Eject')`);
        await new Promise(r => setTimeout(r, 1500));
        return !fs.existsSync(letter + '\\');
      } catch { return false; }
    });
    ipcMain.handle('set-kind', (_e, letter, kind) => {
      const d = known.find(x => x.letter === letter);
      if (d && d.id && !jobs.has(letter) && (kind === 'usb' || kind === 'card')) saveSettings({ kinds: { ...loadSettings().kinds, [d.id]: kind } });
    });
    ipcMain.handle('open-path', (_e, p) => shell.openPath(p));
    ipcMain.handle('mount', async (_e, letter) => {
      const d = known.find(x => x.letter === letter);
      if (!LINUX || !d) return { error: 'That card isn’t connected any more.' };
      try { await linux.mount(d); return {}; } catch (e) { return { error: e.message }; }
    });
    ipcMain.handle('forget-answers', async (_e, letter) => {
      const d = deviceOf(letter);
      if (!d || jobs.has(letter)) return { error: 'No card or iPhone to change right now.' };
      let files = local;
      try {
        files = await openFiles(d);
        const state = await card.load(d.root, files);
        const count = card.forgetAnswers(state, computer().id);
        if (count) await card.save(d.root, state, files);
        return { count };
      } catch (e) { return { error: e.message }; } finally { files.close(); }
    });
    ipcMain.handle('window-button', (_e, action) => {
      if (action === 'close') win.close();
      else if (action === 'minimize') win.minimize();
      else if (action === 'maximize') { if (win.isMaximized()) win.unmaximize(); else win.maximize(); }
    });
    ipcMain.handle('fw-status', (_e, letter) => fwStatus(letter));
    ipcMain.handle('fw-install', (_e, letter) => fwInstall(letter));
    ipcMain.handle('fw-notes', async () => { try { await shell.openExternal((await firmware.latest()).notes); } catch { } });
    ipcMain.handle('store-catalogue', (_e, force) => storeCatalogue(force));
    ipcMain.handle('store-state', (_e, letter, check) => storeState(letter, check));
    ipcMain.handle('store-install', (_e, letter, key) => storeInstall(letter, key));
    ipcMain.handle('store-remove', (_e, letter, key) => storeRemove(letter, key));
    ipcMain.handle('store-picture', async (_e, key) => { try { return await store.screenshot((await storeItem(key)).item, { cacheDir: storeDir() }); } catch { return null; } });
    ipcMain.handle('store-source', async (_e, key) => { try { await shell.openExternal(`https://github.com/${(await storeItem(key)).item.repo}`); } catch { } });
    ipcMain.handle('ytm-install', (_e, letter) => ytmInstall(letter));
    ipcMain.handle('ytm-status', (_e, letter) => ytmStatus(letter));
    ipcMain.handle('ytm-update', (_e, letter, force) => ytmPrepare(letter, force));
    ipcMain.handle('ytm-fix', (_e, letter) => ytmFix(letter));
    createWindow();
    startDriveWatch();
  });
  app.on('window-all-closed', leave);
}
