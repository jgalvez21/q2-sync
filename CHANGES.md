**Not tried on a real Q2:** Q2 Sync 1.10.5 and YouTube Music 1.7.4 were tested on computers only, with pretend cards, drives and phones, made-up libraries and a simulated YouTube. Not tried with a library in iCloud, nor signing in with a real account.

**Known problem, not fixed:** with Bluetooth headphones, YouTube Music on the Q2 can go silent after moving within an online song or skipping, and stay silent in the songs after it.

**New in 1.10.5**

- **Sign in waits for the whole sign-in.** Q2 Sync closed the Firefox window as soon as YouTube knew you, when Firefox could still lack part of it. Now it leaves it open some seconds more.
- **YouTube Music 1.7.4 for the Q2 comes with it.** It keeps the cookies YouTube renews, as a browser does, and its log says which sign-in was refused. Press Update app, then turn the Q2 off and on.

**From 1.10.4, which wasn't published**

- **Sign in gives the Q2 a sign-in of its own.** A new Firefox window opens, you sign in to YouTube Music there, and Q2 Sync puts that on the card, closes the window and deletes what it used. Before, it copied the one of your everyday Firefox, which goes on renewing it: the likely reason for "YouTube refused the sign-in" on the Q2.
- **YouTube Music 1.7.2 for the Q2 comes with it.** Press Update app, then turn the Q2 off and on.
  - Every page has icons, and the menu shows Sign In Again when YouTube refuses the sign-in. `.ytmusic/log.txt` says why.
  - It comes back to 256 kbps by itself after a Wi-Fi drop.
- A song whose only change is its date isn't copied again, and a song your library has twice, as X and X(1), is known also when the two have other tags.

**From 1.10.3, which wasn't published**

- **Q2 Store shows every theme.** Ten were left out: Core, Cupertino, Cupertino Compact, Prism, Neo, Dial, CD Noir, Vinyl Strobe, Monodeck and Liquid Disc. They need Q2 Pod 2.1.3 or later on the Q2, and the store says so.
- **New themes and apps appear by themselves**, without a new Q2 Sync and without closing it.
- Apps and games without a description, such as SomaFM, YouTube and Audiobookshelf, now have the one from Q2 Pod's page, and so will new ones.
- A theme's page shows all the looks in its download, such as Core's colours or Unix's eleven.

**From 1.10.2**

- **YouTube Music 1.6.0 for the Q2 comes with it.** Press Update app in the YouTube Music panel, then turn the Q2 off and on.
  - The menu has your library's Albums, Artists, Subscriptions and Podcasts too, below Songs, Liked Songs and Playlists.
  - Songs show their cover at the left in the lists.
  - The next songs are made ready ahead, so skipping quickly in a long shuffle starts them sooner, and moving within a song waits less.
  - Settings has Stop YouTube Music, which ends the app and frees its memory.
  - It uses less memory, and `.ytmusic/log.txt` says where the sound stops.

**From 1.10.1, which wasn't published**

- **YouTube Music 1.3.3 for the Q2.**
  - It asks YouTube for the visitor id it wants, for "Sign in to confirm you're not a bot", which stopped Premium audio.
  - While a song plays, 256k, 128k or Opus next to the Wi-Fi sign says what YouTube really sent. Now Playing's ⋯ has the details.

**From 1.10.0, which wasn't published**

- **YouTube Music and YouTube on the Q2: sign in to both with one button.** Press Sign in in the YouTube Music panel and Q2 Sync takes your account from Firefox, checks it with YouTube Music and puts it on the card, for each of the two apps that's there. If you aren't signed in there, it opens YouTube Music in Firefox and goes on by itself once you are. No more copying cookies by hand.
- **YouTube Music 1.3 for the Q2 comes with it.** Press Update app in the same panel: your sign-in stays. The panel shows the version on the card, and a copy unzipped by hand in another folder, which the Q2 never opens, is taken away. Turn the Q2 off and on afterwards.
  - A song goes on from the same point if YouTube cuts the connection.
  - Home and Explore are in the menu, and Search is easy to find: an artist's name gives that artist's songs only, without karaoke.
  - Shuffle Everything and the song count are your library only, and you can add songs to it from Search.
  - The sign-in isn't lost if Wi-Fi fails, and `.ytmusic/log.txt` says why a song was cut or Premium failed. It tells an expired sign-in from an account without Premium.
  - From 1.3.1 on, the app changes to a newer version on the card by itself once the music stops.

**From 1.9.3, which wasn't published**

- When a copy stands still, Q2 Sync says for how long and what it's waiting for: the card or USB drive, or your library (a song iCloud is still downloading). Details say afterwards where it stood still the longest, now also on Windows.
- The speed shown is that of the last seconds, not the average since the start.

**From 1.9.2, which wasn't published**

- **Windows:** the installer goes over any earlier Q2 Sync, also one from the old Setup .exe or what was left of it, without asking you to remove anything first. Your settings stay.

**From 1.9.1, which wasn't published**

- **Windows:** the installer shows its windows, says when this version is already installed (and offers to repair or remove it).
- The version is shown in the window.
- **Renaming many songs doesn't duplicate them.** Songs are known by their audio, so new names, folders, tags or covers are recognized, also with FLAC to AAC on or just turned on or off. If another program is still renaming them, Sync both ways stops and changes nothing.
- Sync both ways brings a song only once when the device has it twice, and two songs that only share a name stay as they are.

**From 1.9.0, which wasn't published**

- **Sync both ways**, for cards and USB drives. Songs you add, change, rename or delete there go to your library too. It's off until you turn it on for each device, in the options.
- **Your library is protected.** The first sync deletes nothing from it, it always asks before deleting, replacing or renaming, and what goes ends in the Recycle Bin or trash. If the device is empty, was formatted or can't be read, or many songs are missing at once, nothing is deleted.
- With a library in iCloud, a song you agree to delete also goes from your other devices.

**From 1.8.0, which wasn't published**

- **Renamed songs aren't copied twice.** Q2 Sync finds them on the card or USB drive under the old name and asks. It also asks before copying a song your library has twice.
- **Windows:** the installer is now an .msi inside a ZIP.
