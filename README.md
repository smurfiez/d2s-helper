# d2s-helper

A lightweight companion helper for D2 Survivors. It handles everything around
the fight and nothing in it: crafting and forging, portal choice, siege,
level-up picks, town actions and inventory sorting. It never moves your hero.

The helper attaches to the game over its Chrome DevTools Protocol port and
drives the game's own frontend - real mouse presses on menus and portals, and
the same `__d2game` methods the game's UI calls. It is a watcher with buttons,
not a bot: you stay in control of every action.

| Compact | Expanded |
| --- | --- |
| <img src="docs/screenshots/compact.png" width="320" alt="Compact mode: cards without prose"> | <img src="docs/screenshots/expanded.png" width="320" alt="Expanded mode: cards with descriptions and the audit ticker"> |

## The no-cheats contract

This is the line the app does not cross, and every action is built around it:

- **No movement, ever.** Zero `Input.dispatchKeyEvent` calls with WASD or arrow
  keys. Only mouse presses on menus/portals and `__d2game` method calls.
- **No cheats.** It never writes game state, edits saves, or patches memory.
  `state.saveMove` is permanently refused (the d2 bot has it; this app must
  not).
- **One gate for every action.** Every game action passes `guard()` from
  `src/shared/actions.ts`.
- **Verified exits.** `clickExit` confirms only when `exit_armed()` equals the
  requested index, and index 0 (home) only with an explicit `explicitHome`
  option. On mismatch it disarms and returns `wrong_exit_armed` - never a
  blind second press.
- **Two-step confirm** for `hellforge`, `clean`, `saveAndExit` and craft
  `raise`.
- **Stop latch.** When latched, no game action may be dispatched and no
  animation plays in the UI.

## Requirements

- [Bun](https://bun.sh)
- [Hutch](https://electrobun.dev/electrobun/guides/hutch/) (Electrobun's build
  CLI) on `PATH`
- D2 Survivors, installed with a CDP-capable build

## Commands

```sh
bun install      # resolve dependencies
bun test         # unit tests (no game needed)
hutch run dev    # build, launch and watch
hutch run build  # release build (artifacts/ + build/)
```

## Setup

The helper always launches the game itself, with
`--remote-debugging-port=<port>` and `D2S_USER_DATA` pointing at a CDP profile
outside the game's own install folders. Settings live in `settings.json` in the
app's user-data folder and can be changed from the app.

Defaults:

| Setting | macOS | Windows |
| --- | --- | --- |
| Game path | `/Applications/D2 Survivors.app` | set it to `D2 Survivors.exe` |
| CDP profile | `~/Library/Application Support/D2 Survivors CDP` | `%APPDATA%\d2-lite\game-profile` |
| CDP port | `9333` | `9333` |

On Windows, set the game path to the installed executable. A configured profile
inside the game's install folder is refused in favour of the platform default,
so the game never writes its debug profile into its own data folders.

## Fixtures

`fixtures/` holds data and conformance vectors exported from the d2 mechanics
repo (with `fixtures/build-stamp.json` recording the game build). The
TypeScript ports of the game math - RNG streams, craft offers, inventory
packing - are tested against them, and they are the only source of game
formulas in this project. To refresh them after a game update, follow
[docs/UPDATING-FIXTURES.md](docs/UPDATING-FIXTURES.md).

## Platforms

macOS and Windows. Release packaging details are in
[docs/RELEASING.md](docs/RELEASING.md). App icons live in `assets/`
(`icon.iconset` for macOS, `icon.ico` for Windows, `tray.png` for the tray).

## Manual smoke checklist

Run once per release, on **both** macOS and Windows, against a real game
install:

- [ ] **Launch with the CDP profile** - start the helper; the game comes up
      with `--remote-debugging-port` and `D2S_USER_DATA` pointing at the CDP
      profile, not at the game's own data folders.
- [ ] **Attach** - the rail lamp turns green and shows `act·tier`.
- [ ] **Press a portal** - on a cleared tier, press one portal from the queue;
      the hero enters that portal, never a different exit.
- [ ] **Forge one temper** - open Forge, pick a temper, confirm the two-step
      prompt, and check the item changed in game.
- [ ] **Sort the backpack** - Inv → sort; items repack, then undo restores
      them.
- [ ] **Stop latch** - press *Stop everything*: no action dispatches and no
      animation plays; release and actions work again.
- [ ] **Restart game** - restart from the helper; the game relaunches on the
      same profile and the helper reattaches.
- [ ] **Update check** - tray → *Check for updates*; with the previous release
      installed it offers the new version and applies it while idle.
