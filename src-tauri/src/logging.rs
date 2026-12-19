use std::path::PathBuf;

use tracing_appender::non_blocking::WorkerGuard;
use tracing_subscriber::{fmt, layer::SubscriberExt, util::SubscriberInitExt, EnvFilter};

/// Named after the bundle identifier, so the dev build logs apart from the release.
pub fn log_dir(identifier: &str) -> PathBuf {
    dirs::home_dir()
        .unwrap_or_default()
        .join("Library/Logs")
        .join(identifier)
}

/// JSON lines to `~/Library/Logs/<identifier>/blocklist.log`, plain text to
/// stderr. The returned guard flushes the file writer and must outlive the app.
pub fn init(identifier: &str) -> WorkerGuard {
    let dir = log_dir(identifier);
    let _ = std::fs::create_dir_all(&dir);
    let (file, guard) =
        tracing_appender::non_blocking(tracing_appender::rolling::never(&dir, "blocklist.log"));

    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| {
        EnvFilter::new("info,blocklist_app_lib=debug,hyper=warn,tao=warn,wry=warn")
    });

    tracing_subscriber::registry()
        .with(filter)
        .with(
            fmt::layer()
                .json()
                .with_current_span(false)
                .with_writer(file),
        )
        .with(fmt::layer().with_writer(std::io::stderr).with_target(true))
        .init();
    guard
}
