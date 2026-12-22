// Copies songs to a pretend Android phone through GNOME's own MTP program (test/fake-mtp.c stands in for the cable and
// the phone), counts what GNOME asks the phone for, and checks replacing, stopping and reading them back.
//   sudo apt install gvfs-backends gvfs-fuse libmtp-dev; dbus-run-session node test/gvfs-phone.js [Q2 SYNC'S FOLDER, to compare another version]
'use strict';
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const app = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const compare = !!process.argv[2];
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'q2gvfs-')), at = (...p) => path.join(work, ...p);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ARTISTS = 150, SONGS = 12, MB = Number(process.env.SONG_MB) || 10;
const env = { ...process.env, XDG_RUNTIME_DIR: at('run'), HOME: at('home'), FAKE_STORE: at('store'), FAKE_LOG: at('log'), LC_ALL: 'C.UTF-8',
  FAKE_US: process.env.FAKE_US || '1000', FAKE_MBS: process.env.FAKE_MBS || '35' };
Object.assign(process.env, env, { Q2SYNC_STOP_MS: '1000', Q2SYNC_GVFS: at('run/gvfs') });

(async () => {
  for (const d of ['run/gvfs', 'home', 'songs', ...Array.from({ length: ARTISTS }, (_, i) => `store/Music/Artist ${i}/Album`)]) fs.mkdirSync(at(d), { recursive: true });
  fs.chmodSync(at('run'), 0o700);
  fs.writeFileSync(at('log'), '');
  const lib = '/usr/lib/x86_64-linux-gnu/';
  execFileSync('gcc', ['-shared', '-fPIC', '-w', '-o', at('phone.so'), path.join(__dirname, 'fake-mtp.c'), '-lmtp', `${lib}libglib-2.0.so.0`, `${lib}libgobject-2.0.so.0`]);
  const gvfs = ['/usr/libexec/', '/usr/lib/gvfs/'].find(d => fs.existsSync(d + 'gvfsd-mtp'));
  const daemons = [spawn(gvfs + 'gvfsd', { env: { ...env, LD_PRELOAD: at('phone.so') }, stdio: 'ignore' })];
  await sleep(1000);
  daemons.push(spawn(gvfs + 'gvfsd-fuse', [at('run/gvfs'), '-f'], { env, stdio: 'ignore' }));
  await sleep(1000);
  let files;
  try {
    execFileSync('gio', ['mount', 'mtp://OnePlus_GM1911_1a2b3c/'], { env, stdio: 'ignore', timeout: 20000 });
    const android = require(path.join(app, 'android')), { copyAll } = require(path.join(app, 'copy'));
    const [d] = await android.listDrives('');
    assert.equal(d.mounted, true, d.problem);
    files = await android.open(d);
    const songs = Array.from({ length: SONGS }, (_, i) => {
      const src = at('songs', `${i}.flac`);
      fs.writeFileSync(src, Buffer.alloc(MB << 20, i + 1));
      return { src, dst: android.join(d.root, `Music/Artist ${i % 4 ? 3 : 150 + i}/Álbum’s & "${i % 4 ? 1 : i}"/0${i} – canción.flac`), size: MB << 20, mtime: new Date(), rel: `${i}` };
    });
    // As main.js: first reads what's there
    for (const dirs = [android.join(d.root, 'Music')]; dirs.length;) { const dir = dirs.pop(); for (const f of await files.list(dir)) if (f.dir) dirs.push(path.join(dir, f.name)); }
    const real = c => c.dst.replace(d.root, env.FAKE_STORE);
    const copy = async (list, job = {}) => {
      const errors = [], done = [];
      let bytes = 0;
      fs.writeFileSync(at('log'), '');
      const t = Date.now();
      await copyAll({ files, root: d.root, list, part: '.q2part', job, onFile() { }, onBytes(n) { bytes += n; },
        async onDone(c) { done.push(c); if (files.time) await files.time(c.dst); }, onError(c, e) { errors.push(e.message); } });
      const log = fs.readFileSync(at('log'), 'utf8').trim().split('\n');
      return { done: done.length, errors, bytes, secs: (Date.now() - t) / 1000, roots: log.filter(l => l.endsWith('from the top')).length, looked: log.reduce((n, l) => n + (l === 'look' ? 1 : l.startsWith('search ') ? parseInt(l.slice(7), 10) : 0), 0) };
    };
    const r = await copy(songs);
    assert.deepEqual([r.done, r.errors, r.bytes], [SONGS, [], SONGS * MB << 20]);
    for (const c of songs) assert.ok(fs.readFileSync(real(c)).equals(fs.readFileSync(c.src)));
    console.log(`${SONGS} songs of ${MB} MB in ${r.secs.toFixed(1)} s (${(SONGS * MB / r.secs).toFixed(1)} MB/s; the cable alone ${env.FAKE_MBS}). GNOME searched the phone ${(r.roots / SONGS).toFixed(1)} times and looked at ${Math.round(r.looked / SONGS)} files per song.`);
    if (compare) return;
    assert.ok(r.roots <= SONGS * 2.6, 'too many searches');

    fs.writeFileSync(songs[1].src, Buffer.alloc(MB << 20, 99));       // replaced
    const again = await copy([songs[1]]);
    assert.deepEqual([again.done, again.errors], [1, []]);
    assert.ok(fs.readFileSync(real(songs[1])).equals(fs.readFileSync(songs[1].src)));

    const last = {}, two = songs.slice(5, 7).map(c => ({ ...c, dst: c.dst.replace('.flac', ' 3.flac') }));       // Stop lets the song finish
    setTimeout(() => { last.cancelled = true; last.stream.destroy(new Error('Stopped')); }, 200);
    const finished = await copy(two, last);
    assert.deepEqual([finished.done, finished.errors, fs.statSync(real(two[0])).size, fs.existsSync(real(two[1]))], [1, [], MB << 20, false]);

    const dst = songs[2].dst.replace('.flac', ' 2.flac');       // one that hangs is cut: nothing half copied stays
    const long = at('songs', 'long.flac'), size = 200 << 20, job = {};
    fs.writeFileSync(long, Buffer.alloc(size, 5));
    let midway;
    setTimeout(() => { midway = fs.existsSync(real({ dst })); job.cancelled = true; job.stream.destroy(new Error('Stopped')); }, 2500);
    const stopped = await copy([{ ...songs[2], src: long, size, dst }], job);
    assert.deepEqual([stopped.done, midway], [0, true]);
    await sleep(8000);
    console.log(`Stopped midway: ${fs.existsSync(real({ dst })) ? 'the phone has all of it' : 'nothing stays on the phone'}`);
    assert.ok(!fs.existsSync(real({ dst })) || fs.statSync(real({ dst })).size === size, 'half a song stayed');

    const list = await files.list(path.dirname(songs[1].dst));
    assert.ok(list.every(f => f.file && f.size === MB << 20 && f.mtimeMs > Date.now() - 600000), JSON.stringify(list));
    console.log('OK');
  } finally {
    if (files) files.close();
    try { execFileSync('fusermount3', ['-uz', at('run/gvfs')], { stdio: 'ignore' }); } catch { }
    for (const c of daemons) c.kill();
    await sleep(500);
    fs.rmSync(work, { recursive: true, force: true });
  }
})().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
