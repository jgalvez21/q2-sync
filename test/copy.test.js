'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const local = require('../files');
const { copyAll } = require('../copy');

// n songs of size bytes in a library, and a card in another folder. sync: what files.sync does.
function setup(t, n, size, sync) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q2copy-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const list = [];
  for (let i = 0; i < n; i++) {
    const src = path.join(dir, `s${i}`); fs.writeFileSync(src, Buffer.alloc(size, i));
    list.push({ rel: `s${i}`, src, dst: path.join(dir, 'card', `d${i % 3}`, `s${i}.mp3`), size, mtime: new Date(1.7e12) });
  }
  const r = { done: [], errors: [], bytes: 0 };
  const onCard = () => { try { return fs.readdirSync(path.join(dir, 'card'), { recursive: true }).filter(f => /mp3/.test(f)); } catch { return []; } };
  const run = o => copyAll({ files: { ...local, sync }, root: dir, list, part: '.q2part', job: { cancelled: false }, onFile() { }, onBytes: b => { r.bytes += b; }, onDone: c => { r.done.push(c.rel); }, onError: (c, e) => r.errors.push(`${c.rel} ${e.message}`), ...o });
  return { list, r, run, onCard };
}

test('writes out in batches, and a song has its name only once it is written', async t => {
  let syncs = 0;
  const s = setup(t, 450, 10, async () => { syncs++; assert.equal(s.onCard().filter(f => f.endsWith('.mp3')).length, s.r.done.length); });
  await s.run();
  assert.equal(syncs, 3);
  assert.equal(s.r.done.length, 450); assert.equal(s.r.bytes, 4500);
  assert.ok(s.onCard().every(f => f.endsWith('.mp3')));
  assert.equal(fs.statSync(s.list[7].dst).mtimeMs, 1.7e12);
  assert.deepEqual(fs.readFileSync(s.list[7].dst), fs.readFileSync(s.list[7].src));
});
test('a card that can’t be written gives errors, not songs', async t => {
  const s = setup(t, 5, 10, async () => { throw new Error('I/O error'); });
  await s.run();
  assert.equal(s.r.errors.length, 5); assert.deepEqual(s.r.done, []); assert.deepEqual(s.onCard(), []);
});
test('stopping keeps what was copied and leaves nothing half done', async t => {
  const s = setup(t, 20, 10, async () => { });
  const job = { cancelled: false };
  await s.run({ job, onFile: (_c, i) => { if (i === 7) job.cancelled = true; } });
  assert.equal(s.r.done.length, 8); assert.equal(s.onCard().length, 8);
});
test('with little room, or no sync, each song is finished before the next', async t => {
  for (const sync of [async () => { }, null]) {
    const s = setup(t, 6, 10, sync);
    await s.run({ tight: true, onFile: (_c, i) => assert.equal(s.r.done.length, i) });
    assert.equal(s.r.done.length, 6);
  }
});
test('a missing song doesn’t stop the others', async t => {
  const s = setup(t, 4, 10, async () => { });
  fs.rmSync(s.list[1].src);
  await s.run();
  assert.equal(s.r.errors.length, 1); assert.equal(s.r.done.length, 3);
});
test('sync works on a real folder', { skip: process.platform !== 'linux' }, () => local.sync(os.tmpdir()));
