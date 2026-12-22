#!/bin/bash
# Q2 Sync's copy against cp on pretend USB drives, with the options Ubuntu mounts them with.
set -e
modprobe exfat; modprobe vfat; modprobe null_blk nr_devices=0
c=/sys/kernel/config/nullb
card=$(mktemp -d)
i=0
for speed in "100 1000000" "30 4000000"; do set -- $speed
 for fs in vfat exfat; do
  i=$((i+1)); n=$c/q2$i; mkdir $n
  for kv in size=2048 memory_backed=1 mbps=$1 irqmode=2 completion_nsec=$2 hw_queue_depth=1 submit_queues=1; do echo "${kv#*=}" > "$n/${kv%=*}"; done
  echo 1 > $n/power
  for d in /dev/q2$i "/dev/nullb$(cat $n/index)"; do [ -b "$d" ] && dev=$d && break; done
  if [ $fs = vfat ]; then mkfs.vfat -F 32 $dev >/dev/null; mount -t vfat -o flush,utf8,shortname=mixed $dev $card; else mkfs.exfat $dev >/dev/null; mount -t exfat $dev $card; fi
  echo "== $fs, $1 MB/s"
  for t in 4 16 32; do echo "threads $t"; UV_THREADPOOL_SIZE=$t node "$(dirname "$0")/bench.js" "$card" $t; done
  umount $card; echo 0 > $n/power; rmdir $n
 done
done
