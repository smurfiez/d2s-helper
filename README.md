# d2s-helper

A companion helper for **D2 Survivors** on macOS and Windows. It handles everything around the fight - crafting, forging, portals, siege, level-up picks, town chores and inventory sorting - and nothing in it. It never moves your hero.

It attaches to the game over its debugging port and drives the game's own interface: real mouse presses on menus and portals, and the same methods the game's UI calls. It's a watcher with buttons, not a bot - you stay in control of every action.

| Compact | Expanded |
| --- | --- |
| <img src="docs/screenshots/compact.png" width="320" alt="Compact mode: cards without prose"> | <img src="docs/screenshots/expanded.png" width="320" alt="Expanded mode: cards with descriptions and the audit ticker"> |

## What it does

- **Craft** - forecast a craft before you commit, plan a queue, and choose among the offers.
- **Forge** - temper items; raising a temper takes a two-step confirm.
- **Portals** - queue the portal you want; the helper presses exactly that exit, never a different one.
- **Siege** - start and manage sieges.
- **Level-ups** - pick your level-up choices and boons.
- **Town** - hellforge, clean and save & exit, each behind a confirm.
- **Inventory** - sort your inventory by act; undo restores the previous order.

## Install

Download the latest release for macOS or Windows from [GitHub Releases](https://github.com/smurfiez/d2s-helper/releases) and run it. The app updates itself - use *Check for updates* from the tray menu.

You'll need D2 Survivors installed. The helper launches the game for you.

## First run

The helper connects to the game by itself when it is running (debug port 9333 by default); when it is not, the Launch game button starts it. The game always runs with a remote-debugging port and a CDP profile kept outside its install folders - your normal game data is never touched.

Settings live in `settings.json` in the app's user-data folder and can be changed from the app:

| Setting | macOS | Windows |
| --- | --- | --- |
| Game path | `/Applications/D2 Survivors.app` | point it at `D2 Survivors.exe` |
| CDP profile | `~/Library/Application Support/D2 Survivors CDP` | `%APPDATA%\d2-lite\game-profile` |
| CDP port | `9333` | `9333` |

On Windows, set the game path to the installed executable. A profile inside the game's install folder is refused in favour of the platform default, so the game never writes debug data into its own folders. If the helper can't find the game, check the game path first.

## Safety

Every action is built around a line the helper doesn't cross:

- **It never moves your hero.** No movement input, ever - no WASD, no arrow keys. Only mouse presses on menus and portals, and calls to the game's own UI methods.
- **It never cheats.** It never writes game state, edits your saves, or patches memory - save edits are permanently refused.
- **Exits are verified.** It confirms an exit only when the game reports the requested one armed - never a blind second press.
- **Destructive actions confirm twice** - hellforge, clean, save & exit, and raising a temper.
- **Stop everything.** One latch blocks every action and animation until you release it.

## Development

```sh
bun install      # resolve dependencies
bun test         # unit tests (no game needed)
hutch run dev    # build, launch and watch
hutch run build  # release build (artifacts/ + build/)
```

Requires [Bun](https://bun.sh) and [Hutch](https://electrobun.dev/electrobun/guides/hutch/) on your PATH.

`fixtures/` holds data and conformance vectors exported from the d2 mechanics repo, and the TypeScript ports of the game math are tested against them. Refresh them with [docs/UPDATING-FIXTURES.md](docs/UPDATING-FIXTURES.md); packaging and releases are covered in [docs/RELEASING.md](docs/RELEASING.md).
