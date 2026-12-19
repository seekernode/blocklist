//! What the TypeScript AI parts need from the machine: running the Claude
//! Code CLI, the API keys (in the Keychain), and the provider settings file.
//! The prompts and parsing stay TypeScript.

use std::{path::PathBuf, process::Stdio, time::Duration};

use serde_json::{json, Value};
use tokio::{io::AsyncWriteExt, process::Command};

const KEYCHAIN_SERVICE: &str = "dev.krzna.blocklist";
const KEYCHAIN_ACCOUNT: &str = "ai-provider-keys";
const MAX_OUTPUT_BYTES: usize = 1024 * 1024;
/// Everything but the model, prompt and schema.
const FIXED_FLAGS: [&str; 9] = [
    "--output-format",
    "json",
    "--tools",
    "",
    "--no-session-persistence",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--setting-sources",
    "",
];

fn is_executable(path: &std::path::Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

/// The login shell's `claude`, then the usual install locations.
pub async fn locate_claude() -> Option<PathBuf> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let lookup = Command::new(shell)
        .args(["-lc", "command -v claude"])
        .kill_on_drop(true)
        .output();
    if let Ok(Ok(output)) = tokio::time::timeout(Duration::from_secs(5), lookup).await {
        let found = String::from_utf8_lossy(&output.stdout)
            .lines()
            .last()
            .unwrap_or_default()
            .trim()
            .to_string();
        if output.status.success() && found.starts_with('/') && is_executable(found.as_ref()) {
            return Some(found.into());
        }
    }
    let home = dirs::home_dir()?;
    [
        home.join(".local/bin/claude"),
        home.join(".claude/local/claude"),
        "/opt/homebrew/bin/claude".into(),
        "/usr/local/bin/claude".into(),
        home.join(".npm-global/bin/claude"),
        home.join(".bun/bin/claude"),
    ]
    .into_iter()
    .find(|p| is_executable(p))
}

/// Runs on the user's subscription: inherited API keys and Claude variables
/// would silently bill or redirect the call, so they are dropped.
fn subscription_env(command: &mut Command) {
    for (key, _) in std::env::vars() {
        if key.starts_with("CLAUDE") || key.starts_with("ANTHROPIC_") {
            command.env_remove(&key);
        }
    }
    for key in [
        "AWS_ACCESS_KEY_ID",
        "AWS_SECRET_ACCESS_KEY",
        "GOOGLE_APPLICATION_CREDENTIALS",
    ] {
        command.env_remove(key);
    }
    command.env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1");
    if let Some(home) = dirs::home_dir() {
        let path = std::env::var("PATH").unwrap_or_else(|_| "/usr/bin:/bin".into());
        command.env(
            "PATH",
            format!(
                "{}:/opt/homebrew/bin:/usr/local/bin:{path}",
                home.join(".local/bin").display()
            ),
        );
    }
}

/// The `claude:run` channel: one structured call. Input: `{ model, system,
/// user, schema, timeoutMs }`. Returns `{ code, stdout, stderr }`, or an error
/// saying why it could not run.
pub async fn run_claude(input: &Value) -> Result<Value, String> {
    let text = |key: &str| {
        input
            .get(key)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string()
    };
    let timeout = Duration::from_millis(
        input
            .get("timeoutMs")
            .and_then(Value::as_u64)
            .unwrap_or(90_000),
    );
    let bin = locate_claude()
        .await
        .ok_or("Claude Code isn't installed on this Mac. Install it, then run `claude` in Terminal to sign in.")?;
    let schema = input
        .get("schema")
        .cloned()
        .unwrap_or(json!({}))
        .to_string();

    let mut command = Command::new(&bin);
    command
        .args([
            "-p",
            "--model",
            &text("model"),
            "--system-prompt",
            &text("system"),
            "--json-schema",
            &schema,
        ])
        .args(FIXED_FLAGS)
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    subscription_env(&mut command);

    let mut child = command
        .spawn()
        .map_err(|e| format!("Claude Code could not be run: {e}."))?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(text("user").as_bytes()).await;
    }
    let output = match tokio::time::timeout(timeout, child.wait_with_output()).await {
        Err(_) => {
            return Err(format!(
                "it didn't answer within {} seconds",
                timeout.as_secs()
            ))
        }
        Ok(result) => result.map_err(|e| e.to_string())?,
    };
    if output.stdout.len() > MAX_OUTPUT_BYTES {
        return Err("it produced too much output".into());
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    Ok(json!({
        "code": output.status.code(),
        "stdout": String::from_utf8_lossy(&output.stdout),
        "stderr": stderr.chars().take(8192).collect::<String>(),
    }))
}

/// API keys by provider id, as one Keychain item.
pub fn read_keys() -> Value {
    match security_framework::passwords::get_generic_password(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|_| json!({})),
        Err(_) => json!({}),
    }
}

pub fn write_keys(keys: &Value) -> Result<(), String> {
    if !keys.is_object() {
        return Err("Keys must be an object.".into());
    }
    let body = keys.to_string();
    security_framework::passwords::set_generic_password(
        KEYCHAIN_SERVICE,
        KEYCHAIN_ACCOUNT,
        body.as_bytes(),
    )
    .map_err(|e| format!("The key couldn't be saved to the Keychain: {e}"))
}
