#!/usr/bin/env python3
"""Rebuild ytmusic/ejs.js and ytmusic/qjs.wasm, the two assets Q2 Sync uses to prepare YouTube's
player for q2-ytmusic's Premium Audio, from their pinned sources:

  ejs.js    yt-dlp's EJS solver 0.9.0 (the yt-dlp-ejs wheel on PyPI), checked against the SHA3-512
            hashes yt-dlp itself pins, with the two lines that let it run outside yt-dlp.
  qjs.wasm  QuickJS-ng v0.18.0 for WebAssembly (WASI), built with Zig. It must be the same version
            as the qjs on the Q2 (q2-ytmusic's contrib/qjs/build-qjs.sh), because QuickJS bytecode
            is only read by the version that wrote it. The build is reproducible byte for byte.

  python tools/ytmusic-assets.py            both
  python tools/ytmusic-assets.py ejs|qjs    one

Needs pip, git and Zig (pip install ziglang==0.17.1). Works on Windows, macOS and Linux.
"""
import hashlib
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(os.path.dirname(HERE), 'ytmusic')

EJS_VERSION = '0.9.0'
# yt_dlp/extractor/youtube/jsc/_builtin/vendor/_info.py for EJS 0.9.0
EJS_HASHES = {
    'lib.min.js': '598d95a352b2dbdd2717ae55345ecb3518a1477dcec6793146871981c499bafe2febc192374db02084c9be17b6f79be63d77ce5bf891ea05a621b7f4c8a7fbbb',
    'core.min.js': 'cd871f794977551e678f0a4ab4be2200210ebdc6a577778c66ffc93b890ed95ace74f4c861d308e8624fd53330bb658ef2a593b2c84a636bab2bfa945ceb9ac2',
}
# What yt-dlp adds between the two when it runs them (require), and structuredClone, which
# QuickJS-ng has but older engines may not.
EJS_GLUE = '''
function require(name){const result=(lib?.lib ?? lib)[name]; if(!result){throw `Missing library: ${name}`;} return result;}
if (typeof structuredClone !== "function") { globalThis.structuredClone = function(x){return JSON.parse(JSON.stringify(x));}; }
'''

QJS_TAG = 'v0.18.0'
QJS_COMMIT = 'd7215b0ad3fc2c562e8317fd9bca058fd4863804'
QJS_WASM_SHA256 = '4ef7b09dbb5724525411878550dcd12d882028732f1a99caa1a2269cb5ed2480'  # Zig 0.17.1
QJS_FILES = ['gen/repl.c', 'gen/standalone.c', 'qjs.c', 'dtoa.c', 'libregexp.c', 'libunicode.c',
             'quickjs.c', 'quickjs-libc.c']


def run(*cmd, **kw):
    print('  ' + ' '.join(cmd))
    subprocess.run(cmd, check=True, **kw)


def ejs(tmp):
    print(f'EJS {EJS_VERSION}')
    run(sys.executable, '-m', 'pip', 'download', '--quiet', '--no-deps', '--only-binary=:all:',
        '--dest', tmp, f'yt-dlp-ejs=={EJS_VERSION}')
    wheel = next(os.path.join(tmp, f) for f in os.listdir(tmp) if f.endswith('.whl'))
    parts = {}
    with zipfile.ZipFile(wheel) as z:
        for name, want in EJS_HASHES.items():
            b = z.read('yt_dlp_ejs/yt/solver/' + name)
            got = hashlib.sha3_512(b).hexdigest()
            if got != want:
                sys.exit(f'{name}: SHA3-512 {got}, yt-dlp pins {want}')
            parts[name] = b.decode('utf-8')
    with open(os.path.join(OUT, 'ejs.js'), 'w', encoding='utf-8', newline='\n') as f:
        f.write(parts['lib.min.js'] + EJS_GLUE + parts['core.min.js'])
    print('  wrote ytmusic/ejs.js')


def zig():
    if os.environ.get('ZIG'):
        return os.environ['ZIG'].split()
    if shutil.which('zig'):
        return ['zig']
    return [sys.executable, '-m', 'ziglang']


def qjs(tmp):
    print(f'QuickJS-ng {QJS_TAG} for WebAssembly')
    src = os.path.join(tmp, 'quickjs')
    run('git', 'clone', '--quiet', '--depth', '1', '--branch', QJS_TAG,
        'https://github.com/quickjs-ng/quickjs.git', src)
    head = subprocess.run(['git', '-C', src, 'rev-parse', 'HEAD'], check=True, capture_output=True,
                          text=True).stdout.strip()
    if head != QJS_COMMIT:
        sys.exit(f'{QJS_TAG} is {head}, expected {QJS_COMMIT}')
    out = os.path.join(tmp, 'qjs.wasm')
    run(*zig(), 'cc', '-target', 'wasm32-wasi', '-s', '-O2', '-D_GNU_SOURCE', '-DQJS_BUILD_LIBC', '-w',
        '-D_WASI_EMULATED_PROCESS_CLOCKS', '-D_WASI_EMULATED_SIGNAL', *QJS_FILES, '-lm',
        '-lwasi-emulated-process-clocks', '-lwasi-emulated-signal', '-Wl,-z,stack-size=8388608',
        '-o', out, cwd=src)
    with open(out, 'rb') as f:
        got = hashlib.sha256(f.read()).hexdigest()
    if got != QJS_WASM_SHA256:
        print(f'  note: sha256 {got}, not the {QJS_WASM_SHA256} that Zig 0.17.1 builds')
    shutil.copyfile(out, os.path.join(OUT, 'qjs.wasm'))
    print('  wrote ytmusic/qjs.wasm')


def main():
    what = sys.argv[1:] or ['ejs', 'qjs']
    with tempfile.TemporaryDirectory() as tmp:
        for w in what:
            d = os.path.join(tmp, w)
            os.mkdir(d)
            {'ejs': ejs, 'qjs': qjs}[w](d)


if __name__ == '__main__':
    main()
