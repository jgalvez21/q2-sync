'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const w = require('../twoway');
const card = require('../card');

const T = Date.parse('2026-12-20T10:00:00Z'), H = 3600000;
const f = (size, mtimeMs = T) => ({ size, mtimeMs });
function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q2two-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, put: (name, data, time = T) => { const p = path.join(dir, name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); fs.utimesSync(p, time / 1000, time / 1000); return p; } };
}

test('the list only counts for the same device, library and folder, as they were left', async t => {
  const { dir } = folder(t), root = path.join(dir, 'card'), at = { dir: path.join(dir, 'lists'), id: 'A', source: '/lib', folder: 'music' };
  let s = await card.load(root);
  assert.equal((await w.load(at, s, 'me')).known, false, 'the first time');
  await w.save(at, s, 'me', { k: [1, 2, 3, 4] }, () => card.save(root, s));
  s = await card.load(root);
  assert.equal((await w.load(at, s, 'me')).known, true);
  const backup = JSON.parse(JSON.stringify(s));
  for (const [change, who] of [[{ source: '/other' }, 'me'], [{ folder: '' }, 'me'], [{ id: 'B' }, 'me'], [{}, 'other']]) assert.equal((await w.load({ ...at, ...change }, s, who)).known, false, JSON.stringify(change));
  assert.equal((await w.load(at, { files: {} }, 'me')).known, false, 'formatted, or synced by an older Q2 Sync');
  await w.save(at, s, 'me', { k: [1, 2, 3, 4] }, () => card.save(root, s));
  assert.equal((await w.load(at, backup, 'me')).known, false, 'an old copy of the device');
  // Cut between the two writes
  await assert.rejects(w.save(at, s, 'me', {}, async () => { throw new Error('pulled out'); }));
  assert.equal((await w.load(at, s, 'me')).known, false);
  // A damaged list
  for (const n of fs.readdirSync(at.dir)) fs.writeFileSync(path.join(at.dir, n), '{"pair":');
  assert.equal((await w.load(at, s, 'me')).known, false);
});

test('in both places: hours, seconds and dates of another system aren’t changes', async t => {
  const { put } = folder(t);
  const lib = put('l.mp3', Buffer.alloc(3000, 1)), there = put('d.mp3', Buffer.alloc(3000, 1)), other = put('o.mp3', Buffer.alloc(3000, 2));
  const b = w.entry(f(3000), f(3000));
  const go = (l, d, o = {}) => w.both({ what: 'same', b, lib: l, there: d, libPath: lib, therePath: there, ...o });
  for (const d of [0, 1500, 5 * H, -5 * H + 1900, 13 * H]) assert.equal(await go(f(3000), f(3000, T + d)), 'same');
  assert.equal(await go(f(3000), f(3000, T + 1234567)), 'same', 'another date, the same bytes');
  assert.equal(await go(f(3000), f(3000, T + 1234567), { therePath: other }), 'bring');
  assert.equal(await go(f(3000, T + H / 3), f(3000)), 'copy');
  assert.equal(await go(f(3000), f(3100, T + H / 3)), 'bring');
  assert.equal(await go(f(3000), f(1000, T + H / 3)), 'suspect', 'cut short');
  assert.equal(await go(f(3000), f(0, T + H / 3)), 'suspect');
  assert.equal(await go(f(3000), f(3100, T - H / 3)), 'copy', 'not newer');
  assert.equal(await go(f(3050, T + 2 * H), f(3100, T + H / 3)), 'copy', 'changed in both: the newest');
  assert.equal(await go(f(3050, T + H), f(3100, T + 2 * H)), 'bring');
  assert.equal(await go(f(3000), f(3100), { b: undefined, what: 'copy' }), 'copy');
});

test('many at once is a fault', () => {
  for (const [n, of, many] of [[1, 1, false], [15, 3500, false], [100, 3500, false], [101, 3500, true], [20, 60, false], [21, 60, true], [12, 12, true], [13, 14, true], [7, 14, false], [4, 5, false], [3500, 3500, true]]) assert.equal(w.tooMany(n, of), many, `${n} of ${of}`);
  assert.ok(w.garbled('Bj?rk.mp3') && w.garbled('Bj\ufffdrk.mp3') && !w.garbled('Björk (1).mp3'));
});

test('a new song goes to the folders the library has, however they’re written', () => {
  const place = w.placer('/lib', ['R.E.M./Up/a.mp3', 'Bjo\u0308rk/b.mp3'].map(p => p.split('/').join(path.sep)));
  const at = rel => path.relative('/lib', place(rel.split('/').join(path.sep))).split(path.sep).join('/');
  assert.equal(at('R.E.M/Up/x.mp3'), 'R.E.M./Up/x.mp3');
  assert.equal(at('BJÖRK/New/x.mp3'), 'Bjo\u0308rk/New/x.mp3');
  assert.equal(at('x.mp3'), 'x.mp3');
});

test('nothing leaves the library but to the trash, nor is written over', async t => {
  const { put } = folder(t), trashed = [];
  const a = put('a.mp3', 'a'), b = put('b.mp3', 'b');
  let files = w.libraryFiles(async p => { trashed.push(p); fs.rmSync(p); });
  await assert.rejects(files.rename(a, b), /another file/);
  assert.equal(fs.readFileSync(b, 'utf8'), 'b');
  await files.remove(a);
  assert.deepEqual(trashed, [a]);
  files = w.libraryFiles(async () => { throw new Error('no trash here'); });
  await assert.rejects(files.remove(b), /no trash/);
  files = w.libraryFiles(async () => { });
  await assert.rejects(files.remove(b), /couldn’t be put/);
  assert.ok(fs.existsSync(b));
});

test('looked at again before each one', async t => {
  const { dir, put } = folder(t), root = path.join(dir, 'card');
  const src = put('lib/a.mp3', 'abc'), state = await card.load(root);
  state.pairs = { me: 'p' }; await card.save(root, state);
  const song = { src, dst: path.join(root, 'a.mp3'), size: 3, mtimeMs: T }, ctx = { drive: { root }, state, me: 'me' };
  assert.equal(await w.stillGone(song, ctx), null);
  put('card/a.mp3', 'abc');
  assert.match(await w.stillGone(song, ctx), /after all/);
  assert.match(await w.stillGone({ ...song, mtimeMs: T - H }, ctx), /changed/);
  fs.rmSync(root, { recursive: true });
  assert.match(await w.stillGone(song, ctx), /can’t be read/, 'unplugged');
});
