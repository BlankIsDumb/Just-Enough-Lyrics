# Just Enough Lyrics

![Fullscreen view: Thai and Japanese vocals on opposite sides, furigana above the kanji](docs/images/fullscreen.jpg)

Animated, synced lyrics for Spotify, as a Spicetify extension. Originally a
fork of [Beautiful Lyrics](https://github.com/surfbryce/beautiful-lyrics) by
surfbryce, then picked up a new name, a settings menu roughly the size of a tax
return, and a validation log longer than most short stories.

The pitch: the pretty lyrics, minus whatever you personally find annoying. Too
much glow? Off. Lines bouncing like they had three espressos? Off. Blur on
everything except the line you're reading? Configurable, obviously. Most of
these switches exist. The rest are on a to-do list with no natural predators.

A lot of the code and docs were written with Claude, man's literally owned the repo atp. A human picked every fight
with CSS, made the calls, and answers for what breaks.

Current build: **6.0.0**. The fine print lives in [LOCAL.md](LOCAL.md)
(where every setting is and what it actually does) and [VALIDATION.md](VALIDATION.md)
(what was tested, how, and what wasn't).

This is its own project now. If something breaks, report it here, and please
don't go bother the original author about it they didn't do this, and I should prolly detach the fork at this point.

## Changes in this Fork
- almost everything is now a toggle (customizable)
- tons of qol fix: caching fix, refactor the background (resource hogger), etc.
- conversions/reading: pinyin, korean, furigana, katakana, romaji (all of these handles wordsync btw)
- customizable nowplaying card: length, size, padding, etc.
- display mode per lyric type: line sync/word sync, threshold customizable

## Overview

**Where lyrics show up**

- The Now Playing sidebar card (Default, Extended or Max height, or turn it off
  and get your sidebar back), the full lyrics page, and fullscreen/cinema for
  when you're fully committing to the bit.
- Two small buttons in the bottom-right of the lyrics page and fullscreen. One
  swaps the lyric source for this song, with "Clear this song's cache" for when a
  source got it wrong. The other is quick settings, so you don't have to open the
  tax return.

**Where lyrics come from**

- Five sources, including LRCLIB, the AMLL community TTML database, Spotify's own
  lyrics and Spicy. They all get asked; word-by-word timing beats line-by-line,
  and you can overrule the pick per song.
- One source falling over doesn't take the rest with it, and "too many requests"
  gets a polite cooldown, not a retry storm.
- Answers are cached for 14–30 days, so the 400th listen of your current
  obsession costs zero requests. Clearing the cache never touches tokens or
  settings.
- Local files work too, looked up by their tags.

None of it is locked in: switch the source mid-song from the corner menu, no
reload, and if word-by-word is too much, **Word sync → Text detail → Line** shows
word-synced songs line by line instead, per view.

<img src="docs/images/card-furigana.jpg" alt="Now Playing card with furigana above the kanji" width="320">

**What it does to the text**

- Word-synced, line-synced and plain lyrics, overlapping lead and backing vocals,
  and scrolling that follows whoever is actually singing.
- Japanese as Romaji, Kana, or Furigana stacked above the kanji; Chinese pinyin;
  Korean romaja. Replace the original or float above it. The dictionaries ship
  inside the extension (which is why the file is 27 MB), so nothing downloads
  mid-song.
- Separate looks for word-synced and line-synced lyrics in every view: presets
  (Classic, Minimal, Balanced, or Custom, which is what you get the moment you
  touch anything), highlight, glow, scale, motion, blur.
- One font for everything, plus sizes, weights, line height and column width per
  view.
- Context: show only the lines near the current one, or mute the rest.
  Fullscreen can fade them out by distance, like a slightly dramatic memory.
- Dots for instrumental breaks, gap hold for line lyrics, a global delay plus
  per-view offsets for when the lyrics and the singer disagree, and an anchor for
  where the current line sits.

**What it costs**

Pretty isn't free. The full Classic look on the lyrics page can keep more than
one CPU core busy while a song plays; Minimal is a fraction of that. Nothing runs
when nothing shows lyrics, a hidden card stops animating, and a minimized Spotify
does almost nothing. Making scale and motion cheap is the next big job.

If Task Manager says Spotify wrote 17 GB of "I/O" today: relax. That's the
lyrics being handed to Spotify's GPU process, not your SSD dying. The extension
itself writes about 30 KB to disk per new song.

**Not here (yet)**

Translation. Smarter matching for remasters, live versions and alternate titles.
Linux testing (Windows gets checked every build; macOS once, and it survived).
Word timing for every song ever recorded: no.

**Privacy**

No analytics, no hosted fonts or dictionaries, no update server phoning home.
Lyrics requests go only to the lyric sources (some of them through Spicetify), and
none of them carries your Spotify username. Your Spotify credentials stay in
Spotify.

## Installation

There's no release download yet. One will appear here eventually, and it will be
a single `.mjs` file. Until then, build it yourself (see [Building](#building),
three commands), or grab `dist/just-enough-lyrics.mjs` straight from this repo.

You need a working [Spicetify](https://spicetify.app) first. If you also have
the original Beautiful Lyrics installed, turn it off, or the two will fight over
your lyrics.

## Install / update

### Windows

From the repo folder:

```powershell
./scripts/install.ps1
```

It copies the extension into Spicetify's user `Extensions` folder (the one inside
`spicetify path userdata`), registers it, and checks that Spicetify really picked
up the new copy. It keeps your theme and other extensions, backs up your config
and the previous build first, and puts everything back if anything fails. An
older install of this fork under a previous file name gets migrated
automatically. Restart Spotify afterwards.

If PowerShell refuses to run scripts, use the manual steps below instead of
loosening your execution policy.

### Everywhere else (or if you'd rather do it by hand)

1. Run `spicetify path userdata` and open the `Extensions` folder inside it
   (create it if it isn't there).
2. Copy `just-enough-lyrics.mjs` into it. `spicetify path -e just-enough-lyrics.mjs`
   should now print that file.
3. Register it and apply:

```sh
spicetify config extensions just-enough-lyrics.mjs
spicetify apply
```

If you used this fork under an older file name, remove that registration first
(`spicetify config extensions beautiful-lyrics-local.mjs-`, or
`beautiful-lyrics.mjs-` for the old release name) so two copies don't run at once.

### Updating

Replace the file (or rerun the installer), then:

```sh
spicetify refresh -e
```

and restart Spotify.

### Removing

```sh
spicetify config extensions just-enough-lyrics.mjs-
spicetify apply
```

## Building

Node.js 20 or newer, then from the repo:

```sh
npm ci
npm test
npm run build
```

You get `dist/just-enough-lyrics.mjs`, one self-contained file with the styles
and language data baked in. The build checks the bundled dictionaries against
their originals and refuses to finish if anything was mangled. A copy also lands
in `Extension/Builds/Release/`, and the old file names
(`dist/beautiful-lyrics-local.mjs`, `Extension/Builds/Release/beautiful-lyrics.mjs`)
get identical copies so old installs keep working. Only one copy ever runs, even
if several are registered.

Edit the TypeScript and SCSS under `Extension/`, not the built files. The npm
commands are the supported way to build; the older build tooling in the repo is
historical.

## First things to set

Settings open from the topbar icon. A few worth knowing:

- **Behavior → Fetch lyrics → When required** waits until something actually
  shows lyrics. With **Now Playing → Enabled** on, the card counts, so it'll still
  fetch on every song change.
- **Timings → Lyric delay (s)** shifts lyrics in every view, and **Now Playing
  offset (s)** / **Fullscreen offset (s)** fine-tune each view. Positive means later.
- **Text preset → Minimal** is the cheap, calm look. Change any effect and the
  preset becomes Custom.
- **Gap dots → Show after (s)** sets how long a pause needs to be before dots
  appear; 0 turns them off.
- Every setting has a question-mark button explaining it, with the Classic value
  at the bottom. "Fullscreen" settings also cover the lyrics page and cinema.

The full tour is in [LOCAL.md](LOCAL.md).

## Bugs

Include the Spotify track link, which source the lyrics came from (the corner
menu shows it), your Spotify and Spicetify versions, and how to make it happen.
Don't paste tokens or URLs with credentials in them. A source returning nothing
for a song usually just means it doesn't have that song.
