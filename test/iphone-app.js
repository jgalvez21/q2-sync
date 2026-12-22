// Q2 Sync itself with the pretend iPhone: syncs, conflicts between two computers, locked and unplugged.
//   node test/iphone-app.js APP SCREENSHOTS_DIR
'use strict';
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron } = require('playwright-core');
const { start } = require('./fake-iphone');

const [exe, shots] = process.argv.slice(2);
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'q2phone-'));
const T = Date.parse('2026-12-01T10:00:00Z') / 1000;
const lib = c => path.join(work, c, 'lib');
const put = (c, rel, size, t = T) => { const p = path.join(lib(c), rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, Buffer.alloc(size, 1)); fs.utimesSync(p, t, t); };

(async () => {
  fs.mkdirSync(shots, { recursive: true });
  const phone = await start(path.join(work, 'phone'));
  const has = rel => { try { return fs.statSync(path.join(phone.documents, 'Music', rel)).size; } catch { return null; } };
  const own = ['library.db', 'Inbox', 'Music/Empty'];       // One Player's own things: never touched
  fs.writeFileSync(path.join(phone.documents, own[0]), 'x');
  for (const d of own.slice(1)) fs.mkdirSync(path.join(phone.documents, d), { recursive: true });

  async function open(c) {
    const cfg = path.join(work, c, 'cfg');
    if (!fs.existsSync(cfg)) {
      fs.mkdirSync(cfg, { recursive: true });
      fs.writeFileSync(path.join(cfg, 'settings.json'), JSON.stringify({ source: lib(c), subFolder: 'Other', mirror: true, ytmAuto: false }));
    }
    const app = await _electron.launch({ executablePath: exe, args: [`--user-data-dir=${cfg}`], env: { ...process.env, USBMUXD_SOCKET_ADDRESS: phone.address } });
    const page = await app.firstWindow();
    page.on('pageerror', e => { console.error(e); process.exit(1); });
    await page.waitForFunction(() => document.getElementById('driveSelect').value.startsWith('iphone:'), null, { timeout: 30000 });
    return { app, page };
  }
  async function sync(c, answers = [], during) {
    const { app, page } = await open(c);
    const native = process.platform !== 'linux', asked = [];
    if (native) {
      await app.evaluate(({ dialog }, wanted) => {
        global.asked = [];
        dialog.showMessageBox = async (_w, o) => { global.asked.push(o.message); return { response: o.buttons.indexOf(wanted.shift()) }; };
      }, answers.slice());
    }
    await page.click('#syncBtn');
    if (!native) {
      for (const a of answers) {
        await page.waitForSelector('#sheet:not(.hidden)', { timeout: 30000 });
        asked.push(await page.textContent('#sheetTitle'));
        await page.screenshot({ path: path.join(shots, 'iphone-question.png') });
        await page.click(`#sheetButtons >> text="${a}"`);
      }
    }
    if (during) await during(page);
    await page.waitForFunction(() => ['Done', 'Up to date', 'Stopped'].includes(document.getElementById('actTitle').textContent) || document.getElementById('toast').classList.contains('error'), null, { timeout: 60000 });
    await page.waitForTimeout(500);
    const r = { title: await page.textContent('#actTitle'), what: await page.textContent('#actFile'), toast: await page.textContent('#toastText'), asked: native ? await app.evaluate(() => global.asked) : asked };
    await page.screenshot({ path: path.join(shots, `iphone-${c}.png`) });
    await app.close();
    console.log(c, JSON.stringify(r));
    assert.equal(r.asked.length, answers.length, 'questions asked');
    return r;
  }

  for (const c of ['one', 'two']) for (const n of ['both', 'edit', 'Live?/del']) put(c, `Björk/${n}.mp3`.replace('?', process.platform === 'win32' ? '_' : '?'), 1000);
  put('one', 'only-one.mp3', 500);
  put('one', 'notes.txt', 5);

  assert.equal((await sync('one')).title, 'Done');
  assert.deepEqual([has('Björk/both.mp3'), has('Björk/Live_/del.mp3'), has('notes.txt')], [1000, 1000, null]);
  await sync('two', ['Keep them']);
  assert.equal((await sync('two')).title, 'Up to date');

  put('two', 'Björk/edit.mp3', 1500, T + 7000);
  await sync('two');
  await sync('one');
  assert.equal(has('Björk/edit.mp3'), 1500, 'an older library must not undo the newer song');

  fs.rmSync(path.join(lib('two'), 'Björk', process.platform === 'win32' ? 'Live_' : 'Live?'), { recursive: true });
  await sync('two', ['Remove them']);
  assert.equal(fs.existsSync(path.join(phone.documents, 'Music/Björk/Live_')), false);
  await sync('one', ['Leave them off']);
  assert.equal(has('Björk/Live_/del.mp3'), null);

  // Unplugged in the middle, then plugged back in
  for (let i = 0; i < 6; i++) put('one', `big/${i}.flac`, 4 << 20);
  phone.options.written = 0; phone.options.unplugAfter = 10 << 20;
  const cut = await sync('one');
  assert.equal(cut.title, 'Stopped');
  assert.match(cut.what, /1 problem/);
  phone.plug();
  assert.equal((await sync('one')).title, 'Done');
  for (let i = 0; i < 6; i++) assert.equal(has(`big/${i}.flac`), 4 << 20);
  assert.deepEqual(fs.readdirSync(path.join(phone.documents, 'Music/big')).filter(n => n.endsWith('.q2part')), []);

  // Another device plugged in while this one syncs: it's listed right away, and both sync at once
  for (let i = 0; i < 4; i++) put('one', `slow/${i}.flac`, 4 << 20);
  phone.options.delay = 400;
  const second = path.join(work, 'second');
  fs.mkdirSync(path.join(second, 'Documents'), { recursive: true });
  const both = await sync('one', [], async page => {
    phone.options.second = second;
    await page.waitForFunction(() => document.querySelectorAll('#driveSelect option').length === 2, null, { timeout: 7000 });
    const choose = async letter => {
      if (process.platform === 'linux') await page.click(`.card-item[data-letter="${letter}"]`); else await page.selectOption('#driveSelect', letter);
      return page.evaluate(() => ({ busy: !document.getElementById('stopBtn').classList.contains('hidden'), title: document.getElementById('actTitle').textContent }));
    };
    const [first, other] = await page.evaluate(() => [...document.querySelectorAll('#driveSelect option')].map(o => o.value));
    assert.equal((await choose(other)).busy, false);
    await page.click('#syncBtn');
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(shots, 'iphone-both.png') });
    assert.deepEqual([(await choose(first)).busy, (await choose(other)).busy], [true, true], 'both syncing');
    await page.click('#stopBtn');       // stops only this one
    await page.waitForFunction(() => document.getElementById('actTitle').textContent === 'Stopped', null, { timeout: 15000 });
    phone.options.delay = 0;
    await page.click('#syncBtn');
    await page.waitForFunction(() => document.getElementById('actTitle').textContent === 'Done', null, { timeout: 30000 });
    await choose(first);
  });
  assert.equal(both.what, 'Copied 4 files');
  assert.equal(fs.statSync(path.join(second, 'Documents/Music/slow/3.flac')).size, 4 << 20);
  assert.equal(has('slow/3.flac'), 4 << 20);
  phone.options.second = null;

  // One Player may move what it scans into its library: that isn't copied again, unless asked
  fs.rmSync(path.join(phone.documents, 'Music/slow'), { recursive: true });
  assert.equal((await sync('one')).title, 'Up to date');
  put('one', 'slow/0.flac', 1000, T + 99999);
  assert.equal((await sync('one')).what, 'Copied 1 file');

  // Locked: says so, and comes back by itself
  phone.options.locked = true;
  const { app, page } = await open('one');
  assert.equal(await page.textContent('#deviceSub'), 'Unlock the iPhone to continue.');
  assert.equal(await page.isDisabled('#syncBtn'), true);
  await page.screenshot({ path: path.join(shots, 'iphone-locked.png') });
  phone.options.locked = false;
  await page.waitForFunction(() => !document.getElementById('syncBtn').disabled, null, { timeout: 15000 });
  assert.equal(await page.textContent('#deviceSub'), 'Music goes to One Player');
  assert.equal(await page.inputValue('#subFolder'), 'Music');
  if (process.platform === 'linux') await page.click('#nav [data-view=options]');
  await page.screenshot({ path: path.join(shots, 'iphone-options.png') });
  await app.close();

  for (const f of own) assert.ok(fs.existsSync(path.join(phone.documents, f)), `${f} was removed`);
  phone.stop();
  console.log('OK');
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
