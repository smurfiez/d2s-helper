# d2s-helper

A lightweight companion helper for D2 Survivors, built with [Electrobun](https://electrobun.dev) and TypeScript.
It handles everything around the fight and nothing in it: crafting and forging, portal choice, siege, level-up
picks, town actions and inventory sorting. It never moves your hero.

All game interaction goes through the game's own registered actions - real mouse input events and the
methods the game's UI itself calls. No save edits, no memory patches, no direct state writes.

## Requirements

- [Hutch](https://electrobun.dev/electrobun/guides/hutch/) (Electrobun's build CLI) on `PATH`
- The D2 Survivors game, installed and launched with a CDP port by the helper

## Commands

```sh
hutch run install   # resolve dependencies
hutch run dev       # build, launch and watch
hutch run build     # release build
bun test            # unit tests (no game needed)
```

## Fixtures

`fixtures/` holds data and conformance vectors exported from the D2 mechanics
repo. The TypeScript ports of the game math (RNG streams, craft offers,
inventory packing) are tested against them - they are the only source of game
formulas in this project.

## Platforms

macOS and Windows. The game path and CDP profile are configurable; on Windows the helper
launches the installed executable with `--remote-debugging-port` and its own `D2S_USER_DATA` profile.
