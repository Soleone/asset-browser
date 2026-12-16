use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_updater::UpdaterExt;
use tauri_plugin_window_state::{AppHandleExt, StateFlags};

use crate::backend::Backend;

static CHECKING: AtomicBool = AtomicBool::new(false);

pub fn check(app: &AppHandle, manual: bool) {
    if CHECKING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = offer(&app, manual).await {
            if manual {
                message(&app, format!("Could not check for updates.\n\n{error}"));
            }
        }
        CHECKING.store(false, Ordering::SeqCst);
    });
}

fn message(app: &AppHandle, text: impl Into<String>) {
    app.dialog()
        .message(text)
        .title("Asset Browser")
        .blocking_show();
}

async fn offer(app: &AppHandle, manual: bool) -> tauri_plugin_updater::Result<()> {
    if !app.config().plugins.0.contains_key("updater") {
        if manual {
            message(app, "This local build is not connected to an update feed.");
        }
        return Ok(());
    }
    let Some(update) = app
        .updater_builder()
        .timeout(Duration::from_secs(30))
        .build()?
        .check()
        .await?
    else {
        if manual {
            message(app, "You’re on the latest version of Asset Browser.");
        }
        return Ok(());
    };
    if !app.dialog()
        .message(format!("Asset Browser {} is available. Save your work before installing. The app will stop any running import or fetch and restart.", update.version))
        .title("Update Available")
        .buttons(MessageDialogButtons::OkCancelCustom("Update and Restart".into(), "Later".into()))
        .blocking_show() {
        return Ok(());
    }
    let bytes = match update.download(|_, _| {}, || {}).await {
        Ok(bytes) => bytes,
        Err(error) => {
            message(
                app,
                format!("The update could not be downloaded or verified.\n\n{error}"),
            );
            return Ok(());
        }
    };
    app.state::<Backend>().stop();
    // Installing ends the app without the exit event that saves this.
    let _ = app.save_window_state(StateFlags::all());
    if let Err(error) = update.install(bytes) {
        app.dialog()
            .message(format!(
                "Could not install the update. Asset Browser will restart.\n\n{error}"
            ))
            .title("Update Failed")
            .kind(MessageDialogKind::Error)
            .blocking_show();
        app.restart();
    }
    Ok(())
}
