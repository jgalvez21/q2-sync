// The card's files, for main.js's sync. iphone.js has the same for an app on the iPhone.
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

module.exports = {
  path,
  lost: false,
  exists: async p => fs.existsSync(p),
  async list(dir) {
    const out = [];
    for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
      const f = { name: e.name, dir: e.isDirectory(), file: e.isFile() };
      if (f.file) { try { const st = await fsp.stat(path.join(dir, e.name)); Object.assign(f, { size: st.size, mtimeMs: st.mtimeMs, mtime: st.mtime }); } catch { f.failed = true; } }
      out.push(f);
    }
    return out;
  },
  mkdir: p => fsp.mkdir(p, { recursive: true }),
  remove: p => fsp.rm(p, { force: true }),
  removeDir: p => fsp.rmdir(p),
  rename: (a, b) => fsp.rename(a, b),
  setTime: (p, date) => fsp.utimes(p, new Date(), date),
  copyIn(src, dst, onBytes) {
    const stream = fs.createReadStream(src, { highWaterMark: 1 << 20 });
    const done = new Promise((resolve, reject) => {
      const w = fs.createWriteStream(dst, { flush: process.platform === 'linux' });   // Linux would keep it in memory and show the copy done too soon
      const fail = e => { stream.destroy(); w.destroy(); reject(e); };
      stream.on('data', c => onBytes(c.length));
      stream.on('error', fail);
      w.on('error', fail);
      w.on('finish', resolve);
      stream.pipe(w);
    });
    return { stream, done };
  },
  readText: p => fsp.readFile(p, 'utf8'),
  writeText: (p, text) => fsp.writeFile(p, text, { flush: true }),
  close() { },
};
