'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const a = require('../convert');
const c = require('../card');
const { makeFlac } = require('./make-flac');

const tmp = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'q2aac-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test('a FLAC becomes AAC of the same length, with its tags and cover', async t => {
  const d = tmp(t), src = path.join(d, '-ñ "live".flac'.replace(/"/g, process.platform === 'win32' ? '' : '"')), dst = path.join(d, 'out.m4a');
  fs.writeFileSync(src, makeFlac({ seconds: 5, rate: 96000, title: 'Canción', cover: true }));
  const info = await a.flacInfo(src);
  assert.deepEqual([info.rate, info.channels, info.seconds], [96000, 2, 5]);
  await a.toAac(src, dst);
  assert.ok(Math.abs(await a.m4aSeconds(dst) - 5) < .1);
  const out = fs.readFileSync(dst);
  assert.equal(out.toString('latin1', 4, 11), 'ftypM4A');
  for (const s of ['mp4a', 'covr', 'Canción', 'Björk']) assert.ok(out.includes(Buffer.from(s)), s);
  assert.equal(out.readUInt32BE(out.indexOf('mdhd') + 16), 48000);
});
test('a cover .m4a can’t hold is left out, not the song', async t => {
  const d = tmp(t), src = path.join(d, 'a.flac');
  fs.writeFileSync(src, makeFlac({ seconds: 2, cover: Buffer.from('RIFF\0\0\0\0WEBP'), mime: 'image/webp' }));
  await a.toAac(src, path.join(d, 'a.m4a'));
  assert.ok(await a.m4aSeconds(path.join(d, 'a.m4a')) > 1.9);
});
test('a FLAC cut short, or something else, is an error and not half a song', async t => {
  const d = tmp(t), whole = makeFlac({ seconds: 8 });
  fs.writeFileSync(path.join(d, 'cut.flac'), whole.subarray(0, whole.length >> 1));
  fs.writeFileSync(path.join(d, 'no.flac'), 'hello');
  for (const f of ['cut', 'no']) await assert.rejects(a.toAac(path.join(d, `${f}.flac`), path.join(d, 'x.m4a')), /Couldn’t convert it/);
});
test('sample rates players take', () => {
  assert.deepEqual([44100, 48000, 88200, 96000, 176400, 192000, 22050].map(a.rateFor), [44100, 48000, 44100, 48000, 44100, 48000, 22050]);
});
test('playlists and cue sheets name the .m4a', async t => {
  const f = path.join(tmp(t), 'l');
  fs.writeFileSync(f, 'FILE "Ñ.flac" WAVE\r\na/b.FLAC\nmy.flac.mp3\n');
  assert.equal(String(await a.rewritten(f)), 'FILE "Ñ.m4a" WAVE\r\na/b.m4a\nmy.flac.mp3\n');
  fs.writeFileSync(f, 'a.mp3\n');
  assert.equal(await a.rewritten(f), null);
});
test('converts ahead but not without limit, and cleans up', async t => {
  const d = tmp(t), list = [];
  for (let i = 0; i < 9; i++) { const src = path.join(d, `${i}.flac`); fs.writeFileSync(src, makeFlac({ seconds: 1 })); list.push({ src, convert: 'aac' }); }
  fs.writeFileSync(list[4].src, 'broken');
  const conv = a.converter(list, { workers: 2 });
  let dir, bad = 0;
  for (const x of list) {
    try { const { src, size } = await conv.ready(x); dir = path.dirname(src); assert.equal(fs.statSync(src).size, size); assert.ok(fs.readdirSync(dir).length <= 4); } catch { bad++; }
    await conv.drop(x);
  }
  await conv.close();
  assert.equal(bad, 1); assert.equal(fs.existsSync(dir), false);
});

// ---- the record
const T = 1.7e12, H = 3600000, lib = (size, t = T) => ({ size, mtimeMs: t, convert: true });
test('a converted song is compared by its FLAC, not by its own size', () => {
  const s = { computers: {}, files: {}, removed: {} };
  c.noteCopied(s, 'k', { size: 30, mtimeMs: T, src: 100 }, 'win');
  const there = { size: 30, mtimeMs: T + 5 * H };
  for (const me of ['win', 'lin']) assert.equal(c.decide(lib(100), there, s, 'k', me), 'same');
  assert.equal(c.decide(lib(120, T + H), there, s, 'k', 'lin'), 'copy');
  assert.equal(c.decide(lib(90, T - H), there, s, 'k', 'lin'), 'keep-newer');
  c.noteRemoved(s, 'k', { size: 30, mtimeMs: T }, 'win');
  assert.equal(c.decide(lib(100), null, s, 'k', 'lin'), 'ask');
});
test('converted songs without a record aren’t converted again', () => {
  const s = { computers: {}, files: {}, removed: {} };
  assert.equal(c.decide(lib(100), { size: 30, mtimeMs: T }, s, 'k', 'win'), 'same');
  c.noteSeen(s, 'k', { size: 30, mtimeMs: T }, 'win', 100);
  assert.equal(c.decide(lib(100), { size: 30, mtimeMs: T }, s, 'k', 'win'), 'same');
});
test('only a device with converted songs asks for this version', async t => {
  const root = tmp(t), saved = () => JSON.parse(fs.readFileSync(path.join(root, '.q2sync/state.json'), 'utf8')).v;
  const s = await c.load(root);
  await c.save(root, s); assert.equal(saved(), 1);
  s.aac = true; await c.save(root, s); assert.equal(saved(), 2);
  assert.equal((await c.load(root)).aac, true);
  s.aac = false; c.noteCopied(s, 'k', { size: 3, mtimeMs: T, src: 9 }, 'win'); await c.save(root, s); assert.equal(saved(), 2);
});
