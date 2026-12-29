**New in 1.8.0**

- **Renamed songs aren't copied twice.** When a song has a new name in your library, Q2 Sync finds it on the card or USB drive under the old one and asks: rename it there, without copying it, or copy it again.
- **Songs your library has twice**, such as `Song.flac` and `Song(1).flac`: it asks before copying the second one, and remembers the answer.
- It works on cards and USB drives, not on phones. Copies that were already there twice stay: delete the extra one from your library with "Remove songs I deleted" on.
- **Windows:** the installer is now an .msi inside a ZIP. If you have 1.7.0 or older, remove it first in Settings → Apps: your settings stay.

**What has been tried:** renaming, moving to another folder, other tags and songs there twice, with the app itself on pretend drives. Not yet tried on a real USB drive or card.
