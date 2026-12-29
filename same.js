// The same song under another name. Songs are known by their name, so one renamed in the library would be copied as if
// it were new and its old copy would stay on the card. main.js looks for them here before copying, and asks.
// Two files of the same size are the same song if they start, end and have in the middle the same bytes, or if they are
// FLACs that say they hold the same audio: then only their tags differ.
'use strict';
const fsp = require('fs').promises;
const path = require('path');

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

// fresh: the library's songs that are about to be copied and aren't on the device by that name. gone: the ones on the
// device that aren't in the library. there: the library's songs the device has. files: the record's (card.js).
// Returns what's left to copy, renamed: [{file, was, exact}], and twins: [{file, like}], second copies of a song that
// the library also has as like.
async function findSame({ fresh, gone, there, files, job = {} }) {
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
    if (file.convert === 'aac') {
      // The device has it as .m4a: the record says which FLAC that was made of
      was = converted.find(g => files[g.key].src === size && Math.abs(files[g.key].mtime - file.mtimeMs) <= 2000);
      if (was) { how = 'exact'; converted.splice(converted.indexOf(was), 1); }
    } else if (!file.convert) {
      const list = olds.get(size) || [];
      for (const g of list) {
        if (ext(g.path) !== ext(file.src)) continue;
        const h = await sameSong(file.src, g.path);
        if (h && how !== 'exact') { was = g; how = h; }
        if (how === 'exact') break;
      }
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
  return out;
}

module.exports = { sameSong, findSame };
