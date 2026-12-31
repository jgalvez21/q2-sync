// Installs a few apps and a theme from the real store in a folder, looks for updates and removes them.
//   node test/real-store.js      (a few of the questions GitHub allows an hour)
'use strict';
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const store = require('../store');

(async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'q2store-')), root = path.join(work, 'card');
  fs.mkdirSync(root);
  const { items, sheet } = await store.catalogue({ cacheDir: path.join(work, 'cache') });
  console.log(`${items.length} in the store, icons: ${!!sheet}, without a text: ${items.filter(i => i.kind !== 'theme' && !require('../store-text.json')[i.id]).map(i => i.id).join(', ') || 'none'}`);
  // Every theme of the real list is shown: a new level mustn't hide any
  const listed = (await (await fetch('https://raw.githubusercontent.com/DiamondBond/q2-pod-themes/main/themes.list')).text()).split('\n').filter(l => /^[^#\s]/.test(l));
  assert.equal(items.filter(i => i.kind === 'theme').length, listed.length);
  const some = ['2048', 'toolbox', 'radio', 'librespot', 'doom', 't:zune', 't:unix', 't:core', 't:cupertino-32'].map(k => items.find(i => i.key === k)).filter(Boolean);
  for (const i of some) console.log(i.key, JSON.stringify(await store.install(root, i, {})));
  const found = await store.updates(await store.installed(root, items), items);
  console.log(found);
  assert.equal(Object.keys(found).length, some.length);
  assert.ok(Object.values(found).every(f => f.version && !f.update));
  assert.match(await store.screenshot(some.at(-1), { cacheDir: work }), /^data:image/);
  for (const i of some) await store.remove(root, i, items);
  assert.deepEqual(fs.readdirSync(root), []);
  console.log('OK');
})().catch(e => { console.error(e); process.exit(1); });
