'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const android = require('../android');
const card = require('../card');

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'q2android-'));
const hasGio = (() => { try { execFileSync('gio', ['version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const song = size => { const p = path.join(temp(), 'a.flac'); fs.writeFileSync(p, Buffer.alloc(size, 7)); return p; };

// The same things on a phone, however it's reached. store: its memory as a folder here
async function works(store) {
  const [d] = await android.listDrives('');
  assert.deepEqual([d.mounted, d.app.name], [true, 'Internal shared storage'], d.problem);
  assert.ok(d.free > 0 && d.size >= d.free);
  const files = await android.open(d), at = p => android.join(d.root, p);
  let bytes = 0;
  assert.equal(await files.exists(at('Music/Beyoncé')), false);
  await files.mkdir(at('Music/Beyoncé/Live'));
  await files.copyIn(song(700000), at('Music/Beyoncé/a.part'), n => { bytes += n; }).done;
  await files.rename(at('Music/Beyoncé/a.part'), at('Music/Beyoncé/a.flac'));
  assert.equal(bytes, 700000);
  assert.equal(fs.statSync(path.join(store, 'Music/Beyoncé/a.flac')).size, 700000);
  const list = (await files.list(at('Music/Beyoncé'))).map(f => [f.name, !!f.dir, f.file ? f.size : 0]).sort();
  assert.deepEqual(list, [['Live', true, 0], ['a.flac', false, 700000]]);
  await files.removeDir(at('Music/Beyoncé/Live'));
  await files.remove(at('Music/Beyoncé/a.flac'));
  await files.remove(at('Music/Beyoncé/a.flac'));
  assert.deepEqual(fs.readdirSync(path.join(store, 'Music/Beyoncé')), []);
  const s = await card.load(d.root, files);
  card.noteCopied(s, 'music/é.mp3', { size: 1, mtimeMs: 5 }, 'me');
  await card.save(d.root, s, files);
  await card.save(d.root, s, files);
  files.close();
  const again = await android.open(d);
  assert.equal((await card.load(d.root, again)).files['music/é.mp3'].by, 'me');
  again.close();
}

test('Android on Linux, where GNOME mounts it', { skip: process.platform !== 'linux' || !hasGio }, async t => {
  process.env.Q2SYNC_GVFS = temp();
  t.after(() => { delete process.env.Q2SYNC_GVFS; });
  const dir = path.join(process.env.Q2SYNC_GVFS, 'mtp:host=OnePlus_GM1917_1a2b');
  fs.mkdirSync(dir);
  const [locked] = await android.listDrives('');
  assert.deepEqual([locked.label, locked.mounted, locked.waiting], ['OnePlus GM1917', false, true]);
  assert.match(locked.problem, /File transfer/);
  fs.mkdirSync(path.join(dir, 'Internal shared storage'));
  await works(path.join(dir, 'Internal shared storage'));
  assert.match(await android.signature(), /GM1917/);
});

test('Android on Windows, through wpd.cs’s commands', async t => {
  process.env.Q2SYNC_WPD = path.join(__dirname, 'fake-wpd.js');
  process.env.FAKE_PHONE = temp();
  t.after(() => { android.end(); delete process.env.Q2SYNC_WPD; });
  assert.match((await android.listDrives(''))[0].problem, /File transfer/);
  const store = path.join(process.env.FAKE_PHONE, 'Internal shared storage');
  fs.mkdirSync(store);
  await works(store);
  const phones = await android.listDrives('');      // not the iPhone, nor the card Windows also lists
  assert.deepEqual(phones.map(p => p.label), ['OnePlus 7 Pro']);
  const files = await android.open(phones[0]);
  const copy = files.copyIn(song(3 << 20), '/x.part', () => copy.stream.destroy(new Error('Stopped')));
  await assert.rejects(copy.done, /Stopped/);
  await files.remove('/x.part');
  assert.equal(await files.exists('/x.part'), false);
  await files.copyIn(song(10), '/x.part', () => { }).done;
  files.close();
});

test('a phone the USB port sees, in charging mode', { skip: process.platform !== 'linux' }, () => {
  const dir = temp();
  for (const [d, idVendor, idProduct, serial, product] of [['1-1', '2a70', '9011', '1a2b', 'OnePlus'], ['1-2', '04e8', '61f5', 'SSD', 'T7'], ['1-3', '05ac', '12a8', 'x', 'iPhone']]) {
    fs.mkdirSync(path.join(dir, d));
    for (const [k, v] of Object.entries({ idVendor, idProduct, serial, product })) fs.writeFileSync(path.join(dir, d, k), v + '\n');
  }
  assert.deepEqual(android.onUsb(dir), [{ serial: '1a2b', name: 'OnePlus' }]);
});

test('gio’s progress', () => {
  assert.equal(android.transferred('\r\x1b[KTransferred 1.0 MB out of 4.0 MB (1.0 MB/s)', 4000000), 1000000);
  assert.equal(android.transferred('Transferred 4.0 MB out of 4.0 MB (1.0 MB/s)', 4000000), 3960000);
  assert.equal(android.transferred('hola', 5), 0);
});

test('the phone’s own dates don’t look like changes', () => {
  const s = { v: 1, computers: {}, files: {}, removed: {} }, T = Date.parse('2024-01-01T00:00:00Z'), now = Date.now();
  card.noteCopied(s, 'k', { size: 9, mtimeMs: T }, 'me');
  assert.equal(card.realTime(s, 'k', { size: 9, mtimeMs: now }), T);           // the first time it's read
  assert.equal(card.realTime(s, 'k', { size: 9, mtimeMs: now + 900 }), T);
  assert.equal(card.realTime(s, 'k', { size: 9, mtimeMs: now + 90000 }), now + 90000);       // changed on the phone
  assert.equal(card.realTime(s, 'k', { size: 8, mtimeMs: now }), now);
  // a library file replaced by another with an older date than the copy: still goes
  // a copy cut short, which the record doesn't know, goes again; a bigger one from elsewhere stays
  const seen = (size, lib) => card.decide(lib, { size, mtimeMs: card.realTime(s, 'new', { size, mtimeMs: now }, lib) }, s, 'new', 'me');
  assert.equal(seen(5, { size: 12, mtimeMs: T }), 'copy');
  assert.equal(seen(15, { size: 12, mtimeMs: T }), 'keep-newer');
  assert.equal(card.decide({ size: 12, mtimeMs: T + 86400000 }, { size: 9, mtimeMs: card.realTime(s, 'k', { size: 9, mtimeMs: now }) }, s, 'k', 'me'), 'copy');
});
