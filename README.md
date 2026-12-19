# Block List

A Mac app that blocks distracting apps and websites on a schedule, and lets an
AI decide when you get a short pass.

- **Lists** of apps and websites, each with its own schedule (always, during set
  hours, or outside them).
- **Block screen** that sits on top of the blocked app, even over full-screen
  apps.
- **Passes**: ask for a few minutes, give a reason, and either a simple timer or
  an AI negotiator (any OpenAI-compatible provider, or the Claude Code CLI)
  decides, within limits you set per list.
- **Website blocking** through a local proxy, with a block page in the browser.
- **Breaks**: eye breaks and long breaks on active time, with a warning before
  each, idle detection and an emergency exit.
- **Assistant** that edits lists and settings from plain requests.
- **Outside agents** get the same tools through a CLI (`scripts/blocklist`) or
  an MCP server (`scripts/blocklist mcp`). They can only make blocking
  stricter, or ask for a pass the way the block screen does.

Mac only. Built with [Tauri](https://tauri.app) v2: a Rust backend and a React
UI.

## Build

Needs Rust, [bun](https://bun.sh) and [just](https://just.systems).

```sh
bun install
just dev          # run from source as "Block List Dev"
just install      # build the release app into /Applications/Block List.app
```

## Layout

- `crates/core`: the rules (lists, schedules, passes, breaks, commands), with no
  disk, network or platform calls. `cargo test -p blocklist-core`.
- `src-tauri`: the app: storage, native Mac calls, windows, menu bar, website
  proxy.
- `src`: the screens, plus the AI parts in `src/backend`. `bun test src/backend`.

`AGENTS.md` has the details: IPC, threading, testing against a running build.

## Data

Settings and lists are JSON files in `~/Library/Application Support/<identifier>/`.
API keys are kept in the macOS Keychain, never in those files.

## Licence

MIT. See `LICENSE`.
