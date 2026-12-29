// Q2 Sync itself syncing both ways: songs added, changed, renamed and deleted on the drive, and all that must not delete
// anything in the library.
//   node test/twoway-app.js APP SCREENSHOTS_DIR DEVICE [PART]    (a drive: E: on Windows, a folder in /mnt on Linux)
// PART: changes, duplicates, renames, faults, computers or aac. They don't depend on each other: with a DEVICE each they can run at once.
'use strict';
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron } = require('playwright-core');
const { makeFlac } = require('./make-flac');

const [exe, shots, device, part] = process.argv.slice(2);
const WIN = process.platform === 'win32';
const work = fs.mkdtempSync(path.join(os.homedir(), 'q2twoway-'));      // the trash doesn't take files from /tmp
const T = Date.parse('2026-12-01T10:00:00Z') / 1000;
const root = WIN ? device + '\\' : device, letter = WIN ? device : 'TEST-USB';
const lib = c => path.join(work, c, 'lib'), dev = path.join(root, 'Music');
const put = (base, rel, data, t = T) => { const p = path.join(base, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); fs.utimesSync(p, t, t); };
const rm = (base, rel) => fs.rmSync(path.join(base, rel), { recursive: true });
const move = (base, a, b) => { fs.mkdirSync(path.dirname(path.join(base, b)), { recursive: true }); fs.renameSync(path.join(base, a), path.join(base, b)); };
const raw = base => (fs.existsSync(base) ? fs.readdirSync(base, { recursive: true }) : []).filter(f => fs.statSync(path.join(base, f)).isFile());
const files = base => raw(base).map(f => f.replace(/\\/g, '/').normalize('NFC')).sort();
const song = (n, size = 5000 + n) => Buffer.alloc(size, n);
const read = (base, rel) => fs.readFileSync(path.join(base, rel));

(async () => {
  fs.mkdirSync(shots, { recursive: true });
  const env = { ...process.env, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', Q2SYNC_GVFS: path.join(work, 'gvfs'), ELECTRON_TRASH: 'gio' };
  if (!WIN) {
    const tree = { blockdevices: [{ name: 'sdz', path: '/dev/sdz', type: 'disk', size: 1e9, rm: true, tran: 'usb', model: 'DataTraveler 3.0', children: [{ name: 'sdz1', path: '/dev/sdz1', type: 'part', size: 1e9, fstype: 'exfat', label: 'KINGSTON', uuid: letter, mountpoints: [root] }] }] };
    fs.writeFileSync(path.join(work, 'lsblk'), `#!/bin/sh\necho '${JSON.stringify(tree)}'\n`, { mode: 0o755 });
    env.PATH = work + ':' + env.PATH;
    env.XDG_DATA_HOME = path.join(work, 'data'); fs.mkdirSync(env.XDG_DATA_HOME);
  }
  const wipe = () => { for (const d of ['Music', '.q2sync']) fs.rmSync(path.join(root, d), { recursive: true, force: true }); };
  let all = [];

  // questions: [part of the message, answer]. before: done with the last question on screen
  async function sync(c, questions = [], { both = true, preview, shot, before, aac, source = lib(c) } = {}) {
    const cfg = path.join(work, c, 'cfg');
    fs.mkdirSync(cfg, { recursive: true });
    const file = path.join(cfg, 'settings.json'), old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    fs.writeFileSync(file, JSON.stringify({ ...old, source, mirror: false, ytmAuto: false, allDrives: true, usbFolder: 'Music', subFolder: 'Music', drive: letter }));
    const app = await _electron.launch({ executablePath: exe, args: [`--user-data-dir=${cfg}`, ...(process.getuid && process.getuid() === 0 ? ['--no-sandbox'] : [])], env });
    const page = await app.firstWindow();
    page.on('pageerror', e => { console.error(e); process.exit(1); });
    await page.waitForFunction(l => document.getElementById('driveSelect').value.startsWith(l) && !document.getElementById('syncBtn').disabled, letter, { timeout: 30000 });
    await page.waitForTimeout(500);
    if (!WIN) await page.click('#nav [data-view=options]');
    if (await page.isChecked('#twoWay') !== both) await page.locator('#twoWayRow .toggle').click();
    assert.equal(await page.isVisible('#mirrorRow'), !both);
    if (aac) await page.locator('#aacRow .toggle').click();
    if (shot) { await page.locator('#twoWayRow').scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(shots, `${shot}-options.png`) }); }
    if (!WIN) await page.click('#nav [data-view=sync]');
    await app.evaluate(({ dialog }) => { global.asked = null; dialog.showMessageBox = (_w, o) => new Promise(done => { global.asked = { o, done }; }); });
    if (preview) {
      await page.click('#previewBtn');
      await page.waitForFunction(() => /^(Preview|Your)/.test(document.getElementById('status').textContent), null, { timeout: 30000 });
      assert.match(await page.textContent('#status'), preview);
    }
    await page.click('#syncBtn');
    const over = () => page.evaluate(() => ['Done', 'Up to date', 'Stopped', 'Couldn’t sync'].includes(document.getElementById('actTitle').textContent) && !document.body.classList.contains('busy') || /^Cancelled/.test(document.getElementById('status').textContent));
    const question = async () => {
      if (WIN) return app.evaluate(() => global.asked && global.asked.o.message);
      return await page.isVisible('#sheet') ? page.textContent('#sheetTitle') : null;
    };
    const left = questions.slice();
    for (const end = Date.now() + 60000; ;) {
      assert.ok(Date.now() < end, 'took too long');
      const q = await question();
      if (q) {
        const [want, answer] = left.shift() || [];
        assert.ok(want && q.includes(want), `asked “${q}”, expected “${want}”`);
        if (shot && !WIN) { await page.waitForTimeout(300); await page.screenshot({ path: path.join(shots, `${shot}-${want.replace(/\W/g, '')}.png`) }); }
        if (before && !left.length) before();
        if (WIN) await app.evaluate((_e, a) => { const { o, done } = global.asked; global.asked = null; done({ response: o.buttons.indexOf(a) }); }, answer);
        else { await page.click(`#sheetButtons >> text="${answer}"`); await page.waitForTimeout(100); }
      } else if (await over()) break;
      await page.waitForTimeout(50);
    }
    assert.deepEqual(left, [], 'every question was asked');
    const r = { title: await page.textContent('#actTitle'), what: await page.textContent('#actFile'), details: (await page.$$eval('#detailList li', l => l.map(x => x.textContent))).join('\n') };
    await app.close();
    console.log(c, JSON.stringify(r));
    return r;
  }
  const same = (c, list) => { assert.deepEqual(files(lib(c)), [...list].sort(), 'library'); assert.deepEqual(files(dev), [...list].sort(), 'device'); };
  
  const parts = {
  // ---- the first time: added together, nothing deleted
  async changes() {
  for (let i = 1; i <= 12; i++) { put(lib('one'), `Art/S${i}.mp3`, song(i)); all.push(`Art/S${i}.mp3`); }
  put(lib('one'), 'Bjo\u0308rk/Live.mp3', song(40)); all.push('Björk/Live.mp3');
  put(dev, 'Usb/N1.mp3', song(50)); put(dev, 'Usb/cover.jpg', song(51)); put(dev, 'Junk/pic.jpg', song(52)); put(dev, 'Copy of S1.mp3', song(1)); put(dev, 'Art/S1.mp3', song(1));
  await sync('one', [['Sync your music', 'Use this one'], ['to your library?', 'Copy to library']], { shot: 'both', preview: /In your library: 2 files to copy/ });
  all.push('Usb/N1.mp3', 'Usb/cover.jpg');
  assert.deepEqual(files(lib('one')), [...all].sort(), 'a picture without songs and a second copy stay on the drive');
  rm(dev, 'Junk'); rm(dev, 'Copy of S1.mp3');
  same('one', all);
  assert.equal((await sync('one')).title, 'Up to date');

  // ---- added, changed, renamed and deleted on the drive
  put(dev, 'BJÖRK/New.mp3', song(60)); all.push('Björk/New.mp3');
  if (!WIN && fs.readdirSync(dev).length !== new Set(fs.readdirSync(dev).map(f => f.toLowerCase())).size) { rm(dev, 'BJÖRK'); put(dev, 'Björk/New.mp3', song(60)); }
  put(dev, 'Art/S2.mp3', song(61), T + 5000);
  move(dev, 'Art/S3.mp3', 'Other/S3 new.mp3');
  rm(dev, 'Art/S4.mp3');
  const r = await sync('one', [['Delete 1 song file from', 'Delete from library'], ['Rename 1', 'Rename them'], ['Replace 1', 'Replace them']], { shot: 'back', preview: /In your library: 2 files to copy, 1 file to rename, 1 file to delete/ });
  assert.match(r.what, /in your library: 2 files copied, 1 file renamed, 1 file deleted/i);
  all = all.filter(f => !/S[34]\.mp3/.test(f)).concat('Other/S3 new.mp3');
  same('one', all);
  assert.deepEqual(read(lib('one'), 'Art/S2.mp3'), song(61));
  if (!WIN) assert.deepEqual(fs.readdirSync(path.join(env.XDG_DATA_HOME, 'Trash/files')).sort(), ['S2.mp3', 'S4.mp3'], 'both are in the trash');
  assert.equal((await sync('one')).title, 'Up to date');

  // ---- your answer: not deleted, but put back; cancelled, nothing changes
  rm(dev, 'Art/S5.mp3');
  await sync('one', [['Delete 1', 'Cancel']]);
  assert.ok(fs.existsSync(path.join(lib('one'), 'Art/S5.mp3')));
  await sync('one', [['Delete 1', 'Put them back']]);
  same('one', all);

  // ---- another hour, as Windows, Linux and the Q2 may show it, or other dates: nothing to do
  for (const f of raw(dev)) { const p = path.join(dev, f), t = fs.statSync(p).mtimeMs / 1000 + 5 * 3600; fs.utimesSync(p, t, t); }
  assert.equal((await sync('one')).title, 'Up to date');
  for (const f of raw(dev)) fs.utimesSync(path.join(dev, f), T + 777777, T + 777777);
  assert.equal((await sync('one')).title, 'Up to date');

  // ---- deleted in the library: goes from the drive; changed here meanwhile: it isn't deleted
  rm(lib('one'), 'Art/S6.mp3'); all = all.filter(f => !f.includes('S6'));
  rm(dev, 'Art/S7.mp3'); put(lib('one'), 'Art/S7.mp3', song(70), T + 9000);
  await sync('one', [['Remove 1', 'Remove them']]);
  same('one', all);
  },

  // ---- no song ends up twice, on either side
  async duplicates() {
  const flac = s => { const b = makeFlac({ seconds: 2 }); b.fill(s, 26, 42); return b; };      // the sum of its audio
  const tagged = b => { const c = Buffer.from(b); c[60] ^= 1; return c; };
  // The first time, with a drive that has most of the songs already: some by other names, in other folders, with other
  // tags or another case, and some twice
  for (let i = 1; i <= 30; i++) put(lib('one'), `Art/S${i}.mp3`, song(i));
  put(lib('one'), 'Art/T.flac', flac(9));
  for (let i = 1; i <= 24; i++) put(dev, `ART/s${i}.mp3`, song(i), T + 3600 * (i % 5));
  put(dev, 'Art/S25(1).mp3', song(25)); put(dev, 'Old/S26.mp3', song(26)); put(dev, 'Art/T 2.flac', tagged(flac(9)));
  put(dev, 'Art/S1(1).mp3', song(1)); put(dev, 'S2 copy.mp3', song(2)); put(dev, 'Mine.mp3', song(90));
  const songsOf = base => files(base).map(f => { const b = read(base, raw(base).find(r => r.replace(/\\/g, '/').normalize('NFC') === f)); return f.endsWith('.flac') ? `flac ${b[26]}` : `${b[0]} ${b.length}`; });
  const once = base => { const l = songsOf(base); assert.deepEqual(l.filter((x, i) => l.indexOf(x) !== i), [], `twice in ${base}`); return l.sort(); };
  await sync('one', [['Sync your music', 'Use this one'], ['Copy 1 song file to your library', 'Copy to library'], ['Rename 3', 'Rename them']]);
  assert.equal(once(lib('one')).length, 32);
  assert.deepEqual(files(dev).filter(f => /\(1\)|copy|T 2|Old/.test(f)), ['Art/S1(1).mp3', 'S2 copy.mp3'].map(f => files(dev).find(x => x.toLowerCase() === f.toLowerCase())).sort(), 'the drive’s own second copies stay there, only there');
  for (const f of raw(dev)) if (/S1\(1\)|S2 copy/i.test(f)) rm(dev, f);
  assert.equal((await sync('one')).title, 'Up to date');
  assert.deepEqual(once(dev), once(lib('one')));

  // Renamed in the library, on the drive, and the same one by a different name in each
  const at = (base, rel) => raw(base).find(f => f.replace(/\\/g, '/').toLowerCase() === rel.toLowerCase());
  move(lib('one'), 'Art/S3.mp3', 'Art/Three.mp3');
  move(dev, at(dev, 'Art/S4.mp3'), 'Four.mp3');
  move(lib('one'), 'Art/S5.mp3', 'Five L.mp3'); move(dev, at(dev, 'Art/S5.mp3'), 'Five D.mp3');
  await sync('one', [['Rename 1 song file in your library', 'Rename them'], ['Rename 2 song files on', 'Rename them']]);
  assert.deepEqual(once(dev), once(lib('one'))); assert.equal(once(dev).length, 32);
  assert.ok(at(lib('one'), 'Four.mp3') && at(dev, 'Art/Three.mp3') && at(dev, 'Five L.mp3'));
  assert.equal((await sync('one')).title, 'Up to date');

  // New on both sides by different names; twice in the library; twice on the drive
  put(lib('one'), 'New/A.mp3', song(100)); put(dev, 'A(1).mp3', song(100));
  put(lib('one'), 'Art/S6(1).mp3', song(6)); put(dev, 'B.mp3', song(101)); put(dev, 'B(1).mp3', song(101));
  await sync('one', [['Rename 1 song file on', 'Rename them'], ['Leave out 1', 'Leave them out']]);
  assert.ok(at(lib('one'), 'Art/S6(1).mp3'), 'the library’s own second copy stays');
  assert.equal(raw(lib('one')).filter(f => /^B/.test(f)).length, 1, 'one of the drive’s two');
  assert.equal(raw(dev).filter(f => /S6/i.test(f)).length, 1);
  rm(lib('one'), 'Art/S6(1).mp3'); for (const f of raw(dev)) if (/^B/.test(f) && !at(lib('one'), f)) rm(dev, f);
  assert.equal((await sync('one')).title, 'Up to date');
  assert.deepEqual(once(dev), once(lib('one')));

  // A second computer that has the songs by its own names
  for (let i = 1; i <= 10; i++) put(lib('two'), `Other/${i} - S${i}.mp3`, song(i));
  await sync('two', [['to your library?', 'Copy to library'], ['Rename 10', 'Rename them']]);
  assert.deepEqual(once(dev), once(lib('two')));
  await sync('one', [['Rename 10', 'Rename them']]);
  assert.deepEqual(files(lib('one')).map(f => f.toLowerCase()).sort(), files(dev).map(f => f.toLowerCase()).sort());
  assert.deepEqual(once(dev), once(lib('one')));
  for (const c of ['one', 'two']) assert.equal((await sync(c)).title, 'Up to date');
  },

  // ---- the whole library renamed by another program to "Album Artist - Song", with and without other tags
  async renames() {
  const N = 40, name = i => `Artist ${i % 4} - Song ${i}`;
  const text = s => Buffer.concat([Buffer.from('ID3\x03\0\0\0\0'), Buffer.from([s.length >> 7, s.length & 127]), Buffer.from(s)]);
  const box = (type, data) => { const h = Buffer.alloc(8); h.writeUInt32BE(data.length + 8); h.write(type, 4, 'latin1'); return Buffer.concat([h, data]); };
  // The same length and audio kind for all, so that only the audio tells them apart
  const audio = i => Buffer.concat([Buffer.from([255, 251, 144, i, i ^ 90]), Buffer.alloc(40000, i)]);
  const KIND = ['mp3', 'm4a', 'flac'];
  const plain = Array.from({ length: N }, (_, i) => (i % 3 === 2 ? makeFlac({ seconds: 0.5 }) : null));
  const make = (i, tags) => {
    if (i % 3 === 0) return Buffer.concat([text(tags), audio(i)]);
    if (i % 3 === 1) return Buffer.concat([box('ftyp', Buffer.from('M4A ')), box('moov', Buffer.from(tags)), box('mdat', audio(i))]);
    const b = Buffer.from(plain[i]); b.fill(i + 1, 26, 42);      // what its audio adds up to
    const extra = Buffer.alloc(4 + tags.length); extra[0] = 1; extra.writeUIntBE(tags.length, 1, 3);
    return Buffer.concat([b.subarray(0, 42), extra, b.subarray(42)]);
  };
  const fill = tags => { for (let i = 0; i < N; i++) put(lib('one'), `A${i % 5}/${i}.${KIND[i % 3]}`, make(i, tags)); };
  const rename = (i, tags) => { const from = `A${i % 5}/${i}.${KIND[i % 3]}`, to = `${name(i)}.${KIND[i % 3]}`; if (tags) { rm(lib('one'), from); put(lib('one'), to, make(i, tags), T + 5000); } else move(lib('one'), from, to); };
  const all_ = new Array(N).fill(0).map((_, i) => i);
  const equal = why => { const l = files(lib('one')); assert.equal(l.length, N, why); assert.deepEqual(files(dev), l, why); for (const f of raw(dev)) assert.ok(read(dev, f).equals(read(lib('one'), f)), `${why}: ${f}`); };

  // Synced before, then renamed: half of them first, then the rest, which also get other tags
  fill('one'); await sync('one', [['Sync your music', 'Use this one']]); equal('at first');
  for (const i of all_.slice(0, 20)) rename(i);
  await sync('one', [['Rename 20', 'Rename them']]); equal('half renamed');
  for (const i of all_.slice(20)) rename(i, 'other tags that take more room');
  await sync('one', [['Rename 20', 'Rename them']], { shot: 'renames' }); equal('renamed with other tags');
  assert.equal((await sync('one')).title, 'Up to date');

  // Never synced both ways (or at all) before the renaming
  for (const both of [false, null]) {
    wipe(); fs.rmSync(path.join(work, 'one'), { recursive: true });
    fill('one');
    if (both === false) await sync('one', [['Sync your music', 'Use this one']], { both }); else { fs.cpSync(lib('one'), dev, { recursive: true, preserveTimestamps: true }); }
    for (const i of all_) rename(i, i % 2 && 'other tags that take more room');
    await sync('one', [...(both === null ? [['Sync your music', 'Use this one']] : []), ['Rename 40', 'Rename them']]); equal(`first both ways, ${both}`);
    assert.equal((await sync('one')).title, 'Up to date');
  }

  // Being renamed while Q2 Sync asks: it stops, and does it the next time
  move(lib('one'), `${name(0)}.mp3`, 'X/0.mp3');
  const was = files(dev);
  const r = await sync('one', [['Rename 1', 'Rename them']], { before: () => move(lib('one'), `${name(3)}.mp3`, 'X/3.mp3') });
  assert.match(r.what, /changing right now/); assert.deepEqual(files(dev), was);
  await sync('one', [['Rename 2', 'Rename them']]); equal('after it was changing');

  // Two songs by the same name are two songs: a (1), one name that changes hands, and one on each side
  put(lib('one'), 'Artist - Hit.mp3', make(60, 'studio')); put(lib('one'), 'Artist - Hit(1).mp3', make(63, 'live'), T + 100);
  await sync('one'); assert.equal(files(dev).length, N + 2);
  move(lib('one'), 'Artist - Hit.mp3', 'tmp.mp3'); move(lib('one'), 'Artist - Hit(1).mp3', 'Artist - Hit.mp3'); move(lib('one'), 'tmp.mp3', 'Artist - Hit(1).mp3');
  await sync('one');
  for (const f of ['Artist - Hit.mp3', 'Artist - Hit(1).mp3']) assert.ok(read(dev, f).equals(read(lib('one'), f)), f);
  put(lib('one'), 'Artist - Both.mp3', make(66, 'here')); put(dev, 'Artist - Both.mp3', make(69, 'there!'), T + 9000);
  assert.match((await sync('one')).details, /another song on the USB drive has this name|another song on the card has this name/);
  assert.ok(read(lib('one'), 'Artist - Both.mp3').equals(make(66, 'here')) && read(dev, 'Artist - Both.mp3').equals(make(69, 'there!')));
  },

  // ---- must not delete anything in the library
  async faults() {
  for (let i = 1; i <= 12; i++) { put(lib('one'), `Art/S${i}.mp3`, song(i)); all.push(`Art/S${i}.mp3`); }
  put(lib('one'), 'Bjo\u0308rk/Live.mp3', song(40)); put(lib('one'), 'Usb/N1.mp3', song(50)); all.push('Björk/Live.mp3', 'Usb/N1.mp3');
  await sync('one', [['Sync your music', 'Use this one']]); same('one', all);
  const keepLib = () => raw(lib('one')).map(f => [f, read(lib('one'), f).toString('hex', 0, 8)]).sort();
  const before = keepLib(), intact = why => assert.deepEqual(keepLib(), before, why);
  const back = why => { intact(why); same('one', all); };

  rm(root, 'Music');
  await sync('one'); back('the folder is gone');
  rm(root, 'Music'); rm(root, '.q2sync');
  await sync('one', [['Sync your music', 'Use this one']]); back('formatted');
  for (const f of raw(dev)) if (!f.includes('S8')) rm(dev, f);
  await sync('one', [['missing', 'Leave it so']]); intact('most are gone');
  await sync('one', [['missing', 'Put them back']]); back('most are gone, put back');
  fs.copyFileSync(path.join(root, '.q2sync/state.json'), path.join(work, 'old-state'));
  await sync('one');
  rm(dev, 'Art/S8.mp3'); fs.copyFileSync(path.join(work, 'old-state'), path.join(root, '.q2sync/state.json'));
  await sync('one'); back('an old copy of the drive');
  rm(dev, 'Art/S8.mp3');
  await sync('one', [], { both: false }); back('synced one way');
  rm(dev, 'Art/S8.mp3');
  await sync('one'); back('after a sync one way');
  rm(dev, 'Art/S8.mp3');
  assert.match((await sync('one', [['Delete 1', 'Delete from library']], { before: () => put(lib('one'), 'Art/S8.mp3', song(8), T + 100) })).details, /stays in your library: it changed meanwhile/);
  await sync('one'); back('changed while it was asked');
  rm(dev, 'Art/S8.mp3');
  assert.match((await sync('one', [['Delete 1', 'Delete from library']], { before: () => fs.renameSync(path.join(root, '.q2sync'), path.join(root, 'away')) })).details, /can’t be read any more/);
  fs.rmSync(path.join(root, 'away'), { recursive: true, force: true });
  intact('unplugged');
  await sync('one', [['Delete 1', 'Put them back']]); back('unplugged, and there again');
  if (!WIN) {
    const data = env.XDG_DATA_HOME;
    rm(dev, 'Art/S8.mp3'); env.XDG_DATA_HOME = '/proc/nowhere';
    assert.match((await sync('one', [['Delete 1', 'Delete from library']])).details, /stays in your library/); intact('no trash');
    env.XDG_DATA_HOME = data;
    await sync('one', [['Delete 1', 'Put them back']]); back('no trash');
    if (process.getuid() !== 0) {
      rm(dev, 'Art/S8.mp3'); fs.chmodSync(path.join(dev, 'Usb'), 0);
      assert.match((await sync('one')).details, /couldn’t all be read/); intact('part can’t be read');
      fs.chmodSync(path.join(dev, 'Usb'), 0o755);
      await sync('one', [['Delete 1', 'Put them back']]); back('part can’t be read');
    }
    move(dev, 'Usb/N1.mp3', 'Usb/N?1.mp3');
    assert.match((await sync('one')).details, /couldn’t all be read/); intact('odd names');
    move(dev, 'Usb/N?1.mp3', 'Usb/N1.mp3');
  }

  // ---- the library can't be seen (iCloud, a disk that isn't there): the drive stays as it is too
  const was = files(dev);
  fs.renameSync(lib('one'), lib('one') + '-away'); fs.mkdirSync(lib('one'));
  await sync('one'); assert.deepEqual(files(dev), was); assert.deepEqual(files(lib('one')), []);
  put(lib('one'), 'Art/S1.mp3', song(1));
  await sync('one'); assert.deepEqual(files(dev), was, 'most of the library is gone');
  fs.rmSync(lib('one'), { recursive: true }); fs.renameSync(lib('one') + '-away', lib('one'));
  await sync('one'); back('the library is back');
  },

  // ---- a second computer: gets the first one's songs, and what one deletes the other is asked about
  async computers() {
  for (let i = 1; i <= 6; i++) { put(lib('one'), `Art/S${i}.mp3`, song(i)); all.push(`Art/S${i}.mp3`); }
  await sync('one', [['Sync your music', 'Use this one']]);
  put(lib('two'), 'Two/T1.mp3', song(80)); all.push('Two/T1.mp3');
  await sync('two', [['to your library?', 'Copy to library']]); same('two', all);
  await sync('one'); same('one', all);
  rm(lib('one'), 'Two'); await sync('one', [['Remove 1', 'Remove them']]);
  all = all.filter(f => !f.startsWith('Two'));
  await sync('two', [['Delete 1', 'Delete from library']]); same('two', all);
  },

  // ---- as AAC: the copies never come back, nor take a FLAC's place
  async aac() {
  for (let i = 1; i <= 6; i++) put(lib('aac'), `F${i}.flac`, makeFlac({ seconds: 1 + i / 4 }));
  await sync('aac', [['Sync your music', 'Use this one']], { aac: true });
  assert.deepEqual(files(dev), [1, 2, 3, 4, 5, 6].map(i => `F${i}.m4a`));
  assert.equal((await sync('aac')).title, 'Up to date');
  move(dev, 'F1.m4a', 'Sub/One.m4a'); rm(dev, 'F2.m4a'); fs.appendFileSync(path.join(dev, 'F3.m4a'), 'x');
  await sync('aac', [['Delete 1', 'Delete from library'], ['Rename 1', 'Rename them']]);
  assert.deepEqual(files(lib('aac')), ['F3.flac', 'F4.flac', 'F5.flac', 'F6.flac', 'Sub/One.flac']);
  await sync('aac');
  assert.deepEqual(files(lib('aac')), ['F3.flac', 'F4.flac', 'F5.flac', 'F6.flac', 'Sub/One.flac']);
  assert.deepEqual(files(dev), ['F3.m4a', 'F4.m4a', 'F5.m4a', 'F6.m4a', 'Sub/One.m4a']);

  // Renamed in the library with the copy there, one of them with other tags; then off, and on again with the drive full,
  // renaming at the same time: never in both forms
  const retag = (from, to) => { const b = read(lib('aac'), from), add = Buffer.alloc(304); add[0] = 1; add.writeUIntBE(300, 1, 3); rm(lib('aac'), from); put(lib('aac'), to, Buffer.concat([b.subarray(0, 42), add, b.subarray(42)]), T + 7000); };
  for (const [i, f] of files(lib('aac')).entries()) { const b = read(lib('aac'), f); b.fill(i + 1, 26, 42); put(lib('aac'), f, b, T + 6000); }      // their audio's sums, which these lack
  rm(dev, 'F3.m4a');      // changed above
  await sync('aac');
  const forms = (ext, why) => { assert.deepEqual(files(dev), files(lib('aac')).map(f => f.replace(/flac$/, ext)), why); };
  move(lib('aac'), 'F3.flac', 'Artist - F3.flac'); retag('F4.flac', 'Artist - F4.flac');
  await sync('aac', [['Rename 2', 'Rename them']]); forms('m4a', 'renamed');
  await sync('aac', [['with your FLACs', 'Replace them']], { aac: true }); forms('flac', 'off');
  assert.equal((await sync('aac')).title, 'Up to date');
  await sync('aac', [['with AAC copies', 'Replace them']], { aac: true }); forms('m4a', 'on with the drive full');
  move(lib('aac'), 'F5.flac', 'Artist - F5.flac'); retag('F6.flac', 'Artist - F6.flac');
  await sync('aac', [['Rename 2', 'Rename them'], ['with your FLACs', 'Replace them']], { aac: true }); forms('flac', 'off and renamed');
  move(lib('aac'), 'Artist - F5.flac', 'F5.flac'); retag('Artist - F6.flac', 'F6.flac');
  await sync('aac', [['Rename 2', 'Rename them'], ['with AAC copies', 'Replace them']], { aac: true }); forms('m4a', 'on and renamed');
  assert.equal((await sync('aac')).title, 'Up to date');
  assert.equal(files(lib('aac')).length, 5);
  },
  };
  for (const [name, run] of Object.entries(parts)) {
    if (part && part !== name) continue;
    wipe(); all = [];
    for (const c of ['one', 'two', 'aac']) fs.rmSync(path.join(work, c), { recursive: true, force: true });
    await run();
    console.log('OK', name);
  }
  fs.rmSync(work, { recursive: true, force: true });
  console.log('OK', device);
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
