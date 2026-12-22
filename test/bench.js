'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { execFileSync } = require('child_process');
const files = require('../files');
const { copyAll } = require('../copy');
(async () => {
  const root = process.argv[2];
  for (const [what, n, size] of [['songs 8 MB', 30, 8e6], ['small 60 KB', 100, 6e4]]) {
    const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'lib-'));
    const list = [];
    for (let i = 0; i < n; i++) { const d = path.join(lib, `${i % 12}`); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, `f${i}`), crypto.randomBytes(size)); list.push({ src: path.join(d, `f${i}`), dst: path.join(root, 'q', `${i % 12}`, `f${i}`), size, mtime: new Date(1.7e12) }); }
    const time = async f => { const t = Date.now(); await f(); await files.sync(root); const s = (Date.now() - t) / 1000; for (const d of fs.readdirSync(root)) fs.rmSync(path.join(root, d), { recursive: true }); await files.sync(root); return `${s.toFixed(1)} s, ${(n * size / 1e6 / s).toFixed(1)} MB/s`; };
    console.log(what, process.argv[3] === '4' ? '| cp: ' + await time(async () => execFileSync('cp', ['-r', lib, path.join(root, 'c')])) : '',
      '| Q2 Sync:', await time(async () => { const r = await copyAll({ files, root, list, part: '.q2part', job: {}, onFile() { }, onBytes() { }, onDone() { }, onError: (c, e) => { throw e; } }); process.stdout.write(JSON.stringify(r) + ' '); }));
    fs.rmSync(lib, { recursive: true });
  }
})().catch(e => { console.error(e); process.exit(1); });
