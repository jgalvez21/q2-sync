# Q2 Sync

A small app for Windows 11 and Ubuntu that syncs your music library to the SD card of a **Shanling Q2**, to a
USB drive, to a music app on an **iPhone** or to an **Android** phone.

![Q2 Sync on Windows](docs/preview.png)
![Q2 Sync on Ubuntu](docs/preview-linux.png)

## Features
- On Windows, a Fluent / Mica look with your accent color and automatic light/dark mode; on Ubuntu, a
  macOS 27 style dark glass window that uses your GNOME font and window-button side
- Detects the SD card (card reader or Q2 in USB storage mode) and shows free space
- Copies only new or changed files: songs, covers, lyrics (`.lrc`), cue sheets and playlists
- Knows a **renamed song**: asks, and renames it on the card instead of copying it again (see below)
- **Preview** shows exactly what will be copied or removed before anything changes
- Optional **mirror** mode removes songs you deleted from your library (always asks first)
- One card, several computers: sync it from Windows and Ubuntu without one undoing the other (see below)
- Safe copies (temporary `.q2part` file, renamed when complete), free-space check, FAT32 4 GB limit handling
- Safe **Eject** button
- Optional **FLAC to AAC** copies, chosen for each device, to fit more music and copy faster (see below)
- **Q2 Store**: installs, updates and removes the Q2's apps, games and themes on the card (see below)
- **Q2 Pod firmware**: puts the latest update on the card, checked, ready to install on the Q2 (see below)
- **YouTube Music Premium Audio** for [q2-ytmusic](https://github.com/jgalvez21/q2-ytmusic): prepares
  YouTube's player for the card so the Q2 can play 256 kbps AAC (see below)

Default library folder: `%USERPROFILE%\iCloudDrive\Music` on Windows; on Ubuntu `~/iCloud Drive/Music`,
or your Music folder without it. Change it in the app.

## One card, several computers

Each sync leaves a record on the card (`.q2sync/state.json`, sizes and dates of the songs and the
names of your computers), so a computer with an older library doesn't undo another one's changes:

| On the card and in this library | What happens |
|---|---|
| Changed on one computer only | That change goes to the card |
| The same song, only its date is another (iCloud dates what it downloads on each computer) | Not copied: the start, middle and end of both are compared, once |
| Changed on both, or this library is behind | The newest stays; Details says which |
| Only on the card, deleted from this library | With **Remove songs I deleted**, removed after asking |
| Only on the card, never in this library | Stays, unless you choose to remove it |
| Removed on another computer, still in this library | Asks whether to put it back |

Answers are remembered on the card, per computer; **Options → Conflict answers → Reset** asks again.
An empty or partly unreadable library (iCloud offline) never removes anything. Q2 Sync 1.1 doesn't
know the record: use 1.2 or later on every computer.

## Sync both ways

Off by default, and chosen for each card or USB drive (not phones) in the options. Songs you add, change, rename or delete
on the device then go to your library too. Your library is protected:

- **The first sync deletes nothing from it.** Later, a song only counts as deleted on the device if both had it at the end
  of the last sync with that same device, library and folder, and the library's file hasn't changed since.
- **It asks before deleting, replacing or renaming** anything in it, with the names. Pressing Enter never says yes to deleting.
- **Deleted and replaced files go to the Recycle Bin or trash.** If one can't, it stays.
- **In doubt it deletes nothing:** a device that is empty, formatted, swapped, restored from a backup or can't all be read,
  or many songs missing at once (over 100, over a tenth of them when that's more than 20, or over half when 5 or more).
- Each song is checked again right before it goes. Other dates, hours, upper case or accents aren't changes.
- AAC copies made from FLACs never come back to the library.
- If the library changes while Q2 Sync compares it, because another program is renaming songs, it stops and changes nothing.
- No song ends up twice: one that has another name, folder or tags on the other side is known by its audio (FLAC, MP3 and
  M4A). Two songs that only share a name are never put in each other's place. The same song in two formats counts as two.

If your library is in iCloud, what is deleted there also goes from your other devices. What was done in the library is
written in `library-changes.log`, next to the app's settings.

## Renamed songs

Songs are known by their name, so before copying a new one Q2 Sync looks for the same song on the card or USB drive
under a name your library no longer has, and asks:

- **Rename them:** the song takes its new name there, without being copied. If its tags changed too (FLAC only), the
  new file is copied and the old one is removed once it's there. **Copy them again** leaves both.
- If your library itself has a song twice (`Song.flac` and `Song(1).flac`), it asks before copying the second one. It knows it by its audio, also when the two have other tags.
  **Leave them out** is remembered while the first one stays in your library; **Reset** forgets it.

Two files are the same song when they have the same size and the same bytes at the start, middle and end, or when
they're FLACs of the same size with the same audio. The same recording as MP3 and FLAC counts as two. Copies that were
already there twice stay. Not on phones: reading their songs back takes long.

## FLAC to AAC

**Options → Convert FLAC to AAC** (off unless you turn it on) is a choice for each device: a phone or USB drive can
get your FLACs as AAC at 256 kbps in `.m4a`, usually less than half the size, while the Q2's card keeps the FLACs.

- Your library is only read. Songs are converted in a temporary folder, a few at a time, and deleted once copied.
- Tags and the front cover go along. Above 48 kHz it becomes 44.1 or 48 kHz, and more than two channels become two.
- Turning it on or off replaces the copies already on the device, after asking, and removes each one only once its
  replacement is there. The choice is kept on the device, so your other computers follow it.
- Playlists and cue sheets that name a `.flac` are copied with the `.m4a`'s name.
- A FLAC stays FLAC when the library has an `.m4a` with the same name next to it.
- Every computer that syncs such a device needs Q2 Sync 1.6 or later; an older one stops and says so.

`convert.js` runs a small FFmpeg that comes with Q2 Sync (`tools/ffmpeg.sh` builds it).

## USB drive

A USB drive shows up next to your cards, marked as a USB drive and without the Q2's options (YouTube Music). It has
its own folder setting, Music unless you change it. The first time, Q2 Sync asks before touching it, and it never
removes anything but music there. If a card reader is taken for a USB drive, or the other way round, change it in
**Options → Use this drive as**. External disks show up with **Show all drives** on.

## iPhone

Connect the iPhone with its cable, unlock it and tap **Trust**. It shows up next to your cards, and the
music goes to the files of [One Player](https://apps.apple.com/app/id1614115295), or of another app that shares
its files over USB (**Options → App on the iPhone**), in a folder called Music. The same rules for several
computers apply: the record is in the app's files. Q2 Sync only removes songs, never the app's other files.

A card and an iPhone can sync at the same time: start one, choose the other and start it too.

One Player shows the new songs after **Settings → Scan Local Audio Files** ([its guide](https://oneplayer.cn/guide/import/datacable-import.html));
no app can press that for you. A song that was copied and is no longer in the app's files (it was imported or
deleted there) isn't copied again until it changes or you press **Conflict answers → Reset**.

- **Ubuntu:** needs `usbmuxd`, which Ubuntu Desktop has.
- **Windows:** needs Apple Devices or iTunes installed, for Apple's USB driver and service.

Q2 Sync talks to the iPhone itself (`iphone.js`), without iTunes or libimobiledevice. The tests use
a pretend iPhone (`test/fake-iphone.js`).

## Android

Connect the phone, unlock it and choose **File transfer** in its USB notification. The music goes to the
phone's Music folder, where players find it by themselves. Nothing to install on the phone. Ubuntu Desktop and
Windows have what this needs. On Ubuntu, Q2 Sync talks to the phone's USB itself (`mtp.py`), because GNOME searches
the phone again for every song; the phone leaves Files during a sync and comes back after it. If that can't be done, it
copies through GNOME, slower, and Details say why (`Q2SYNC_DIRECT=0` always does it so). On Windows it uses Windows
Portable Devices (`wpd.cs`, which PowerShell compiles when a phone is looked for), tested with a pretend phone only.

MTP can't set a song's date, so the record also keeps the one the phone gave it.

## Q2 Store

Discover, Apps, Games, Themes and Installed show the list of Q2 Pod's own App Store
([sources.list](https://github.com/DiamondBond/q2-pod/blob/main/sources.list) and
[q2-pod-themes](https://github.com/DiamondBond/q2-pod-themes)), plus YouTube Music, and install from the computer to the
card in a reader or to the Q2 in USB storage mode.

- Each app comes from its author's latest GitHub release. The download has to match the size and SHA-256 GitHub recorded,
  hold only safe files of that app, and read back the same from the card. Only then does it replace the old one, and if
  a step fails the old one goes back. GitHub allows 60 of these questions an hour from one internet connection.
- Files and records are the ones the Q2's App Store makes (`.<id>/` or `.q2/apps/<id>/`, `.q2/store/apps/<id>.tag`), so
  the Q2 can update and remove them too. Needs Q2 Pod 2.0.6 or later.
- An update keeps what the app saved. Remove deletes its whole folder, with its sign-in and downloads.
- Apps are made by other people and can read and change the card. The store says which ones run as root.
- The list is read again when Q2 Sync is used, at most every ten minutes, so new apps and themes appear without a new
  Q2 Sync. A theme made for newer firmware says so: an older Q2 leaves it off its own list.
- A theme's page shows every look in its download (variants, dark and light).
- The language packs aren't listed: the Q2 installs those in System settings → Language.

`store.js` does the work, `store-text.json` has the descriptions, and `ui/store.js` draws it.

## Q2 Pod firmware

**Q2 Firmware** (a panel in the window on Windows) downloads the latest [Q2 Pod](https://github.com/DiamondBond/q2-pod)
release and puts it at the card's root as `update.tar`, the name and place the Q2 looks for. Then, on the Q2 with its
battery charged: **System settings → System Update → TF card update**. Q2 Sync doesn't change the Q2 by itself, and it
can't tell from the card which version the Q2 runs (**System settings → About** does).

Before the file is ready on the card, all of this must hold, or the card stays as it was:

- the release and its file were published by Q2 Pod's author, and the SHA-256 the author lists in the release's
  notes is the one GitHub recorded for the file
- the download has that size and SHA-256
- it's an update for the Shanling Q2, of that version, with the kernel and system images whole (their MD5s)
- the copy on the card reads back the same

The panel also checks the copy on the card again each time it shows it. Q2 Pod's releases aren't signed, so nobody
can detect a change made by someone in control of the author's own GitHub account.

## YouTube Music sign-in

**Sign in** in the YouTube Music panel signs the Q2 in with your account, without copying cookies by hand
(`own-firefox.js`, `signin.js`). It does the same for the store's [YouTube](https://github.com/lampsonlnguyen/q2-youtube)
app when it's on the card. It needs Firefox on this computer:

1. A Firefox window of its own opens at music.youtube.com, with a new, empty profile. If Firefox
   greets you first, press Continue. You sign in there; your everyday
   Firefox isn't touched. Until 1.10.3 the sign-in was copied from that one, which goes on renewing it: the likely reason
   why YouTube stopped taking the Q2's copy.
2. Q2 Sync reads YouTube's cookies, and no others, from that profile, and asks YouTube Music whose they are, to show the
   name. The cookies go to YouTube and to your card only.
3. It closes that window, without signing out, and deletes the profile.
4. It leaves the sign-in on the card in each app's `cookies.txt` (`.ytmusic`, `.youtube`), in place of any earlier one.
   Open each app on the Q2 with Wi-Fi on: it takes it, checks it and deletes that file.

Firefox is found as Windows' Run box or the terminal finds it; `Q2SYNC_FIREFOX` can name another.

If that window can't be opened, the sign-in of your everyday Firefox is used, and Q2 Sync says so. YouTube can still end
a sign-in when it wants: press **Sign in again** then.

Until you open the apps, anyone with the card can read that file, and afterwards each app's own `auth.json`: they open
your YouTube account, so treat the card as a key. With several Google accounts, the first one is used. Chrome and Edge
encrypt their cookies for themselves only, so they can't be used.

## YouTube Music (256 kbps)

**Install** in the YouTube Music panel puts q2-ytmusic 1.7.4, which comes with Q2 Sync, on the card, and
updates an older one without touching your sign-in or settings.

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

If q2-ytmusic was unzipped into a
folder instead of the card's root (Windows' Extract All does that), **Move it** puts it in place. If the root has one
too, that's the one the Q2 opens: **Update app** updates it and takes the other copy's program away. Turn the Q2 off
and on afterwards, because it keeps an open app in memory.

Nothing is sent anywhere but YouTube, and the player only goes to your card. Mirror mode leaves the
card's hidden app folders (`.ytmusic`, `.q2`…) alone.

## Download
From [Releases](https://github.com/jgalvez21/q2-sync/releases), one ZIP for each system:

- **Windows:** `Q2-Sync-x.y.z-Windows.zip` has an `.msi` that installs it for you, without administrator rights, with
  Start menu and desktop shortcuts. SmartScreen may warn because it isn't signed: **More info → Run anyway**. It installs
  over any earlier version, also one from the Setup `.exe` used up to 1.7.0. Your settings stay.
- **Ubuntu 24.04 or later:** unzip `Q2-Sync-x.y.z-Ubuntu.zip` and run `sudo apt install ./q2-sync_x.y.z_amd64.deb`.

There's no AppImage because
Ubuntu's AppArmor rules stop Electron's sandbox in one. FAT and exFAT cards can't hold `: ? " * < > |` or a
final dot in a name, so there those characters become `_` (and the dot goes) in the copy on the card.

A release is built on GitHub's machines: **Actions → Release → Run workflow** with the tag
`v` + the version in package.json (e.g. `v1.1.0`).

## Build
```
npm install
npm test
npx electron-builder --win msi --x64   # on Windows
npm run dist:linux   # installs in /opt/q2-sync: Chromium's sandbox can't start from a path with a space
```

`ytmusic/ejs.js` and `ytmusic/qjs.wasm` are rebuilt from their pinned sources by
`python tools/ytmusic-assets.py` (needs pip, git and Zig: `pip install ziglang==0.17.1`). Both come
out byte for byte the same. See NOTICE for their licences.

## Sponsor

If Q2 Sync is useful to you, you can support it on [GitHub Sponsors](https://github.com/sponsors/jgalvez21). ♥

## License

MIT. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
