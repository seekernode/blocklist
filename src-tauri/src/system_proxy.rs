//! Pointing macOS at the local PAC file. Reading the current setting is a
//! native SystemConfiguration call; changing it needs root, which stays the
//! `networksetup` command behind the standard password prompt. Never called without the user asking for it.

use std::time::Duration;

use system_configuration::core_foundation::{number::CFNumber, string::CFString};
use system_configuration::dynamic_store::SCDynamicStoreBuilder;
use tokio::process::Command;

const NETWORKSETUP: &str = "/usr/sbin/networksetup";
/// Generous, because the user has to type their password into the prompt.
const PRIVILEGED_TIMEOUT: Duration = Duration::from_secs(180);

pub fn pac_url(port: u16) -> String {
    format!("http://127.0.0.1:{port}/blocklist.pac")
}

/// True when the system's current proxy settings point at this port's PAC file.
pub fn is_active(port: u16) -> bool {
    let Some(store) = SCDynamicStoreBuilder::new("dev.krzna.blocklist").build() else {
        return false;
    };
    let Some(proxies) = store.get_proxies() else {
        return false;
    };
    let enabled = proxies
        .find(CFString::from_static_string("ProxyAutoConfigEnable"))
        .and_then(|v| v.downcast::<CFNumber>())
        .and_then(|n| n.to_i32())
        .unwrap_or(0)
        == 1;
    let url = proxies
        .find(CFString::from_static_string("ProxyAutoConfigURLString"))
        .and_then(|v| v.downcast::<CFString>())
        .map(|s| s.to_string());
    enabled && url.as_deref() == Some(pac_url(port).as_str())
}

fn quote_shell(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn quote_applescript(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"")
}

pub async fn list_network_services() -> Result<Vec<String>, String> {
    let output = Command::new(NETWORKSETUP)
        .arg("-listallnetworkservices")
        .output()
        .await
        .map_err(|e| e.to_string())?;
    Ok(parse_services(&String::from_utf8_lossy(&output.stdout)))
}

/// First line is a legend; a leading asterisk marks a disabled service.
pub fn parse_services(stdout: &str) -> Vec<String> {
    stdout
        .lines()
        .skip(1)
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('*'))
        .map(str::to_string)
        .collect()
}

async fn run_privileged(command: &str, prompt: &str) -> Result<(), String> {
    let quoted = quote_applescript(command);
    // `with prompt` is not accepted by every StandardAdditions version, so a
    // compile failure falls back to the plain form.
    let scripts = [
        format!(
            "do shell script \"{quoted}\" with administrator privileges with prompt \"{}\"",
            quote_applescript(prompt)
        ),
        format!("do shell script \"{quoted}\" with administrator privileges"),
    ];
    let mut last = String::new();
    for script in scripts {
        let run = Command::new("/usr/bin/osascript")
            .args(["-e", &script])
            .kill_on_drop(true)
            .output();
        let output = match tokio::time::timeout(PRIVILEGED_TIMEOUT, run).await {
            Err(_) => return Err("The password prompt timed out.".into()),
            Ok(result) => result.map_err(|e| e.to_string())?,
        };
        if output.status.success() {
            return Ok(());
        }
        last = String::from_utf8_lossy(&output.stderr).into_owned();
        if last.contains("-128") || last.contains("User canceled") {
            return Err(
                "Cancelled. Your Mac password is needed to change the system proxy.".into(),
            );
        }
        let syntax = ["-2740", "-2741", "syntax error", "Expected end of line"]
            .iter()
            .any(|m| last.contains(m));
        if !syntax {
            break;
        }
        tracing::warn!("custom authorization prompt unsupported; using the default one");
    }
    tracing::error!(error = %last, "privileged networksetup call failed");
    Err("Could not update the system proxy settings.".into())
}

pub async fn apply(port: u16) -> Result<(), String> {
    let services = list_network_services().await?;
    if services.is_empty() {
        return Err("No active network services were found on this Mac.".into());
    }
    let pac = pac_url(port);
    // `;` rather than `&&` so one uncooperative service (a VPN, say) does not
    // stop the rest from being configured.
    let command = services
        .iter()
        .flat_map(|s| {
            [
                format!(
                    "{NETWORKSETUP} -setautoproxyurl {} {}",
                    quote_shell(s),
                    quote_shell(&pac)
                ),
                format!("{NETWORKSETUP} -setautoproxystate {} on", quote_shell(s)),
            ]
        })
        .collect::<Vec<_>>()
        .join("; ");
    run_privileged(
        &command,
        "Block List needs your password to turn website blocking on.",
    )
    .await
}

pub async fn clear() -> Result<(), String> {
    let services = list_network_services().await?;
    if services.is_empty() {
        return Ok(());
    }
    let command = services
        .iter()
        .map(|s| format!("{NETWORKSETUP} -setautoproxystate {} off", quote_shell(s)))
        .collect::<Vec<_>>()
        .join("; ");
    run_privileged(
        &command,
        "Block List needs your password to turn website blocking off.",
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skips_legend_and_disabled_services() {
        let out = "An asterisk (*) denotes that a network service is disabled.\nWi-Fi\n*Thunderbolt Bridge\n\nUSB 10/100/1000 LAN\n";
        assert_eq!(parse_services(out), vec!["Wi-Fi", "USB 10/100/1000 LAN"]);
    }

    #[test]
    fn shell_quoting_survives_apostrophes() {
        assert_eq!(quote_shell("Krishna's Wi-Fi"), "'Krishna'\\''s Wi-Fi'");
    }
}
