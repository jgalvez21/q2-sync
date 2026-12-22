// FLAC to AAC at 256 kbps in .m4a, for a device that has "Convert FLAC to AAC" on (main.js). The library is only read:
// each song is converted into a temporary folder on this computer and copied from there. The programs are in ffmpeg/
// (tools/ffmpeg.sh makes them). Playlists and cue sheets that name a .flac are copied with the .m4a's name in it.
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const BITRATE = 256000;
const isFlac = name => /\.flac$/i.test(name);
const isList = name => /\.(m3u8?|cue)$/i.test(name);
const toM4a = name => name.replace(/\.flac$/i, '.m4a');

function program() {
  const name = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  return __dirname.endsWith('app.asar') ? path.join(process.resourcesPath, name) : path.join(__dirname, 'ffmpeg', name);
}

// What a FLAC's header says: {rate, channels, seconds, pictures: their bytes}, or null if it isn't one.
async function flacInfo(file) {
  const f = await fsp.open(file, 'r');
  try {
    const read = async (n, at) => { const b = Buffer.alloc(n); return (await f.read(b, 0, n, at)).bytesRead === n ? b : null; };
    let at = 0, b = await read(10, 0);
    if (b && b.toString('latin1', 0, 3) === 'ID3') at = 10 + ((b[6] << 21) | (b[7] << 14) | (b[8] << 7) | b[9]);
    b = await read(4, at);
    if (!b || b.toString('latin1') !== 'fLaC') return null;
    const info = { rate: 0, channels: 0, seconds: 0, pictures: 0 };
    at += 4;
    for (let last = false; !last;) {
      b = await read(4, at);
      if (!b) return null;
      last = !!(b[0] & 128);
      const type = b[0] & 127, size = b.readUIntBE(1, 3);
      if (type === 0) {
        const s = await read(18, at + 4);
        if (!s) return null;
        info.rate = s.readUIntBE(10, 3) >> 4;
        info.channels = ((s[12] >> 1) & 7) + 1;
        const samples = (s[13] & 15) * 2 ** 32 + s.readUInt32BE(14);
        info.seconds = info.rate ? samples / info.rate : 0;
      }
      if (type === 6) info.pictures += size;
      at += 4 + size;
    }
    return info;
  } finally { await f.close(); }
}

// About how big a FLAC will be. One that iCloud keeps only online isn't opened, as that would download it.
async function estimate(file, size) {
  try {
    if ((await fsp.stat(file)).blocks) {
      const info = await flacInfo(file);
      if (info && info.seconds) return Math.min(size, Math.round(info.seconds * BITRATE / 8 * 1.02) + info.pictures + 20000);
    }
  } catch { }
  return Math.round(size * .35);
}

// AAC goes up to 96 kHz, but few players take more than 48: 44.1's multiples become 44.1, and the rest of the high ones 48.
const rateFor = rate => (rate <= 48000 ? rate : rate % 11025 ? 48000 : 44100);

// The length an .m4a says it has, in seconds
async function m4aSeconds(file) {
  const f = await fsp.open(file, 'r');
  try {
    const b = Buffer.alloc(4096);
    await f.read(b, 0, b.length, 0);
    const i = b.indexOf('mvhd');
    if (i < 0) return 0;
    return b[i + 4] ? Number(b.readBigUInt64BE(i + 28)) / b.readUInt32BE(i + 24) : b.readUInt32BE(i + 20) / b.readUInt32BE(i + 16);
  } finally { await f.close(); }
}

function run(args, children) {
  return new Promise((resolve, reject) => {
    const child = spawn(program(), args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let errors = '';
    children.add(child);
    child.on('spawn', () => { try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { } });
    child.stderr.on('data', d => { errors = (errors + d).slice(-2000); });
    child.on('error', e => { children.delete(child); reject(new Error(`Couldn’t start the converter: ${e.message}`)); });
    child.on('close', code => { children.delete(child); if (code === 0) resolve(); else reject(new Error(`Couldn’t convert it: ${errors.trim().split('\n').pop() || `error ${code}`}`)); });
  });
}

async function toAac(src, dst, children = new Set()) {
  const info = await flacInfo(src);
  if (!info) throw new Error('Couldn’t convert it: it isn’t a complete FLAC.');
  const args = cover => ['-v', 'error', '-nostdin', '-y', '-i', `file:${src}`, '-map', '0:a:0', ...(cover ? ['-map', '0:v:0?', '-c:v', 'copy', '-disposition:v', 'attached_pic'] : []),
    '-c:a', 'aac', '-b:a', String(BITRATE), ...(info.channels > 2 ? ['-ac', '2'] : []), ...(info.rate ? ['-ar', String(rateFor(info.rate))] : []), '-movflags', '+faststart', '-f', 'ipod', `file:${dst}`];
  // A cover .m4a can't hold (WebP, GIF) is left out rather than the song
  try { await run(args(true), children); } catch (e) { if (children.stopped || !info.pictures) throw e; await run(args(false), children); }
  // ffmpeg can end well after a damaged or cut FLAC
  if (info.seconds && await m4aSeconds(dst) < info.seconds - 1) throw new Error('Couldn’t convert it: the FLAC is damaged or couldn’t be read whole.');
}

// A playlist's bytes with .m4a for .flac, or null if it names none. latin1 keeps every byte of any 8-bit encoding.
async function rewritten(file) {
  const text = (await fsp.readFile(file)).toString('latin1');
  const out = text.replace(/\.flac(?=["'\s]|$)/gi, '.m4a');
  return out === text ? null : Buffer.from(out, 'latin1');
}

// Converts the songs of list marked convert, a few at once and ahead of the copy, always in list's order.
// ready(c) waits for one: {src, size} is what to copy. drop(c) deletes it.
function converter(list, { workers = Math.min(8, Math.max(1, os.cpus().length - 1)) } = {}) {
  const todo = list.filter(c => c.convert), jobs = new Map(), children = new Set();
  let dir = null, next = 0, running = 0, held = 0;
  const work = async (c, n) => {
    const out = path.join(dir, `${n}.${c.convert === 'list' ? 'txt' : 'm4a'}`);
    if (c.convert === 'list') await fsp.writeFile(out, await rewritten(c.src) || await fsp.readFile(c.src));
    else await toAac(c.src, out, children);
    return { src: out, size: (await fsp.stat(out)).size };
  };
  // held: converted or being converted, and not copied yet. It's limited so they don't fill this computer's disk.
  const fill = () => {
    while (!children.stopped && next < todo.length && running < workers && held < workers * 2) {
      const c = todo[next], n = next++;
      if (!dir) dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q2sync-aac-'));
      running++; held++;
      const job = work(c, n).finally(() => { running--; fill(); });
      job.catch(() => { });
      jobs.set(c, { job, file: path.join(dir, `${n}.${c.convert === 'list' ? 'txt' : 'm4a'}`) });
    }
  };
  return {
    ready(c) { fill(); const j = jobs.get(c); return j ? j.job : Promise.reject(new Error('Stopped')); },
    async drop(c) { const j = jobs.get(c); if (!j) return; jobs.delete(c); await j.job.catch(() => { }); await fsp.rm(j.file, { force: true }); held--; fill(); },
    // The app is closing: nothing can be waited for
    abandon() { this.stop(); if (dir) try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { } },
    stop() { children.stopped = true; for (const c of children) c.kill(); },
    async close() { this.stop(); await Promise.allSettled([...jobs.values()].map(j => j.job)); if (dir) await fsp.rm(dir, { recursive: true, force: true }); },
  };
}

module.exports = { isFlac, isList, toM4a, flacInfo, estimate, rateFor, m4aSeconds, toAac, rewritten, converter, program };
