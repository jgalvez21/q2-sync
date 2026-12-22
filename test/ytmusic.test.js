'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const core = require('../ytmusic-core');

const card = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'q2card-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test('install puts the whole app at the root', async t => {
  const root = card(t);
  assert.equal((await core.status(root)).present, false);
  assert.deepEqual(await core.install(root), { installed: true, version: '1.2' });
  assert.deepEqual(fs.readdirSync(path.join(root, '.ytmusic')).sort(), ['LICENSES.txt', 'icon-40.png', 'icon.png', 'q2-ytmusic', 'q2app', 'qjs', 'run', 'serve.js']);
  assert.equal(fs.readFileSync(path.join(root, '.ytmusic/q2-ytmusic')).subarray(1, 4).toString(), 'ELF');
  const s = await core.status(root);
  assert.equal(s.present, true); assert.equal(s.older, false); assert.equal(s.player, null);
});

test('installing again keeps the sign-in and the player', async t => {
  const root = card(t);
  await core.install(root);
  fs.writeFileSync(path.join(root, '.ytmusic/auth.json'), '{"a":1}');
  fs.mkdirSync(path.join(root, '.ytmusic/player')); fs.writeFileSync(path.join(root, '.ytmusic/player/player.qbc'), 'x');
  await core.install(root);
  assert.equal(fs.readFileSync(path.join(root, '.ytmusic/auth.json'), 'utf8'), '{"a":1}');
  assert.ok(fs.existsSync(path.join(root, '.ytmusic/player/player.qbc')));
});

test('install doesn’t make a second copy next to a misplaced one', async t => {
  const root = card(t);
  fs.mkdirSync(path.join(root, 'zip/.ytmusic'), { recursive: true }); fs.writeFileSync(path.join(root, 'zip/.ytmusic/q2app'), '');
  await assert.rejects(core.install(root), /move it first/);
});

test('an unknown build is not called older', async t => {
  const root = card(t);
  fs.mkdirSync(path.join(root, '.ytmusic')); fs.writeFileSync(path.join(root, '.ytmusic/q2-ytmusic'), 'mine');
  assert.equal((await core.status(root)).older, false);
});

test('QuickJS compiles and runs a script here', async t => {
  const dir = card(t);
  fs.writeFileSync(path.join(dir, 'a.js'), "import * as std from 'qjs:std'; const f = std.open('/w/out', 'w'); f.puts(String(6 * 7)); f.close();");
  core.runQjs(dir, ['-m', '/w/a.js']);
  assert.equal(fs.readFileSync(path.join(dir, 'out'), 'utf8'), '42');
});
