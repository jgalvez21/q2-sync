// Runs ytmusic-core's prepare in an Electron utility process: the solver and QuickJS (WebAssembly)
// work there, so Q2 Sync's window never stalls and a crash can't take the app with it.
'use strict';
const core = require('./ytmusic-core');
const port = process.parentPort;
port.once('message', async e => {
  const { cardRoot, force } = e.data || {};
  try {
    const r = await core.prepare({ cardRoot, force, log: text => port.postMessage({ log: text }) });
    port.postMessage({ done: r });
  } catch (err) {
    port.postMessage({ error: (err && err.message) || String(err) });
  }
  setTimeout(() => process.exit(0), 50);
});
