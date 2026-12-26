use std::{
    fs::{self, File},
    io::{BufRead, BufReader},
    os::windows::process::CommandExt,
    process::{Child, Command, Stdio},
    sync::{mpsc, Mutex},
    thread,
    time::{Duration, Instant},
};
use tauri::{Manager, Url};
use tauri_plugin_notification::NotificationExt;

use crate::update;

type Error = Box<dyn std::error::Error>;

#[derive(Default)]
pub struct Backend(Mutex<Option<Child>>);

/// Says what is done, unless the window is being used.
fn notify(app: &tauri::AppHandle, title: &serde_json::Value, body: &serde_json::Value) {
    let looking = app
        .get_webview_window("main")
        .is_some_and(|window| window.is_focused().unwrap_or(false));
    if !looking {
        let _ = app
            .notification()
            .builder()
            .title(title.as_str().unwrap_or("Supplydrop"))
            .body(body.as_str().unwrap_or_default())
            .show();
    }
}

impl Backend {
    pub fn start(&self, app: &tauri::AppHandle) -> Result<Url, Error> {
        let backend = app.path().resource_dir()?.join("backend");
        let logs = app.path().app_log_dir()?;
        fs::create_dir_all(&logs)?;
        let log = logs.join("backend.log");
        let mut command = Command::new(backend.join("node.exe"));
        command
            .args(["--no-warnings", "src/cli.js", "serve"])
            .current_dir(backend)
            .env("SUPPLYDROP_DESKTOP", "1")
            .env_remove("NODE_OPTIONS")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(File::create(&log)?)
            .creation_flags(0x08000000); // CREATE_NO_WINDOW
        if let Ok(cache) = app.path().app_cache_dir() {
            let compile_cache = cache.join("node-compile-cache");
            if fs::create_dir_all(&compile_cache).is_ok() {
                command.env("NODE_COMPILE_CACHE", compile_cache);
            }
        }
        let mut child = command.spawn()?;
        let mut stdout = BufReader::new(child.stdout.take().unwrap());
        *self.0.lock().unwrap() = Some(child);
        let (send, receive) = mpsc::sync_channel(1);
        let window = app.clone();
        thread::spawn(move || {
            let mut line = String::new();
            let result = stdout.read_line(&mut line).map(|_| line);
            let _ = send.send(result);
            // The page itself can reach neither the updater nor Windows notifications.
            for line in stdout.lines().map_while(Result::ok) {
                let Ok(asked) = serde_json::from_str::<serde_json::Value>(&line) else {
                    continue;
                };
                if asked["checkForUpdates"] == true {
                    update::check(&window, true);
                } else if let Some(note) = asked["notify"].as_object() {
                    notify(&window, &note["title"], &note["body"]);
                }
            }
        });
        let ready = || -> Result<Url, Error> {
            let line = receive.recv_timeout(Duration::from_secs(30))??;
            let value: serde_json::Value = serde_json::from_str(&line)?;
            let url = Url::parse(value["url"].as_str().ok_or("missing backend URL")?)?;
            if url.scheme() != "http" || url.host_str() != Some("127.0.0.1") || url.port().is_none()
            {
                return Err("expected a loopback backend URL".into());
            }
            Ok(url)
        };
        ready().map_err(|error| {
            self.stop();
            let details = fs::read_to_string(&log).unwrap_or_default();
            let last_lines = details.lines().take(12).collect::<Vec<_>>().join("\n");
            format!("{last_lines}\n\nStartup: {error}\nLog: {}", log.display()).into()
        })
    }

    pub fn stop(&self) {
        if let Some(mut child) = self.0.lock().unwrap().take() {
            drop(child.stdin.take());
            let deadline = Instant::now() + Duration::from_secs(10);
            while Instant::now() < deadline {
                match child.try_wait() {
                    Ok(Some(_)) => return,
                    Ok(None) => thread::sleep(Duration::from_millis(50)),
                    Err(_) => break,
                }
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}
