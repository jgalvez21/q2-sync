// Copies the plan's files to the card, a phone or anything files.js or iphone.js can reach.
//
// On Linux what is copied stays in memory until the system writes it, so a copy can look done long
// before it is. Writing each file out before starting the next is safe but slow: every one costs the
// card a round of its slowest work (exFAT's tables), and nothing is read meanwhile. So files are
// written out in batches, one while the next is being copied. A song keeps its temporary name until
// its batch is on the card, so a card pulled out midway never has a song that only looks complete.
// Where files.sync is missing (Windows writes cards straight away, iPhone) each file is its own batch.
// files.direct: no temporary name, because the device removes by itself what arrives incomplete (android.js).
'use strict';

const BATCH_BYTES = 64 * 1024 * 1024;
const BATCH_FILES = 200;

// list: [{src, dst, size, mtime}]. onFile(c, i) before each copy, onBytes(n) as it goes, onDone(c) once
// c is on the card for good, onError(c, e). tight: no room for a batch's temporary files, so one by one.
// convert: a converter (convert.js) for the ones marked so; their size becomes the converted file's.
// Returns how long it waited for the card to write, and the total: {waitMs, convertMs, totalMs}.
// convertMs is the wait for songs to be converted. Also {slow: {device, library}}, the time a copy spent waiting for each
// side, and longest: {ms, side, rel}, the longest it went without moving. onStall(ms, side, c) is called every second once it's
// been still for STALL, and with 0 when it moves again: a reader that hangs or a song iCloud is still bringing.
const STALL = 10000;
async function copyAll({ files, root, list, part, job, tight = false, convert = null, onFile, onBytes, onDone, onError, onStall = () => { }, stall = STALL }) {
  const batching = !!files.sync && !tight;
  if (files.direct) part = '';
  const started = Date.now();
  let waitMs = 0, convertMs = 0;
  let batch = [], bytes = 0, writing = Promise.resolve();
  const stop = () => job.cancelled || files.lost;
  const slow = { device: 0, library: 0 }, longest = { ms: 0, side: null, rel: '' };
  let current = null, moved = 0, said = false, looked = Date.now();
  const watch = setInterval(() => {
    const now = Date.now(), since = now - looked;
    looked = now;
    if (!current) return;
    const side = current.copy.waiting(), ms = now - moved;
    slow[side] += since;
    if (ms > longest.ms) Object.assign(longest, { ms, side, rel: current.c.rel });
    if (ms >= stall) { said = true; onStall(ms, side, current.c); }
  }, Math.min(1000, stall / 2));
  const move = () => { moved = Date.now(); if (said) { said = false; onStall(0); } };

  async function finish(done) {
    if (files.sync && done.length) {
      try { await files.sync(root); } catch (e) {
        for (const c of done) { try { await files.remove(c.dst + part); } catch { } onError(c, e); }
        return;
      }
    }
    for (const c of done) {
      try {
        if (part) {
          await files.remove(c.dst);
          await files.rename(c.dst + part, c.dst);
        }
        try { await files.setTime(c.dst, c.mtime); } catch { }
        await onDone(c);
      } catch (e) {
        if (part) { try { await files.remove(c.dst + part); } catch { } }
        onError(c, e);
      }
    }
  }
  // Starts writing out the batch once the one before is written, so at most two are only in memory.
  async function next() {
    const t = Date.now();
    await writing;
    waitMs += Date.now() - t;
    const done = batch;
    batch = []; bytes = 0;
    writing = finish(done);
  }

  for (let i = 0; i < list.length && !stop(); i++) {
    const c = list[i];
    onFile(c, i);
    try {
      await files.mkdir(files.path.dirname(c.dst));
      let src = c.src;
      if (convert && c.convert) {
        const t = Date.now();
        const out = await convert.ready(c);
        convertMs += Date.now() - t;
        if (stop()) throw new Error('Stopped');
        src = out.src; c.size = out.size;
      }
      const copy = files.copyIn(src, c.dst + part, n => { move(); onBytes(n); });
      job.stream = copy.stream;
      if (copy.waiting) { move(); current = { copy, c }; }
      try { await copy.done; } finally { current = null; move(); }
    } catch (e) {
      if (part) { try { await files.remove(c.dst + part); } catch { } }
      onError(c, e);
      continue;
    } finally { if (convert && c.convert) await convert.drop(c); }
    batch.push(c); bytes += c.size;
    if (!batching || bytes >= BATCH_BYTES || batch.length >= BATCH_FILES) await next();
    if (!batching) await writing;
  }
  job.stream = null;
  clearInterval(watch);
  await next();
  const t = Date.now();
  await writing;
  waitMs += Date.now() - t;
  return { waitMs, convertMs, slow, longest, totalMs: Date.now() - started };
}

module.exports = { copyAll, BATCH_BYTES };
