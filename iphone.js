// An iPhone on the USB cable: finds it, lists the apps that share files (what Finder and Apple Devices show under
// Files) and reads and writes one app's documents. No iTunes window and no extra tools: it talks to the same
// service they use, usbmuxd on Linux (it also does the "Trust this computer" pairing) and Apple's own on Windows.
//   usbmuxd -> lockdownd on the iPhone -> house_arrest, for the app's folder -> AFC, the file protocol
'use strict';
const fs = require('fs');
const net = require('net');
const tls = require('tls');
const { posix } = require('path');
const plist = require('./plist');

const LOCKDOWN_PORT = 62078;
const TIMEOUT = 10000;
const CHUNK = 1 << 20;
const DOCUMENTS = '/Documents';

function muxAddress() {
  const custom = process.env.USBMUXD_SOCKET_ADDRESS;      // the same variable libusbmuxd uses
  if (custom && /^UNIX:/i.test(custom)) return { path: custom.slice(5) };
  const m = custom && /^(.+):(\d+)$/.exec(custom);
  if (m) return { host: m[1], port: Number(m[2]) };
  return process.platform === 'win32' ? { host: '127.0.0.1', port: 27015 } : { path: '/var/run/usbmuxd' };
}

const problem = (message, code) => Object.assign(new Error(message), { code });

// ------------------------------------------------------------ a connection you read an exact number of bytes from
class Wire {
  constructor(socket) { this.waiting = []; this.chunks = []; this.have = 0; this.error = null; this.attach(socket); }
  attach(socket) {
    this.socket = socket;
    this.onData = d => { this.chunks.push(d); this.have += d.length; this.feed(); };
    this.onEnd = () => {
      this.error = this.error || problem('The iPhone was disconnected.', 'LOST');      // ECONNRESET, EPIPE… says less
      for (const w of this.waiting.splice(0)) w.reject(this.error);
    };
    socket.on('data', this.onData);
    socket.on('error', this.onEnd);
    socket.on('close', this.onEnd);
  }
  feed() {
    while (this.waiting.length && this.have >= this.waiting[0].n) {
      const { n, resolve } = this.waiting.shift();
      const all = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks);
      this.chunks = all.length > n ? [all.subarray(n)] : [];
      this.have -= n;
      resolve(all.subarray(0, n));
    }
  }
  read(n) {
    if (!n) return Promise.resolve(Buffer.alloc(0));
    return new Promise((resolve, reject) => {
      if (this.error && this.have < n) { reject(this.error); return; }
      this.waiting.push({ n, resolve, reject });
      this.feed();
    });
  }
  write(...parts) {
    if (this.error) return;
    this.socket.cork();
    for (const p of parts) this.socket.write(p);
    this.socket.uncork();
  }
  // The iPhone's certificate is one it made for this computer when they paired, so no authority signed it.
  secure(pair) {
    const raw = this.socket;
    raw.off('data', this.onData); raw.off('close', this.onEnd); raw.off('error', this.onEnd);
    raw.pause();
    return new Promise((resolve, reject) => {
      const s = tls.connect({ socket: raw, cert: pair.HostCertificate, key: pair.HostPrivateKey, rejectUnauthorized: false, minVersion: 'TLSv1' });
      s.once('error', reject);
      s.once('close', () => reject(problem('The iPhone closed the connection.', 'LOST')));
      s.once('secureConnect', () => { s.off('error', reject); this.attach(s); resolve(); });
    });
  }
  close() { this.socket.destroy(); }
}

// Runs one exchange with a time limit: an iPhone that stops answering must not leave the window waiting.
async function limited(wire, work, ms = TIMEOUT) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => {
      wire.error = wire.error || problem('The iPhone stopped answering. Unlock it, reconnect the cable and try again.', 'LOST');
      reject(wire.error); wire.close();
    }, ms);
  });
  work.catch(() => { });
  try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
}

// ------------------------------------------------------------ usbmuxd
function openMux() {
  return new Promise((resolve, reject) => {
    const s = net.connect(muxAddress());
    s.once('error', () => reject(problem('The iPhone service isn’t running on this computer.', 'NO_SERVICE')));
    s.once('connect', () => { s.removeAllListeners('error'); s.setNoDelay(true); resolve(new Wire(s)); });
  });
}
async function muxAsk(wire, message) {
  const body = plist.build({ ClientVersionString: 'q2-sync', ProgName: 'q2-sync', kLibUSBMuxVersion: 3, ...message });
  const head = Buffer.alloc(16);
  head.writeUInt32LE(16 + body.length, 0); head.writeUInt32LE(1, 4); head.writeUInt32LE(8, 8); head.writeUInt32LE(1, 12);
  wire.write(head, body);
  return limited(wire, (async () => plist.parse(await wire.read((await wire.read(16)).readUInt32LE(0) - 16)))());
}
async function mux(message) {
  const wire = await openMux();
  try { return await muxAsk(wire, message); } finally { wire.close(); }
}
async function connect(deviceId, port) {
  const wire = await openMux();
  const r = await muxAsk(wire, { MessageType: 'Connect', DeviceID: deviceId, PortNumber: ((port & 255) << 8) | (port >> 8) }).catch(e => { wire.close(); throw e; });
  if (r.Number !== 0) { wire.close(); throw problem('Couldn’t reach the iPhone. Reconnect its cable and try again.', 'LOST'); }
  return wire;
}

// The iPhones on a cable: [{id, udid}]. The ones on Wi-Fi are left out: too slow, and they come and go.
async function attached() {
  const r = await mux({ MessageType: 'ListDevices' });
  return (r.DeviceList || []).map(d => d.Properties || {}).filter(p => p.ConnectionType !== 'Network' && p.SerialNumber)
    .map(p => ({ id: p.DeviceID, udid: String(p.SerialNumber) }));
}

// Linux only: the iPhones the USB port sees, which the service may not. Their serial numbers, as the udid is written.
function onUsb(dir = '/sys/bus/usb/devices') {
  if (process.platform !== 'linux') return [];
  const read = (d, f) => { try { return fs.readFileSync(posix.join(dir, d, f), 'utf8').trim(); } catch { return ''; } };
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter(d => read(d, 'idVendor') === '05ac' && /^12[9a]/.test(read(d, 'idProduct')))
    .map(d => read(d, 'serial').replace(/^([0-9A-F]{8})([0-9A-F]{16})$/i, '$1-$2'));
}
// Why the service doesn't list an iPhone that is on the cable (error: what asking it gave), and what to do.
function unseen(error, installed = fs.existsSync('/usr/sbin/usbmuxd')) {
  if (error && error.code === 'NO_SERVICE') {
    return installed ? 'The iPhone is on the cable, but its service isn’t running. Unplug it and plug it in again.'
      : 'Install the iPhone service: in Terminal, sudo apt install usbmuxd. Then plug the iPhone in again.';
  }
  if (error) return 'The iPhone service stopped answering. In Terminal: sudo systemctl restart usbmuxd. Then plug the iPhone in again.';
  return 'Unlock the iPhone, plug it in again and tap Trust. If that doesn’t help, in Terminal: sudo systemctl restart usbmuxd.';
}

// ------------------------------------------------------------ lockdownd and its services
async function ask(wire, message) {
  const body = plist.build(message), head = Buffer.alloc(4);
  head.writeUInt32BE(body.length);
  wire.write(head, body);
  return answer(wire);
}
const answer = wire => limited(wire, (async () => plist.parse(await wire.read((await wire.read(4)).readUInt32BE(0))))(), 20000);

const TRUST = 'Unlock the iPhone and tap Trust.';
function lockdownProblem(e) {
  if (/PasswordProtected/.test(e)) return problem('Unlock the iPhone to continue.', 'LOCKED');
  if (/InvalidHostID|PairingDialog|NotPaired|UserDenied|InvalidPairRecord|MissingPairRecord/.test(e)) return problem(TRUST, 'TRUST');
  return problem(`The iPhone answered: ${e}`, 'REFUSED');
}

async function openSession(device) {
  const r = await mux({ MessageType: 'ReadPairRecord', PairRecordID: device.udid });
  if (!r.PairRecordData) throw problem(TRUST, 'TRUST');
  const pair = plist.parse(r.PairRecordData);
  const wire = await connect(device.id, LOCKDOWN_PORT);
  try {
    const s = await ask(wire, { Label: 'q2-sync', Request: 'StartSession', HostID: pair.HostID, SystemBUID: pair.SystemBUID });
    if (s.Error) throw lockdownProblem(s.Error);
    if (s.EnableSessionSSL) await limited(wire, wire.secure(pair));
  } catch (e) { wire.close(); throw e; }
  return {
    async value(domain, key) {
      const r = await ask(wire, { Label: 'q2-sync', Request: 'GetValue', Domain: domain, Key: key });
      return r.Value;
    },
    async service(name) {
      const s = await ask(wire, { Label: 'q2-sync', Request: 'StartService', Service: name });
      if (s.Error) throw lockdownProblem(s.Error);
      const w = await connect(device.id, s.Port);
      try { if (s.EnableServiceSSL) await limited(w, w.secure(pair)); } catch (e) { w.close(); throw e; }
      return w;
    },
    close() { wire.close(); },
  };
}

// The installed apps: [{id, name, shares}]. shares: its documents can be reached over USB.
async function installedApps(session) {
  const wire = await session.service('com.apple.mobile.installation_proxy');
  const apps = [];
  try {
    let r = await ask(wire, { Command: 'Browse', ClientOptions: { ApplicationType: 'User', ReturnAttributes: ['CFBundleIdentifier', 'CFBundleDisplayName', 'CFBundleName', 'UIFileSharingEnabled'] } });
    for (;;) {
      if (r.Error) throw lockdownProblem(r.Error);
      for (const a of r.CurrentList || []) {
        apps.push({ id: a.CFBundleIdentifier, name: a.CFBundleDisplayName || a.CFBundleName || a.CFBundleIdentifier, shares: !!a.UIFileSharingEnabled });
      }
      if (r.Status === 'Complete') break;
      r = await answer(wire);
    }
  } finally { wire.close(); }
  return apps.sort((a, b) => a.name.localeCompare(b.name));
}

// The app to use: the one chosen before, or else One Player.
const isOnePlayer = a => /^one ?player\b/i.test(a.name);
const pickApp = (apps, chosen) => apps.find(a => a.id === chosen) || apps.find(isOnePlayer) || null;

// ------------------------------------------------------------ AFC
const OP = { STATUS: 1, DATA: 2, READ_DIR: 3, REMOVE: 8, MKDIR: 9, INFO: 10, DEVICE: 11, OPEN: 13, OPENED: 14, READ: 15, WRITE: 16, CLOSE: 20, RENAME: 24, SET_TIME: 30 };
const MAGIC = Buffer.from('CFA6LPAA');
const STATUS = { 8: ['No such file on the iPhone.', 'ENOENT'], 10: ['The iPhone doesn’t allow it.', 'EACCES'], 16: ['It’s already there.', 'EEXIST'], 18: ['The iPhone is full.', 'ENOSPC'], 33: ['The folder isn’t empty.', 'ENOTEMPTY'] };
const str = s => Buffer.from(s + '\0');
const u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const pairs = buf => { const p = buf.toString().split('\0'), o = Object.create(null); for (let i = 0; i + 1 < p.length; i += 2) o[p[i]] = p[i + 1]; return o; };

// One app's documents. The iPhone answers in the order it was asked, so requests can overlap.
class Afc {
  constructor(wire) { this.wire = wire; this.n = 0; this.last = Promise.resolve(); }
  get lost() { return !!this.wire.error; }
  request(op, head = Buffer.alloc(0), payload = Buffer.alloc(0)) {
    const h = Buffer.alloc(40);
    MAGIC.copy(h);
    h.writeBigUInt64LE(BigInt(40 + head.length + payload.length), 8);
    h.writeBigUInt64LE(BigInt(40 + head.length), 16);
    h.writeBigUInt64LE(BigInt(++this.n), 24);
    h.writeBigUInt64LE(BigInt(op), 32);
    this.wire.write(h, head, payload);
    const reply = this.last.then(() => limited(this.wire, this.reply(), 60000));
    this.last = reply.catch(() => { });
    return reply;
  }
  async reply() {
    const h = await this.wire.read(40);
    if (!h.subarray(0, 8).equals(MAGIC)) { this.wire.error = problem('The iPhone sent something Q2 Sync doesn’t understand.', 'LOST'); throw this.wire.error; }
    const body = await this.wire.read(Number(h.readBigUInt64LE(8)) - 40);
    const op = Number(h.readBigUInt64LE(32));
    if (op === OP.STATUS) {
      const code = Number(body.readBigUInt64LE(0));
      if (code) { const [text, name] = STATUS[code] || [`The iPhone refused (AFC error ${code}).`, 'EIO']; throw problem(text, name); }
    }
    return body;
  }
  async list(dir) { return (await this.request(OP.READ_DIR, str(dir))).toString().split('\0').filter(n => n && n !== '.' && n !== '..'); }
  async stat(p) {
    const i = pairs(await this.request(OP.INFO, str(p)));
    return { dir: i.st_ifmt === 'S_IFDIR', file: i.st_ifmt === 'S_IFREG', size: Number(i.st_size), mtimeMs: Number(i.st_mtime) / 1e6 };
  }
  async space() { const d = pairs(await this.request(OP.DEVICE)); return { size: Number(d.FSTotalBytes) || 0, free: Number(d.FSFreeBytes) || 0 }; }
  async mkdir(p) { await this.request(OP.MKDIR, str(p)); }           // and the folders above it
  async remove(p) { await this.request(OP.REMOVE, str(p)); }
  async rename(a, b) { await this.request(OP.RENAME, Buffer.concat([str(a), str(b)])); }
  async setTime(p, ms) { await this.request(OP.SET_TIME, Buffer.concat([u64(BigInt(Math.round(ms)) * 1000000n), str(p)])); }
  async open(p, mode) { return (await this.request(OP.OPEN, Buffer.concat([u64(mode), str(p)]))).subarray(0, 8); }
  async close(handle) { await this.request(OP.CLOSE, handle); }
  async readFile(p) {
    const h = await this.open(p, 1), parts = [];
    try { for (;;) { const d = await this.request(OP.READ, Buffer.concat([h, u64(CHUNK)])); if (!d.length) break; parts.push(d); } } finally { await this.close(h).catch(() => { }); }
    return Buffer.concat(parts);
  }
  // Writes what source (an iterable of Buffers) gives.
  async writeFile(p, source, onBytes) {
    const h = await this.open(p, 3);
    try {
      for await (const chunk of source) { await this.request(OP.WRITE, h, chunk); if (onBytes) onBytes(chunk.length); }
    } catch (e) { await this.close(h).catch(() => { }); throw e; }
    await this.close(h);
  }
  end() { this.wire.close(); }
}

async function openDocuments(session, appId) {
  const wire = await session.service('com.apple.mobile.house_arrest');
  try {
    const r = await ask(wire, { Command: 'VendDocuments', Identifier: appId });
    if (r.Error) throw problem(/Lookup/.test(r.Error) ? 'That app isn’t on the iPhone, or it doesn’t share its files.' : `The iPhone answered: ${r.Error}`, 'REFUSED');
  } catch (e) { wire.close(); throw e; }
  return new Afc(wire);
}

// ------------------------------------------------------------ what the rest of Q2 Sync uses
// The iPhones, in the shape of main.js's drives. One that can't be used yet says why in problem.
async function listDrives(chosenApp) {
  let devices = [], error = null;
  try { devices = await attached(); } catch (e) { error = e; }
  const blank = device => ({ letter: `iphone:${device.udid}`, phone: true, device, label: 'iPhone', root: DOCUMENTS, fs: '', size: 0, free: 0, mounted: false, removable: true, apps: [], app: null });
  const lost = onUsb().filter(udid => !devices.some(d => d.udid === udid))
    .map(udid => ({ ...blank({ udid }), problem: unseen(error), waiting: true }));
  const found = await Promise.all(devices.map(async device => {
    const d = blank(device);
    let session;
    try {
      session = await openSession(device);
      d.label = String(await session.value(undefined, 'DeviceName') || 'iPhone');
      const installed = await installedApps(session);
      d.apps = installed.filter(a => a.shares);
      d.app = pickApp(d.apps, chosenApp);
      if (!d.app) throw problem((installed.some(isOnePlayer) ? 'One Player is on this iPhone, but it doesn’t share its files over USB.' : 'One Player isn’t on this iPhone.') + (d.apps.length ? ' Choose another app in Options.' : ''), 'NO_APP');
      const afc = await openDocuments(session, d.app.id);
      try { Object.assign(d, await afc.space()); } finally { afc.end(); }
      d.mounted = true;
    } catch (e) { d.problem = e.message; d.waiting = e.code === 'TRUST' || e.code === 'LOCKED'; } finally { if (session) session.close(); }
    return d;
  }));
  return [...found, ...lost];
}
// Changes when an iPhone comes or goes.
const signature = async () => [...onUsb(), '|', ...(await attached().catch(() => [])).map(d => d.udid)].join(' ');

// The app's documents as a place to sync to (files.js has the same for a card).
async function open(drive) {
  const session = await openSession(drive.device);
  let afc;
  try { afc = await openDocuments(session, drive.app.id); } finally { session.close(); }
  const gone = e => e.code === 'ENOENT';
  return {
    path: posix, inApp: true,
    get lost() { return afc.lost; },
    async exists(p) { try { await afc.stat(p); return true; } catch (e) { if (gone(e)) return false; throw e; } },
    async list(dir) {
      const names = await afc.list(dir), out = [];
      for (let i = 0; i < names.length; i += 32) {
        out.push(...await Promise.all(names.slice(i, i + 32).map(async name => {
          try { return { name, ...await afc.stat(posix.join(dir, name)) }; } catch (e) { if (afc.lost) throw e; return { name, failed: true }; }
        })));
      }
      return out;
    },
    mkdir: p => afc.mkdir(p),
    remove: p => afc.remove(p).catch(e => { if (!gone(e)) throw e; }),
    removeDir: p => afc.remove(p),        // only an empty one: the iPhone refuses otherwise
    rename: (a, b) => afc.rename(a, b),
    setTime: (p, date) => afc.setTime(p, date.getTime()),
    copyIn(src, dst, onBytes) {
      const stream = fs.createReadStream(src, { highWaterMark: CHUNK });
      stream.on('error', () => { });      // writeFile sees it too, unless the iPhone fails first
      return { stream, done: afc.writeFile(dst, stream, onBytes).finally(() => stream.destroy()) };
    },
    async readText(p) { return (await afc.readFile(p)).toString('utf8'); },
    writeText: (p, text) => afc.writeFile(p, [Buffer.from(text)]),
    close: () => afc.end(),
  };
}

const join = (root, folder) => posix.join(root, folder.replace(/\\/g, '/'));

module.exports = { listDrives, signature, open, pickApp, join, onUsb, unseen };
