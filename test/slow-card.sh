#!/bin/bash
# Times a copy to a real exFAT file system on a pretend slow card (null_blk: 30 MB/s, one request at a
# time, 4 ms each), against writing out every file on its own, and checks what was copied.
# Needs root and the exfat and null_blk modules: for GitHub's machines (release.yml).
set -e
modprobe exfat && modprobe null_blk nr_devices=0 || { echo 'no exfat or null_blk here: skipped'; exit 0; }
n=/sys/kernel/config/nullb/q2
mkdir "$n"
for kv in size=2048 memory_backed=1 mbps=30 irqmode=2 completion_nsec=4000000 hw_queue_depth=1 submit_queues=1; do echo "${kv#*=}" > "$n/${kv%=*}"; done
echo 1 > "$n/power"
# Newer kernels name the disk after its folder
for d in /dev/q2 "/dev/nullb$(cat "$n/index")"; do [ -b "$d" ] && dev=$d && break; done
mkfs.exfat -L Q2TEST "$dev" >/dev/null
card=$(mktemp -d); mount -t exfat "$dev" "$card"
trap 'umount "$card"; echo 0 > "$n/power"; rmdir "$n"' EXIT
node "$(dirname "$0")/slow-card.js" "$card"
