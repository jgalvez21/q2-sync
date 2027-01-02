'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const own = require('../own-firefox');

const place = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'q2owntest-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test('the profile is where that Firefox can keep it', () => {
  const home = path.join('h'), snap = path.join('h', 'snap/firefox/common');
  assert.equal(own.base({ platform: 'win32', home, exists: () => true }), home);
  assert.equal(own.base({ platform: 'linux', home, exists: p => p === '/snap/bin/firefox' }), snap);
  assert.equal(own.base({ platform: 'linux', home, exists: () => false }), os.tmpdir());
});

test('what an earlier one left is taken away, and nothing else', t => {
  const d = place(t);
  for (const n of ['q2sync-signin-abc/profile', 'other']) fs.mkdirSync(path.join(d, n), { recursive: true });
  own.clearOld(d);
  assert.deepEqual(fs.readdirSync(d), ['other']);
  own.clearOld(path.join(d, 'none'));
});

test('without Firefox there’s no window, and nothing is left', async t => {
  const d = place(t);
  assert.equal(await own.open('https://music.youtube.com', { dir: d, command: 'no-such-firefox' }), null);
  assert.deepEqual(fs.readdirSync(d), []);
});
