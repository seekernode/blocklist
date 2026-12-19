//! The live app state and everything the IPC layer, the watcher and the
//! block-page server ask of it. Rules come from `blocklist-core`; this module
//! owns the clock, the files and the broadcasts.

use std::sync::{Mutex, MutexGuard};

use blocklist_core::{
    commands::{
        self,
        action_log::{self, ActionRecord},
        Caller, CommandContext, CommandResult, Effect, InstalledAppRef,
    },
    decision::{self, BlockMatch},
    intervention::{self, Prepared},
    model::{self, BlocklistConfig},
    passes::{self, Grant},
    planner::{self, BlockTarget, GrantPlan},
    Now,
};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use crate::{block_page, mac::apps::InstalledApp, store::Store};

const CONFIG_FILE: &str = "blocklist.json";
const GRANTS_FILE: &str = "grants.json";
const ACTIONS_FILE: &str = "actions.json";

pub struct Data {
    pub config: BlocklistConfig,
    pub grants: Vec<Grant>,
    pub actions: Vec<ActionRecord>,
}

pub struct Backend {
    pub store: Store,
    pub data: Mutex<Data>,
    apps: tokio::sync::Mutex<Option<(std::time::Instant, Vec<InstalledApp>)>>,
    /// Commands run one at a time.
    commands: tokio::sync::Mutex<()>,
}

#[derive(Debug, Clone)]
pub enum Target {
    Site { url: String },
    App { bundle_id: String, name: String },
}

pub struct RunResult {
    pub summary: String,
    pub list_id: Option<String>,
}

pub fn now() -> Now {
    chrono::Local::now().fixed_offset()
}

impl Backend {
    pub fn load(store: Store) -> Self {
        let now_ms = now().timestamp_millis();
        let config = store
            .read_raw(CONFIG_FILE)
            .map(|raw| model::sanitize_config(&raw))
            .unwrap_or_else(model::create_default_config);
        let grants = store
            .read_raw(GRANTS_FILE)
            .map(|raw| passes::sanitize_grants(&raw, now_ms))
            .unwrap_or_default();
        let actions = store
            .read_raw(ACTIONS_FILE)
            .map(|raw| action_log::sanitize_actions(&raw))
            .unwrap_or_default();
        tracing::info!(
            lists = config.lists.len(),
            grants = grants.len(),
            enabled = config.enabled,
            "loaded data"
        );
        Self {
            store,
            data: Mutex::new(Data {
                config,
                grants,
                actions,
            }),
            apps: tokio::sync::Mutex::new(None),
            commands: tokio::sync::Mutex::new(()),
        }
    }

    pub fn data(&self) -> MutexGuard<'_, Data> {
        self.data
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn save_config(&self, data: &Data) {
        if let Err(error) = self.store.write(CONFIG_FILE, &data.config) {
            tracing::error!(%error, "could not save the config");
        }
    }

    pub fn save_actions(&self, data: &Data) {
        if let Err(error) = self.store.write(ACTIONS_FILE, &data.actions) {
            tracing::error!(%error, "could not save the action log");
        }
    }

    pub fn save_grants(&self, data: &Data) {
        if let Err(error) = self.store.write(GRANTS_FILE, &data.grants) {
            tracing::error!(%error, "could not save passes");
        }
    }
}

fn backend(app: &AppHandle) -> tauri::State<'_, Backend> {
    app.state::<Backend>()
}

fn with_data<R>(app: &AppHandle, f: impl FnOnce(&Data) -> R) -> R {
    let state = backend(app);
    let data = state.data();
    f(&data)
}

pub fn upcoming_blocks(app: &AppHandle, now: &Now) -> Vec<blocklist_core::heads_up::UpcomingBlock> {
    with_data(app, |d| {
        blocklist_core::heads_up::upcoming_blocks(&d.config, now)
    })
}

pub fn is_enabled(app: &AppHandle) -> bool {
    with_data(app, |d| d.config.enabled)
}

pub fn match_app(app: &AppHandle, bundle_id: &str) -> Option<BlockMatch> {
    with_data(app, |d| {
        decision::match_app(&d.config, &d.grants, bundle_id, &now())
    })
}

pub fn match_url(app: &AppHandle, url: &str) -> Option<BlockMatch> {
    with_data(app, |d| {
        decision::match_url(&d.config, &d.grants, url, &now())
    })
}

pub fn match_host(app: &AppHandle, host: &str) -> bool {
    with_data(app, |d| {
        decision::match_host(&d.config, &d.grants, host, &now())
    })
}

/// Changes whenever a list's schedule opens or closes or a pass starts or
/// ends, so the screens can be refreshed exactly then.
pub fn schedule_signature(app: &AppHandle) -> String {
    with_data(app, |data| schedule_signature_of(data))
}

fn schedule_signature_of(data: &Data) -> String {
    let now = now();
    let lists = data
        .config
        .lists
        .iter()
        .map(|l| format!("{}:{}", l.id, decision::is_list_active(l, &now) as u8));
    let grants = passes::active_grants(&data.grants, now.timestamp_millis())
        .into_iter()
        .map(|g| g.id);
    lists.chain(grants).collect::<Vec<_>>().join(",")
}

pub fn state(app: &AppHandle) -> Value {
    with_data(app, state_of)
}

fn state_of(data: &Data) -> Value {
    let machine = blocklist_core::state::MachineState {
        proxy_port: crate::server::port(),
        proxy_error: crate::server::startup_error(),
        automation_error: crate::browser_watch::automation_error(),
    };
    json!(blocklist_core::state::build_state(
        &data.config,
        &data.grants,
        &now(),
        &machine
    ))
}

pub fn broadcast_state(app: &AppHandle) {
    let _ = app.emit("blocklist:updated", state(app));
}

pub fn grant_history(app: &AppHandle) -> Value {
    with_data(app, |d| json!(passes::grant_history(&d.grants, 200)))
}

pub async fn installed_apps(app: &AppHandle) -> Vec<InstalledApp> {
    const CACHE: std::time::Duration = std::time::Duration::from_secs(60);
    let state = backend(app);
    let mut cache = state.apps.lock().await;
    if let Some((at, apps)) = cache.as_ref() {
        if at.elapsed() < CACHE {
            return apps.clone();
        }
    }
    let apps = tokio::task::spawn_blocking(crate::mac::apps::list_installed_apps)
        .await
        .unwrap_or_default();
    *cache = Some((std::time::Instant::now(), apps.clone()));
    apps
}

/// The assistant's and the outside route's channels name their caller; the
/// screens name none.
pub fn parse_caller(caller: &str) -> Caller {
    match caller {
        "assistant" | "agent" => Caller::Assistant,
        "outside" => Caller::Outside,
        _ => Caller::User,
    }
}

/// Runs a command from the screens or the agent: validate and apply in the
/// core, bring the machine in step, persist, broadcast and log.
pub async fn execute(app: &AppHandle, raw: Value, caller: Caller) -> CommandResult {
    let state = backend(app);
    let _turn = state.commands.lock().await;

    let installed: Option<Vec<InstalledAppRef>> = if commands::needs_installed_apps_raw(&raw) {
        Some(
            installed_apps(app)
                .await
                .into_iter()
                .map(|a| InstalledAppRef {
                    bundle_id: a.bundle_id,
                    name: a.name,
                })
                .collect(),
        )
    } else {
        None
    };

    let (outcome, before) = with_data(app, |d| {
        let context = CommandContext {
            config: &d.config,
            grants: &d.grants,
            installed_apps: installed.as_deref(),
        };
        (
            commands::run_command(&raw, caller, &context, &now()),
            d.config.clone(),
        )
    });
    let CommandResult::Applied { summary, list_id } = &outcome.result else {
        return outcome.result;
    };

    match outcome.effect {
        Effect::None => return outcome.result,
        Effect::Config(after) => {
            if let Err(reason) = sync_machine(app, &before, &after).await {
                return CommandResult::Rejected { reason };
            }
            let state = backend(app);
            let mut data = state.data();
            data.config = after;
            state.save_config(&data);
        }
        Effect::Grants(grants) => {
            let state = backend(app);
            let mut data = state.data();
            data.grants = grants;
            state.save_grants(&data);
        }
        Effect::Breaks(edit) => match crate::breaks::apply_edit(app, &edit) {
            Ok(true) => {}
            Ok(false) => return outcome.result,
            Err(reason) => return CommandResult::Rejected { reason },
        },
    }

    let command = outcome
        .command
        .as_ref()
        .map(|c| c.type_name())
        .unwrap_or("unknown")
        .to_string();
    tracing::info!(caller = ?caller, command, summary, "command applied");
    record_action(app, caller, command, list_id.clone(), summary);
    broadcast_state(app);
    outcome.result
}

/// Outside agents are logged as agents (the file only knows user and agent),
/// with the summary saying where the change came from.
fn record_action(
    app: &AppHandle,
    caller: Caller,
    command: String,
    list_id: Option<String>,
    summary: &str,
) {
    let summary = if caller == Caller::Outside {
        format!("Outside agent: {summary}")
    } else {
        summary.to_string()
    };
    let state = backend(app);
    let mut data = state.data();
    let record = ActionRecord {
        at_ms: now().timestamp_millis(),
        actor: caller.actor(),
        command,
        list_id,
        summary,
    };
    data.actions = action_log::append_action(&data.actions, record);
    state.save_actions(&data);
}

/// Keeps the machine in step before a config change is saved, so when macOS
/// refuses (no local server, password prompt cancelled) nothing is stored.
async fn sync_machine(
    app: &AppHandle,
    before: &BlocklistConfig,
    after: &BlocklistConfig,
) -> Result<(), String> {
    if after.system_proxy_enabled != before.system_proxy_enabled {
        if after.system_proxy_enabled {
            let port = crate::server::port().ok_or_else(|| {
                crate::server::startup_error()
                    .unwrap_or_else(|| "The local block screen is not running.".into())
            })?;
            crate::system_proxy::apply(port).await?;
        } else {
            crate::system_proxy::clear().await?;
        }
    }
    if after.enabled != before.enabled {
        if after.enabled {
            crate::browser_watch::start(app);
        } else {
            crate::browser_watch::stop(app);
        }
    }
    Ok(())
}

/// The screens' path: a question or refusal comes back as an error to show.
pub async fn run_command(app: &AppHandle, raw: Value, caller: Caller) -> Result<RunResult, String> {
    match execute(app, raw, caller).await {
        CommandResult::Applied { summary, list_id } => Ok(RunResult { summary, list_id }),
        CommandResult::Rejected { reason } => Err(reason),
        CommandResult::NeedsClarification { question, .. } => Err(question),
    }
}

/// The structured view the agent works from, plus the same thing rendered for
/// its system prompt.
pub fn agent_state_view(app: &AppHandle) -> Value {
    with_data(app, |d| {
        let now = now();
        let view =
            blocklist_core::snapshot::build_app_state_view(&d.config, &d.grants, &d.actions, &now);
        let prompt = blocklist_core::snapshot::render_app_state(&view, &now);
        json!({ "view": view, "prompt": prompt })
    })
}

pub fn read_file(app: &AppHandle, name: &str) -> Value {
    backend(app).store.read_raw(name).unwrap_or(Value::Null)
}

pub fn write_file(app: &AppHandle, name: &str, value: &Value) -> Result<Value, String> {
    backend(app)
        .store
        .write(name, value)
        .map_err(|e| e.to_string())?;
    Ok(Value::Null)
}

pub fn action_log(app: &AppHandle) -> Value {
    with_data(app, |d| {
        json!(action_log::recent_actions(
            &d.actions,
            action_log::MAX_ACTIONS
        ))
    })
}

fn core_target(target: &Target) -> Option<BlockTarget> {
    match target {
        Target::Site { url } => planner::site_target(url),
        Target::App { bundle_id, name } => Some(planner::app_target(bundle_id, name)),
    }
}

pub fn render_block_page(app: &AppHandle, target: Option<Target>) -> String {
    let (title, message) = with_data(app, |d| {
        (
            d.config.block_page.title.clone(),
            d.config.block_page.message.clone(),
        )
    });
    let context = describe(app, target.as_ref().and_then(core_target));
    block_page::render(
        &context,
        &block_page::PageText {
            title: &title,
            message: &message,
        },
        "Block List",
        crate::server::token(),
    )
}

fn describe(app: &AppHandle, target: Option<BlockTarget>) -> block_page::PageContext {
    let fallback = block_page::PageContext {
        kind: "site".into(),
        label: "this site".into(),
        list_name: String::new(),
        rule_label: String::new(),
        mode: "block".into(),
        breathe_seconds: 0,
        min_reason_length: 0,
        passes_left: Some(0),
        minutes_left: Some(0.0),
        unavailable_reason: None,
        target_value: String::new(),
    };
    let Some(target) = target else {
        return fallback;
    };
    let context = with_data(app, |d| {
        intervention::describe(&target, &d.config, &d.grants, &now())
    });
    serde_json::to_value(context)
        .and_then(serde_json::from_value)
        .unwrap_or(fallback)
}

fn mint(app: &AppHandle, plan: Option<GrantPlan>) {
    let Some(plan) = plan else { return };
    for name in &plan.ignored {
        tracing::info!(name, "verdict named an unknown target; ignoring");
    }
    if plan.grants.is_empty() {
        return;
    }
    {
        let state = backend(app);
        let mut data = state.data();
        let now_ms = now().timestamp_millis();
        for grant in &plan.grants {
            let minted = passes::new_grant(grant, now_ms);
            tracing::info!(target = %minted.target, minutes = minted.minutes, "pass granted");
            data.grants = passes::append_grant(&data.grants, minted, now_ms);
        }
        state.save_grants(&data);
    }
    // Passes minted here bypass the command layer, so tell the screens directly.
    broadcast_state(app);
}

pub async fn request_access(app: &AppHandle, target: Target, reason: &str) -> Value {
    let Some(target) = core_target(&target) else {
        return json!({ "decision": "deny", "minutes": 0, "message": "That address could not be read." });
    };
    // Passes are minted under the command turn, so a command saving grants
    // computed a moment earlier can't overwrite one minted in between.
    let state = backend(app);
    let turn = state.commands.lock().await;
    let prepared = with_data(app, |d| {
        intervention::prepare_request(&target, reason, &d.config, &d.grants, &now())
    });
    let outcome = match prepared {
        Prepared::Refused { outcome } => outcome,
        Prepared::Granted { outcome, plan } => {
            mint(app, plan);
            outcome
        }
        Prepared::NeedsAi { request } => {
            drop(turn);
            let answer = crate::ai_bridge::ask(app, &request).await;
            let _turn = state.commands.lock().await;
            let finished = with_data(app, |d| {
                intervention::finish_request(&target, reason, &d.config, &d.grants, &now(), &answer)
            });
            mint(app, finished.plan);
            finished.outcome
        }
    };
    tracing::info!(decision = %outcome.decision, minutes = outcome.minutes, "pass request decided");
    json!(outcome)
}

/// An agent asking for a pass for the user: the same request the block
/// screen sends, so the list's way through and its limits decide.
pub async fn request_pass(app: &AppHandle, input: &Value, caller: Caller) -> Result<Value, String> {
    let text = |key: &str| {
        input
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|v| !v.is_empty())
    };
    let reason = text("reason").ok_or("Say why the pass is needed.")?;
    let target = match (text("app"), text("site")) {
        (Some(app_ref), None) => resolve_app(app, app_ref).await?,
        (None, Some(site)) if site.contains("://") => Target::Site { url: site.into() },
        (None, Some(site)) => Target::Site {
            url: format!("https://{site}/"),
        },
        _ => return Err("Name either an app or a site.".into()),
    };
    let label = match &target {
        Target::App { name, .. } => name.clone(),
        Target::Site { url } => url.clone(),
    };
    let outcome = request_access(app, target, reason).await;
    let minutes = outcome.get("minutes").and_then(Value::as_i64).unwrap_or(0);
    if outcome.get("decision").and_then(Value::as_str) == Some("allow") && minutes > 0 {
        let summary = format!("Pass for {label}, {minutes} min: {reason}");
        tracing::info!(caller = ?caller, summary, "pass requested by an agent");
        record_action(app, caller, "requestPass".into(), None, &summary);
    }
    Ok(outcome)
}

async fn resolve_app(app: &AppHandle, query: &str) -> Result<Target, String> {
    use blocklist_core::commands::label_match::{looks_like_bundle_id, match_by_label, Match};
    let installed = installed_apps(app).await;
    if looks_like_bundle_id(query) {
        let name = installed
            .iter()
            .find(|a| a.bundle_id.eq_ignore_ascii_case(query))
            .map(|a| a.name.clone())
            .unwrap_or_else(|| query.to_string());
        return Ok(Target::App {
            bundle_id: query.into(),
            name,
        });
    }
    match match_by_label(query, &installed, |a| a.name.clone()) {
        Match::One(found) => Ok(Target::App {
            bundle_id: found.bundle_id.clone(),
            name: found.name.clone(),
        }),
        Match::Several(found) => Err(format!(
            "Which app did you mean by “{query}”: {}?",
            found
                .iter()
                .map(|a| format!("{} ({})", a.name, a.bundle_id))
                .collect::<Vec<_>>()
                .join(", ")
        )),
        Match::None => Err(format!("No installed app is called “{query}”.")),
    }
}

/// The block screen's "Open" button. Refuses while the app is still blocked,
/// so the button is never a way past the screen without a pass.
pub fn open_unblocked_app(app: &AppHandle, target: Target) -> bool {
    let Target::App { bundle_id, .. } = target else {
        return false;
    };
    if match_app(app, &bundle_id).is_some() {
        return false;
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        crate::mac::apps::restore_app(&bundle_id);
        crate::windows::close_block_window(&handle);
    });
    true
}

/// The stored proxy flag drifts from reality (a reboot, a manual change in
/// Network settings, a different port), so on launch trust the system. This
/// mirrors the machine rather than changing it, so it is not logged.
pub fn reconcile_system_proxy(app: &AppHandle) {
    let Some(port) = crate::server::port() else {
        return;
    };
    let active = crate::system_proxy::is_active(port);
    let state = backend(app);
    let mut data = state.data();
    if data.config.system_proxy_enabled == active {
        return;
    }
    tracing::info!(
        active,
        stored = data.config.system_proxy_enabled,
        "system proxy differs from stored state; syncing"
    );
    data.config.system_proxy_enabled = active;
    state.save_config(&data);
}
