// Q2 Sync: load a compiled player the way the Q2 does (q2-ytmusic's serve.js) and answer test
// challenges, so a player that wouldn't work on the Q2 never reaches the card.
//   qjs verify.js PLAYER.qbc CHALLENGES.json OUT.json
import * as std from "qjs:std";
import * as os from "qjs:os";
import * as bjson from "qjs:bjson";
const [, qbcPath, inPath, outPath] = scriptArgs;
const solvers = { n: null, sig: null };
const buf = std.loadFile(qbcPath, { binary: true });
const fn = bjson.read(buf.buffer, 0, buf.length, bjson.READ_OBJ_BYTECODE);
std.evalScript(fn, { eval_function: true });
globalThis.__ytInit(solvers);
const req = JSON.parse(std.loadFile(inPath));
const out = { n: {}, sig: {} };
for (const kind of ["n", "sig"]) for (const c of req[kind]) out[kind][c] = solvers[kind](c);
const f = std.open(outPath, "w");
f.puts(JSON.stringify(out));
f.close();
