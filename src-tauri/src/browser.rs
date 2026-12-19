//! Reading and steering browser tabs through Apple Events. This stays an `osascript` process on purpose: the
//! first read makes macOS show its Automation consent prompt, which blocks
//! until answered, and a child process is what lets a poll time out and be
//! killed instead of stalling. Browsers are only asked when AppKit says they
//! are running, so an idle Mac spawns nothing.

use std::time::Duration;

use tokio::process::Command;

/// Field separator in the script's output. Not legal in a URL.
const SEPARATOR: &str = "|||";
/// Emitted when macOS refuses the Apple Event.
const DENIED: &str = "!DENIED";
/// errAEEventNotPermitted: Automation access not granted.
const NOT_PERMITTED: i32 = -1743;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Browser {
    /// Application name exactly as Apple Events addresses it.
    pub name: &'static str,
    pub bundle_id: &'static str,
    /// Safari calls it `currentTab`; Chromium browsers `activeTab`.
    pub tab_key: &'static str,
}

const fn webkit(name: &'static str, bundle_id: &'static str) -> Browser {
    Browser {
        name,
        bundle_id,
        tab_key: "currentTab",
    }
}
const fn chromium(name: &'static str, bundle_id: &'static str) -> Browser {
    Browser {
        name,
        bundle_id,
        tab_key: "activeTab",
    }
}

/// Firefox has no scripting dictionary and is absent on purpose.
pub const SUPPORTED: &[Browser] = &[
    webkit("Safari", "com.apple.Safari"),
    webkit(
        "Safari Technology Preview",
        "com.apple.SafariTechnologyPreview",
    ),
    chromium("Google Chrome", "com.google.Chrome"),
    chromium("Google Chrome Canary", "com.google.Chrome.canary"),
    chromium("Brave Browser", "com.brave.Browser"),
    chromium("Microsoft Edge", "com.microsoft.edgemac"),
    chromium("Vivaldi", "com.vivaldi.Vivaldi"),
    chromium("Arc", "company.thebrowser.Browser"),
    chromium("Chromium", "org.chromium.Chromium"),
];

#[derive(Debug, Clone)]
pub struct ActiveTab {
    pub browser: Browser,
    pub url: String,
    pub denied: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum ScriptError {
    #[error("timed out")]
    Timeout,
    #[error("{0}")]
    Failed(String),
}

async fn run_jxa(script: &str, timeout: Duration) -> Result<String, ScriptError> {
    let child = Command::new("/usr/bin/osascript")
        .args(["-l", "JavaScript", "-e", script])
        .kill_on_drop(true)
        .output();
    match tokio::time::timeout(timeout, child).await {
        Err(_) => Err(ScriptError::Timeout),
        Ok(Err(error)) => Err(ScriptError::Failed(error.to_string())),
        Ok(Ok(output)) if output.status.success() => {
            Ok(String::from_utf8_lossy(&output.stdout).into_owned())
        }
        Ok(Ok(output)) => Err(ScriptError::Failed(
            String::from_utf8_lossy(&output.stderr).trim().to_string(),
        )),
    }
}

pub fn running_browsers() -> Vec<Browser> {
    SUPPORTED
        .iter()
        .copied()
        .filter(|b| crate::mac::apps::is_running(b.bundle_id))
        .collect()
}

fn read_script(browsers: &[Browser]) -> String {
    let targets: Vec<[&str; 2]> = browsers.iter().map(|b| [b.name, b.tab_key]).collect();
    format!(
        r#"function run() {{
  var targets = {targets};
  var out = [];
  for (var i = 0; i < targets.length; i++) {{
    var name = targets[i][0];
    var tabKey = targets[i][1];
    try {{
      var app = Application(name);
      if (!app.running()) continue;
      var wins = app.windows();
      if (!wins || wins.length === 0) continue;
      var url = wins[0][tabKey].url();
      if (url) out.push(name + {sep} + url);
    }} catch (error) {{
      if (error && error.errorNumber === {NOT_PERMITTED}) out.push(name + {sep} + {denied});
    }}
  }}
  return JSON.stringify(out);
}}"#,
        targets = serde_json::to_string(&targets).unwrap(),
        sep = serde_json::to_string(SEPARATOR).unwrap(),
        denied = serde_json::to_string(DENIED).unwrap(),
    )
}

pub fn parse_tabs(stdout: &str, browsers: &[Browser]) -> Vec<ActiveTab> {
    let lines: Vec<String> = serde_json::from_str(stdout.trim()).unwrap_or_default();
    lines
        .iter()
        .filter_map(|line| {
            let (name, value) = line.trim().split_once(SEPARATOR)?;
            let browser = *browsers.iter().find(|b| b.name == name)?;
            let denied = value == DENIED;
            Some(ActiveTab {
                browser,
                url: if denied {
                    String::new()
                } else {
                    value.to_string()
                },
                denied,
            })
        })
        .collect()
}

/// The front tab of every running scriptable browser. Spawns nothing when
/// none is running.
pub async fn read_tabs(timeout: Duration) -> Result<Vec<ActiveTab>, ScriptError> {
    let browsers = running_browsers();
    if browsers.is_empty() {
        return Ok(Vec::new());
    }
    let stdout = run_jxa(&read_script(&browsers), timeout).await?;
    Ok(parse_tabs(&stdout, &browsers))
}

pub async fn set_tab_url(browser: Browser, url: &str) -> Result<(), ScriptError> {
    let script = format!(
        r#"function run() {{
  var app = Application({name});
  var wins = app.windows();
  if (!wins || wins.length === 0) return "";
  wins[0][{key}].url = {url};
  return "ok";
}}"#,
        name = serde_json::to_string(browser.name).unwrap(),
        key = serde_json::to_string(browser.tab_key).unwrap(),
        url = serde_json::to_string(url).unwrap(),
    );
    run_jxa(&script, Duration::from_secs(10)).await.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tabs_and_denials() {
        let browsers = [SUPPORTED[0], SUPPORTED[2]];
        let out =
            r#"["Safari|||https://x.com/a?b=1","Google Chrome|||!DENIED","Nope|||https://y.com"]"#;
        let tabs = parse_tabs(out, &browsers);
        assert_eq!(tabs.len(), 2);
        assert_eq!(tabs[0].url, "https://x.com/a?b=1");
        assert!(!tabs[0].denied);
        assert!(tabs[1].denied);
        assert_eq!(tabs[1].url, "");
    }

    #[test]
    fn unparseable_output_is_no_tabs() {
        assert!(parse_tabs("garbage", SUPPORTED).is_empty());
    }
}
