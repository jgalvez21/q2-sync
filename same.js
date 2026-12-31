// The same song under another name. Songs are known by their name, so one renamed in the library would be copied as if
// it were new and its old copy would stay on the card. main.js looks for them here before copying, and asks.
// Two files of the same size are the same song if they start, end and have in the middle the same bytes, or if they are
// FLACs that say they hold the same audio: then only their tags differ. New tags or another cover can also change the
// size, so what's left is compared by its audio alone (audioKey), wherever in the file it is.
'use strict';
const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');

const HEAD = 256 * 1024, PIECE = 64 * 1024;
const AUDIO = new Set(['.flac', '.mp3', '.m4a', '.aac', '.alac', '.wav', '.aif', '.aiff', '.ogg', '.oga', '.opus', '.ape', '.wv', '.dsf', '.dff', '.wma']);
const ext = p => path.extname(p).toLowerCase();

async function piece(file, at, length) {
  const buf = Buffer.alloc(length);
  let n = 0;
  while (n < length) { const { bytesRead } = await file.read(buf, n, length - n, at + n); if (!bytesRead) break; n += bytesRead; }
  return buf.subarray(0, n);
}
// The checksum a FLAC has of its audio, or null
function audioOf(head) {
  if (head.length < 42 || head.toString('latin1', 0, 4) !== 'fLaC' || head[4] & 127) return null;
  const sum = head.subarray(26, 42);
  return sum.some(b => b) ? sum : null;
}

// 'exact', 'audio' (only the tags differ) or null
async function sameSong(a, b) {
  const open = [];
  try {
    for (const p of [a, b]) open.push(await fsp.open(p, 'r'));
    const [size, other] = await Promise.all(open.map(async f => (await f.stat()).size));
    if (size !== other) return null;
    const [x, y] = await Promise.all(open.map(f => piece(f, 0, HEAD)));
    let same = x.equals(y);
    for (const at of [Math.floor(size / 2), Math.max(0, size - PIECE)]) {
      if (!same) break;
      const [m, n] = await Promise.all(open.map(f => piece(f, at, PIECE)));
      same = m.equals(n);
    }
    if (same) return 'exact';
    const p = audioOf(x), q = audioOf(y);
    return p && q && p.equals(q) ? 'audio' : null;
  } catch { return null; } finally { for (const f of open) await f.close().catch(() => { }); }
}

// Where a file's audio is: [from, to], or null. Tags are before or after it in an MP3, and around it in an M4A.
async function audioIn(f, size, type) {
  if (type === '.m4a') {
    for (let at = 0, n = 0; at + 16 <= size && n < 200; n++) {
      const b = await piece(f, at, 16);
      let length = b.readUInt32BE(0), head = 8;
      if (length === 1) { length = Number(b.readBigUInt64BE(8)); head = 16; } else if (!length) length = size - at;
      if (length < head) return null;
      if (b.toString('latin1', 4, 8) === 'mdat') return [at + head, Math.min(size, at + length)];
      at += length;
    }
    return null;
  }
  let from = 0, to = size;
  for (let n = 0; n < 5; n++) {
    const b = await piece(f, from, 10);
    if (b.length < 10 || b.toString('latin1', 0, 3) !== 'ID3') break;
    from += 10 + ((b[6] & 127) << 21 | (b[7] & 127) << 14 | (b[8] & 127) << 7 | b[9] & 127) + (b[5] & 16 ? 10 : 0);
  }
  if (to - from > 128 && (await piece(f, to - 128, 3)).toString('latin1') === 'TAG') to -= 128;
  if (to - from > 32) {
    const b = await piece(f, to - 32, 32);
    if (b.toString('latin1', 0, 8) === 'APETAGEX') to -= b.readUInt32LE(12) + (b.readUInt32LE(20) & 0x80000000 ? 32 : 0);
  }
  return to > from ? [from, to] : null;
}
// What tells a song by its audio, whatever its tags: the same for two files only if they hold the same recording, encoded
// the same. null when it can't be told.
async function audioKey(p) {
  const type = ext(p);
  if (!['.flac', '.mp3', '.m4a'].includes(type)) return null;
  let f;
  try {
    f = await fsp.open(p, 'r');
    if (type === '.flac') {
      const head = await piece(f, 0, 42), sum = audioOf(head);
      return sum ? `flac ${head.toString('hex', 18, 26)} ${sum.toString('hex')}` : null;
    }
    const in_ = await audioIn(f, (await f.stat()).size, type);
    if (!in_) return null;
    const [from, to] = in_, h = crypto.createHash('sha256'), n = Math.min(16384, to - from);
    for (const at of [from, Math.floor((from + to - n) / 2), to - n]) h.update(await piece(f, at, n));
    return `${type} ${to - from} ${h.digest('hex')}`;
  } catch { return null; } finally { if (f) await f.close().catch(() => { }); }
}
const shortKey = k => (k ? crypto.createHash('sha256').update(k).digest('base64').slice(0, 16) : null);       // for the record on the device
const sameAudio = async (a, b) => { const k = await audioKey(a); return !!k && k === await audioKey(b); };

// fresh: the library's songs that are about to be copied and aren't on the device by that name. gone: the ones on the
// device that aren't in the library. there: the library's songs the device has. files: the record's (card.js).
// Returns what's left to copy, renamed: [{file, was, exact}], and twins: [{file, like}], second copies of a song that
// the library also has as like.
async function findSame({ fresh, gone, there, files, job = {}, onRead = () => { } }) {
  const out = { copy: [], renamed: [], twins: [] };
  const sizeOf = f => f.original || f.size;
  const bySize = list => { const m = new Map(); for (const f of list) { const n = sizeOf(f); if (!m.has(n)) m.set(n, []); m.get(n).push(f); } return m; };
  const olds = bySize(gone.filter(g => !(files[g.key] || {}).src)), have = bySize(there);
  const converted = gone.filter(g => (files[g.key] || {}).src);

  // Of several copies of a song the one with the shortest name, without a "(1)", is the one to keep
  for (const file of [...fresh].sort((a, b) => a.rel.length - b.rel.length)) {
    if (job.cancelled) break;
    const size = sizeOf(file);
    let was = null, how = null;
    if (converted.length && ext(file.src) === '.flac') {
      // The device has it as .m4a: the record says which FLAC that was made of
      was = converted.find(g => files[g.key].src === size && Math.abs(files[g.key].mtime - file.mtimeMs) <= 2000);
      if (was) how = file.convert === 'aac' ? 'exact' : 'audio';
      else if (converted.some(g => files[g.key].au)) {
        const k = shortKey(await audioKey(file.src));
        was = k && converted.find(g => files[g.key].au === k);
        if (was) how = 'audio';
      }
      if (was) converted.splice(converted.indexOf(was), 1);
    }
    if (!was && file.convert !== 'list') {
      const list = olds.get(size) || [];
      for (const g of list) {
        if (ext(g.path) !== ext(file.src)) continue;
        const h = await sameSong(file.src, g.path);
        if (h && how !== 'exact') { was = g; how = h; }
        if (how === 'exact') break;
      }
      if (was && file.convert) how = 'audio';      // it's there as FLAC: the .m4a takes its place
      if (was) list.splice(list.indexOf(was), 1);
    }
    let like = null;
    if (!was && AUDIO.has(ext(file.src))) {
      for (const f of have.get(size) || []) if (ext(f.src) === ext(file.src) && await sameSong(file.src, f.src)) { like = f; break; }
    }
    if (was) out.renamed.push({ file, was, exact: how === 'exact' });
    else if (like) { out.twins.push({ file, like }); continue; } else out.copy.push(file);
    if (!have.has(size)) have.set(size, []);
    have.get(size).push(file);
  }

  // Renamed with tags that take more or less room: what's left on both sides, by audio
  const left = [...olds.values()].flat().filter(g => AUDIO.has(ext(g.path)));
  if (left.length && !job.cancelled) {
    const kinds = new Set(left.map(g => ext(g.path))), rest = out.copy.filter(c => c.convert !== 'list' && kinds.has(ext(c.src)));
    const byAudio = new Map();
    let n = 0;
    for (const g of rest.length ? left : []) {
      if (job.cancelled) break;
      onRead(++n, left.length + rest.length);
      const k = await audioKey(g.path);
      if (k) { if (!byAudio.has(k)) byAudio.set(k, []); byAudio.get(k).push(g); }
    }
    for (const c of byAudio.size ? rest : []) {
      if (job.cancelled) break;
      onRead(++n, left.length + rest.length);
      const list = byAudio.get(await audioKey(c.src));
      if (!list || !list.length) continue;
      out.renamed.push({ file: c, was: list.shift(), exact: false });
      out.copy.splice(out.copy.indexOf(c), 1);
    }
  }

  // Twice in the library with tags that take more or less room, as "X" and "X(1)": only those that their names suggest
  // are read, and the audio decides
  const stem = f => f.rel.slice(0, -ext(f.rel).length || undefined).replace(/( ?\(\d+\)| \d+)$/, '').toLowerCase() + ext(f.rel);
  const kept = new Map(), keep = f => { const k = stem(f); if (!kept.has(k)) kept.set(k, []); kept.get(k).push(f); };
  for (const f of [...there, ...out.renamed.map(r => r.file)]) keep(f);
  for (const file of [...out.copy]) {
    if (job.cancelled) break;
    let like = null;
    if (AUDIO.has(ext(file.src))) for (const f of kept.get(stem(file)) || []) if (await sameAudio(file.src, f.src)) { like = f; break; }
    if (!like) { keep(file); continue; }
    out.twins.push({ file, like });
    out.copy.splice(out.copy.indexOf(file), 1);
  }
  return out;
}

module.exports = { sameSong, sameAudio, audioKey, shortKey, findSame };
