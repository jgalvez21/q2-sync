#!/bin/bash
# mtp.py and GNOME with a phone on a real USB bus, as far as Linux can tell: uMTP-Responder (another project's MTP, as
# the phone) on a pretend USB controller of this computer's. Run as root on a throwaway machine (GitHub's).
set -e
apt-get install -y umtp-responder gvfs-daemons gvfs-backends gvfs-fuse libglib2.0-bin libmtp-runtime dbus-x11 linux-tools-generic "linux-tools-$(uname -r)" >/dev/null
for m in libcomposite usb_f_fs usbip-vudc vhci-hcd; do modprobe $m; done
usbip=$(ls /usr/lib/linux-tools/*/usbip /usr/lib/linux-tools-*/usbip 2>/dev/null | head -1); usbipd=$(ls /usr/lib/linux-tools/*/usbipd /usr/lib/linux-tools-*/usbipd 2>/dev/null | head -1)
rm -rf /tmp/phone-store; mkdir -p /tmp/phone-store /etc/umtprd /dev/ffs-umtp
cat > /etc/umtprd/umtprd.conf <<CONF
loop_on_disconnect 1
storage "/tmp/phone-store" "Internal shared storage" "rw"
manufacturer "OnePlus"
product "GM1911"
serial "1a2b3c4d"
firmware_version "1"
interface "MTP"
usb_vendor_id 0x22D9
usb_product_id 0x2764
usb_class 0x6
usb_subclass 0x1
usb_protocol 0x1
usb_dev_version 0x3008
usb_functionfs_mode 0x1
usb_dev_path "/dev/ffs-umtp/ep0"
usb_epin_path "/dev/ffs-umtp/ep1"
usb_epout_path "/dev/ffs-umtp/ep2"
usb_epint_path "/dev/ffs-umtp/ep3"
usb_max_packet_size 0x200
CONF
g=/sys/kernel/config/usb_gadget/phone; mkdir -p $g; cd $g
echo 0x22d9 > idVendor; echo 0x2764 > idProduct; echo 0x0200 > bcdUSB
mkdir -p strings/0x409 configs/c.1/strings/0x409 functions/ffs.mtp
echo 1a2b3c4d > strings/0x409/serialnumber; echo OnePlus > strings/0x409/manufacturer; echo GM1911 > strings/0x409/product; echo mtp > configs/c.1/strings/0x409/configuration
ln -s functions/ffs.mtp configs/c.1/; cd - >/dev/null
mount -t functionfs mtp /dev/ffs-umtp
"$usbipd" --device -D
# GNOME resets the phone's USB when it lets go of it. Android starts its MTP again; this program has to be started again.
phone() {
  while true; do
    umtprd > /tmp/umtprd.log 2>&1 & local p=$!
    sleep 1; echo usbip-vudc.0 > $g/UDC; sleep .5
    "$usbip" attach -r 127.0.0.1 -d usbip-vudc.0
    while kill -0 $p 2>/dev/null && ! grep -q "Read Error" /tmp/umtprd.log; do sleep .3; done
    echo "The phone's USB was reset: $(date +%T)"
    "$usbip" detach -p 0 || true; "$usbip" detach -p 00 2>/dev/null || true
    echo > $g/UDC || true; kill $p 2>/dev/null || true; wait $p || true; sleep .5
  done
}
set +e; phone & watch=$!; sleep 5; set -e
# The next tests mustn't find this phone
trap 'kill $watch; "$usbip" detach -p 0 || true; pkill umtprd || true; sleep 2; ls /sys/bus/usb/devices' EXIT
lsusb; lsusb -t
dbus-run-session node "$(dirname "$0")/usb-phone.js" || { cat /tmp/q2usb-*/home/.cache/q2-sync-phone.log; tail -30 /tmp/umtprd.log; dmesg | tail -20; exit 1; }
