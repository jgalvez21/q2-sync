// Q2 Sync itself with a pretend Android phone: syncs, conflicts, unplugged, charging mode, and an iPhone at once.
//   node test/android-app.js APP SCREENSHOTS_DIR [wpd|mtp]     (wpd: Windows' way, on Linux too; mtp: Linux straight to the phone)
'use strict';
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron } = require('playwright-core');
const { start } = require('./fake-iphone');

const [exe, shots, way] = process.argv.slice(2);
const wpd = way === 'wpd' || process.platform === 'win32';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'q2android-'));
const T = Date.parse('2026-12-01T10:00:00Z') / 1000;
const lib = c => path.join(work, c, 'lib');
const put = (c, rel, size, t = T) => { const p = path.join(lib(c), rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, Buffer.alloc(size, 1)); fs.utimesSync(p, t, t); };

(async () => {
  fs.mkdirSync(shots, { recursive: true });
  const phone = path.join(work, 'gvfs', 'mtp:host=OnePlus_GM1917_1a2b'.replace(':', process.platform === 'win32' ? '_' : ':')), store = path.join(phone, 'Internal shared storage');
  fs.mkdirSync(store, { recursive: true });
  const iphone = await start(path.join(work, 'iphone'));
  const env = { ...process.env, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', Q2SYNC_GVFS: path.dirname(phone), FAKE_PHONE: phone, FAKE_DELAY: '20', ...(wpd ? { Q2SYNC_WPD: path.join(__dirname, 'fake-wpd.js') } : way === 'mtp' ? { Q2SYNC_MTP: path.join(work, 'mtp') } : {}) };
  if (way === 'mtp') {
    const fake = require('child_process').spawn('python3', [path.join(__dirname, 'fake-phone.py'), env.Q2SYNC_MTP, store], { env: { ...process.env, FAKE_MBS: '40' }, stdio: ['ignore', 'pipe', 'inherit'] });
    process.on('exit', () => fake.kill());
    await new Promise(r => fake.stdout.once('data', r));
  }
  const has = rel => { try { return fs.statSync(path.join(store, 'Music', rel)).size; } catch { return null; } };

  async function open(c, extra) {
    const cfg = path.join(work, c, 'cfg');
    if (!fs.existsSync(cfg)) {
      fs.mkdirSync(cfg, { recursive: true });
      fs.writeFileSync(path.join(cfg, 'settings.json'), JSON.stringify({ source: lib(c), mirror: true, ytmAuto: false }));
    }
    const app = await _electron.launch({ executablePath: exe, args: [`--user-data-dir=${cfg}`], env: { ...env, ...extra } });
    const page = await app.firstWindow();
    page.on('pageerror', e => { console.error(e); process.exit(1); });
    await page.waitForFunction(() => document.getElementById('driveSelect').value.startsWith('android:'), null, { timeout: 30000 });
    return { app, page };
  }
  const ended = page => page.waitForFunction(() => ['Done', 'Up to date', 'Stopped'].includes(document.getElementById('actTitle').textContent) || document.getElementById('toast').classList.contains('error'), null, { timeout: 60000 });
  async function sync(c, answers = [], during, extra) {
    const { app, page } = await open(c, extra);
    await app.evaluate(({ dialog }, wanted) => { dialog.showMessageBox = async (_w, o) => ({ response: o.buttons.indexOf(wanted.shift()) }); }, answers.slice());
    await page.click('#syncBtn');
    if (process.platform === 'linux') for (const a of answers) { await page.waitForSelector('#sheet:not(.hidden)', { timeout: 30000 }); await page.click(`#sheetButtons >> text="${a}"`); }
    if (during) await during(page);
    await ended(page);
    await page.waitForTimeout(300);
    const r = { title: await page.textContent('#actTitle'), what: await page.textContent('#actFile'), status: await page.textContent('#status'), toast: await page.textContent('#toastText') };
    await page.screenshot({ path: path.join(shots, 'android.png') });
    await app.close();
    console.log(c, JSON.stringify(r));
    return r;
  }

  for (const c of ['one', 'two']) for (const n of ['both', 'edit', 'del']) put(c, `Björk/${n}.mp3`, 1000);
  fs.mkdirSync(path.join(store, 'Music', 'Empty'), { recursive: true });
  fs.writeFileSync(path.join(store, 'Music', '.nomedia'), '');
  const first = await sync('one');
  assert.deepEqual([first.what, first.status], ['Copied 3 files', 'You can unplug the phone now.']);
  assert.equal(has('Björk/both.mp3'), 1000);
  assert.equal((await sync('one')).title, 'Up to date');
  assert.equal((await sync('two')).title, 'Up to date');
  put('two', 'Björk/edit.mp3', 1500, T + 7000);
  assert.equal((await sync('two')).what, 'Copied 1 file');
  assert.equal((await sync('one')).title, 'Up to date');
  assert.equal(has('Björk/edit.mp3'), 1500, 'an older library must not undo the newer song');
  fs.rmSync(path.join(lib('two'), 'Björk/del.mp3'));
  assert.equal((await sync('two', ['Remove them'])).what, 'Removed 1 file');
  await sync('one', ['Leave them off']);
  assert.equal(has('Björk/del.mp3'), null);

  // Stopped halfway; then an iPhone at the same time
  for (let i = 0; i < 3; i++) put('one', `big/${i}.flac`, 12 << 20);
  if (wpd) {
    const cut = await sync('one', [], async page => { await page.waitForFunction(() => /Copying/.test(document.getElementById('actTitle').textContent)); await page.click('#stopBtn'); });
    assert.equal(cut.title, 'Stopped');
  }
  await sync('one', [], async page => {
    await page.selectOption('#driveSelect', { index: 0 }, { force: true });      // the iPhone comes first
    await page.click('#syncBtn');
    await ended(page);
    assert.match(await page.textContent('#actFile'), /^Copied \d+ files/);
    await page.screenshot({ path: path.join(shots, 'android-and-iphone.png') });
    await page.selectOption('#driveSelect', { index: 1 }, { force: true });
  }, { USBMUXD_SOCKET_ADDRESS: iphone.address });
  for (let i = 0; i < 3; i++) assert.deepEqual([has(`big/${i}.flac`), fs.statSync(path.join(iphone.documents, `Music/big/${i}.flac`)).size], [12 << 20, 12 << 20]);
  assert.deepEqual(fs.readdirSync(path.join(store, 'Music/big')).length, 3);
  assert.ok(fs.existsSync(path.join(store, 'Music/Empty')) && fs.existsSync(path.join(store, 'Music/.nomedia')));

  // Closed during a copy: the song gets to its end, the record is kept, and opening it again goes on
  if (way === 'mtp') {
    for (let i = 0; i < 6; i++) put('one', `closed/${i}.flac`, 12 << 20);
    const { app, page } = await open('one');
    await page.click('#syncBtn');
    await page.waitForFunction(() => /Copying/.test(document.getElementById('actTitle').textContent), null, { timeout: 30000 });
    const gone = new Promise(r => app.process().on('exit', r));
    await page.evaluate(() => window.close());
    await gone;
    const there = fs.readdirSync(path.join(store, 'Music/closed'));
    console.log('closed after', there.length, 'of 6');
    assert.ok(there.length && there.length < 6);
    for (const n of there) assert.equal(has(`closed/${n}`), 12 << 20);
    const rec = fs.readdirSync(path.join(store, '.q2sync')).map(n => fs.readFileSync(path.join(store, '.q2sync', n), 'utf8')).join();
    for (const n of there) assert.ok(rec.includes(n), `${n} isn’t in the record`);
    assert.equal((await sync('one')).what, `Copied ${6 - there.length} file${there.length === 5 ? '' : 's'}`);
  }

  // Charging mode: says what to do, and goes on by itself when it changes
  const away = path.join(work, 'away');
  fs.renameSync(store, away);
  const { app, page } = await open('one');
  assert.match(await page.textContent('#deviceSub'), /choose File transfer/);
  await page.screenshot({ path: path.join(shots, 'android-charging.png') });
  fs.renameSync(away, store);
  await page.waitForFunction(() => !document.getElementById('syncBtn').disabled, null, { timeout: 15000 });
  // An error stays in the window, and can be copied
  fs.renameSync(lib('one'), lib('one') + '-gone');
  await page.click('#syncBtn');
  await page.waitForFunction(() => /^Couldn’t sync/.test(document.getElementById('actTitle').textContent), null, { timeout: 15000 });
  assert.match(await page.textContent('#detailList .warn'), /Music folder not found/);
  await page.screenshot({ path: path.join(shots, 'android-error.png') });
  await page.click('#copyReport');
  await page.waitForFunction(() => /copied/.test(document.getElementById('toastText').textContent), null, { timeout: 5000 });
  const report = await app.evaluate(({ clipboard }) => clipboard.readText());
  assert.match(report, /^Q2 Sync \d[^]*Couldn’t sync[^]*Music folder not found/);
  await app.close();
  console.log('OK');
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
