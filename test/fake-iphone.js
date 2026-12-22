// A pretend iPhone for the tests: usbmuxd, lockdownd, installation_proxy, house_arrest and AFC, over a real folder.
// Written from libimobiledevice's sources, not from iphone.js, and pymobiledevice3 can talk to it too.
'use strict';
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const tls = require('tls');
const { execFileSync } = require('child_process');
const plist = require('../plist');

function certificate() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q2cert-'));
  const key = path.join(dir, 'k.pem'), cert = path.join(dir, 'c.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '3650', '-subj', '/CN=fake'], { stdio: 'ignore' });
  const r = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  fs.rmSync(dir, { recursive: true });
  return r;
}

// Reads whole messages off a stream: size(buffer) is the next one's length, or 0 when it can't tell yet.
function messages(socket, size, onMessage) {
  let buf = Buffer.alloc(0), queue = Promise.resolve();
  const onData = d => {
    buf = Buffer.concat([buf, d]);
    for (let n; (n = size(buf)) && buf.length >= n;) { const m = buf.subarray(0, n); buf = buf.subarray(n); queue = queue.then(() => onMessage(m)).catch(() => socket.destroy()); }
  };
  socket.on('data', onData);
  socket.on('error', () => { });
  return () => socket.off('data', onData);
}

// options, which a test can change while it runs: locked, trusted, apps, free, unplugAfter (bytes written),
// delay (ms for each write), second (a folder: another device, with its own files)
async function start(root, options = {}) {
  const o = { udid: '00008140-0001ABCD', name: 'iPhone de José', trusted: true, locked: false, free: 50e9, written: 0, ...options };
  o.apps = o.apps || [
    { CFBundleIdentifier: 'com.example.one', CFBundleDisplayName: 'One Player', UIFileSharingEnabled: true },
    { CFBundleIdentifier: 'com.example.video', CFBundleDisplayName: 'Video', UIFileSharingEnabled: true },
    { CFBundleIdentifier: 'com.example.bank', CFBundleDisplayName: 'Bank' }];
  const pc = certificate(), phone = certificate();
  const pair = { HostID: 'HOST', SystemBUID: 'BUID', HostCertificate: pc.cert, HostPrivateKey: pc.key, RootCertificate: pc.cert, RootPrivateKey: pc.key, DeviceCertificate: phone.cert, EscrowBag: Buffer.from('x'), WiFiMACAddress: '00:00:00:00:00:00' };
  const secure = raw => { const s = new tls.TLSSocket(raw, { isServer: true, ...phone, requestCert: true, rejectUnauthorized: false }); s.on('error', () => { }); return s; };
  const ports = { 4001: 'com.apple.mobile.installation_proxy', 4002: 'com.apple.mobile.house_arrest' };
  const sockets = new Set();

  const say = (s, m) => { const b = plist.build(m), h = Buffer.alloc(4); h.writeUInt32BE(b.length); s.write(Buffer.concat([h, b])); };
  const plists = (s, on) => messages(s, b => (b.length >= 4 ? 4 + b.readUInt32BE(0) : 0), m => on(plist.parse(m.subarray(4))));

  function lockdown(raw, id) {
    const handle = s => {
      const stop = plists(s, m => {
        if (m.Request === 'QueryType') return say(s, { Request: 'QueryType', Type: 'com.apple.mobile.lockdown' });
        if (m.Request === 'GetValue') {
          const all = { DeviceName: id === 9 ? 'iPad' : o.name, ProductVersion: '26.2', UniqueDeviceID: o.udid, ProductType: 'iPhone17,1', DeviceClass: 'iPhone' };
          return say(s, { Request: 'GetValue', Value: m.Key ? all[m.Key] : all });
        }
        if (m.Request === 'StartSession') {
          if (o.locked) return say(s, { Request: 'StartSession', Error: 'PasswordProtected' });
          if (m.HostID !== pair.HostID) return say(s, { Request: 'StartSession', Error: 'InvalidHostID' });
          say(s, { Request: 'StartSession', SessionID: 'S', EnableSessionSSL: true });
          stop();
          return handle(secure(raw));
        }
        if (m.Request === 'StartService') {
          const port = Object.keys(ports).find(p => ports[p] === m.Service);
          return say(s, port && s !== raw ? { Request: 'StartService', Service: m.Service, Port: Number(port), EnableServiceSSL: true } : { Request: 'StartService', Error: 'InvalidService' });
        }
        return say(s, { Request: m.Request, Error: 'InvalidRequest' });
      });
    };
    handle(raw);
  }

  function apps(s) {
    plists(s, () => {
      say(s, { CurrentAmount: 1, CurrentIndex: 0, Total: o.apps.length, CurrentList: o.apps.slice(0, 1), Status: 'BrowsingApplications' });
      say(s, { CurrentAmount: o.apps.length - 1, CurrentIndex: 1, Total: o.apps.length, CurrentList: o.apps.slice(1), Status: 'BrowsingApplications' });
      say(s, { Status: 'Complete' });
    });
  }

  function houseArrest(s, base) {
    const stop = plists(s, m => {
      if (m.Command !== 'VendDocuments' || !o.apps.some(a => a.CFBundleIdentifier === m.Identifier && a.UIFileSharingEnabled)) return say(s, { Error: 'InstallationLookupFailed' });
      say(s, { Status: 'Complete' });
      stop();
      afc(s, base);
    });
  }

  function afc(s, base) {
    const handles = new Map();
    let next = 1;
    const real = p => {
      const full = path.posix.normalize('/' + p);
      if (full !== '/Documents' && !full.startsWith('/Documents/')) throw Object.assign(new Error(), { code: 'EACCES' });
      return path.join(base, full);
    };
    const list = o => Buffer.from(Object.entries(o).flat().join('\0') + '\0');
    messages(s, b => (b.length >= 40 ? Number(b.readBigUInt64LE(8)) : 0), m => {
      const op = Number(m.readBigUInt64LE(32)), split = Number(m.readBigUInt64LE(16));
      const data = m.subarray(40, split), payload = m.subarray(split);
      const reply = (kind, body) => { const h = Buffer.alloc(40); h.write('CFA6LPAA'); h.writeBigUInt64LE(BigInt(40 + body.length), 8); h.writeBigUInt64LE(BigInt(kind === 2 ? 40 : 40 + body.length), 16); m.copy(h, 24, 24, 32); h.writeBigUInt64LE(BigInt(kind), 32); s.write(Buffer.concat([h, body])); };
      const status = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); reply(1, b); };
      const texts = from => data.toString('utf8', from).split('\0');
      const file = () => { const h = handles.get(Number(data.readBigUInt64LE(0))); if (!h) throw Object.assign(new Error(), { code: 'EINVAL' }); return h; };
      try {
        switch (op) {
          case 3: return reply(2, Buffer.from(['.', '..', ...fs.readdirSync(real(texts(0)[0]))].join('\0') + '\0'));
          case 8: { const p = real(texts(0)[0]); if (fs.statSync(p).isDirectory()) fs.rmdirSync(p); else fs.unlinkSync(p); return status(0); }
          case 9: fs.mkdirSync(real(texts(0)[0]), { recursive: true }); return status(0);
          case 10: { const st = fs.statSync(real(texts(0)[0]), { bigint: true }); return reply(2, list({ st_size: st.size, st_blocks: st.blocks, st_nlink: 1, st_ifmt: st.isDirectory() ? 'S_IFDIR' : 'S_IFREG', st_mtime: st.mtimeNs, st_birthtime: st.birthtimeNs })); }
          case 11: return reply(2, list({ Model: 'iPhone17,1', FSTotalBytes: 256e9, FSFreeBytes: o.free, FSBlockSize: 4096 }));
          case 13: { const mode = { 1: 'r', 2: 'r+', 3: 'w', 4: 'w+', 5: 'a', 6: 'a+' }[Number(data.readBigUInt64LE(0))]; const fd = fs.openSync(real(texts(8)[0]), mode); handles.set(next, { fd, pos: 0 }); const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(next++)); return reply(14, b); }
          case 15: { const h = file(), b = Buffer.alloc(Math.min(Number(data.readBigUInt64LE(8)), 1 << 22)); const n = fs.readSync(h.fd, b, 0, b.length, h.pos); h.pos += n; return reply(2, b.subarray(0, n)); }
          case 16: { const h = file(); o.written += payload.length; if (o.unplugAfter && o.written > o.unplugAfter) { unplug(); return; } h.pos += fs.writeSync(h.fd, payload, 0, payload.length, h.pos); if (o.delay) return new Promise(r => setTimeout(r, o.delay)).then(() => status(0)); return status(0); }
          case 20: { fs.closeSync(file().fd); handles.delete(Number(data.readBigUInt64LE(0))); return status(0); }
          case 24: { const [a, b] = texts(0); fs.renameSync(real(a), real(b)); return status(0); }
          case 30: { const t = Number(data.readBigUInt64LE(0)) / 1e9; fs.utimesSync(real(texts(8)[0]), t, t); return status(0); }
          default: return status(15);
        }
      } catch (e) { status({ ENOENT: 8, EACCES: 10, EEXIST: 16, ENOTEMPTY: 33, EINVAL: 7 }[e.code] || 20); }
    });
  }

  let plugged = true;
  function unplug() { plugged = false; for (const s of sockets) s.destroy(); }
  const server = net.createServer(s => {
    sockets.add(s); s.on('close', () => sockets.delete(s)); s.on('error', () => { });
    const stop = messages(s, b => (b.length >= 16 ? b.readUInt32LE(0) : 0), m => {
      const q = plist.parse(m.subarray(16));
      const say = r => { const b = plist.build(r), h = Buffer.alloc(16); h.writeUInt32LE(16 + b.length, 0); h.writeUInt32LE(1, 4); h.writeUInt32LE(8, 8); h.writeUInt32LE(m.readUInt32LE(12), 12); s.write(Buffer.concat([h, b])); };
      switch (q.MessageType) {
        case 'ListDevices': return say({ DeviceList: plugged ? [
          { DeviceID: 7, MessageType: 'Attached', Properties: { ConnectionType: 'USB', DeviceID: 7, SerialNumber: o.udid, LocationID: 0, ProductID: 4776 } },
          { DeviceID: 8, MessageType: 'Attached', Properties: { ConnectionType: 'Network', DeviceID: 8, SerialNumber: 'WIFI', EscapedFullServiceName: 'wifi', NetworkAddress: Buffer.alloc(128, 16) } },
          ...(o.second ? [{ DeviceID: 9, MessageType: 'Attached', Properties: { ConnectionType: 'USB', DeviceID: 9, SerialNumber: 'SECOND' } }] : [])] : [] });
        case 'ReadBUID': return say({ BUID: 'BUID' });
        case 'ReadPairRecord': return say(o.trusted ? { PairRecordData: plist.build(pair) } : { MessageType: 'Result', Number: 2 });
        case 'Connect': {
          const port = ((q.PortNumber & 255) << 8) | (q.PortNumber >> 8);
          const ok = plugged && (q.DeviceID === 7 || (q.DeviceID === 9 && o.second)) && (port === 62078 || ports[port]);
          say({ MessageType: 'Result', Number: ok ? 0 : 3 });
          if (!ok) return;
          stop();
          if (port === 62078) lockdown(s, q.DeviceID); else if (port === 4001) apps(secure(s)); else houseArrest(secure(s), q.DeviceID === 9 ? o.second : root);
          return;
        }
        default: return say({ MessageType: 'Result', Number: 1 });
      }
    });
  });
  fs.mkdirSync(path.join(root, 'Documents'), { recursive: true });
  await new Promise(r => server.listen(o.port || 0, '127.0.0.1', r));
  return { options: o, address: `127.0.0.1:${server.address().port}`, documents: path.join(root, 'Documents'), unplug, plug() { plugged = true; o.written = 0; o.unplugAfter = 0; }, stop() { unplug(); server.close(); } };
}

module.exports = { start };
if (require.main === module) start(process.argv[2], { port: Number(process.argv[3]) || 0 }).then(f => console.log(f.address));
