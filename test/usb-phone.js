// Run by test/usb-phone.sh: copies through GNOME and straight to the phone, compares, and checks GNOME gets it back.
'use strict';
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const STORE = '/tmp/phone-store', SONGS = 9, OTHERS = 300, MB = 10;
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'q2usb-')), at = (...p) => path.join(work, ...p);
const sleep = ms => new Promise(r => setTimeout(r, ms));
Object.assign(process.env, { XDG_RUNTIME_DIR: at('run'), HOME: at('home'), LC_ALL: 'C.UTF-8', Q2SYNC_GVFS: at('run/gvfs') });
for (const d of ['run/gvfs', 'home/.cache', 'songs']) fs.mkdirSync(at(d), { recursive: true });
fs.chmodSync(at('run'), 0o700);
for (let i = 0; i < OTHERS; i++) fs.mkdirSync(path.join(STORE, `Music/Artist ${i}`), { recursive: true });
const android = require('../android'), { copyAll } = require('../copy');

(async () => {
  const daemons = [spawn('/usr/libexec/gvfsd', { stdio: 'ignore' })];
  await sleep(1000);
  daemons.push(spawn('/usr/libexec/gvfsd-fuse', [at('run/gvfs'), '-f'], { stdio: 'ignore' }));
  await sleep(1000);
  const [usb] = android.onUsb();
  assert.equal(usb.serial, '1a2b3c4d');
  const id = execFileSync('udevadm', ['info', '-q', 'property', '--property=ID_SERIAL', '--value', '/dev/bus/usb/' + ['busnum', 'devnum'].map(f => { const d = fs.readdirSync('/sys/bus/usb/devices').find(x => { try { return fs.readFileSync(`/sys/bus/usb/devices/${x}/serial`, 'utf8').trim() === usb.serial; } catch { return false; } }); return fs.readFileSync(`/sys/bus/usb/devices/${d}/${f}`, 'utf8').trim().padStart(3, '0'); }).join('/')], { encoding: 'utf8' }).trim();
  const mount = () => execFileSync('gio', ['mount', `mtp://${id}/`], { stdio: 'inherit', timeout: 60000 });
  mount();
  const songs = Array.from({ length: SONGS }, (_, i) => { const src = at('songs', `${i}.flac`), data = Buffer.alloc((MB << 20) - (i % 3 ? i : 12), i + 1); fs.writeFileSync(src, data); return { src, size: data.length, mtime: new Date() }; });
  const drive = async () => { const [d] = await android.listDrives(''); assert.equal(d.mounted, true, d.problem); return d; };
  const copy = async (files, d, album) => {
    const list = songs.map((s, i) => ({ ...s, dst: android.join(d.root, `Music/Artist 7/${album}/0${i} – canción.flac`) })), errors = [];
    await files.list(android.join(d.root, 'Music'));
    let bytes = 0, done = 0;
    const t = Date.now();
    await copyAll({ files, root: d.root, list, part: '.q2part', job: {}, onFile() { }, onBytes(n) { bytes += n; }, onDone() { done++; }, onError(c, e) { errors.push(e.message); } });
    const secs = (Date.now() - t) / 1000;
    assert.deepEqual([errors, done, bytes], [[], SONGS, songs.reduce((n, s) => n + s.size, 0)]);
    for (const [i, c] of list.entries()) assert.ok(fs.readFileSync(c.dst.replace(d.root, STORE)).equals(fs.readFileSync(songs[i].src)), c.dst);
    return `${secs.toFixed(1)} s, ${(bytes / 1e6 / secs).toFixed(1)} MB/s`;
  };
  try {
    let d = await drive();
    const slow = await android.open({ ...d, serial: '' });
    console.log('Through GNOME:', await copy(slow, d, 'GNOME'));
    slow.close();
    const resets = () => (execFileSync('dmesg', { encoding: 'utf8', maxBuffer: 1 << 26 }).match(/reset \S+ USB device/g) || []).length, before = resets();
    const t = Date.now(), files = await android.open(d);
    console.log(`Taking the phone from GNOME: ${Date.now() - t} ms`);
    assert.ok(!fs.existsSync(d.dir), 'it went through GNOME');
    assert.equal(resets(), before, 'the phone’s USB was reset');
    console.log('Straight:', await copy(files, d, 'Álbum'));
    const card = require('../card'), state = await card.load(d.root, files);
    card.noteCopied(state, 'music/é.mp3', { size: 1, mtimeMs: 5 }, 'me');
    await card.save(d.root, state, files); await card.save(d.root, state, files);
    await files.remove(android.join(d.root, 'Music/Artist 7/Álbum/00 – canción.flac'));
    files.close();
    for (let i = 0; i < 40 && !fs.existsSync(d.dir); i++) await sleep(500);
    assert.ok(fs.existsSync(d.dir), 'GNOME didn’t get the phone back');
    await sleep(500);
    d = await drive();
    const again = await android.open({ ...d, serial: '' });
    assert.equal((await again.list(android.join(d.root, 'Music/Artist 7/Álbum'))).length, SONGS - 1);
    assert.equal((await card.load(d.root, again)).files['music/é.mp3'].by, 'me');
    again.close();
    const last = await android.open(d);         // a second time
    assert.ok(!fs.existsSync(d.dir));
    last.close();
    await android.returned();
    // GNOME doesn't have it: opened by itself, first by asking GNOME and then without it
    for (const without of [false, true]) {
      execFileSync('pkill', ['gvfsd-mtp']);
      for (let i = 0; i < 20 && fs.existsSync(d.dir); i++) await sleep(250);
      if (without) for (const c of daemons.splice(0).reverse()) c.kill();
      if (without) await sleep(1000);
      let e, t = Date.now();
      do { await sleep(500); [e] = await android.listDrives(''); } while (!e.mounted && Date.now() - t < 60000);
      console.log(without ? 'Without GNOME:' : 'GNOME asked to open it:', Date.now() - t, 'ms');
      assert.deepEqual([e.mounted, e.letter, e.root], [true, d.letter, d.root], e.problem);
      if (without) { const f = await android.open(e); assert.equal((await f.list(android.join(e.root, 'Music/Artist 7/Álbum'))).length, SONGS - 1); f.close(); await android.returned(); }
    }
    console.log('OK');
  } finally { for (const c of daemons) c.kill(); }
})().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
