// A FLAC for the tests, made without a FLAC encoder: "verbatim" frames, which hold plain samples.
'use strict';
const crc = (bits, poly) => buf => { let r = 0; for (const b of buf) { r ^= b << (bits - 8); for (let i = 0; i < 8; i++) r = (r & (1 << (bits - 1)) ? (r << 1) ^ poly : r << 1) & ((1 << bits) - 1); } return r; };
const crc8 = crc(8, 0x07), crc16 = crc(16, 0x8005);
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');
const block = (type, data, last) => { const h = Buffer.alloc(4); h.writeUInt32BE(data.length); h[0] = type | (last ? 128 : 0); return Buffer.concat([h, data]); };
const utf8 = n => (n < 128 ? Buffer.from([n]) : n < 2048 ? Buffer.from([0xc0 | n >> 6, 0x80 | n & 63]) : Buffer.from([0xe0 | n >> 12, 0x80 | n >> 6 & 63, 0x80 | n & 63]));

// 16 bits, stereo. cover: true, or an image's bytes of type mime.
function makeFlac({ seconds, rate = 44100, title = 'Song', cover = null, mime = 'image/jpeg' }) {
  const SIZE = 4096, samples = Math.round(seconds * rate);
  const info = Buffer.alloc(34);
  info.writeUInt16BE(SIZE, 0); info.writeUInt16BE(SIZE, 2);
  info.writeUIntBE(rate << 4 | 1 << 1, 10, 3); info[13] = 15 << 4; info.writeUInt32BE(samples, 14);      // 2 channels, 16 bits
  const le = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; }, be = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  const tags = [`TITLE=${title}`, 'ARTIST=Björk', 'TRACKNUMBER=3'].map(s => Buffer.from(s));
  const blocks = [block(0, info), block(4, Buffer.concat([le(0), le(tags.length), ...tags.flatMap(t => [le(t.length), t])]), !cover)];
  if (cover) { const img = cover === true ? JPEG : cover; blocks.push(block(6, Buffer.concat([be(3), be(mime.length), Buffer.from(mime), be(0), be(1), be(1), be(24), be(0), be(img.length), img]), true)); }
  const frames = [];
  for (let f = 0, at = 0; at < samples; f++, at += SIZE) {
    const n = Math.min(SIZE, samples - at), left = Buffer.alloc(1 + n * 2);
    left[0] = 1 << 1;      // a verbatim subframe
    for (let i = 0; i < n; i++) left.writeInt16BE(Math.round(9000 * Math.sin((at + i) * 440 * 2 * Math.PI / rate)), 1 + i * 2);
    const size = Buffer.alloc(2); size.writeUInt16BE(n - 1);
    const head = Buffer.concat([Buffer.from([0xff, 0xf8, 7 << 4, 1 << 4 | 4 << 1]), utf8(f), size]);
    const body = Buffer.concat([head, Buffer.from([crc8(head)]), left, left]);
    const end = Buffer.alloc(2); end.writeUInt16BE(crc16(body));
    frames.push(body, end);
  }
  return Buffer.concat([Buffer.from('fLaC'), ...blocks, ...frames]);
}
module.exports = { makeFlac };
