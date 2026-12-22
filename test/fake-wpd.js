// Stands in for wpd.cs in the tests: the same commands, over a real folder (FAKE_PHONE) with a folder per storage.
// Like a phone, it gives new files its own date, and it knows files by an id that outlives the connection. FAKE_PHONE missing: unplugged.
'use strict';
const fs = require('fs');
const path = require('path');
const root = process.env.FAKE_PHONE;
const ids = new Map(), paths = new Map();
let busy = Promise.resolve(), stop = false;
const idOf = p => { if (!paths.has(p)) { let id = 'o' + Buffer.from(path.relative(root, p)).toString('hex'); while (ids.has(id)) id += '_'; paths.set(p, id); ids.set(id, p); } return paths.get(p); };
const real = id => { const p = ids.get(id) || path.join(root, Buffer.from(id.slice(1).replace(/_/g, ''), 'hex').toString()); if (!p || !fs.existsSync(p)) throw Object.assign(new Error('Element not found.'), { code: '0x80070490' }); return p; };
const say = (...f) => process.stdout.write(f.join('\t') + '\n');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const commands = {
  devices() {
    say('V', '\\\\?\\usb#vid_05ac&pid_12a8#x', 'Apple iPhone');
    say('V', '\\\\?\\swd#wpdbusenum#card', 'Q2');
    if (fs.existsSync(root)) say('V', '\\\\?\\usb#vid_2a70&pid_4ee2#abc', 'OnePlus 7 Pro');
  },
  open() { },
  list(id) {
    const top = id === 'DEVICE', dir = top ? root : real(id);
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name), st = fs.statSync(p);
      say('F', idOf(p), top ? 's' : st.isDirectory() ? 'd' : 'f', top ? 256e9 : st.size, Math.round(st.mtimeMs), top ? 50e9 : 0, name);
    }
  },
  mkdir(parent, name) { const p = path.join(real(parent), name); fs.mkdirSync(p); say('I', idOf(p)); },
  async put(parent, name, src) {
    const p = path.join(real(parent), name), fd = fs.openSync(p, 'wx'), data = fs.readFileSync(src);
    stop = false;
    for (let i = 0; i < data.length; i += 1 << 18) {
      if (stop) { fs.closeSync(fd); throw Object.assign(new Error('Stopped'), { code: '0x8013153B' }); }
      if (!fs.existsSync(root)) throw Object.assign(new Error('A device attached to the system is not functioning.'), { code: '0x8007001F' });
      const part = data.subarray(i, i + (1 << 18));
      fs.writeSync(fd, part);
      say('P', part.length);
      await sleep(Number(process.env.FAKE_DELAY) || 0);
    }
    fs.closeSync(fd);
    say('I', idOf(p));
  },
  get(id, dst) { fs.copyFileSync(real(id), dst); },
  rename(id, name) { const p = real(id), to = path.join(path.dirname(p), name); if (fs.existsSync(to)) throw new Error('exists'); fs.renameSync(p, to); paths.delete(p); paths.set(to, id); ids.set(id, to); },
  delete(id) { const p = real(id); if (fs.statSync(p).isDirectory()) fs.rmdirSync(p); else fs.unlinkSync(p); },
};
let rest = '';
process.stdin.setEncoding('utf8').on('data', d => {
  const lines = (rest + d).split('\n');
  rest = lines.pop();
  for (const line of lines) {
    const [name, ...args] = line.split('\t');
    if (name === 'stop') { stop = true; continue; }
    busy = busy.then(async () => { try { await commands[name](...args); say('OK'); } catch (e) { say('ERR', String(e.code).startsWith('0x') ? e.code : '0x80004005', e.message); } });
  }
}).on('end', () => busy.then(() => process.exit(0)));
