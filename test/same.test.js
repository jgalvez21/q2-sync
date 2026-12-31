'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { sameSong, sameAudio, findSame } = require('../same');
const { makeFlac } = require('./make-flac');

const T = Date.parse('2026-12-20T10:00:00Z');
const MB = 1 << 20;
function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q2same-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return (name, data) => { const p = path.join(dir, name); fs.writeFileSync(p, data); return p; };
}
const noise = (n, seed = 1) => { const b = Buffer.alloc(n); for (let i = 0, x = seed; i < n; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; b[i] = x >> 16; } return b; };
const changed = (data, at) => { const b = Buffer.from(data); b[at] ^= 1; return b; };
// As main.js has them: a song of the library to copy, one that is only on the device, one that both have
const song = (src, rel) => ({ key: 'music/' + rel.toLowerCase(), rel, src, size: fs.statSync(src).size, mtimeMs: T });
const gone = (p, rel) => ({ key: 'music/' + rel.toLowerCase(), rel, path: p, size: fs.statSync(p).size, mtimeMs: T });
const find = o => findSame({ fresh: [], gone: [], there: [], files: {}, ...o });

test('the same bytes are the same song; a different start, middle or end isn’t', async t => {
  const put = folder(t), data = noise(3 * MB);
  const a = put('a.mp3', data);
  assert.equal(await sameSong(a, put('b.mp3', data)), 'exact');
  for (const at of [10, 1.5 * MB, 3 * MB - 1]) assert.equal(await sameSong(a, put('c.mp3', changed(data, at))), null);
});
test('FLACs with other tags but the same audio', async t => {
  const put = folder(t), flac = makeFlac({ seconds: 1 }); flac.fill(7, 26, 42);      // makeFlac leaves the audio's checksum out
  const a = put('a.flac', flac);
  assert.equal(await sameSong(a, put('b.flac', changed(flac, flac.length - 1))), 'audio');
  assert.equal(await sameSong(a, put('c.flac', changed(flac, 30))), null, 'other audio');
  const unsaid = Buffer.from(flac); unsaid.fill(0, 26, 42);
  assert.equal(await sameSong(put('d.flac', unsaid), put('e.flac', changed(unsaid, unsaid.length - 1))), null, 'FLACs that don’t say their checksum');
});
test('a file that can’t be read is no other song’s copy', async t => {
  const put = folder(t);
  assert.equal(await sameSong(put('a.mp3', 'x'), path.join(os.tmpdir(), 'no such song.mp3')), null);
});

test('a renamed song is found on the device by its old name', async t => {
  const put = folder(t), data = noise(1000);
  const s = song(put('new.mp3', data), 'New.mp3'), was = gone(put('old.mp3', data), 'Old.mp3');
  const other = gone(put('other.mp3', noise(1000, 7)), 'Other.mp3');
  const r = await find({ fresh: [s], gone: [other, was] });
  assert.deepEqual(r, { copy: [], renamed: [{ file: s, was, exact: true }], twins: [] });
});
test('two copies of one old song: it’s renamed once, and the other is a twin', async t => {
  const put = folder(t), data = noise(1000);
  const plain = song(put('x.mp3', data), 'X.mp3'), one = song(put('x1.mp3', data), 'X(1).mp3'), was = gone(put('old.mp3', data), 'Old.mp3');
  const r = await find({ fresh: [one, plain], gone: [was] });
  assert.deepEqual(r.renamed.map(x => x.file), [plain]);
  assert.deepEqual(r.twins, [{ file: one, like: plain }]);
});
test('a second copy in the library of a song the device has', async t => {
  const put = folder(t), data = noise(1000);
  const there = song(put('x.mp3', data), 'X.mp3'), one = song(put('x1.mp3', data), 'X(1).mp3'), other = song(put('y.mp3', noise(1000, 9)), 'Y.mp3');
  assert.deepEqual(await find({ fresh: [one, other], there: [there] }), { copy: [other], renamed: [], twins: [{ file: one, like: there }] });
});
test('the same lyrics or cover in two places are fine, but a renamed one moves', async t => {
  const put = folder(t);
  for (const ext of ['lrc', 'jpg', 'm3u8']) {
    const a = song(put('a.' + ext, 'same'), `A/x.${ext}`), b = song(put('b.' + ext, 'same'), `B/x.${ext}`);
    assert.deepEqual((await find({ fresh: [b], there: [a] })).copy, [b]);
    assert.equal((await find({ fresh: [b], gone: [gone(put('c.' + ext, 'same'), `C/x.${ext}`)] })).renamed.length, 1);
  }
});
test('a song converted to AAC is known by the FLAC it came from', async t => {
  const put = folder(t), flac = makeFlac({ seconds: 1 });
  const s = { ...song(put('new.flac', flac), 'New.flac'), convert: 'aac', original: flac.length, size: 5 };
  const was = gone(put('old.m4a', 'aac'), 'Old.m4a');
  const files = { [was.key]: { size: 3, mtime: T, src: flac.length } };
  assert.deepEqual((await find({ fresh: [s], gone: [was], files })).renamed, [{ file: s, was, exact: true }]);
  files[was.key].mtime = T - 60000;
  assert.deepEqual((await find({ fresh: [s], gone: [was], files })).copy, [s]);
});

test('the audio tells a song, whatever its tags and their size', async t => {
  const put = folder(t), a = noise(90000), b = changed(a, 45000);
  const id3 = n => Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, n >> 7, n & 127]), Buffer.alloc(n, 65)]);
  const v1 = Buffer.concat([Buffer.from('TAG'), Buffer.alloc(125)]);
  const box = (type, data) => { const h = Buffer.alloc(8); h.writeUInt32BE(data.length + 8); h.write(type, 4, 'latin1'); return Buffer.concat([h, data]); };
  const plain = put('a.mp3', a);
  assert.ok(await sameAudio(plain, put('b.mp3', Buffer.concat([id3(300), a, v1]))));
  assert.ok(!await sameAudio(plain, put('c.mp3', Buffer.concat([id3(300), b]))), 'another song');
  assert.ok(await sameAudio(put('a.m4a', Buffer.concat([box('moov', a.subarray(0, 50)), box('mdat', a)])), put('b.m4a', Buffer.concat([box('mdat', a), box('moov', a.subarray(0, 900))]))));
  assert.ok(!await sameAudio(put('c.m4a', box('mdat', a)), put('d.m4a', box('mdat', b))));
  for (const [i, d] of [Buffer.alloc(0), Buffer.from('ID3'), Buffer.alloc(16), box('mdat', a).subarray(0, 6)].entries()) for (const x of ['mp3', 'm4a', 'flac']) await sameAudio(put(`${i}.${x}`, d), plain);
  // Renamed with longer tags: found, and copied for its tags
  const old = put('old.mp3', Buffer.concat([id3(100), a])), now = put('new.mp3', Buffer.concat([id3(500), a])), other = put('other.mp3', Buffer.concat([id3(500), b]));
  const r = await find({ fresh: [song(now, 'new.mp3'), song(other, 'other.mp3')], gone: [gone(old, 'old.mp3')] });
  assert.deepEqual([r.renamed.map(x => [x.file.rel, x.was.rel, x.exact]), r.copy.map(c => c.rel)], [[['new.mp3', 'old.mp3', false]], ['other.mp3']]);
});

test('a song that is twice with other tags, by its name with and without a number', async t => {
  const put = folder(t), flac = (sum, extra) => { const b = makeFlac({ seconds: 1 }); b.fill(sum, 26, 42); return Buffer.concat([b, Buffer.alloc(extra)]); };
  const one = song(put('x1.flac', flac(7, 50)), 'X(1).flac'), plain = song(put('x.flac', flac(7, 0)), 'X.flac');
  assert.deepEqual(await find({ fresh: [plain], there: [one] }), { copy: [], renamed: [], twins: [{ file: plain, like: one }] }, 'the device has the numbered one');
  assert.deepEqual(await find({ fresh: [one], there: [plain] }), { copy: [], renamed: [], twins: [{ file: one, like: plain }] });
  assert.deepEqual(await find({ fresh: [one, plain] }), { copy: [plain], renamed: [], twins: [{ file: one, like: plain }] }, 'both new');
  const two = song(put('x2.flac', flac(7, 90)), 'X 2.flac');
  assert.deepEqual((await find({ fresh: [two], there: [plain] })).twins, [{ file: two, like: plain }]);
  // Never by the name alone, nor in another folder, nor when it can't be told
  const other = song(put('o.flac', flac(8, 10)), 'X(1).flac'), away = song(put('a.flac', flac(7, 50)), 'Live/X(1).flac'), unsaid = song(put('u.flac', flac(0, 5)), 'X(1).flac');
  for (const f of [other, away, unsaid]) assert.deepEqual(await find({ fresh: [f], there: [plain] }), { copy: [f], renamed: [], twins: [] });
});
