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

use crate::update;

type Error = Box<dyn std::error::Error>;

#[derive(Default)]
pub struct Backend(Mutex<Option<Child>>);

impl Backend {
    pub fn start(&self, app: &tauri::AppHandle) -> Result<Url, Error> {
        let backend = app.path().resource_dir()?.join("backend");
        let logs = app.path().app_log_dir()?;
        fs::create_dir_all(&logs)?;
        let log = logs.join("backend.log");
        let mut child = Command::new(backend.join("node.exe"))
            .args(["--no-warnings", "src/cli.js", "serve"])
            .current_dir(backend)
            .env("SUPPLYDROP_DESKTOP", "1")
            .env_remove("NODE_OPTIONS")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(File::create(&log)?)
            .creation_flags(0x08000000) // CREATE_NO_WINDOW
            .spawn()?;
        let mut stdout = BufReader::new(child.stdout.take().unwrap());
        *self.0.lock().unwrap() = Some(child);
        let (send, receive) = mpsc::sync_channel(1);
        let updates = app.clone();
        thread::spawn(move || {
            let mut line = String::new();
            let result = stdout.read_line(&mut line).map(|_| line);
            let _ = send.send(result);
            // Settings has a button for it, and the page itself can't reach the updater.
            for line in stdout.lines().map_while(Result::ok) {
                if line == r#"{"checkForUpdates":true}"# {
                    update::check(&updates, true);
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
