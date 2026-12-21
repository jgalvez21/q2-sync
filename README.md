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
- **YouTube Music Premium Audio** for [q2-ytmusic](https://github.com/jgalvez21/q2-ytmusic): prepares
  YouTube's player for the card so the Q2 can play 256 kbps AAC (see below)

Default library folder: `%USERPROFILE%\iCloudDrive\Music` (change it in the app).

## YouTube Music (256 kbps)

With [q2-ytmusic](https://github.com/jgalvez21/q2-ytmusic) 1.2 or later on the card and a YouTube Music
Premium account, the Q2 can stream songs at 256 kbps AAC instead of 128. YouTube scrambles those
stream addresses with its player's JavaScript, and preparing that player takes more memory than the
Q2 has, so Q2 Sync does it on the PC:

1. It downloads YouTube's current TV player, prepares it with yt-dlp's EJS solver and compiles it to
   QuickJS bytecode, then checks the bytecode gives the same answers as the original.
2. It writes `.ytmusic/player/player.qbc` and `player.json` to the card. The Q2 runs that bytecode
   in its own QuickJS while it plays.

The **YouTube Music** panel shows the card's player
and when it was made. **Update** checks YouTube for a newer player right away; with **Every sync** on (the
default), Q2 Sync checks after every sync and only rewrites the card when
YouTube has changed its player. When YouTube changes it, the Q2 plays at 128 kbps until the card is
updated again. It takes a couple of seconds and runs outside the window, so the app stays responsive.

If the card doesn't have q2-ytmusic yet, the panel says how to add it. If it was unzipped into a
folder instead of the card's root (Windows' Extract All does that), **Move it** puts it in place.

Nothing is sent anywhere but YouTube, and the player only goes to your card. Mirror mode leaves the
card's hidden app folders (`.ytmusic`, `.q2`…) alone.

## Download
From [Releases](https://github.com/jgalvez21/q2-sync/releases): `Q2-Sync-Setup-x.y.z.exe` installs it
with Start menu and desktop shortcuts, or `Q2-Sync-x.y.z-portable.exe` is a single exe, no install.
SmartScreen may warn because it isn't signed: **More info → Run anyway**.

A release is built on GitHub's Windows machines: **Actions → Release → Run workflow** with the tag
`v` + the version in package.json (e.g. `v1.1.0`).

## Build
```
npm install
npx electron-builder --win portable --x64
```

`ytmusic/ejs.js` and `ytmusic/qjs.wasm` are rebuilt from their pinned sources by
`python tools/ytmusic-assets.py` (needs pip, git and Zig: `pip install ziglang==0.17.1`). Both come
out byte for byte the same. See NOTICE for their licences.

## Sponsor

If Q2 Sync is useful to you, you can support it on [GitHub Sponsors](https://github.com/sponsors/jgalvez21). ♥

## License

MIT. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
