// Q2 Sync itself with "Convert FLAC to AAC": turning it on and off on a device that already has the FLACs, from two
// computers, with a stop midway, a changed song, a removed one, a playlist and songs an app took.
//   node test/aac-app.js APP SCREENSHOTS_DIR DEVICE    (android, wpd, mtp, iphone, or a drive: E: on Windows, a folder in /mnt on Linux)
'use strict';
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron } = require('playwright-core');
const { start } = require('./fake-iphone');
const { makeFlac } = require('./make-flac');

const [exe, shots, device] = process.argv.slice(2);
const WIN = process.platform === 'win32';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'q2aacapp-'));
const temp = path.join(work, 'temp');
const T = Date.parse('2026-12-01T10:00:00Z') / 1000;
const lib = c => path.join(work, c, 'lib');
const put = (c, rel, data, t = T) => { const p = path.join(lib(c), rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); fs.utimesSync(p, t, t); };
const libraryOf = c => fs.readdirSync(lib(c), { recursive: true }).sort().map(f => { const s = fs.statSync(path.join(lib(c), f)); return s.isFile() ? `${f} ${s.size} ${s.mtimeMs}` : f; });

(async () => {
  fs.mkdirSync(shots, { recursive: true }); fs.mkdirSync(temp);
  const env = { ...process.env, TMPDIR: temp, TEMP: temp, TMP: temp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', Q2SYNC_GVFS: path.join(work, 'gvfs') };
  let root, letter;
  if (device === 'iphone') {
    const iphone = await start(path.join(work, 'iphone'));
    env.USBMUXD_SOCKET_ADDRESS = iphone.address; root = iphone.documents; letter = 'iphone:';
  } else if (['android', 'wpd', 'mtp'].includes(device)) {
    const phone = path.join(work, 'gvfs', `mtp${WIN ? '_' : ':'}host=OnePlus_GM1917_1a2b`);
    root = path.join(phone, 'Internal shared storage'); letter = 'android:';
    fs.mkdirSync(root, { recursive: true });
    Object.assign(env, { FAKE_PHONE: phone, FAKE_DELAY: '1', ...(device === 'wpd' || WIN ? { Q2SYNC_WPD: path.join(__dirname, 'fake-wpd.js') } : {}) });
    if (device === 'mtp') {
      env.Q2SYNC_MTP = path.join(work, 'mtp');
      const fake = require('child_process').spawn('python3', [path.join(__dirname, 'fake-phone.py'), env.Q2SYNC_MTP, root], { stdio: ['ignore', 'pipe', 'inherit'] });
      process.on('exit', () => fake.kill());
      await new Promise(r => fake.stdout.once('data', r));
    }
  } else if (WIN) { root = device + '\\'; letter = device; } else {
    root = device; letter = 'TEST-USB';
    const tree = { blockdevices: [{ name: 'sdz', path: '/dev/sdz', type: 'disk', size: 1e9, rm: true, tran: 'usb', model: 'DataTraveler 3.0', children: [{ name: 'sdz1', path: '/dev/sdz1', type: 'part', size: 1e9, fstype: 'exfat', label: 'KINGSTON', uuid: letter, mountpoints: [root] }] }] };
    fs.writeFileSync(path.join(work, 'lsblk'), `#!/bin/sh\necho '${JSON.stringify(tree)}'\n`, { mode: 0o755 });
    env.PATH = work + ':' + env.PATH;
  }
  if (device !== 'iphone') for (const d of ['Music', '.q2sync']) fs.rmSync(path.join(root, d), { recursive: true, force: true });
  const there = () => fs.readdirSync(path.join(root, 'Music'), { recursive: true }).filter(f => /\.\w+$/.test(f)).map(f => f.replace(/\\/g, '/')).sort();
  const record = () => JSON.parse(fs.readFileSync(path.join(root, '.q2sync', 'state.json'), 'utf8'));

  // aac: the option is set to it first. shows: what it must say before that.
  async function sync(c, { answers = [], aac, shows, stop, preview, shot } = {}) {
    const cfg = path.join(work, c, 'cfg');
    if (!fs.existsSync(cfg)) {
      fs.mkdirSync(cfg, { recursive: true });
      fs.writeFileSync(path.join(cfg, 'settings.json'), JSON.stringify({ source: lib(c), mirror: true, ytmAuto: false, allDrives: !letter.endsWith(':') || letter === device, usbFolder: 'Music', subFolder: 'Music', drive: letter }));
    }
    const before = libraryOf(c);
    const app = await _electron.launch({ executablePath: exe, args: [`--user-data-dir=${cfg}`, ...(process.getuid && process.getuid() === 0 ? ['--no-sandbox'] : [])], env });
    const page = await app.firstWindow();
    page.on('pageerror', e => { console.error(e); process.exit(1); });
    await page.waitForFunction(l => document.getElementById('driveSelect').value.startsWith(l) && !document.getElementById('syncBtn').disabled, letter, { timeout: 30000 });
    await page.waitForTimeout(500);
    if (shows !== undefined) assert.equal(await page.isChecked('#aac'), shows, 'the option as the device has it');
    if (aac !== undefined && await page.isChecked('#aac') !== aac) {
      if (!WIN) await page.click('#nav [data-view=options]');
      await page.locator('label.toggle:has(#aac)').click();
      if (shot) { await page.waitForTimeout(300); await page.screenshot({ path: path.join(shots, `aac-option-${device.replace(/\W/g, '')}.png`) }); }
      if (!WIN) await page.click('#nav [data-view=sync]');
    }
    await app.evaluate(({ dialog }, wanted) => { global.left = wanted; dialog.showMessageBox = async (_w, o) => { const a = global.left.shift(); console.log(o.message); return { response: a ? o.buttons.indexOf(a) : o.cancelId }; }; }, answers.slice());
    if (preview) {
      await page.click('#previewBtn');
      await page.waitForFunction(() => /^(Preview|Your)/.test(document.getElementById('status').textContent), null, { timeout: 30000 });
      console.log(await page.textContent('#status'));
      assert.match(await page.textContent('#status'), preview);
    }
    await page.click('#syncBtn');
    if (!WIN) for (const a of answers) { await page.waitForSelector('#sheet:not(.hidden)', { timeout: 30000 }); if (/^Replace/.test(a) && shot) await page.screenshot({ path: path.join(shots, 'aac-question.png') }); await page.click(`#sheetButtons >> text="${a}"`); }
    if (stop) { await page.waitForFunction(() => /^Copying [3-9]/.test(document.getElementById('actTitle').textContent), null, { timeout: 60000, polling: 20 }); await page.click('#stopBtn'); }
    await page.waitForFunction(() => ['Done', 'Up to date', 'Stopped'].includes(document.getElementById('actTitle').textContent) || document.getElementById('toast').classList.contains('error') || !document.getElementById('sheet').classList.contains('hidden'), null, { timeout: 90000 });
    await page.waitForTimeout(300);
    const r = { title: await page.textContent('#actTitle'), what: await page.textContent('#actFile'), toast: await page.textContent('#toastText'), details: await page.$$eval('#detailList li', l => l.slice(0, 6).map(x => x.textContent)) };
    if (shot) await page.screenshot({ path: path.join(shots, `aac-done-${device.replace(/\W/g, '')}.png`) });
    await page.waitForFunction(() => !document.getElementById('aac').disabled, null, { timeout: 10000 });
    if (aac !== undefined || shows !== undefined) assert.equal(await page.isChecked('#aac'), aac !== undefined ? aac : shows, 'the option after the sync');
    if (WIN) assert.equal(await app.evaluate(() => global.left.length), 0, 'every question was asked');
    await app.close();
    console.log(c, JSON.stringify(r));
    assert.deepEqual(libraryOf(c), before, 'the library must not change');
    assert.deepEqual(fs.readdirSync(temp).filter(n => n.startsWith('q2sync-aac')), [], 'nothing left on this computer');
    return r;
  }

  const songs = ['a', 'b', 'c', 'd', 'e', 'f'].map(n => `Björk/${n}`);
  const long = title => makeFlac({ seconds: 20, cover: true, title });      // each its own song: the same one twice would be asked about
  for (const c of ['one', 'two']) {
    for (const s of songs) put(c, `${s}.flac`, long(s));
    for (const n of ['edit', 'del']) put(c, `${n}.flac`, makeFlac({ seconds: 2, title: n }));
    put(c, 'two.flac', makeFlac({ seconds: 1 })); put(c, 'two.m4a', Buffer.alloc(900, 1)); put(c, 'x.mp3', Buffer.alloc(800, 1));
    put(c, 'list.m3u8', 'Björk/a.flac\nx.mp3\n');
  }
  const plain = ['list.m3u8', 'two.flac', 'two.m4a', 'x.mp3'];
  const all = ext => [...songs, 'edit', 'del'].map(s => `${s}.${ext}`).concat(plain).sort();
  const first = device === 'iphone' || letter === 'android:' ? [] : ['Use this one'];

  assert.equal((await sync('one', { answers: first, shows: false })).title, 'Done');
  assert.deepEqual(there(), all('flac'));
  assert.equal(record().v, 1);

  // On: stopped midway, every song is there once, in one form or the other
  await sync('one', { aac: true, answers: ['Replace them'], preview: /9 files to copy .*8 converted to AAC/, stop: true, shot: true });
  assert.deepEqual(there().map(f => f.replace('.m4a', '.flac')).sort(), all('flac').map(f => f.replace('.m4a', '.flac')).sort());
  if (there().some(f => /^(Björk.*|edit|del)\.flac$/.test(f))) await sync('one', { shows: true, answers: ['Replace them'] });
  assert.deepEqual(there(), all('m4a'));
  assert.equal(record().v, 2);
  assert.ok(fs.readFileSync(path.join(root, 'Music', songs[0] + '.m4a')).includes('covr'));
  assert.equal(fs.readFileSync(path.join(root, 'Music', 'list.m3u8'), 'utf8'), 'Björk/a.m4a\nx.mp3\n');

  // Nothing again, on either computer; the other one finds it on
  for (const c of ['one', 'two', 'one']) assert.equal((await sync(c, { shows: true })).title, 'Up to date');

  put('two', 'edit.flac', makeFlac({ seconds: 4 }), T + 7000);
  assert.equal((await sync('two')).what, 'Copied 1 file');
  const edited = fs.statSync(path.join(root, 'Music/edit.m4a')).size;
  assert.equal((await sync('one')).title, 'Up to date');
  assert.equal(fs.statSync(path.join(root, 'Music/edit.m4a')).size, edited, 'an older library must not undo the newer song');
  fs.rmSync(path.join(lib('two'), 'del.flac'));
  assert.equal((await sync('two', { answers: ['Remove them'] })).what, 'Removed 1 file');
  await sync('one', { answers: ['Leave them off'] });

  // Off: the FLACs come back. The removed song stays off, and the newer one waits for the computer that has it
  await sync('one', { aac: false, answers: ['Replace them'] });
  const back = all('flac').filter(f => f !== 'del.flac');
  assert.deepEqual(there(), back.map(f => (f === 'edit.flac' ? 'edit.m4a' : f)).sort());
  await sync('two', { shows: false, answers: ['Replace them'] });
  assert.deepEqual(there(), back);
  assert.deepEqual(fs.readFileSync(path.join(root, 'Music', songs[0] + '.flac')), long(songs[0]));
  assert.equal(record().v, 1);
  for (const c of ['one', 'two']) assert.equal((await sync(c, { shows: false })).title, 'Up to date');

  if (device === 'iphone') {      // the app took the FLACs into its library: turning it on doesn't send them all again
    for (const s of songs) fs.rmSync(path.join(root, 'Music', s + '.flac'));
    await sync('two', { aac: true, answers: ['Replace them'] });
    assert.deepEqual(there(), ['edit.m4a', ...plain].sort());
  }
  console.log('OK', device);
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
