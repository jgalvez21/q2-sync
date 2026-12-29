// "Sync both ways": what you add, change or delete on a card or USB drive goes to the library too.
//
// The library is somebody's only copy of their music, so a song missing from the device is only "deleted there" when
// all of this holds, and in any doubt nothing is deleted:
//   - this computer saw it in both places at the end of the last sync both ways with this very device. That list is kept
//     here, not on the device, and carries a number the device has too, new after each sync. A device that was formatted,
//     swapped, restored from a backup, synced by an older Q2 Sync or never synced this way doesn't have it: the list is
//     void and the two are only added together. The same with another library or another folder.
//   - the library's file is still as it was then
//   - all of the device could be read, with names that make sense, and it isn't empty
//   - they aren't many at once (tooMany)
//   - you say so, and right before each one it's all looked at again (stillGone)
// Even then a song goes to the trash, never away for good: libraryFiles has no other way to remove one.
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const card = require('./card');
const local = require('./files');
const { sameSong, sameAudio, audioKey } = require('./same');

const AUDIO = new Set(['.flac', '.mp3', '.m4a', '.aac', '.alac', '.wav', '.aif', '.aiff', '.ogg', '.oga', '.opus', '.ape', '.wv', '.dsf', '.dff', '.wma']);
const isAudio = name => AUDIO.has(path.extname(name).toLowerCase());
const near = (a, b) => Math.abs(a - b) <= 2000;

// ---- what both had at the end of the last sync: {pair, source, folder, songs: {key: [size, time, size there, time there]}}
const fileOf = (dir, id) => path.join(dir, crypto.createHash('sha256').update(String(id)).digest('hex').slice(0, 24) + '.json');
const songMap = o => Object.assign(Object.create(null), o);

// at: {dir, id: the device's, source: the library, folder: on the device}. known: false when nothing can count as deleted.
async function load(at, state, me) {
  const none = moved => ({ known: false, moved, songs: songMap() });
  let b;
  try { b = JSON.parse(await fsp.readFile(fileOf(at.dir, at.id), 'utf8')); } catch { return none(false); }
  if (!b || !b.pair || !b.songs || typeof b.songs !== 'object') return none(false);
  if (b.source !== at.source || b.folder !== at.folder) return none(true);
  if (b.pair !== (state.pairs || {})[me]) return none(false);
  return { known: true, moved: false, songs: songMap(b.songs) };
}
// The number goes to the device first: if this is cut midway the two don't match, and nothing counts as deleted.
async function save(at, state, me, songs, writeState) {
  const pair = crypto.randomUUID(), file = fileOf(at.dir, at.id), tmp = file + '.tmp';
  await fsp.mkdir(at.dir, { recursive: true });
  state.pairs = { ...state.pairs, [me]: pair };
  await writeState();
  await fsp.writeFile(tmp, JSON.stringify({ pair, source: at.source, folder: at.folder, songs }), { flush: true });
  await fsp.rename(tmp, file);
}
const entry = (lib, there) => [lib.size, Math.round(lib.mtimeMs), there.size, Math.round(there.mtimeMs)];
const libSame = (b, lib) => b[0] === lib.size && near(b[1], lib.mtimeMs);
const thereSame = (b, there) => b[2] === there.size && card.sameTime(b[3], there.mtimeMs);

// ---- deciding
// A song that is in both places. what: card.js's answer. b: its entry in the list, if any. Returns 'same', 'copy' (to the
// device), 'bring' (to the library, after asking), 'suspect' or 'other' (left as they are) or what card.js said.
async function both({ what, b, lib, there, libPath, therePath }) {
  if (!b && what !== 'keep-newer') return what;
  if (b && thereSame(b, there)) return libSame(b, lib) ? 'same' : 'copy';
  // Dates alone say little between Windows, Linux and the Q2: with the same size, the bytes decide
  if (lib.size === there.size && await sameSong(libPath, therePath) === 'exact') return 'same';
  if (b && !libSame(b, lib) && lib.mtimeMs >= there.mtimeMs) return 'copy';        // changed in both: the newest stays
  if (there.mtimeMs <= lib.mtimeMs + 2000) return b ? 'copy' : what;               // not newer: damaged, or an older one
  if (there.size < lib.size / 2) return 'suspect';                                  // half gone: more likely cut short than edited
  // Two songs can share a name, more so after renaming many. Only one that is known to be the library's may replace it
  return (b && libSame(b, lib)) || await sameAudio(libPath, therePath) ? 'bring' : 'other';
}

// A song deleted on the device now and then is normal; a good part of them at once looks like a fault.
const tooMany = (n, of) => n > Math.max(20, Math.min(100, of / 10)) || (n >= 5 && n > of / 2);

// Names a drive read with the wrong character set shows: ? can't be in a FAT or exFAT name
const garbled = name => /[?\ufffd]/.test(name);

// Where a song of the device goes in the library: in the folders that are already there, however they're written
function placer(srcRoot, rels) {
  const dirs = new Map();
  for (const rel of rels) for (let d = path.dirname(rel); d !== '.'; d = path.dirname(d)) {
    const k = card.cardKey(card.cardName(d));
    if (dirs.has(k)) break;
    dirs.set(k, d);
  }
  return rel => {
    const rest = [path.basename(rel)];
    for (let d = path.dirname(rel); d !== '.'; d = path.dirname(d)) {
      const have = dirs.get(card.cardKey(d));
      if (have) return path.join(srcRoot, have, ...rest);
      rest.unshift(path.basename(d));
    }
    return path.join(srcRoot, ...rest);
  };
}

// New songs of the device ({key, path, rel, size}) that the library has by another name, or that are there twice: only
// one of them is brought, the one with the shortest name, without a "(1)".
async function alreadyThere(fresh, library, job, onRead = () => { }) {
  const byAudio = new Map(), kinds = new Set(fresh.map(n => path.extname(n.rel).toLowerCase()));
  let read = 0;
  if (fresh.some(n => isAudio(n.rel))) for (const f of library) {
    if (job.cancelled) break;
    if (!kinds.has(path.extname(f.name).toLowerCase()) || onlyInCloud(f.st)) continue;
    onRead(++read);
    const k = await audioKey(f.full);
    if (k && !byAudio.has(k)) byAudio.set(k, f);
  }
  const bySize = new Map(), out = new Map();
  for (const f of library) { if (!bySize.has(f.st.size)) bySize.set(f.st.size, []); bySize.get(f.st.size).push(f); }
  for (const n of [...fresh].sort((a, b) => a.rel.length - b.rel.length)) {
    if (job.cancelled) break;
    if (!isAudio(n.rel)) continue;
    if (!bySize.has(n.size)) bySize.set(n.size, []);
    for (const f of bySize.get(n.size) || []) {
      if (path.extname(f.name).toLowerCase() === path.extname(n.rel).toLowerCase() && await sameSong(f.full, n.path)) { out.set(n, f); break; }
    }
    const k = out.has(n) ? null : await audioKey(n.path);
    if (k && byAudio.has(k)) out.set(n, byAudio.get(k)); else if (k) byAudio.set(k, n);
    if (!out.has(n)) bySize.get(n.size).push({ full: n.path, name: path.basename(n.rel), rel: n.rel });
  }
  return out;
}

// ---- changing the library
// files.js for the library: a file only leaves it for the trash. trash rejects when it can't put it there, and then it stays.
function libraryFiles(trash, log = () => { }) {
  const toTrash = async p => { await trash(p); if (fs.existsSync(p)) throw new Error('it couldn’t be put in the trash'); log(`To the trash: ${p}`); };
  return {
    ...local,
    // A song read back short, from a drive that fails, mustn't take the place of a good one
    copyIn(src, dst, onBytes) {
      const { stream, done } = local.copyIn(src, dst, onBytes);
      return { stream, done: done.then(async () => { if ((await fsp.stat(src)).size !== (await fsp.stat(dst)).size) throw new Error('it couldn’t be read whole'); }) };
    },
    remove: async p => { if (p.endsWith('.q2part')) return local.remove(p); if (fs.existsSync(p)) await toTrash(p); },
    rename: async (a, b) => {
      // Never over another file; on Windows and macOS a new case is the same file
      if (fs.existsSync(b) && a.toLowerCase() !== b.toLowerCase()) throw new Error('there’s another file by that name');
      await local.rename(a, b);
      if (!a.endsWith('.q2part')) log(`Renamed: ${a} -> ${b}`); else log(`Copied to the library: ${b}`);
    },
  };
}

const onlyInCloud = st => process.platform === 'win32' && st.size > 4096 && st.blocks === 0;

// The same before one is copied to the library. over: what it replaces, as it was when the two were compared.
async function mayBring(c) {
  let st = null;
  try { st = await fsp.stat(c.dst); } catch { }
  if (!c.over) return st ? 'there’s another file by that name' : null;
  if (!st) return null;
  if (st.size !== c.over.size || !near(st.mtimeMs, c.over.mtimeMs)) return 'your library’s changed meanwhile';
  return onlyInCloud(st) ? 'your library’s isn’t downloaded on this computer, so the Recycle Bin couldn’t keep it' : null;
}

// Looks again right before a song leaves the library: null, or why it has to stay.
async function stillGone(f, { drive, state, me }) {
  let st;
  try { st = await fsp.stat(f.src); } catch { return 'it’s no longer there'; }
  if (st.size !== (f.original || f.size) || !near(st.mtimeMs, f.mtimeMs)) return 'it changed meanwhile';
  // iCloud's files that are only in the cloud take no room here, and the Recycle Bin can't keep them
  if (onlyInCloud(st)) return 'it isn’t downloaded on this computer, so the Recycle Bin couldn’t keep it';
  try {
    const s = await card.load(drive.root);
    if (!(state.pairs || {})[me] || (s.pairs || {})[me] !== state.pairs[me]) return 'the device can’t be read any more';
    await fsp.readdir(drive.root);
  } catch { return 'the device can’t be read any more'; }
  return fs.existsSync(f.dst) ? 'it’s on the device after all' : null;
}

module.exports = { load, save, entry, libSame, thereSame, both, tooMany, garbled, placer, alreadyThere, libraryFiles, stillGone, mayBring, onlyInCloud, isAudio };
