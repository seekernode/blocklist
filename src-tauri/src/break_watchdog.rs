//! Keeps a break screen from trapping the display. Each break window reports
//! in (`breaks:screenReady`) once it draws the break; one that doesn't in time
//! is reloaded, and if it still doesn't the break screen closes. Loading,
//! reloading and closing all need the main thread, so it is pinged too: page
//! clocks pause while it is hung, and if it stays hung with a break screen up
//! the app restarts, which is the only way left to take the windows down.

use std::{
    sync::{Mutex, MutexGuard, OnceLock},
    time::{Duration, Instant},
};

use tauri::AppHandle;

const TICK: Duration = Duration::from_millis(500);

#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// Responsive main-thread time a window gets to report in, and again after its reload.
    pub report_ms: i64,
    /// An unanswered ping this old means the main thread is hung.
    pub hung_ms: i64,
    /// A hang this long is logged.
    pub warn_ms: i64,
    /// A hang this long with a break screen up restarts the app.
    pub restart_ms: i64,
}

/// Normal page load is ~0.5 s and 99% are under 4.5 s (release log, 350 breaks).
pub const LIMITS: Limits = Limits {
    report_ms: 6_000,
    hung_ms: 1_000,
    warn_ms: 3_000,
    restart_ms: 20_000,
};

#[derive(Debug, PartialEq)]
pub enum Action {
    Reload(String),
    Close,
    Hung { ms: i64 },
    Restart { ms: i64 },
}

#[derive(Debug)]
struct Window {
    label: String,
    opened_at: i64,
    waited_ms: i64,
    reloaded: bool,
    ready: bool,
}

#[derive(Debug)]
struct Screen {
    windows: Vec<Window>,
    closing: bool,
}

/// The pure state machine. Times are milliseconds on a monotonic clock.
#[derive(Debug)]
pub struct Watchdog {
    limits: Limits,
    screen: Option<Screen>,
    ping_sent_at: Option<i64>,
    last_tick: Option<i64>,
    warned: bool,
    restarting: bool,
}

impl Watchdog {
    pub const fn new(limits: Limits) -> Self {
        Self {
            limits,
            screen: None,
            ping_sent_at: None,
            last_tick: None,
            warned: false,
            restarting: false,
        }
    }

    /// A break screen is going up. Called before its windows are built, so a
    /// hang while building them still counts as one with the screen up.
    pub fn opening(&mut self) {
        self.screen = Some(Screen {
            windows: Vec::new(),
            closing: false,
        });
    }

    pub fn window_opened(&mut self, label: &str, now: i64) {
        if let Some(screen) = &mut self.screen {
            screen.windows.push(Window {
                label: label.to_string(),
                opened_at: now,
                waited_ms: 0,
                reloaded: false,
                ready: false,
            });
        }
    }

    pub fn closed(&mut self) {
        self.screen = None;
    }

    /// Marks a window as drawn. Returns how long after opening, the first time.
    pub fn reported(&mut self, label: &str, now: i64) -> Option<i64> {
        let window = self
            .screen
            .as_mut()?
            .windows
            .iter_mut()
            .find(|w| w.label == label && !w.ready)?;
        window.ready = true;
        Some(now - window.opened_at)
    }

    /// Whether to send a ping now; only one is out at a time.
    pub fn ping(&mut self, now: i64) -> bool {
        if self.ping_sent_at.is_some() {
            return false;
        }
        self.ping_sent_at = Some(now);
        true
    }

    /// The main thread answered. Returns how long it took, when long enough to log.
    pub fn pong(&mut self, now: i64) -> Option<i64> {
        let sent = self.ping_sent_at.take()?;
        self.warned = false;
        let ms = now - sent;
        (ms >= self.limits.warn_ms).then_some(ms)
    }

    pub fn tick(&mut self, now: i64) -> Vec<Action> {
        let elapsed = self.last_tick.map_or(0, |last| (now - last).max(0));
        self.last_tick = Some(now);
        let hung = self.ping_sent_at.map_or(0, |sent| now - sent);
        let mut actions = Vec::new();
        if hung >= self.limits.warn_ms && !self.warned {
            self.warned = true;
            actions.push(Action::Hung { ms: hung });
        }
        let Some(screen) = &mut self.screen else {
            return actions;
        };
        if hung >= self.limits.restart_ms {
            if !self.restarting {
                self.restarting = true;
                actions.push(Action::Restart { ms: hung });
            }
            return actions;
        }
        if hung >= self.limits.hung_ms || screen.closing {
            return actions;
        }
        for window in screen.windows.iter_mut().filter(|w| !w.ready) {
            window.waited_ms += elapsed;
            if window.waited_ms < self.limits.report_ms {
                continue;
            }
            if window.reloaded {
                screen.closing = true;
                actions.push(Action::Close);
                break;
            }
            window.reloaded = true;
            window.waited_ms = 0;
            actions.push(Action::Reload(window.label.clone()));
        }
        actions
    }
}

static WATCHDOG: Mutex<Watchdog> = Mutex::new(Watchdog::new(LIMITS));
/// The main-thread step in progress, named in the hang log lines.
static STEP: Mutex<&'static str> = Mutex::new("");

fn watchdog() -> MutexGuard<'static, Watchdog> {
    WATCHDOG.lock().unwrap_or_else(|p| p.into_inner())
}

fn now() -> i64 {
    static EPOCH: OnceLock<Instant> = OnceLock::new();
    EPOCH.get_or_init(Instant::now).elapsed().as_millis() as i64
}

pub struct StepGuard(&'static str);

impl Drop for StepGuard {
    fn drop(&mut self) {
        *STEP.lock().unwrap_or_else(|p| p.into_inner()) = self.0;
    }
}

/// Names the main-thread work until the guard drops.
pub fn step(name: &'static str) -> StepGuard {
    let mut current = STEP.lock().unwrap_or_else(|p| p.into_inner());
    StepGuard(std::mem::replace(&mut *current, name))
}

fn current_step() -> &'static str {
    *STEP.lock().unwrap_or_else(|p| p.into_inner())
}

pub fn opening() {
    watchdog().opening();
}

pub fn window_opened(label: &str) {
    watchdog().window_opened(label, now());
}

pub fn closed() {
    watchdog().closed();
}

pub fn reported(label: &str) {
    if let Some(ms) = watchdog().reported(label, now()) {
        tracing::info!(label, ms, "break screen loaded");
    }
}

fn pong() {
    let late = watchdog().pong(now());
    if let Some(ms) = late {
        tracing::warn!(ms, "main thread responding again");
    }
}

pub fn start(app: &AppHandle) {
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(TICK);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tick.tick().await;
            let now = now();
            let (actions, ping) = {
                let mut watchdog = watchdog();
                (watchdog.tick(now), watchdog.ping(now))
            };
            if ping {
                let _ = handle.run_on_main_thread(pong);
            }
            for action in actions {
                carry_out(&handle, action);
            }
        }
    });
}

fn carry_out(app: &AppHandle, action: Action) {
    match action {
        Action::Reload(label) => {
            tracing::warn!(label, "break screen has not loaded; reloading it");
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                if let Some(window) = tauri::Manager::get_webview_window(&handle, &label) {
                    if let Err(error) = window.reload() {
                        tracing::warn!(%error, label, "could not reload the break screen");
                    }
                }
            });
        }
        Action::Close => {
            tracing::error!("break screen still has not loaded; closing it");
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || crate::windows::close_break_windows(&handle));
        }
        Action::Hung { ms } => {
            tracing::warn!(ms, step = current_step(), "main thread not responding");
        }
        Action::Restart { ms } => {
            tracing::error!(
                ms,
                step = current_step(),
                "main thread hung with the break screen up; restarting"
            );
            restart();
        }
    }
}

unsafe extern "C" {
    fn _exit(status: i32) -> !;
}

/// Relaunches the app bundle a second after this process is gone (the
/// single-instance check would otherwise hand off to it), then exits.
fn restart() -> ! {
    // The log file is written from its own thread; let it catch up.
    std::thread::sleep(Duration::from_millis(500));
    let bundle = std::env::current_exe().ok().and_then(|exe| {
        let bundle = exe.ancestors().nth(3)?.to_path_buf();
        (bundle.extension()? == "app").then_some(bundle)
    });
    if let Some(bundle) = bundle {
        let _ = std::process::Command::new("/bin/sh")
            .arg("-c")
            .arg("sleep 1; exec /usr/bin/open \"$0\"")
            .arg(bundle)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn();
    }
    // `exit` runs atexit handlers, which can wait on the hung main thread.
    unsafe { _exit(1) }
}

#[cfg(test)]
mod tests {
    use super::*;

    const L: Limits = LIMITS;

    /// Ticks every 500 ms from `from` to `to`, answering pings at once unless
    /// `hung`, and collects the actions.
    fn run(dog: &mut Watchdog, from: i64, to: i64, hung: bool) -> Vec<Action> {
        let mut actions = Vec::new();
        let mut now = from;
        while now <= to {
            actions.extend(dog.tick(now));
            if dog.ping(now) && !hung {
                dog.pong(now);
            }
            now += 500;
        }
        actions
    }

    fn open(labels: &[&str], now: i64) -> Watchdog {
        let mut dog = Watchdog::new(L);
        dog.tick(now);
        dog.opening();
        for label in labels {
            dog.window_opened(label, now);
        }
        dog
    }

    #[test]
    fn a_window_that_reports_in_is_left_alone() {
        let mut dog = open(&["break-1-0"], 0);
        assert_eq!(dog.reported("break-1-0", 400), Some(400));
        assert_eq!(dog.reported("break-1-0", 900), None);
        assert!(run(&mut dog, 500, 60_000, false).is_empty());
    }

    #[test]
    fn a_silent_window_is_reloaded_then_the_screen_closes() {
        let mut dog = open(&["break-1-0"], 0);
        let actions = run(&mut dog, 500, L.report_ms - 500, false);
        assert!(actions.is_empty());
        assert_eq!(
            dog.tick(L.report_ms),
            vec![Action::Reload("break-1-0".into())]
        );
        let actions = run(&mut dog, L.report_ms + 500, 2 * L.report_ms - 500, false);
        assert!(actions.is_empty());
        assert_eq!(dog.tick(2 * L.report_ms), vec![Action::Close]);
        assert!(run(&mut dog, 2 * L.report_ms + 500, 60_000, false).is_empty());
    }

    #[test]
    fn reporting_after_the_reload_keeps_the_screen() {
        let mut dog = open(&["break-1-0"], 0);
        assert_eq!(
            run(&mut dog, 500, L.report_ms, false),
            vec![Action::Reload("break-1-0".into())]
        );
        assert!(dog.reported("break-1-0", L.report_ms + 800).is_some());
        assert!(run(&mut dog, L.report_ms + 500, 60_000, false).is_empty());
    }

    #[test]
    fn only_the_silent_display_is_reloaded() {
        let mut dog = open(&["break-1-0", "break-1-1"], 0);
        dog.reported("break-1-0", 300);
        assert_eq!(
            run(&mut dog, 500, L.report_ms, false),
            vec![Action::Reload("break-1-1".into())]
        );
    }

    #[test]
    fn page_clocks_pause_while_the_main_thread_is_hung() {
        let mut dog = open(&["break-1-0"], 0);
        // The ping sent at 500 goes unanswered: the page waits 1 s, then the
        // clock stops. One hang warning, no page action.
        let actions = run(&mut dog, 500, 15_000, true);
        assert_eq!(actions, vec![Action::Hung { ms: L.warn_ms }]);
        assert_eq!(dog.pong(15_200), Some(14_700));
        // The page still gets the rest of its time before the reload.
        let reload_at = 15_000 + L.report_ms - 1_000;
        let actions = run(&mut dog, 15_500, reload_at - 500, false);
        assert!(actions.is_empty(), "{actions:?}");
        assert_eq!(
            run(&mut dog, reload_at, reload_at, false),
            vec![Action::Reload("break-1-0".into())]
        );
    }

    #[test]
    fn a_long_hang_with_the_screen_up_restarts_once() {
        let mut dog = open(&["break-1-0"], 0);
        dog.reported("break-1-0", 300);
        let actions = run(&mut dog, 500, 40_000, true);
        assert_eq!(
            actions,
            vec![
                Action::Hung { ms: L.warn_ms },
                Action::Restart { ms: L.restart_ms }
            ]
        );
    }

    #[test]
    fn a_hang_while_the_windows_are_being_built_counts() {
        let mut dog = Watchdog::new(L);
        dog.tick(0);
        dog.opening();
        let actions = run(&mut dog, 500, L.restart_ms + 500, true);
        assert!(actions.contains(&Action::Restart { ms: L.restart_ms }));
    }

    #[test]
    fn a_long_hang_without_a_break_screen_only_warns() {
        let mut dog = Watchdog::new(L);
        assert_eq!(
            run(&mut dog, 0, 60_000, true),
            vec![Action::Hung { ms: L.warn_ms }]
        );
        dog.pong(60_100);
        dog.opening();
        dog.closed();
        assert!(run(&mut dog, 60_500, 120_000, false).is_empty());
    }

    #[test]
    fn a_closed_screen_is_forgotten() {
        let mut dog = open(&["break-1-0"], 0);
        dog.closed();
        assert!(run(&mut dog, 500, 60_000, false).is_empty());
        assert_eq!(dog.reported("break-1-0", 1_000), None);
    }

    #[test]
    fn quick_answers_are_not_logged_and_each_hang_warns_once() {
        let mut dog = Watchdog::new(L);
        assert!(dog.ping(0));
        assert!(!dog.ping(100));
        assert_eq!(dog.pong(L.warn_ms - 1), None);
        assert_eq!(dog.pong(L.warn_ms), None);
        assert_eq!(run(&mut dog, 0, 10_000, true).len(), 1);
        dog.pong(10_100);
        assert_eq!(run(&mut dog, 10_500, 20_000, true).len(), 1);
    }
}
