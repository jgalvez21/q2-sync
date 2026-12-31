// One card, several computers (Windows and Linux, or two of either). Each sync leaves a record on the
// card, .q2sync/state.json: what every song was when it was copied, which computers have it in
// their library, and which songs were removed. With it a computer with an older library doesn't undo
// what another one did. The rules, for a song here (lib) and on the card:
//   - changed on one computer only: that change goes to the card
//   - changed on both, or this library is behind: the newest stays
//   - only on the card: "Remove songs I deleted" removes it by itself only if this library had it
//     before; one that came from elsewhere stays unless you say so
//   - removed on another computer but still in this library: you're asked, once
// An iPhone keeps the same record in the app's documents.
// With state.aac on, the device holds the library's FLACs as .m4a (convert.js). Then a song's src in the record is the
// size of the library's file, which is what a library is compared with: how big the .m4a came out says nothing about it.
// Without a record (a card from Q2 Sync 1.1, or a damaged one) nothing is guessed: times decide.
'use strict';
const path = require('path');
const local = require('./files');

const FILE = ['.q2sync', 'state.json'];
const VERSION = 2;       // 1 when nothing on the device is converted: Q2 Sync 1.5 only knows that, and would copy the FLACs too
const HOUR = 3600000;

// FAT and exFAT don't tell case apart, and é may be written as one character or two.
const cardKey = rel => rel.replace(/\\/g, '/').normalize('NFC').toLowerCase();

// FAT and exFAT can't hold some names Linux allows: "Live?" can't be created there, and "R.E.M."
// loses its last dot. The card's name for a library path, the same on every computer.
function cardName(rel, sep = path.sep) {
  return rel.split(sep).map(part => part.normalize('NFC').replace(/[<>:"\\/|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '') || '_').join(sep);
}

// The folder typed in "Folder on the card", kept inside the card.
function cardFolder(sub, sep = path.sep) {
  return String(sub || '').split(/[\\/]+/).map(s => s.trim()).filter(s => s && !/^\.+$/.test(s)).map(s => cardName(s, sep)).join(sep);
}

const near = (a, b) => Math.abs(a - b) <= 2000;      // FAT stores 2-second times
// The same moment as FAT may show it: local time, so daylight saving or another computer's time zone
// shifts it by whole hours.
function sameTime(a, b) {
  const d = Math.abs(a - b);
  return d <= 14 * HOUR + 2000 && Math.min(d % HOUR, HOUR - d % HOUR) <= 2000;
}

// No prototype: a song's key could be "constructor"
const map = o => Object.assign(Object.create(null), o && typeof o === 'object' ? o : {});
const empty = () => ({ v: VERSION, computers: map(), files: map(), removed: map(), aac: false });

async function load(root, files = local) {
  let s;
  try { s = JSON.parse(await files.readText(files.path.join(root, ...FILE))); } catch (e) { if (files.lost) throw e; return empty(); }
  if (!s || typeof s !== 'object') return empty();
  if (s.v > VERSION) throw new Error('This device was synced with a newer Q2 Sync. Update Q2 Sync on this computer first.');
  return { v: VERSION, computers: map(s.computers), files: map(s.files), removed: map(s.removed), aac: !!s.aac, ...(s.kind ? { kind: s.kind } : {}), ...(s.pairs ? { pairs: map(s.pairs) } : {}) };
}

async function save(root, state, files = local) {
  const dst = files.path.join(root, ...FILE), tmp = dst + '.tmp';
  await files.mkdir(files.path.dirname(dst));
  const { aac, ...rest } = state;
  const plain = !aac && !Object.values(state.files).some(r => r.src);
  await files.writeText(tmp, JSON.stringify(plain ? { ...rest, v: 1 } : { ...rest, aac: !!aac, v: VERSION }));
  await files.remove(dst);
  await files.rename(tmp, dst);
}

// What to do with a song of this library. lib and card: {size, mtimeMs}; card is null when the song
// isn't on the card. Returns 'same', 'copy', 'keep-newer' (the card's is another computer's newer
// one), 'ask' (removed on another computer), 'left-off' (asked before, and the answer was no) or, in an
// app's files, 'taken' (copied before; the app moved it into its library, or you deleted it there).
// lib.convert: it goes to the card converted.
const sizeOf = rec => rec.src || rec.size;
function decide(lib, card, state, key, me, inApp = false) {
  if (!card) {
    const had = state.files[key];
    if (inApp && had && sizeOf(had) === lib.size && (sameTime(had.mtime, lib.mtimeMs) || lib.mtimeMs < had.mtime)) return 'taken';
    const gone = state.removed[key];
    if (!gone || gone.by === me) return 'copy';
    if (gone.dup) return gone.off && gone.off[me] && lib.size === gone.size && near(lib.mtimeMs, gone.mtime) ? 'left-off' : 'copy';
    if (lib.size !== gone.size && lib.mtimeMs > gone.mtime + 2000) return 'copy';       // changed here since
    return gone.off && gone.off[me] ? 'left-off' : 'ask';
  }
  const rec = state.files[key];
  if (rec && rec.size === card.size && sameTime(rec.mtime, card.mtimeMs)) {
    // The card has what the record says, so its exact time can be trusted.
    if (sizeOf(rec) === lib.size && near(rec.mtime, lib.mtimeMs)) return 'same';
    if (rec.also && rec.also[me] && sizeOf(rec) === lib.size && near(rec.also[me], lib.mtimeMs)) return 'same';
    if (rec.by === me) return 'copy';
    if (lib.mtimeMs > rec.mtime) return 'copy';
    return sizeOf(rec) === lib.size ? 'same' : 'keep-newer';
  }
  if (lib.convert && sameTime(lib.mtimeMs, card.mtimeMs)) return 'same';       // converted, by a sync that left no record
  if (lib.size === card.size) return sameTime(lib.mtimeMs, card.mtimeMs) || card.mtimeMs > lib.mtimeMs ? 'same' : 'copy';
  return card.mtimeMs > lib.mtimeMs + 2000 ? 'keep-newer' : 'copy';
}

// A song on the card that this library doesn't have: 'mine' (it had it, so you deleted it here),
// 'kept' (asked before, and the answer was to keep it) or 'foreign'.
function decideExtra(state, key, me) {
  const rec = state.files[key];
  if (rec && rec.keep && rec.keep[me]) return 'kept';
  return rec && rec.in && rec.in[me] ? 'mine' : 'foreign';
}

// ---- keeping the record
// lib: {size, mtimeMs}, and src where size is the converted copy's; then au tells the FLAC by its audio (same.js)
function noteCopied(state, key, lib, me) {
  const old = state.files[key];
  state.files[key] = { size: lib.size, mtime: Math.round(lib.mtimeMs), by: me, in: { ...(old && old.in), [me]: 1 }, ...(lib.src ? { src: lib.src } : {}), ...(lib.src && lib.au ? { au: lib.au } : {}) };
  delete state.removed[key];
}
// A phone gives a song its own date (android.js). rec.at is that one, for the song dated rec.mtime here: it's learned
// the first time the phone is read after copying the song, because asking for it after each song takes long.
// lib: the library's file. A smaller one on the phone that the record doesn't know is a copy cut short, so its date says nothing.
function realTime(state, key, card, lib) {
  const rec = state.files[key];
  if (rec && rec.size === card.size) {
    if (!rec.at) rec.at = Math.round(card.mtimeMs);
    if (sameTime(rec.at, card.mtimeMs)) return rec.mtime;
  }
  return lib && card.size < lib.size ? 0 : card.mtimeMs;
}
// Already on the card: this library has it too. src: as in noteCopied.
function noteSeen(state, key, card, me, src) {
  let rec = state.files[key];
  if (!rec || rec.size !== card.size || !sameTime(rec.mtime, card.mtimeMs)) {
    rec = state.files[key] = { size: card.size, mtime: Math.round(card.mtimeMs), by: null, in: { ...(rec && rec.in) }, ...(src ? { src } : {}) };
  }
  rec.in = { ...rec.in, [me]: 1 };
  if (rec.keep) delete rec.keep[me];
  delete rec.taken;
  delete state.removed[key];
}
// lib is the song the card has, byte for byte, with another date: iCloud gives its own to what it downloads on each computer.
// Remembered so it isn't compared every time. After noteSeen; noteCopied forgets it.
function noteSameBytes(state, key, lib, me) {
  const rec = state.files[key];
  rec.also = { ...rec.also, [me]: Math.round(lib.mtimeMs) };
}
function noteRemoved(state, key, card, me) {
  const { src } = state.files[key] || {};
  delete state.files[key];
  state.removed[key] = { size: src || card.size, mtime: Math.round(card.mtimeMs), by: me };
}
function noteKept(state, key, card, me) {
  const rec = state.files[key] || (state.files[key] = { size: card.size, mtime: Math.round(card.mtimeMs), by: null, in: {} });
  rec.keep = { ...rec.keep, [me]: 1 };
}
// A song that goes by another name now that it's converted, or no longer is: what is known of it goes along.
function noteRenamed(state, from, to) {
  for (const list of [state.files, state.removed]) {
    if (!list[from]) continue;
    const now = list[to];
    list[to] = now ? { ...now, ...(now.in ? { in: { ...list[from].in, ...now.in } } : {}) } : list[from];
    delete list[from];
  }
}
function noteLeftOff(state, key, me) { const g = state.removed[key]; if (g) g.off = { ...g.off, [me]: 1 }; }

// A second copy, in this library, of the song whose key is dup: it stays off the card while that one is in the library.
// Nobody removed it, so by is null and the other computers aren't asked about it.
function noteTwin(state, key, lib, dup, me) {
  const old = state.removed[key];
  state.removed[key] = { size: lib.size, mtime: Math.round(lib.mtimeMs), by: null, dup, off: { ...(old && old.dup && old.off), [me]: 1 } };
}
const twinOf = (state, key) => (state.removed[key] || {}).dup;

function noteTaken(state, key, me) { const rec = state.files[key]; rec.taken = 1; rec.in = { ...rec.in, [me]: 1 }; }

// Forgets this computer's "keep it" and "leave it off" answers, and the songs an app took.
function forgetAnswers(state, me) {
  let n = 0;
  for (const [key, rec] of Object.entries(state.files)) if (rec.taken) { delete state.files[key]; n++; }
  for (const rec of Object.values(state.files)) if (rec.keep && rec.keep[me]) { delete rec.keep[me]; n++; }
  for (const g of Object.values(state.removed)) if (g.off && g.off[me]) { delete g.off[me]; n++; }
  return n;
}

// "JO-PC (Windows)" for the computers in ids, except this one.
function names(state, ids, me) {
  return [...new Set(ids)].filter(id => id && id !== me).map(id => (state.computers[id] && state.computers[id].name) || 'another computer');
}

module.exports = { cardKey, cardName, cardFolder, sameTime, load, save, decide, decideExtra, noteCopied, noteSeen, noteSameBytes, noteRemoved, noteKept, noteRenamed, noteLeftOff, noteTwin, twinOf, noteTaken, realTime, forgetAnswers, names };
