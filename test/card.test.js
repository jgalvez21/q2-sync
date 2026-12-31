'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const c = require('../card');

const T = Date.parse('2026-12-20T10:00:00Z'), H = 3600000;
const f = (size, mtimeMs = T) => ({ size, mtimeMs });
const fresh = () => ({ v: 1, computers: { win: { name: 'PC (Windows)' }, lin: { name: 'PC (Linux)' } }, files: {}, removed: {} });
// A card where by copied the song k.
const after = (by, lib = f(100)) => { const s = fresh(); c.noteCopied(s, 'k', lib, by); return s; };

test('names the card can hold', () => {
  assert.equal(c.cardName('AC/DC: Live?/01 "Hi".flac', '/'), 'AC/DC_ Live_/01 _Hi_.flac');
  assert.equal(c.cardName('R.E.M./Up. /a.mp3', '/'), 'R.E.M/Up/a.mp3');
  assert.equal(c.cardName('Beyonce\u0301/x.m4a', '/'), 'Beyonc\u00e9/x.m4a');
  assert.equal(c.cardName('R.E.M\\Up\\a.mp3', '\\'), 'R.E.M\\Up\\a.mp3');
});
test('the card folder can’t leave the card', () => {
  assert.equal(c.cardFolder('../../etc', '/'), 'etc');
  assert.equal(c.cardFolder('/Music\\Jazz/', '/'), 'Music/Jazz');
  for (const s of ['', '..', '/', './']) assert.equal(c.cardFolder(s, '/'), '');
});
test('Windows and Linux call a song the same', () => {
  assert.equal(c.cardKey('Music\\Björk\\A.flac'), c.cardKey('Music/Bjo\u0308rk/a.FLAC'));
});

test('unchanged: nothing to do on either computer, whatever hour FAT shows', () => {
  for (const me of ['win', 'lin']) for (const h of [0, -5, 5, 1]) assert.equal(c.decide(f(100), f(100, T + h * H), after('win'), 'k', me), 'same');
});
test('changed on one computer: it goes to the card, then the other one leaves it', () => {
  const s = after('win');
  assert.equal(c.decide(f(120, T + H), f(100), s, 'k', 'lin'), 'copy');
  c.noteCopied(s, 'k', f(120, T + H), 'lin');
  assert.equal(c.decide(f(100), f(120, T + H), s, 'k', 'win'), 'keep-newer');
});
test('changed on both: the newest wins whichever syncs first', () => {
  assert.equal(c.decide(f(130, T + 2 * H), f(120, T + H), after('win', f(120, T + H)), 'k', 'lin'), 'copy');
  assert.equal(c.decide(f(120, T + H), f(130, T + 2 * H), after('lin', f(130, T + 2 * H)), 'k', 'win'), 'keep-newer');
});
test('an older version put back on purpose on the computer that copied it is copied', () => {
  assert.equal(c.decide(f(90, T - 100 * H), f(100), after('win'), 'k', 'win'), 'copy');
});
test('the same song with other dates on each computer doesn’t go back and forth', () => {
  const s = after('win', f(100, T));
  const lin = f(100, T + 77 * 60000);
  assert.equal(c.decide(lin, f(100, T), s, 'k', 'lin'), 'copy');
  c.noteCopied(s, 'k', lin, 'lin');
  assert.equal(c.decide(f(100, T), lin, s, 'k', 'win'), 'same');
  c.noteSeen(s, 'k', lin, 'win');
  assert.equal(c.decide(lin, lin, s, 'k', 'lin'), 'same');
});

test('a song of the other computer isn’t “deleted here”', () => {
  assert.equal(c.decideExtra(after('win'), 'k', 'lin'), 'foreign');
  assert.equal(c.decideExtra(after('win'), 'k', 'win'), 'mine');
  assert.equal(c.decideExtra(fresh(), 'k', 'win'), 'foreign');
});
test('after both have had it, deleting it on either counts', () => {
  const s = after('win'); c.noteSeen(s, 'k', f(100), 'lin');
  assert.equal(c.decideExtra(s, 'k', 'lin'), 'mine');
});
test('“keep it” is remembered for that computer only, until reset', () => {
  const s = after('win'); c.noteKept(s, 'k', f(100), 'lin');
  assert.equal(c.decideExtra(s, 'k', 'lin'), 'kept');
  assert.equal(c.decideExtra(s, 'k', 'win'), 'mine');
  assert.equal(c.forgetAnswers(s, 'lin'), 1);
  assert.equal(c.decideExtra(s, 'k', 'lin'), 'foreign');
});
test('removed on one computer: the other is asked once, and a changed song comes back', () => {
  const s = after('win'); c.noteRemoved(s, 'k', f(100), 'win');
  assert.equal(c.decide(f(100), null, s, 'k', 'lin'), 'ask');
  assert.equal(c.decide(f(100), null, s, 'k', 'win'), 'copy');
  c.noteLeftOff(s, 'k', 'lin');
  assert.equal(c.decide(f(100), null, s, 'k', 'lin'), 'left-off');
  assert.equal(c.decide(f(140, T + 9 * H), null, s, 'k', 'lin'), 'copy');
});
test('missing from the card without a record of why: it is copied', () => {
  assert.equal(c.decide(f(100), null, after('win'), 'k', 'lin'), 'copy');
});

test('no record, or the Q2 Sync 1.1 wrote after it: times decide', () => {
  const stale = after('win', f(55));
  for (const s of [fresh(), stale]) {
    assert.equal(c.decide(f(100), f(100, T - 5 * H), s, 'k', 'lin'), 'same');
    assert.equal(c.decide(f(100, T + 50 * 60000), f(100), s, 'k', 'lin'), 'copy');
    assert.equal(c.decide(f(100), f(110, T + 50 * 60000), s, 'k', 'lin'), 'keep-newer');
  }
});

test('the record survives the card; a damaged one is empty and a newer one stops the sync', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'q2state-')); t.after(() => fs.rmSync(root, { recursive: true }));
  assert.deepEqual(Object.keys((await c.load(root)).files), []);
  const s = after('win'); c.noteCopied(s, 'constructor', f(1), 'win');
  await c.save(root, s);
  assert.equal(c.decide(f(1), f(1), await c.load(root), 'constructor', 'win'), 'same');
  assert.equal(c.decide(f(1), null, await c.load(root), '__proto__', 'win'), 'copy');
  fs.writeFileSync(path.join(root, '.q2sync/state.json'), '{"v":1,"fil');
  assert.deepEqual(Object.keys((await c.load(root)).files), []);
  fs.writeFileSync(path.join(root, '.q2sync/state.json'), '{"v":3}');
  await assert.rejects(c.load(root), /newer Q2 Sync/);
});

test('an app that takes its songs away: not copied again, unless they change or it’s reset', () => {
  const s = after('win');
  assert.equal(c.decide(f(100), null, s, 'k', 'win', true), 'taken');
  assert.equal(c.decide(f(100), null, s, 'k', 'lin', true), 'taken');
  assert.equal(c.decide(f(100), null, s, 'k', 'win'), 'copy');           // a card
  assert.equal(c.decide(f(100, T + H * 30), null, s, 'k', 'win', true), 'copy');
  assert.equal(c.decide(f(101), null, s, 'k', 'win', true), 'copy');
  c.noteTaken(s, 'k', 'lin');
  assert.equal(c.forgetAnswers(s, 'lin'), 1);
  assert.equal(c.decide(f(100), null, s, 'k', 'win', true), 'copy');
});
test('a second copy left off stays off here, until it changes or it’s reset', () => {
  const s = fresh(); c.noteTwin(s, 'k', f(100), 'other', 'win');
  assert.equal(c.decide(f(100), null, s, 'k', 'win'), 'left-off');
  assert.equal(c.decide(f(100, T + H), null, s, 'k', 'win'), 'copy');
  assert.equal(c.decide(f(100), null, s, 'k', 'lin'), 'copy', 'nobody removed it: the other computer looks for itself');
  assert.equal(c.twinOf(s, 'k'), 'other');
  assert.equal(c.forgetAnswers(s, 'win'), 1);
  assert.equal(c.decide(f(100), null, s, 'k', 'win'), 'copy');
});
test('another date but the same bytes, seen once: no copy on that computer until the song or the card’s changes', () => {
  const s = after('win'), newer = f(100, T + 77 * H + 60000);
  assert.equal(c.decide(newer, f(100), s, 'k', 'lin'), 'copy');
  c.noteSeen(s, 'k', f(100), 'lin'); c.noteSameBytes(s, 'k', newer, 'lin');
  assert.equal(c.decide(newer, f(100), s, 'k', 'lin'), 'same');
  assert.equal(c.decide(f(100), f(100), s, 'k', 'win'), 'same');
  assert.equal(c.decide(newer, f(100), s, 'k', 'win'), 'copy', 'only known for the computer that compared it');
  assert.equal(c.decide(f(100, newer.mtimeMs + H), f(100), s, 'k', 'lin'), 'copy');
  assert.equal(c.decide(f(101, newer.mtimeMs), f(100), s, 'k', 'lin'), 'copy');
  c.noteCopied(s, 'k', f(100, T + 200 * H), 'win');
  assert.equal(c.decide(f(100, T + 300 * H), f(100, T + 200 * H), s, 'k', 'lin'), 'copy');
});
