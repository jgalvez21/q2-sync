'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const plist = require('../plist');
const iphone = require('../iphone');
const card = require('../card');
const { start } = require('./fake-iphone');

const BINARY = 'YnBsaXN0MDDRAQJRYaQDBAUGEAEJYQDpQgD/CAsNEhQVGAAAAAAAAAEBAAAAAAAAAAcAAAAAAAAAAAAAAAAAAAAb';
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'q2phone-'));
async function phone(t, options) {
  const f = await start(temp(), options);
  process.env.USBMUXD_SOCKET_ADDRESS = f.address;
  t.after(() => f.stop());
  return f;
}

test('property lists: XML there and back', () => {
  const v = { a: 'Bjo\u0308rk & <co>', n: 5, f: 1.5, yes: true, no: false, list: ['x', { y: 'z' }, []], d: Buffer.from([0, 255]), empty: {} };
  assert.deepEqual(JSON.parse(JSON.stringify(plist.parse(plist.build(v)))), JSON.parse(JSON.stringify(v)));
  assert.equal(plist.parse(Buffer.from('<plist><dict><key>k</key><string/><key>l</key><string>a&#233;&amp;lt;</string></dict></plist>')).l, 'aé&lt;');
});
test('property lists: binary', () => {
  // {"a": [1, true, "é", <00ff>]}, made with Python's plistlib
  const v = plist.parse(Buffer.from(BINARY, 'base64'));
  assert.deepEqual(v.a, [1, true, 'é', Buffer.from([0, 255])]);
});

test('finds the iPhone on the cable and One Player in it', async t => {
  const f = await phone(t);
  const [d, ...more] = await iphone.listDrives('');
  assert.equal(more.length, 0);      // not the one on Wi-Fi
  assert.deepEqual([d.label, d.app.name, d.mounted, d.free, d.size], ['iPhone de José', 'One Player', true, 50e9, 256e9]);
  assert.deepEqual(d.apps.map(a => a.name), ['One Player', 'Video']);
  assert.equal((await iphone.listDrives('com.example.video'))[0].app.name, 'Video');
  assert.match(await iphone.signature(), new RegExp(f.options.udid));
});

test('says what to do when it can’t be used yet', async t => {
  const f = await phone(t, { trusted: false });
  const problem = async () => { const [d] = await iphone.listDrives(''); assert.equal(d.mounted, false); return [d.problem, !!d.waiting]; };
  assert.deepEqual(await problem(), ['Unlock the iPhone and tap Trust.', true]);
  f.options.trusted = true; f.options.locked = true;
  assert.deepEqual(await problem(), ['Unlock the iPhone to continue.', true]);
  f.options.locked = false; f.options.apps = f.options.apps.slice(1);
  assert.deepEqual(await problem(), ['One Player isn’t on this iPhone. Choose another app in Options.', false]);
  f.options.apps = [{ CFBundleIdentifier: 'com.example.one', CFBundleDisplayName: 'One Player' }];
  assert.deepEqual(await problem(), ['One Player is on this iPhone, but it doesn’t share its files over USB.', false]);
});

test('an iPhone the USB port sees but the service doesn’t', { skip: process.platform !== 'linux' }, () => {
  const dir = temp();
  for (const [d, idVendor, idProduct, serial] of [['1-2', '05ac', '12a8', '000081400001ABCD12345678'], ['1-3', '05ac', '024f', 'KEYBOARD'], ['usb1', '1d6b', '0002', 'x']]) {
    fs.mkdirSync(path.join(dir, d));
    for (const [k, v] of Object.entries({ idVendor, idProduct, serial })) fs.writeFileSync(path.join(dir, d, k), v + '\n');
  }
  assert.deepEqual(iphone.onUsb(dir), ['00008140-0001ABCD12345678']);
  assert.match(iphone.unseen({ code: 'NO_SERVICE' }, false), /apt install usbmuxd/);
  assert.match(iphone.unseen({ code: 'NO_SERVICE' }, true), /plug it in again/);
  assert.match(iphone.unseen({ code: 'LOST' }), /restart usbmuxd/);
  assert.match(iphone.unseen(null), /Trust/);
});

test('nothing connected, or no service: no iPhones, no errors', async t => {
  const f = await phone(t);
  f.unplug();
  assert.deepEqual(await iphone.listDrives(''), []);
  process.env.USBMUXD_SOCKET_ADDRESS = '127.0.0.1:1';
  assert.deepEqual(await iphone.listDrives(''), []);
});

test('writes, reads, renames, dates and removes', async t => {
  const f = await phone(t);
  const files = await iphone.open((await iphone.listDrives(''))[0]);
  const song = path.join(temp(), 'a.flac'), data = Buffer.alloc(3 * 1024 * 1024 + 17, 'q2');
  fs.writeFileSync(song, data);
  const dir = '/Documents/Music/Beyoncé', when = new Date('2024-02-03T04:05:06Z');
  await files.mkdir(dir);
  let bytes = 0;
  await files.copyIn(song, `${dir}/a.part`, n => { bytes += n; }).done;
  await files.rename(`${dir}/a.part`, `${dir}/a.flac`);
  await files.setTime(`${dir}/a.flac`, when);
  assert.equal(bytes, data.length);
  assert.ok(fs.readFileSync(path.join(f.documents, 'Music/Beyoncé/a.flac')).equals(data));
  assert.deepEqual(await files.list(dir), [{ name: 'a.flac', dir: false, file: true, size: data.length, mtimeMs: when.getTime() }]);
  assert.equal(await files.exists(`${dir}/b.flac`), false);
  await assert.rejects(files.removeDir(dir));
  await files.remove(`${dir}/b.flac`);
  await files.remove(`${dir}/a.flac`);
  await files.removeDir(dir);
  assert.deepEqual(await files.list('/Documents/Music'), []);
  for (let i = 0; i < 100; i++) fs.writeFileSync(path.join(f.documents, 'Music', `${i}.mp3`), 'x'.repeat(i));
  assert.deepEqual((await files.list('/Documents/Music')).map(s => [s.name, s.size]).sort(), Array.from({ length: 100 }, (_, i) => [`${i}.mp3`, i]).sort());
  files.close();
});

test('the sync record lives in the app’s documents', async t => {
  const f = await phone(t);
  const files = await iphone.open((await iphone.listDrives(''))[0]);
  const s = await card.load('/Documents', files);
  card.noteCopied(s, 'music/a.mp3', { size: 1, mtimeMs: 5 }, 'me');
  await card.save('/Documents', s, files);
  await card.save('/Documents', s, files);
  assert.deepEqual(fs.readdirSync(path.join(f.documents, '.q2sync')), ['state.json']);
  assert.equal((await card.load('/Documents', files)).files['music/a.mp3'].by, 'me');
  f.unplug();
  await assert.rejects(card.load('/Documents', files), /disconnected/);      // not an empty record
});

test('unplugged halfway: the copy fails and says so', async t => {
  const f = await phone(t, { unplugAfter: 2 * 1024 * 1024 });
  const files = await iphone.open((await iphone.listDrives(''))[0]);
  const song = path.join(temp(), 'a.flac');
  fs.writeFileSync(song, Buffer.alloc(8 * 1024 * 1024));
  await assert.rejects(files.copyIn(song, '/Documents/a.part', () => { }).done, /disconnected/);
  assert.equal(files.lost, true);
  await assert.rejects(files.list('/Documents'));
  assert.ok(f);
});
