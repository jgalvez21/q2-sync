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
const { findSame, sameSong, audioKey, shortKey } = require('./same');
const { kindOf } = require('./kind');
const twoway = require('./twoway');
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
  twoWay: {},     // "Sync both ways", by the device's id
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

// Pairs already compared since the app opened, so a sync doesn't read again what its preview did
const alike = new Set();

// Compares the library with the card, or the iPhone (files reads it, on names it). copy: to copy; old: the other form, FLAC or AAC, of songs already there; back:
// removed from the card on another computer but still here; renamed: on the card by another name; twins: second copies of a song (same.js); del: deleted from this library; foreign: on the card, but never in this library.
// two: syncing both ways, with what both had after the last time (twoway.js). Then also bring: to copy to the library;
// libDel: deleted on the device, still in the library; libMove: renamed on the device.
async function buildPlan({ job, files, on, srcRoot, cardRoot, dstRoot, musicOnly, mirror, usb, fsType, state, me, two }) {
  const plan = { copy: [], old: [], renamed: [], twins: [], back: [], del: [], foreign: [], seen: [], skipped: [], notes: [], bring: [], libDel: [], libMove: [], notHere: 0, unread: 0, same: 0, taken: 0, libraryFiles: 0 };
  const onCard = new Map();
  let unreadThere = 0;
  const keyOf = full => card.cardKey(files.path.relative(cardRoot, full));

  if (await files.exists(dstRoot)) {
    send('status', { letter: job.letter, late: true, text: `Reading the ${on}…` });
    await walk(job, files, dstRoot, async (full, name, st) => {
      if (name.endsWith(PART)) { plan.del.push({ path: full, leftover: true }); return; }
      if (twoway.garbled(name)) unreadThere++;
      onCard.set(keyOf(full), { full, size: st.size, mtimeMs: st.mtimeMs, mtime: st.mtime, name });
    }, dir => { if (twoway.garbled(dir)) unreadThere++; }, () => unreadThere++);
  }
  if (job.cancelled) return null;

  send('status', { letter: job.letter, late: true, text: 'Reading your library…' });
  const keep = new Set(), library = [], keyFor = rel => keyOf(targetOf(rel));
  const targetOf = rel => files.path.join(dstRoot, ...card.cardName(rel).split(path.sep));
  let n = 0;
  await walk(job, local, srcRoot, async (full, name, st) => {
    if (++n % 250 === 0) send('status', { letter: job.letter, late: true, text: `Reading your library… ${n.toLocaleString()} files` });
    if (name.endsWith(PART)) return;
    if (/^\..+\.icloud$/i.test(name)) { plan.unread++; return; }      // in iCloud, not downloaded
    if (wanted(name, musicOnly)) library.push({ full, name, st, rel: path.relative(srcRoot, full) });
  }, null, () => plan.unread++);
  if (job.cancelled) return null;
  plan.libraryFiles = library.length;
  if (two) plan.names = new Set(library.map(f => f.rel));
  const byKey = new Map(), leftOff = [];
  let compared = 0;
  // Whether what's missing on the device can be trusted to have been deleted there
  const readable = !unreadThere && [...onCard.values()].some(f => twoway.isAudio(f.name));
  if (two && two.known && !readable) plan.skipped.push(`Nothing was deleted from your library: the ${on} ${unreadThere ? 'couldn’t all be read' : 'has no songs on it'}`);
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
    let old = null, base = two && two.songs[key];
    if (m4a) {
      const was = keyFor(convert ? rel : m4a), rec = state.files[was], gone = state.removed[was], there = onCard.get(was);
      if (two && !base) base = two.songs[was];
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
    if (two && !old) {
      // Deleted there. When it can't be told, it's left as it is in both places, except on an empty device
      if (!existing && base && twoway.libSame(base, st)) what = readable ? 'gone' : unreadThere ? 'unsure' : 'copy';
      else if (!existing && base) what = 'copy';
      else if (existing && !convert) what = await twoway.both({ what, b: base, lib: st, there: existing, libPath: full, therePath: existing.full });
    }
    // The same size and only another date: the bytes decide, or a library that iCloud downloaded here would be copied whole
    let sameBytes = false;
    if (what === 'copy' && existing && !old && !convert && files === local && existing.size === st.size && !(state.files[key] || {}).src) {
      const id = JSON.stringify([full, st.size, st.mtimeMs, existing.full, existing.mtimeMs]);
      comparing(job, 'Comparing songs that only have another date…')(++compared);
      if (alike.has(id) || await sameSong(full, existing.full) === 'exact') { alike.add(id); sameBytes = true; what = 'same'; }
    }
    if (what === 'same' && aac.isList(name) && !!convert !== !!(state.files[key] || {}).src) what = 'copy';
    if (convert === 'aac' && (what === 'copy' || what === 'ask' || what === 'gone')) file.size = await aac.estimate(full, st.size);
    switch (what) {
      case 'same': plan.same++; plan.seen.push({ key, card: existing, src: convert ? st.size : 0, from: convert === 'aac' && !twoway.onlyInCloud(st) ? full : null, sameBytes, lib: { size: st.size, mtimeMs: st.mtimeMs } }); if (old) plan.old.push({ ...old, to: key }); break;
      case 'copy': plan.copy.push(file); break;
      case 'ask': plan.back.push(file); break;
      case 'gone': plan.libDel.push({ ...file, base }); break;
      case 'unsure': plan.notHere++; break;
      case 'suspect': plan.seen.push({ key, card: existing }); plan.notes.push(`${rel} — the ${on} has a newer one that is much smaller, maybe damaged: your library’s stays`); break;
      case 'other': plan.seen.push({ key, card: existing }); plan.notes.push(`${rel} — another song on the ${on} has this name: both stay as they are`); break;
      case 'bring': plan.bring.push({ key, rel, src: existing.full, dst: full, size: existing.size, mtimeMs: existing.mtimeMs, mtime: existing.mtime, over: { size: st.size, mtimeMs: st.mtimeMs } }); break;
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
      const found = await findSame({ fresh, gone, there, files: state.files, job, onRead: comparing(job) });
      if (job.cancelled) return null;
      plan.copy = [...fixed, ...found.copy]; plan.renamed = found.renamed; plan.twins = found.twins;
    }
  }

  if (two) { await planBack({ plan, two, job, on, state, me, onCard, keep, library, downloads, srcRoot, dstRoot }); return job.cancelled ? null : plan; }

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

const comparing = (job, what = 'Comparing songs by their audio…') => (n, of) => { if (n % 50 === 0) send('status', { letter: job.letter, late: true, text: `${what} ${n.toLocaleString()}${of ? ` of ${of.toLocaleString()}` : ''}` }); };

// Syncing both ways: the device's songs that the library doesn't have, and the library's that were deleted there.
async function planBack({ plan, two, job, on, state, me, onCard, keep, library, downloads, srcRoot, dstRoot }) {
  plan.present = new Set([...keep, ...onCard.keys()]);      // keep has every name of the library's songs
  const whole = !plan.unread && plan.libraryFiles > 0;       // the library could all be read
  const taken = new Set(plan.renamed.map(r => r.was.key));
  const withSongs = new Set([...onCard.values()].filter(f => twoway.isAudio(f.name)).map(f => path.dirname(f.full)));
  // Copies made of a FLAC, by size: one that got another name is still that, not a new song
  const made = Object.values(state.files).filter(r => r.src);
  const isMade = f => /\.m4a$/i.test(f.name) && made.some(r => r.size === f.size && card.sameTime(r.mtime, f.mtimeMs));
  let fresh = [], kept = 0, copies = 0, unsure = 0;
  const gone = [];
  for (const [key, f] of onCard) {
    if (keep.has(key) || !wanted(f.name, true) || (downloads && f.full.startsWith(downloads))) continue;
    if (taken.has(key)) continue;
    const x = { key, path: f.full, rel: path.relative(dstRoot, f.full), size: f.size, mtimeMs: f.mtimeMs, mtime: f.mtime, made: isMade(f) };
    const b = two.songs[key], rec = state.files[key], kind = card.decideExtra(state, key, me);
    if (kind === 'kept') { kept++; continue; }
    const had = b ? twoway.thereSame(b, f) : !two.moved && kind === 'mine' && rec.size === f.size && card.sameTime(rec.mtime, f.mtimeMs);
    if (had) { if (whole) gone.push(x); else unsure++; continue; }
    if (rec && rec.src) { copies++; continue; }
    if (!whole && (plan.unread || b)) { unsure++; continue; }
    if (state.aac && aac.isList(f.name)) continue;            // names the converted songs
    if (!twoway.isAudio(f.name) && !withSongs.has(path.dirname(f.full))) continue;      // a picture that has nothing to do with songs
    if (twoway.garbled(x.rel)) continue;
    fresh.push(x);
  }

  // Renamed on the device: the same song is gone by one name and new by another
  if (fresh.length && plan.libDel.length) {
    send('status', { letter: job.letter, late: true, text: 'Looking for renamed songs…' });
    const place = twoway.placer(srcRoot, library.map(f => f.rel));
    const move = (file, was, exact) => {
      const to = place(file.convert === 'aac' ? was.rel.replace(/\.m4a$/i, path.extname(file.src)) : was.rel);
      plan.libMove.push({ file, was, exact, to, toRel: path.relative(srcRoot, to) });
      fresh = fresh.filter(n => n !== was);
      plan.libDel = plan.libDel.filter(f => f !== file);
    };
    for (const f of plan.libDel.filter(f => f.convert === 'aac')) {
      const was = fresh.find(n => /\.m4a$/i.test(n.rel) && twoway.thereSame(f.base, n));
      if (was) move(f, was, true);
    }
    const { renamed } = await findSame({ fresh: plan.libDel.filter(f => !f.convert), gone: fresh.filter(n => !n.made), there: [], files: state.files, job, onRead: comparing(job) });
    for (const r of renamed) move(r.file, r.was, r.exact);
  }
  copies += fresh.filter(n => n.made).length;
  fresh = fresh.filter(n => !n.made);
  const dup = await twoway.alreadyThere(fresh, library, job, comparing(job));
  for (const [n, f] of dup) plan.notes.push(`${n.rel} — only on the ${on}: the same song as ${f.rel}`);
  const place = twoway.placer(srcRoot, library.map(f => f.rel));
  for (const n of fresh) if (!dup.has(n)) { const dst = place(n.rel); plan.bring.push({ key: n.key, rel: path.relative(srcRoot, dst), src: n.path, dst, size: n.size, mtimeMs: n.mtimeMs, mtime: n.mtime }); }

  // Many at once looks like a fault, on either side: then it isn't even offered
  const songsThen = Object.keys(two.songs).length;
  if (twoway.tooMany(plan.libDel.length + plan.libMove.length, songsThen)) {
    plan.many = [...plan.libDel, ...plan.libMove.map(m => m.file)];
    plan.libDel = []; plan.libMove = [];
    plan.skipped.push(`Nothing was deleted from your library: ${songs(plan.many.length)} missing on the ${on} are too many at once to be sure you deleted them. If you did, delete them in your library too`);
  }
  if (twoway.tooMany(gone.length, songsThen || onCard.size)) plan.skipped.push(`Nothing was removed from the ${on}: ${songs(gone.length)} missing in your library are too many at once to be sure you deleted them. If you did, turn off Sync both ways and use “Remove songs I deleted”`);
  else plan.del.push(...gone);
  if (unsure) plan.skipped.push(`${songs(unsure)} only on the ${on} were left as they are: part of your library couldn’t be read, or it’s empty`);
  if (kept) plan.notes.push(`${songs(kept)} only on the ${on}, as you chose (Conflict answers → Reset asks again)`);
  if (copies) plan.notes.push(`${songs(copies)} converted to AAC from a FLAC that isn’t in this library: not copied to it`);
}

// Whether songs came, went or changed name in the library since it was read
async function changing(job, srcRoot, musicOnly, names) {
  let same = 0, other = false;
  await walk(job, local, srcRoot, async (full, name) => {
    if (name.endsWith(PART) || !wanted(name, musicOnly)) return;
    if (names.has(path.relative(srcRoot, full))) same++; else other = true;
  });
  return job.cancelled || other || same !== names.size;
}

function summarize(plan, on) {
  const realDel = plan.del.filter(d => !d.leftover);
  return {
    libraryFiles: plan.libraryFiles, same: plan.same,
    convertCount: plan.copy.filter(c => c.convert === 'aac').length,
    copyCount: plan.copy.length, copyBytes: sum(plan.copy, 'size'),
    deleteCount: realDel.length,
    bringCount: plan.bring.length, bringBytes: sum(plan.bring, 'size'), libDelCount: plan.libDel.length, libMoveCount: plan.libMove.length, manyCount: (plan.many || []).length,
    renameCount: plan.renamed.length, twinCount: plan.twins.length,
    skipped: plan.skipped,
    notes: [
      ...(plan.taken ? [`${songs(plan.taken)} copied before and no longer in the app’s files: it imported or deleted them, so they aren’t copied again (Conflict answers → Reset copies them)`] : []),
      ...plan.libDel.map(f => `${f.rel} — deleted on the ${on}`),
      ...plan.libMove.map(m => `${m.file.rel} — renamed on the ${on}: ${m.toRel} in your library`),
      ...plan.bring.map(b => `${b.rel} — ${b.over ? `newer on the ${on}: replaces your library’s` : `from the ${on} to your library`}`),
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
const TRASH = LINUX ? 'trash' : 'Recycle Bin';
const aacKey = drive => drive.id || drive.letter;
const songs = n => `${n.toLocaleString()} song file${n === 1 ? '' : 's'}`;
const listed = (list, max = 3) => list.slice(0, max).map(f => f.rel).join('\n') + (list.length > max ? `\n…and ${(list.length - max).toLocaleString()} more` : '');

// The same for syncing both ways. Nothing in the library is deleted, replaced or renamed without a yes, and Enter never says yes.
async function settleBack(plan, state, me, on, two, source) {
  const cloud = /icloud/i.test(source) ? ' iCloud takes them off your other devices too.' : '';
  if (plan.many) {
    const r = await ask({
      type: 'warning', buttons: ['Leave it so', 'Put them back', 'Cancel'], defaultId: 0, cancelId: 2, title: 'Q2 Sync',
      message: `${songs(plan.many.length)} are missing on the ${on}`,
      detail: `That’s too many at once to be sure you deleted them, so your library stays as it is. Put them back copies them to the ${on} again.\n${listed(plan.many)}`,
    });
    if (r.response === 2) return false;
    if (r.response === 1) plan.copy.push(...plan.many);
  }
  if (plan.libDel.length) {
    const who = card.names(state, plan.libDel.map(f => (state.removed[f.key] || {}).by), me);
    const r = await ask({
      type: 'warning', buttons: ['Delete from library', `Put them back`, 'Cancel'], defaultId: 2, cancelId: 2, title: 'Q2 Sync',
      message: `Delete ${songs(plan.libDel.length)} from your library?`,
      detail: `No longer on the ${on}${who.length ? `, some removed on ${who.join(' and ')}` : ''}. They go to the ${TRASH}.${cloud}${plan.libDel.length > 12 ? ' Cancel and press Preview to see them all in Details.' : ''}\n${listed(plan.libDel, 12)}`,
    });
    if (r.response === 2) return false;
    if (r.response === 1) { plan.copy.push(...plan.libDel); plan.libDel = []; }
  }
  if (plan.libMove.length) {
    const r = await ask({
      type: 'question', buttons: ['Rename them', 'Not now', 'Cancel'], defaultId: 1, cancelId: 2, title: 'Q2 Sync',
      message: `Rename ${songs(plan.libMove.length)} in your library?`,
      detail: `They have another name or folder on the ${on}.${cloud ? ' If another computer is renaming them in iCloud, choose Not now and wait until that ends.' : ''}\n${listed(plan.libMove.map(m => ({ rel: `${m.file.rel} → ${m.toRel}` })))}`,
    });
    if (r.response === 2) return false;
    if (r.response === 1) plan.libMove = [];
  }
  const over = plan.bring.filter(b => b.over);
  if (over.length) {
    const r = await ask({
      type: 'question', buttons: ['Replace them', 'Not now', 'Cancel'], defaultId: 1, cancelId: 2, title: 'Q2 Sync',
      message: `Replace ${songs(over.length)} in your library?`,
      detail: `The ${on} has newer ones. Your library’s go to the ${TRASH}.\n${listed(over)}`,
    });
    if (r.response === 2) return false;
    if (r.response === 1) plan.bring = plan.bring.filter(b => !b.over);
  }
  const added = plan.bring.filter(b => !b.over);
  if (added.length && !two.known) {      // the first time there may be many, maybe on purpose only there
    const r = await ask({
      type: 'question', buttons: ['Copy to library', `Keep only on the ${on}`, 'Cancel'], defaultId: 0, cancelId: 2, title: 'Q2 Sync',
      message: `Copy ${songs(added.length)} to your library?`,
      detail: `They’re only on the ${on} (${fmt(sum(added, 'size'))}). From now on new ones are copied without asking. This first sync deletes nothing from your library.\n${listed(added)}`,
    });
    if (r.response === 2) return false;
    if (r.response === 1) { plan.bring = plan.bring.filter(b => b.over); for (const b of added) card.noteKept(state, b.key, b, me); }
  }
  return true;
}

// Asks what the record can't settle, and turns the answers into copies and removals. False: cancelled.
async function settle(plan, state, me, on, two, source) {
  if (two && !await settleBack(plan, state, me, on, two, source)) return false;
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

// Syncing both ways: does in the library what was done on the device. known is kept up with what was really done.
async function changeLibrary({ plan, job, drive, state, me, on, srcRoot, known, errors }) {
  const out = { copied: 0, removed: 0, renamed: 0 }, left = [];
  const logFile = path.join(app.getPath('userData'), 'library-changes.log');
  const log = text => { try { fs.appendFileSync(logFile, `${new Date().toISOString()} ${text}\n`); } catch { } };
  const files = twoway.libraryFiles(p => shell.trashItem(p), log);
  const gone = f => twoway.stillGone(f, { drive, state, me });
  const noteGone = f => { card.noteRemoved(state, f.key, { size: f.original || f.size, mtimeMs: f.mtimeMs }, me); delete known[f.key]; left.push({ path: f.src }); };
  const bring = [];
  for (const c of plan.bring) { const why = await twoway.mayBring(c); if (why) errors.push(`${c.rel} wasn’t copied to your library: ${why}`); else bring.push(c); }

  for (const { file, was, exact, to } of plan.libMove) {
    if (job.cancelled) break;
    try {
      const why = await gone(file);
      if (why) throw new Error(why);
      if (fs.existsSync(to)) throw new Error('there’s another file by that name');
      // With other tags: the device's is copied, and the old one goes once the new one is there
      if (!exact) { bring.push({ key: was.key, rel: path.relative(srcRoot, to), src: was.path, dst: to, size: was.size, mtimeMs: was.mtimeMs, mtime: was.mtime, instead: file }); continue; }
      await files.mkdir(path.dirname(to));
      await files.rename(file.src, to);
      const { src, au } = state.files[file.key] || {};
      noteGone(file);
      card.noteSeen(state, was.key, was, me, file.convert === 'aac' ? src || file.original : 0);
      if (au) state.files[was.key].au = au;
      known[was.key] = twoway.entry(await fsp.stat(to), was);
      out.renamed++;
    } catch (e) { errors.push(`Couldn’t rename ${file.rel} in your library: ${e.message}`); }
  }

  bring.sort((x, y) => inOrder.compare(x.rel, y.rel));
  const total = sum(bring, 'size');
  let done = 0, last = 0, now = null;
  const tick = () => { last = Date.now(); send('progress', { letter: job.letter, title: `Copying ${(now.i + 1).toLocaleString()} of ${bring.length.toLocaleString()} to your library`, file: now.c.rel, done, total }); };
  await copyAll({
    files: { ...files, sync: null }, root: srcRoot, list: bring, part: PART, job,
    onFile: (c, i) => { now = { c, i }; tick(); },
    onBytes: n => { done += n; if (Date.now() - last > 120) tick(); },
    onDone: async c => {
      const there = { size: c.size, mtimeMs: c.mtimeMs };
      card.noteSeen(state, c.key, there, me);
      known[c.key] = twoway.entry(await fsp.stat(c.dst), there);
      out.copied++;
      if (!c.instead) return;
      const why = await gone(c.instead);
      if (why) { errors.push(`${c.instead.rel} stays in your library: ${why}`); return; }
      try { await files.remove(c.instead.src); noteGone(c.instead); } catch (e) { errors.push(`${c.instead.rel} stays in your library: ${e.message}`); }
    },
    onError: (c, e) => { if (!job.cancelled) errors.push(`${c.rel} (to your library): ${e.message}`); },
  });

  for (const f of plan.libDel) {
    if (job.cancelled) break;
    const why = await gone(f);
    if (why) { errors.push(`${f.rel} stays in your library: ${why}`); continue; }
    try { await files.remove(f.src); noteGone(f); out.removed++; } catch (e) { errors.push(`${f.rel} stays in your library: ${e.message}`); }
  }
  if (left.length) await removeEmptyDirs(job, local, srcRoot, left, true);
  return out;
}

async function run(opts, previewOnly) {
  if (jobs.has(opts.drive)) return { error: 'Already running.' };
  const { twoWay } = loadSettings();
  // One that changes the library needs it to itself
  const both = !!twoWay[opts.key || opts.drive] && !/^(iphone|android):/.test(opts.drive);
  if ([...jobs.values()].some(j => j.library && (both || j.both))) return { error: 'Another device is being synced. Sync both ways changes your library, so wait until that ends.' };
  const job = { letter: opts.drive, cancelled: false, stream: null, library: true, both };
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
    let two = null, at = null;
    if (both) {
      if (aacKey(drive) !== (opts.key || opts.drive)) return { error: `The ${on} changed. Look at its options and try again.` };
      at = { dir: path.join(app.getPath('userData'), 'twoway'), id: aacKey(drive), source: srcRoot, folder: card.cardKey(folder) };
      two = await twoway.load(at, state, me);
    } else if (state.pairs) delete state.pairs[me];      // synced one way: what was missing then says nothing later
    const chosenAac = loadSettings().aac[aacKey(drive)];
    if (chosenAac !== undefined) state.aac = chosenAac;
    const plan = await buildPlan({ job, files, on, usb, srcRoot, cardRoot: drive.root, dstRoot, musicOnly: opts.musicOnly, mirror: opts.mirror && !two, fsType: drive.fs, state, me, two });
    if (!plan) return { cancelled: true };
    if (previewOnly) return { preview: true, summary: summarize(plan, on) };
    if (!await settle(plan, state, me, on, two, srcRoot)) return { cancelled: true };
    // Another program renaming songs meanwhile: what was compared is no longer so
    if (two && await changing(job, srcRoot, opts.musicOnly, plan.names)) return { error: job.cancelled ? 'Stopped.' : 'Your library is changing right now: another program may be renaming or copying songs. Nothing was changed. Sync again when that ends.' };
    // Car stereos play a drive's files in the order they were written, so write them in order
    plan.copy.sort((x, y) => inOrder.compare(x.rel, y.rel));
    const summary = summarize(plan, on);
    if (files.how) summary.notes.unshift(files.how);

    const needed = summary.copyBytes - sum(plan.copy, 'freed') - sum(plan.del, 'size') - sum(plan.old, 'size');
    if (needed > drive.free - 50 * 1024 * 1024 && plan.copy.length) {
      return { error: `Not enough space on the ${on}. You need about ${fmt(needed)} but only ${fmt(drive.free)} is free.`, summary };
    }

    if (plan.bring.length) {
      const st = await fsp.statfs(srcRoot).catch(() => null), room = st ? st.bavail * st.bsize : Infinity;
      if (summary.bringBytes > room - 200 * 1024 * 1024) return { error: `Not enough space for your library. The songs from the ${on} need ${fmt(summary.bringBytes)} but only ${fmt(room)} is free.`, summary };
    }

    // What both have, for the next time: an entry goes only once its song is really gone from both
    const known = two ? two.songs : null;
    if (two) {
      for (const key of Object.keys(known)) if (!plan.present.has(key)) delete known[key];
      for (const f of plan.seen) if (f.lib) known[f.key] = twoway.entry(f.lib, f.card);
      for (const key of Object.keys(known)) if (card.decideExtra(state, key, me) === 'kept') delete known[key];
    }
    const saveAll = () => (two ? twoway.save(at, state, me, known, () => card.save(drive.root, state, files)) : card.save(drive.root, state, files));

    if (!drive.phone) state.kind = drive.kind;
    state.computers[me] = { name, last: new Date().toISOString() };
    for (const f of plan.seen) {
      card.noteSeen(state, f.key, f.card, me, f.src);
      if (f.sameBytes) card.noteSameBytes(state, f.key, f.lib, me);
      // Converted by an older Q2 Sync, which didn't note the FLAC's audio
      if (f.from && !state.files[f.key].au) { const au = shortKey(await audioKey(f.from)); if (au) state.files[f.key].au = au; }
    }
    if (!plan.copy.length && !plan.del.length && !plan.old.length && !plan.renamed.length && !plan.bring.length && !plan.libDel.length && !plan.libMove.length) {
      await saveAll();
      forgetAac(drive);
      return { done: true, upToDate: true, summary };
    }

    const errors = [];
    let removed = 0;
    // A song's other form goes, and what the record knew of it stays with the song
    const dropOld = async (old, key) => {
      try { await files.remove(old.path); card.noteRenamed(state, old.key, key); if (two) delete known[old.key]; } catch (e) { errors.push(`Couldn’t remove the old copy of ${old.rel}: ${e.message}`); }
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
        const { src, au } = state.files[was.key] || {};
        card.noteCopied(state, file.key, { size: was.size, mtimeMs: file.mtimeMs, src, au }, me);
        card.noteRemoved(state, was.key, was, me);
        moved.push(was); renamed++;
        if (two) { delete known[was.key]; known[file.key] = twoway.entry({ size: file.original || file.size, mtimeMs: file.mtimeMs }, await fsp.stat(file.dst)); }
      } catch (e) { errors.push(`Couldn’t rename ${was.rel}: ${e.message}`); }
    }
    for (const old of plan.old) { if (job.cancelled || files.lost) break; await dropOld(old, old.to); }
    for (const d of plan.del) {
      if (job.cancelled || files.lost) break;
      try { await files.remove(d.path); if (!d.leftover) { card.noteRemoved(state, d.key, d, me); removed++; if (two) delete known[d.key]; } } catch (e) { errors.push(`Couldn’t remove ${d.rel || d.path}: ${e.message}`); }
    }

    const lib = two ? await changeLibrary({ plan, job, drive, state, me, on, srcRoot, known, errors }) : null;

    let done = 0, copied = 0, lastSend = 0, current = null;
    const started = Date.now();
    let total = summary.copyBytes;
    let saved = Date.now();
    const recent = [];
    const tick = force => {
      const now = Date.now();
      if (!force && now - lastSend < 120) return;
      lastSend = now;
      const secs = (now - started) / 1000;
      const average = secs > 0.5 ? done / secs : 0;
      // The speed shown is the last seconds', so a card that slows down or stops shows it. The time left goes by the average
      if (!recent.length || now - recent[recent.length - 1][0] >= 500) recent.push([now, done]);
      while (recent.length > 2 && now - recent[0][0] > 8000) recent.shift();
      const [t0, d0] = recent[0], speed = now - t0 > 500 ? (done - d0) / ((now - t0) / 1000) : average;
      send('progress', { letter: job.letter, index: current.i + 1, count: plan.copy.length, file: current.c.rel, done, total, speed, eta: average > 0 ? (total - done) / average : null });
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
        card.noteCopied(state, c.key, { size: c.size, mtimeMs: c.mtimeMs, src: c.original, au: c.convert === 'aac' ? shortKey(await audioKey(c.src)) : null }, me);
        copied++;
        if (two) { if (c.old) delete known[c.old.key]; known[c.key] = twoway.entry({ size: c.original || c.size, mtimeMs: c.mtimeMs }, await fsp.stat(c.dst)); }
        if (c.replaces) {
          try { await files.remove(c.replaces.path); card.noteRemoved(state, c.replaces.key, c.replaces, me); if (two) delete known[c.replaces.key]; moved.push(c.replaces); }
          catch (e) { errors.push(`Couldn’t remove ${c.replaces.rel}: ${e.message}`); }
        }
        // Now and then, so a card pulled out midway still has a record of most of it
        if (Date.now() - saved > 30000) { saved = Date.now(); await card.save(drive.root, state, files); }
      },
      onError: (c, e) => { if (!job.cancelled) errors.push(`${c.rel}: ${e.message}`); },
      onStall: (ms, side, c) => {
        if (!ms) { tick(true); send('status', { letter: job.letter, late: true, text: 'Copying…' }); return; }
        tick(true);
        const lasting = ms < 60000 ? `${Math.round(ms / 1000)} seconds` : `${Math.floor(ms / 60000)} min ${Math.round(ms % 60000 / 1000)} s`;
        send('status', { letter: job.letter, late: true, text: side === 'device' ? `The ${on} hasn’t taken anything for ${lasting}. It may go on by itself. Stop is safe.` : `Waiting for your library for ${lasting}: ${path.basename(c.src)} may be downloading from iCloud. Stop is safe.` });
      },
    });
    // Says which side was slow, when there was enough to tell
    if (copied && done > 100 * 1024 * 1024 && !drive.phone) {
      const speed = `${fmt(done / (time.totalMs / 1000))}/s on average`;
      summary.notes.unshift(time.convertMs > time.totalMs / 2 ? `${speed}, mostly waiting for songs to be converted` : time.waitMs + time.slow.device > time.totalMs / 2 ? `${speed}, mostly waiting for the ${on} to write` : `${speed}, mostly waiting to read your library`);
    }
    if (time.longest.ms > 15000) summary.notes.unshift(`The copy stood still for up to ${Math.round(time.longest.ms / 1000)} seconds, at ${time.longest.rel}, waiting for ${time.longest.side === 'device' ? `the ${on}` : 'your library'}`);
    if ((opts.mirror || moved.length || two) && !files.lost) await removeEmptyDirs(job, files, dstRoot, [...plan.del.filter(d => !d.leftover), ...moved], drive.phone || usb || !opts.mirror || !!two);
    try { if (!files.lost) { await saveAll(); forgetAac(drive); } } catch (e) { errors.push(`Couldn’t write the sync record: ${e.message}`); }
    if (files.sync) { try { await files.sync(drive.root); } catch (e) { errors.push(`Couldn’t finish writing the ${on}: ${e.message}`); } }
    send('progress', { letter: job.letter, index: plan.copy.length, count: plan.copy.length, file: '', done: total, total, speed: 0, eta: 0 });
    return { done: true, app: files.inApp ? drive.app.name : null, copied, removed, renamed, lib, errors, stopped: job.cancelled || files.lost, summary };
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
  try {
    const s = await require('./ytmusic-core').status(drive.root);
    return { ...s, signIn: require('./signin').onCard(drive.root) };
  } catch { return { present: false }; }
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

// ------------------------------------------------------------ YouTube Music sign-in (signin.js)
// Opens YouTube Music in a Firefox window of its own (own-firefox.js) and waits up to ten minutes for a
// sign-in there, which then is the Q2's alone. Pressed again meanwhile, it stops waiting. If that window
// can't be opened, the sign-in of the Firefox used every day will do.
const SIGNIN_WAIT = 10 * 60000, SIGNIN_EVERY = 3000;
// What a sign-in may take to be whole once YouTube takes it, and what it's left open after: closed at once it can lack cookies
const SIGNIN_WHOLE = 30000, SIGNIN_SETTLE = 5000;
let signingIn = null;
async function ytmSignIn(letter) {
  if (signingIn) { signingIn.stop = true; return { stopping: true }; }
  const drive = q2CardOf(letter);
  if (!drive) return { error: 'no card chosen' };
  if (drive.readOnly) return { error: 'the card is read-only' };
  if (jobs.has(letter) || ytmBusy) return { error: 'wait for the current task to finish' };
  const signin = require('./signin');
  if (!signin.appsOn(drive.root).length) return { error: 'YouTube Music isn’t on this card' };
  const me = signingIn = { stop: false };
  const there = () => { const now = q2CardOf(letter); return now && now.root === drive.root && signin.appsOn(drive.root).length; };
  let own = null;
  try {
    own = await require('./own-firefox').open(signin.MUSIC);
    if (me.stop) return { cancelled: true };
    if (!own) {
      const r = await signin.signIn(drive.root);
      if (r.done) return { ...r, everyday: true };
      return { error: r.unread ? `Firefox’s cookies can’t be read (${r.unread})` : 'it needs Firefox, which didn’t open' };
    }
    send('status', { letter, text: 'Sign in to YouTube Music in the new Firefox window. Q2 Sync goes on by itself.' });
    const until = Date.now() + SIGNIN_WAIT;
    let since = 0, wholeAt = 0;
    for (;;) {
      if (!there()) return { error: 'the card was taken out' };
      const closed = own.closed();      // before looking: a sign-in just made counts though the window is gone
      const found = await signin.look({ folders: own.folders });      // asked again each time: YouTube may say no halfway through a sign-in
      if (me.stop) return { cancelled: true };
      if (found.cookies) {
        if (!since) { since = Date.now(); send('status', { letter, text: 'Signed in. Finishing: leave the Firefox window open…' }); }
        if (signin.whole(found.cookies)) wholeAt = wholeAt || Date.now();
      }
      const ready = closed || Date.now() - since >= SIGNIN_WHOLE || (wholeAt && Date.now() - wholeAt >= SIGNIN_SETTLE);
      // Not while the card is being written: a sync may have started meanwhile
      if (found.cookies && ready && !(jobs.has(letter) || ytmBusy)) {
        send('status', { letter, text: 'Putting your sign-in on the card…' });
        await own.close();      // first, so what's taken is the last this Firefox made of it
        const last = await signin.look({ folders: own.folders }), best = last.cookies ? last : found;
        if (!there()) return { error: 'the card was taken out' };
        const { cookies, ...r } = best;
        return { done: true, ...r, apps: await signin.put(drive.root, cookies) };
      }
      if (closed && !found.cookies) return { error: 'the Firefox window was closed before signing in' };
      if (Date.now() > until) return { error: 'nobody signed in to YouTube Music in the Firefox window' };
      for (let t = 0; t < SIGNIN_EVERY && !me.stop; t += 100) await new Promise(r => setTimeout(r, 100));
      if (me.stop) return { cancelled: true };
    }
  } catch (e) { return { error: e.message }; } finally {
    if (own) { await own.close(); await own.wipe(); }
    signingIn = null;
  }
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
  return { ...c, items: c.items.map(({ key, id, kind, name, owner, repo, icon, version, needs, dropped, short, desc }) => ({ short, desc, ...(kind === 'theme' ? {} : texts[id]), key, id, kind, name, owner, repo, icon, version, needs, dropped })) };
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
    if (signingIn) signingIn.stop = true;      // its Firefox closes and its profile goes
    while (signingIn || copying.some(j => jobs.get(j.letter) === j)) await new Promise(r => setTimeout(r, 100));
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
    ipcMain.handle('store-looks', async (_e, key) => { try { return await store.looks((await storeItem(key)).item, { cacheDir: storeDir() }); } catch { return []; } });
    ipcMain.handle('store-picture', async (_e, key) => { try { return await store.screenshot((await storeItem(key)).item, { cacheDir: storeDir() }); } catch { return null; } });
    ipcMain.handle('store-source', async (_e, key) => { try { await shell.openExternal(`https://github.com/${(await storeItem(key)).item.repo}`); } catch { } });
    ipcMain.handle('ytm-install', (_e, letter) => ytmInstall(letter));
    ipcMain.handle('ytm-status', (_e, letter) => ytmStatus(letter));
    ipcMain.handle('ytm-update', (_e, letter, force) => ytmPrepare(letter, force));
    ipcMain.handle('ytm-signin', (_e, letter) => ytmSignIn(letter));
    ipcMain.handle('ytm-fix', (_e, letter) => ytmFix(letter));
    createWindow();
    startDriveWatch();
    setTimeout(() => require('./own-firefox').clearOld(), 3000);
  });
  app.on('window-all-closed', leave);
}
