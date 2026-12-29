// Q2 Sync itself on Windows with a real exFAT drive: a sync, a second computer's sync, conflicts and
// q2-ytmusic's install. For GitHub's Windows machines (.github/workflows/release.yml):
//   node test/windows-card.js APP.exe E: SCREENSHOTS_DIR      (E: is emptied: use a virtual disk)
'use strict';
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron } = require('playwright-core');

const [exe, letter, shots] = process.argv.slice(2);
const root = letter + '\\';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'q2sync-'));
const T = Date.parse('2026-12-01T10:00:00Z') / 1000;
const lib = c => path.join(work, c, 'lib');
const put = (c, rel, size, t = T) => { const p = path.join(lib(c), rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, Buffer.alloc(size, path.basename(rel))); fs.utimesSync(p, t, t); };
const onCard = rel => { try { return fs.statSync(path.join(root, 'Music', rel)).size; } catch { return null; } };

async function open(c) {
  const cfg = path.join(work, c, 'cfg');
  if (!fs.existsSync(cfg)) {
    fs.mkdirSync(cfg, { recursive: true });
    fs.writeFileSync(path.join(cfg, 'settings.json'), JSON.stringify({ source: lib(c), subFolder: 'Music', mirror: true, allDrives: true, drive: letter, ytmAuto: false }));
  }
  const app = await _electron.launch({ executablePath: exe, args: [`--user-data-dir=${cfg}`] });
  const page = await app.firstWindow();
  page.on('pageerror', e => { console.error(e); process.exit(1); });
  await page.waitForFunction(l => document.getElementById('driveSelect').value === l, letter, { timeout: 30000 });
  return { app, page };
}

// Syncs as computer c, answering each question (a native box here) with the button named in answers.
async function sync(c, answers = []) {
  const { app, page } = await open(c);
  await app.evaluate(({ dialog }, wanted) => {
    global.asked = [];
    dialog.showMessageBox = async (_w, o) => { global.asked.push(o.message); return { response: o.buttons.indexOf(wanted.shift()) }; };
  }, answers.slice());
  await page.click('#syncBtn');
  await page.waitForFunction(() => ['Done', 'Up to date'].includes(document.getElementById('actTitle').textContent) || document.getElementById('toast').classList.contains('error'), null, { timeout: 30000 });
  await page.waitForTimeout(500);
  const r = { title: await page.textContent('#actTitle'), what: await page.textContent('#actFile'), toast: await page.textContent('#toastText'), asked: await app.evaluate(() => global.asked) };
  await page.screenshot({ path: path.join(shots, `sync-${c}.png`) });
  await app.close();
  console.log(c, JSON.stringify(r));
  assert.equal(r.asked.length, answers.length, 'questions asked');
  return r;
}

(async () => {
  fs.mkdirSync(shots, { recursive: true });
  for (const c of ['one', 'two']) for (const n of ['both', 'edit', 'del']) put(c, `Björk/${n}.mp3`, 1000);
  put('one', 'only-one.mp3', 500);

  assert.equal((await sync('one', ['Use this one'])).title, 'Done');      // a virtual disk isn't removable: asked, once
  assert.equal(onCard('Björk/both.mp3'), 1000);
  await sync('two', ['Keep them']);
  assert.equal(onCard('only-one.mp3'), 500);
  assert.equal((await sync('two')).title, 'Up to date');

  put('two', 'Björk/edit.mp3', 1500, T + 7000);
  await sync('two');
  await sync('one');
  assert.equal(onCard('Björk/edit.mp3'), 1500, 'an older library must not undo the newer song');

  fs.rmSync(path.join(lib('two'), 'Björk/del.mp3'));
  await sync('two', ['Remove them']);
  assert.equal(onCard('Björk/del.mp3'), null);
  await sync('one', ['Leave them off']);
  assert.equal(onCard('Björk/del.mp3'), null);

  const { app, page } = await open('one');
  await page.click('#ytmInstallBtn');
  await page.waitForFunction(() => document.getElementById('ytmInstallBtn').classList.contains('hidden'), null, { timeout: 30000 });
  assert.ok(fs.existsSync(path.join(root, '.ytmusic', 'q2-ytmusic')));
  // The rest of Install downloads YouTube's player, which may refuse GitHub's machines: only reported.
  await page.waitForFunction(() => /^YouTube Music:/.test(document.getElementById('toastText').textContent), null, { timeout: 60000 }).catch(() => { });
  console.log('player:', await page.textContent('#toastText'));
  await page.screenshot({ path: path.join(shots, 'youtube.png') });
  // The same drive as a USB drive: without the Q2's options, and still remembered the next time
  console.log('drives:', JSON.stringify(await page.evaluate(() => window.q2.drives(true))));
  await page.selectOption('#kind', 'usb');
  await page.waitForFunction(() => document.getElementById('deviceEyebrow').textContent === 'USB drive' && document.getElementById('ytmCard').classList.contains('hidden'), null, { timeout: 15000 });
  await page.screenshot({ path: path.join(shots, 'usb.png') });
  await app.close();
  put('one', 'usb.mp3', 700);
  assert.equal((await sync('one')).title, 'Done');
  assert.equal(onCard('usb.mp3'), 700);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, '.q2sync', 'state.json'), 'utf8')).kind, 'usb');
  console.log('OK');
})().catch(e => { console.error(e); process.exit(1); });
