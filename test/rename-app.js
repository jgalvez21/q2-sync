// Q2 Sync itself with songs that change name in the library: renamed, renamed with other tags, moved to another folder,
// and there by two names.
//   node test/rename-app.js APP SCREENSHOTS_DIR DEVICE    (a drive: E: on Windows, a folder in /mnt on Linux)
'use strict';
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron } = require('playwright-core');
const { makeFlac } = require('./make-flac');

const [exe, shots, device] = process.argv.slice(2);
const WIN = process.platform === 'win32';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'q2renameapp-'));
const T = Date.parse('2026-12-01T10:00:00Z') / 1000;
const lib = c => path.join(work, c, 'lib');
const put = (c, rel, data, t = T) => { const p = path.join(lib(c), rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); fs.utimesSync(p, t, t); };
const move = (c, a, b) => { fs.mkdirSync(path.dirname(path.join(lib(c), b)), { recursive: true }); fs.renameSync(path.join(lib(c), a), path.join(lib(c), b)); };
const song = (n, size = 5000) => Buffer.alloc(size, n);

(async () => {
  fs.mkdirSync(shots, { recursive: true });
  const env = { ...process.env, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', Q2SYNC_GVFS: path.join(work, 'gvfs') };
  let root, letter;
  if (WIN) { root = device + '\\'; letter = device; } else {
    root = device; letter = 'TEST-USB';
    const tree = { blockdevices: [{ name: 'sdz', path: '/dev/sdz', type: 'disk', size: 1e9, rm: true, tran: 'usb', model: 'DataTraveler 3.0', children: [{ name: 'sdz1', path: '/dev/sdz1', type: 'part', size: 1e9, fstype: 'exfat', label: 'KINGSTON', uuid: letter, mountpoints: [root] }] }] };
    fs.writeFileSync(path.join(work, 'lsblk'), `#!/bin/sh\necho '${JSON.stringify(tree)}'\n`, { mode: 0o755 });
    env.PATH = work + ':' + env.PATH;
  }
  for (const d of ['Music', '.q2sync']) fs.rmSync(path.join(root, d), { recursive: true, force: true });
  const there = () => fs.readdirSync(path.join(root, 'Music'), { recursive: true }).map(f => f.replace(/\\/g, '/')).sort();
  const inode = rel => fs.statSync(path.join(root, 'Music', rel)).ino;

  async function sync(c, { answers = [], mirror = false, preview, shot } = {}) {
    const cfg = path.join(work, c, 'cfg');
    fs.mkdirSync(cfg, { recursive: true });
    const file = path.join(cfg, 'settings.json'), old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    fs.writeFileSync(file, JSON.stringify({ ...old, source: lib(c), mirror, ytmAuto: false, allDrives: true, usbFolder: 'Music', subFolder: 'Music', drive: letter }));
    const app = await _electron.launch({ executablePath: exe, args: [`--user-data-dir=${cfg}`, ...(process.getuid && process.getuid() === 0 ? ['--no-sandbox'] : [])], env });
    const page = await app.firstWindow();
    page.on('pageerror', e => { console.error(e); process.exit(1); });
    await page.waitForFunction(l => document.getElementById('driveSelect').value.startsWith(l) && !document.getElementById('syncBtn').disabled, letter, { timeout: 30000 });
    await page.waitForTimeout(500);
    await app.evaluate(({ dialog }, wanted) => { global.left = wanted; dialog.showMessageBox = async (_w, o) => { const a = global.left.shift(); return { response: a ? o.buttons.indexOf(a) : o.cancelId }; }; }, answers.slice());
    if (preview) {
      await page.click('#previewBtn');
      await page.waitForFunction(() => /^(Preview|Your)/.test(document.getElementById('status').textContent), null, { timeout: 30000 });
      assert.match(await page.textContent('#status'), preview);
    }
    await page.click('#syncBtn');
    if (!WIN) for (const a of answers) {
      await page.waitForSelector(`#sheet:not(.hidden) >> text="${a}"`, { timeout: 30000 });
      if (shot) { await page.waitForTimeout(300); await page.screenshot({ path: path.join(shots, `${shot}-${a.replace(/\W/g, '')}.png`) }); }
      await page.click(`#sheetButtons >> text="${a}"`);
    }
    await page.waitForFunction(() => ['Done', 'Up to date', 'Stopped'].includes(document.getElementById('actTitle').textContent) || document.getElementById('toast').classList.contains('error') || /^Cancelled/.test(document.getElementById('status').textContent), null, { timeout: 60000 });
    await page.waitForTimeout(300);
    const r = { title: await page.textContent('#actTitle'), what: await page.textContent('#actFile'), details: await page.$$eval('#detailList li', l => l.map(x => x.textContent)) };
    if (WIN) assert.equal(await app.evaluate(() => global.left.length), 0, 'every question was asked');
    await app.close();
    console.log(c, JSON.stringify(r));
    return r;
  }

  const flac = makeFlac({ seconds: 2 }); flac.fill(7, 26, 42);
  const retagged = Buffer.from(flac); retagged[60] ^= 1;
  for (const c of ['one', 'two']) { put(c, 'A(1).mp3', song(1)); put(c, 'Old/B.mp3', song(2)); put(c, 'C.flac', flac); put(c, 'D.mp3', song(4)); }
  await sync('one', { answers: ['Use this one'] });
  assert.deepEqual(there(), ['A(1).mp3', 'C.flac', 'D.mp3', 'Old', 'Old/B.mp3']);
  assert.equal((await sync('two')).title, 'Up to date');

  // Renamed, moved and renamed with other tags: each stays once, the first two without being copied
  const a = inode('A(1).mp3');
  move('one', 'A(1).mp3', 'A.mp3'); move('one', 'Old/B.mp3', 'New/B.mp3');
  fs.rmSync(path.join(lib('one'), 'C.flac')); put('one', 'C 2.flac', retagged);
  const r = await sync('one', { answers: ['Rename them'], preview: /0 files to copy .*3 files to rename/, shot: 'rename' });
  assert.match(r.what, /1 file\b.*renamed 2 files/i);
  assert.deepEqual(there(), ['A.mp3', 'C 2.flac', 'D.mp3', 'New', 'New/B.mp3']);
  if (!WIN) assert.equal(inode('A.mp3'), a, 'renamed, not copied');
  assert.deepEqual(fs.readFileSync(path.join(root, 'Music/C 2.flac')), retagged);
  assert.equal((await sync('one')).title, 'Up to date');

  // The other computer still has the old names: it's asked, and doesn't bring them back
  await sync('two', { answers: ['Leave them off'] });
  assert.deepEqual(there(), ['A.mp3', 'C 2.flac', 'D.mp3', 'New', 'New/B.mp3']);

  // By two names in the library: one stays out, also next time
  put('one', 'D(1).mp3', song(4), T + 100); put('one', 'E.mp3', song(5)); put('one', 'E(1).mp3', song(5));
  await sync('one', { answers: ['Leave them out'], shot: 'twice' });
  const once = ['A.mp3', 'C 2.flac', 'D.mp3', 'E.mp3', 'New', 'New/B.mp3'];
  assert.deepEqual(there(), once);
  assert.equal((await sync('one')).title, 'Up to date');

  // The one that was there is deleted from the library: the song must not go with it
  fs.rmSync(path.join(lib('one'), 'D.mp3'));
  await sync('one', { mirror: true, answers: ['Rename them'] });
  assert.deepEqual(there(), once.map(f => (f === 'D.mp3' ? 'D(1).mp3' : f)).sort());

  // Your choice: twice, and cancelling changes nothing
  move('one', 'A.mp3', 'F.mp3');
  const before = there();
  await sync('one', { answers: ['Cancel'] });
  assert.deepEqual(there(), before);
  await sync('one', { answers: ['Copy them again'] });
  assert.deepEqual(there(), [...before, 'F.mp3'].sort());
  assert.equal((await sync('one')).title, 'Up to date');

  // Only the dates are other ones, as when iCloud downloads the same library on another computer: nothing is copied
  put('three', 'same.mp3', song(8)); put('three', 'edited.mp3', song(9));
  await sync('three', { answers: [] });
  const file = path.join(root, 'Music', 'same.mp3'), was = fs.statSync(file).mtimeMs, ino = inode('same.mp3');
  put('three', 'same.mp3', song(8), T + 500000); put('three', 'edited.mp3', song(10), T + 500000);
  const d = await sync('three', { preview: /1 file to copy/ });
  assert.equal(d.what, 'Copied 1 file');
  assert.deepEqual(fs.readFileSync(path.join(root, 'Music', 'edited.mp3')), song(10), 'the same size, but another song');
  assert.equal(fs.statSync(file).mtimeMs, was);
  if (!WIN) assert.equal(inode('same.mp3'), ino, 'not copied');
  assert.equal((await sync('three')).title, 'Up to date');

  // The drive has a song by its name with "(1)"; the library has it without too, and gave both other tags
  const tagged = (n, extra) => { const b = makeFlac({ seconds: 1 }); b.fill(n, 26, 42); return Buffer.concat([b, Buffer.alloc(extra)]); };
  put('three', 'G(1).flac', tagged(21, 0)); put('three', 'H(1).flac', tagged(22, 0));
  await sync('three', { answers: [] });
  put('three', 'G(1).flac', tagged(21, 70), T + 900000); put('three', 'G.flac', tagged(21, 0), T + 900000);
  put('three', 'H.flac', tagged(23, 0), T + 900000);      // another song with nearly the same name
  await sync('three', { answers: ['Leave them out'] });
  assert.deepEqual(there().filter(f => /^[GH]/.test(f)), ['G(1).flac', 'H(1).flac', 'H.flac']);
  assert.deepEqual(fs.readFileSync(path.join(root, 'Music', 'G(1).flac')), tagged(21, 70), 'with its new tags');
  assert.equal((await sync('three')).title, 'Up to date');
  assert.ok(['G(1).flac', 'G.flac', 'H(1).flac', 'H.flac'].every(f => fs.existsSync(path.join(lib('three'), f))), 'the library stays');
  console.log('OK', device);
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
