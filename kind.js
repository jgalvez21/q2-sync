// Whether a drive is the Q2's microSD or a USB drive for music, which has none of the Q2's options and
// is never synced for the first time without asking. A card reader is also a USB drive to the system,
// so in order: what you chose in Options, what the last sync wrote on the drive, and what it looks like.
'use strict';
const fs = require('fs');
const path = require('path');

const READER = /\b(sd|sdhc|sdxc|mmc|ms|cf|micro ?sd)\b|card|reader|multi|shanling|^generic.*(storage ?device|mass ?storage)/i;

// drive: {usb: on the USB port, model: what the hardware calls itself}
function looksLike(drive) {
  return drive.usb && !READER.test(drive.model || '') ? 'usb' : 'card';
}

async function kindOf(drive, chosen) {
  if (chosen === 'usb' || chosen === 'card') return chosen;
  if (drive.root) {
    try {
      const { kind } = JSON.parse(await fs.promises.readFile(path.join(drive.root, '.q2sync', 'state.json'), 'utf8'));
      return kind === 'usb' ? 'usb' : 'card';     // before 1.3.2 there were only cards
    } catch { }
    if (fs.existsSync(path.join(drive.root, '.ytmusic'))) return 'card';
  }
  return looksLike(drive);
}

module.exports = { looksLike, kindOf };
