// Run by slow-card.sh: slow-card.js CARD
'use strict';
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const files = require('../files');
const { copyAll } = require('../copy');

(async () => {
  const root = process.argv[2];
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'q2lib-'));
  const make = (n, size, name) => Array.from({ length: n }, (_, i) => {
    const src = path.join(lib, `${name}${i}`); fs.writeFileSync(src, crypto.randomBytes(size)); return { rel: `${name}${i}`, src, size, mtime: new Date(1.7e12) };
  });
  const sets = { '40 songs of 8 MB': make(40, 8e6, 'song'), '300 covers and lyrics of 60 KB': make(300, 6e4, 'cover') };
  for (const [what, set] of Object.entries(sets)) {
    const secs = {};
    for (const [how, tight] of [['one by one', true], ['batches', false]]) {
      const list = set.map((c, i) => ({ ...c, dst: path.join(root, how, what, `${i % 12}`, c.rel) }));
      const errors = [];
      const t = Date.now();
      await copyAll({ files, root, list, part: '.q2part', job: {}, tight, onFile() { }, onBytes() { }, onDone() { }, onError: (c, e) => errors.push(e) });
      await files.sync(root);
      secs[how] = (Date.now() - t) / 1000;
      assert.deepEqual(errors, []);
      execFileSync('sh', ['-c', 'echo 3 > /proc/sys/vm/drop_caches']);
      for (const c of list) assert.ok(fs.readFileSync(c.dst).equals(fs.readFileSync(c.src)), c.dst);
      fs.rmSync(path.join(root, how), { recursive: true }); await files.sync(root);
    }
    const mb = set.reduce((n, c) => n + c.size, 0) / 1e6;
    console.log(`${what}: one by one ${secs['one by one'].toFixed(1)} s (${(mb / secs['one by one']).toFixed(1)} MB/s), batches ${secs.batches.toFixed(1)} s (${(mb / secs.batches).toFixed(1)} MB/s)`);
  }
})().catch(e => { console.error(e); process.exit(1); });
