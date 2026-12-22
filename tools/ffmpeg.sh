#!/bin/bash
# Builds ffmpeg/ffmpeg (Linux) and ffmpeg/ffmpeg.exe (Windows): FFmpeg cut down to what convert.js uses, reading
# FLAC and writing AAC in .m4a, so each is a few MB and LGPL. Needs git, gcc, nasm and gcc-mingw-w64-x86-64 (Ubuntu).
#   tools/ffmpeg.sh [WORK_DIR]
set -euo pipefail
TAG=n8.1.4
COMMIT=b591b1fc0f69af869a2462963b96ef8aeeb456b6
out=$(cd "$(dirname "$0")/.." && pwd)/ffmpeg
work=${1:-$(mktemp -d)}
mkdir -p "$out" "$work"
[ -d "$work/src" ] || git clone --depth 1 -b $TAG https://github.com/FFmpeg/FFmpeg "$work/src"
[ "$(git -C "$work/src" rev-parse HEAD)" = $COMMIT ] || { echo "$TAG isn't the commit expected"; exit 1; }

build() {   # folder, file, configure's options for that system
  mkdir -p "$work/$1"; cd "$work/$1"
  "$work/src/configure" --disable-everything --disable-autodetect --disable-doc --disable-debug --disable-network \
    --disable-ffplay --disable-ffprobe --disable-avdevice --extra-ldflags='-static -s' \
    --enable-protocol=file,pipe --enable-demuxer=flac --enable-decoder=flac,mjpeg --enable-parser=flac,mjpeg,png \
    --enable-encoder=aac --enable-muxer=ipod --enable-filter=aresample,aformat,anull,atrim,null,format "${@:3}"
  make -j"$(nproc)" "$2"
  cp "$2" "$out/$2"
}
build linux ffmpeg --enable-pthreads
build windows ffmpeg.exe --enable-w32threads --arch=x86_64 --target-os=mingw32 --cross-prefix=x86_64-w64-mingw32-
cp "$work/src/COPYING.LGPLv2.1" "$out/"
ls -l "$out"
