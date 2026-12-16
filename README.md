# Q2 Sync

A small Windows 11 app that syncs your music library to the SD card of a **Shanling Q2**.

![Q2 Sync](docs/preview.png)

## Features
- Fluent / Mica look with your Windows accent color and automatic light/dark mode
- Detects the SD card (card reader or Q2 in USB storage mode) and shows free space
- Copies only new or changed files: songs, covers, lyrics (`.lrc`), cue sheets and playlists
- **Preview** shows exactly what will be copied or removed before anything changes
- Optional **mirror** mode removes songs you deleted from your library (always asks first)
- Safe copies (temporary `.q2part` file, renamed when complete), free-space check, FAT32 4 GB limit handling
- Safe **Eject** button

Default library folder: `%USERPROFILE%\iCloudDrive\Music` (change it in the app).

## Download
Grab `Q2-Sync-x.y.z-portable.exe` from Releases. It's a single exe, no install.
SmartScreen may warn because it isn't signed: **More info → Run anyway**.

## Build
```
npm install
npx electron-builder --win portable --x64
```
