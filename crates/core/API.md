# blocklist-core API

The app's pure rules. No disk, network, platform calls or clock: pass
`now: &Now` (`chrono::DateTime<FixedOffset>` in the local offset, e.g.
`Local::now().fixed_offset()`). Every type serializes to exactly the JSON the
screens use (camelCase, `type`/`status`/`kind`-tagged unions), so values go
straight over IPC. `cargo test -p blocklist-core` (set
`BLOCKLIST_REAL_DATA=<dir>` to round-trip a copy of real data files; skipped
when unset).

## Files (`stores`)

`CONFIG_FILE` = `blocklist.json`, `GRANTS_FILE`,
`BREAKS_FILE`, `ACTIONS_FILE`). Loaders are lenient: unusable entries are
dropped, never an error. Save with `serde_json::to_value(&x)`; a real
`blocklist.json` loads and saves byte-identical as JSON.

- `config_from_json(&Value) -> BlocklistConfig`; first run: `model::create_default_config()`
- `grants_from_json(&Value, now_ms) -> Vec<Grant>` (drops passes older than 30 days)
- `breaks_from_json(&Value) -> BreakFile { settings, log }`
- `actions_from_json(&Value) -> Vec<ActionRecord>`

## Block decision (`decision`)

- `match_url(&config, &grants, href, &now) -> Option<BlockMatch { list, rule }>`
- `match_app(&config, &grants, bundle_id, &now) -> Option<BlockMatch>` (any case)
- `match_host(&config, &grants, host, &now) -> bool` (CONNECT tunnels: host only)
- `is_list_active(&list, &now)`

## Commands (`commands`)

The one way anything changes, for the screens (`Caller::User`, IPC
`blocklist:run`), the in-app assistant (`Caller::Assistant`, `commands:execute`)
and agents outside the app (`Caller::Outside`, `commands:execute` with
`"outside"`). `caller.actor()` is what the action log records; an outside
caller is also refused anything `outside::outside_refusal` says could loosen
blocking:

```rust
if commands::needs_installed_apps_raw(&raw) { /* load installed apps */ }
let out = commands::run_command(&raw, caller, &CommandContext { config, grants, installed_apps }, &now);
```

Serialise calls (one at a time). `out.result: CommandResult` is the reply
(`{status:"applied",summary,listId}` | `{status:"needsClarification",question,candidates}`
| `{status:"rejected",reason}`). `blocklist:run` returns
`{ state, summary, listId }` on applied and throws the reason/question otherwise.
`out.effect`:

- `Effect::None`: nothing changed. Don't save, broadcast or log.
- `Effect::Config(cfg)`: if `enabled`/`system_proxy_enabled` differ from the
  current config, sync the machine first (proxy on/off; may prompt for a
  password) and save only if that succeeds. Then save `blocklist.json`.
- `Effect::Grants(grants)`: save `grants.json` (pause, resume, relock).
- `Effect::Breaks(edit)`: `break_runtime.apply_command(&edit, &now)`; its
  `Err` becomes `{status:"rejected"}`, `changed == false` means nothing to log.

After an applied change with an effect: broadcast `blocklist:updated`, then
`commands::append_action(&log, ActionRecord { at_ms, actor: caller.actor(), command: cmd.type_name(), list_id, summary })`.

## Screen state and the agent's view

- `state::build_state(&config, &grants, &now, &MachineState { proxy_port, proxy_error, automation_error }) -> BlocklistState`
  (`blocklist:getState`, `blocklist:updated`)
- `passes::grant_history(&grants, passes::HISTORY_LIMIT)` (`blocklist:getHistory`)
- `snapshot::build_app_state_view(&config, &grants, &recent, &now)` (`commands:state`)
  and `render_app_state(&view, &now)` + `"\n\n"` + `breaks::render_breaks_state(&runtime.view(&now), now_ms)`
  for the agent prompt. `commands::recent_actions(&log, RECENT_ACTION_COUNT)`.

## Passes (`passes`)

`new_grant(&NewGrant, now_ms)`, `append_grant`, `end_grants`, `active_grants`,
`has_active_grant`, `active_global_pause`, `usage_today`, `grant_history`.

## Way through the block screen (`intervention`, `planner`, `negotiation`)

Targets: `planner::site_target(url)`, `planner::app_target(bundle_id, name)`.

```rust
intervention::describe(&target, &config, &grants, &now) -> InterventionContext   // before anyone types
intervention::is_blocked(&target, &config, &grants, &now)                         // "Open" button guard
match intervention::prepare_request(&target, reason, &config, &grants, &now) {
    Prepared::Refused { outcome } => outcome,                    // nothing minted
    Prepared::Granted { outcome, plan } => { mint(plan); outcome } // reason pass / not blocked
    Prepared::NeedsAi { request } => {
        // TS side: if request.ai_check is Some, run the AI check; settled ->
        //   AiAnswer::Settled { verdict, note }; else run the negotiator with
        //   request.negotiator -> AiAnswer::Negotiated { verdict /* None = unavailable */, problem, note }
        let done = intervention::finish_request(&target, reason, &config, &grants, &now, &answer);
        mint(done.plan); done.outcome
    }
}
```

Mint = for each `plan.grants`: `new_grant` + `append_grant`, save, broadcast.
`InterventionOutcome { decision: "allow"|"deny", minutes, message, redirectTo? }`.
`negotiation::parse_verdict(text) -> Option<Verdict>` reads a model reply;
`check_request`, `pass_ceiling`, `passes_left`, `reason_pass`,
`remaining_minutes`, `resolve_verdict`, `unavailable_reason` are public too.
Prompts and model calls stay TypeScript.

## Breaks (`breaks`)

`BreakRuntime::new(settings, log)` holds clock + settings + log:

- `step(&ActivityInput { idle_seconds, locked, hold_reason, in_hours }, now_ms) -> BreakUpdate { events, broadcast }`
  once a second. `hold_reason = breaks::hold_reason(&settings, &signals)`,
  `in_hours = schedule::is_schedule_active(&settings.schedule, &now)`.
  Events: `Warn` (heads-up notification), `CancelWarning`, `Hold`, `Start`
  (open break windows), `End` (close them). Ended breaks are logged for you.
- `apply_command(&edit, &now) -> Result<BreakChange { changed, summary, update }, String>`
- `postpone(minutes, now_ms)`, `skip(now_ms)` (break-screen buttons),
  `apply_negotiated(kind, skip, minutes, now_ms)` (after the TS break negotiator)
- `view(&now) -> BreaksView` (`breaks:get`, `breaks:updated`)
- `dirty`: save `breaks.json` (`BreakFile { settings, log }`) and clear it.

Signals: `parse_display_assertions(pmset_text)`, `classify_assertions(&[..]) -> (video, call)`,
`ActivitySignals { video, call, focus, front_bundle_id, front_name }`.
