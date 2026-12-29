// The card's files, for main.js's sync. iphone.js has the same for an app on the iPhone.
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { execFile } = require('child_process');

module.exports = {
  path,
  lost: false,
  exists: async p => fs.existsSync(p),
  async list(dir) {
    const out = [];
    for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
      const f = { name: e.name, dir: e.isDirectory(), file: e.isFile() };
      if (f.file) { try { const st = await fsp.stat(path.join(dir, e.name)); Object.assign(f, { size: st.size, mtimeMs: st.mtimeMs, mtime: st.mtime, blocks: st.blocks }); } catch { f.failed = true; } }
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
    const w = fs.createWriteStream(dst);
    const done = new Promise((resolve, reject) => {
      const fail = e => { stream.destroy(); w.destroy(); reject(e); };
      stream.on('data', c => onBytes(c.length));
      stream.on('error', fail);
      w.on('error', fail);
      w.on('finish', resolve);
      stream.pipe(w);
    });
    // Which side it's waiting for now
    return { stream, done, waiting: () => (stream.readableEnded || w.writableNeedDrain ? 'device' : 'library') };
  },
  // Writes out everything still in memory for the card at root (copy.js). Windows doesn't need it.
  sync: process.platform === 'linux' ? root => new Promise((resolve, reject) => {
    execFile('sync', ['-f', root], (err, _out, stderr) => (err ? reject(new Error(String(stderr).trim() || err.message)) : resolve()));
  }) : null,
  readText: p => fsp.readFile(p, 'utf8'),
  writeText: (p, text) => fsp.writeFile(p, text, { flush: true }),
  close() { },
};
