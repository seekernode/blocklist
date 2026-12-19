# Block List (Tauri)

Mac app blocker. Tauri v2 shell, Rust backend, React UI. It began as a port
of an earlier TypeScript version, which is why the JSON shapes and some
TypeScript logic predate the Rust core.

## Layout

- `crates/core` — pure rules (model, list/setting edits, block decision,
  schedules, passes, command layer). No disk, network or platform calls. `cargo test -p blocklist-core`; the API is in
  `crates/core/API.md`.
- `src-tauri` — the app: storage (JSON files in the app data dir), IPC, native
  Mac calls (objc2), windows, tray, the local block-page server, logging.
- `src` — the screens. `src/ui` is the component kit (Radix-based), imported
  as `@/ui/*`. `src/backend/domain` holds the TypeScript types and helpers the
  screens and the AI parts use; the rules that enforce anything live in Rust.

## IPC

The screens call `window.blocklist.ipc.invoke(channel, ...args)`.
`src/bridge` provides that object: in Tauri every channel goes to
the single `ipc` command (`src-tauri/src/ipc.rs`) and backend notifications
arrive as Tauri events of the same channel name; in a plain browser (Vite dev
server) a mock backend answers so screens can be checked without Tauri.

## AI parts

The negotiator, AI check, assistant and break negotiation are TypeScript in
the main window (`src/backend`), using Rust only through channels:
`claude:run`/`claude:locate` (Claude Code CLI), `secrets:*` (API keys in the
Keychain), `aiStore:*` (`ai-providers.json`), `commands:*`. A block-screen
request that needs AI goes Rust → `ai:request` event → main window →
`intervention:aiAnswer`; no answer in 90 s falls back to the reason pass. The
main window hides instead of closing so that listener stays alive, and the
process opts out of App Nap.

## Outside agents (CLI, MCP)

Local agents use the in-app assistant's tools on the running app, live, no
restart. One catalogue (`AGENT_TOOLS`) and one runner (`runAgentTool`) serve
every surface: the server's `/agent/tools` and `/agent/call` (release builds
too) relay to the main window as `outside:call`, the runner executes through
the assistant's channels as the `outside` caller, and Rust's command executor
applies the outside rule. A new tool in `agent-tools.ts` shows up in the
assistant, the CLI and MCP with no other change. Access: `agent-access.json`
(port and a per-launch token, mode 0600) in the app data dir.

- CLI (release by default; `BLOCKLIST_ID=dev.krzna.blocklist.dev` for dev):
  `scripts/blocklist tools`, `scripts/blocklist help add_rules`,
  `scripts/blocklist read_state`,
  `scripts/blocklist add_rules '{"list":"Focus","rules":[{"kind":"app","value":"com.hnc.Discord"}]}'`,
  `scripts/blocklist request_pass app=com.hnc.Discord reason="Team call at 18:00"`.
  Exits 1 when a tool refuses.
- MCP (stdio): `claude mcp add -s user blocklist -- <repo>/scripts/blocklist mcp`;
  for dev, `claude mcp add -s user -e BLOCKLIST_ID=dev.krzna.blocklist.dev blocklist-dev -- <repo>/scripts/blocklist mcp`.
  Tools are listed from the running app on every `tools/list`.
- **Safety rule:** an outside agent may only make blocking stricter (core
  `commands/outside.rs`): add block rules, create lists, turn lists or
  blocking on, resume, relock, tighter limits, `block` mode, `always`
  schedules, more always-blocked hours, start a break. Anything that could
  loosen (removing or editing rules, allow rules, turning things off, pauses,
  looser limits or modes, instructions, most break settings) is refused with
  a reason. Passes go through `request_pass`, the block screen's own request,
  so the list's mode and limits decide. Every change is logged in
  `actions.json` as actor `agent`, summary prefixed `Outside agent:`.

## Threading

AppKit calls (`src-tauri/src/mac`, `ns_window()`) run on the main thread:
call them from setup, menu/tray events, the activation observer or
`run_on_main_thread`. `mac/apps.rs` entry points drain their own autorelease
pool because tokio threads never do. Never hold `backend` data or the break
runtime lock across an `.await`. `break_watchdog.rs` pings the main thread:
a hang logs "main thread not responding" with the step named by
`break_watchdog::step`, and one of 20 s with a break screen up restarts the app.

## Running

- UI only: `bun run dev`, open http://localhost:5174 (mock backend).
- App: `just dev` runs "Block List Dev" (identifier `dev.krzna.blocklist.dev`
  from `src-tauri/tauri.dev.conf.json`), beside the installed release app.
  Logs: `~/Library/Logs/<identifier>/blocklist.log` (JSON lines; `RUST_LOG` to
  change the level).
- Data: `~/Library/Application Support/<identifier>/`, so dev and release
  never share it. API keys sit in the Keychain under one service name,
  shared by both.
- Install or update in place: `scripts/install` (release, /Applications/Block
  List.app) or `scripts/install dev` (debug build, /Applications/Block List
  Dev.app); `just install` / `just install-dev` run the same. Works from any
  directory; builds first, then quits, replaces and reopens the app.
- Notifications only work from an installed app: under `just dev` the
  notification plugin posts as Terminal. The app asks for notification
  permission at launch from a bundle.

## Testing

- `cargo test` (core rules, plus a real-data round trip when
  `BLOCKLIST_REAL_DATA` points at a folder of data files; app: block
  page, proxy helpers, tray, icons). `bun test src/backend` for the AI parts, `bun test scripts` for the CLI and
  MCP server.
- Against a running dev build (debug builds only; uses the token written to
  `debug-token` in the dev data dir; `BLOCKLIST_ID` points the scripts elsewhere): `scripts/dbg ipc <channel> '<json args>'`
  calls any IPC channel, `scripts/dbg enforce <bundle-id>` acts as if that app
  came to the front, `scripts/smoke` runs list → block → pass → unblocked with
  a made-up app.
- The website proxy can be tested without touching system settings:
  `curl -x http://127.0.0.1:<port> http://blocked.example/`.
