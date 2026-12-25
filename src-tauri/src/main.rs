#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backend;
mod update;

use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    webview::NewWindowResponse,
    Manager, RunEvent, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;

fn main() {
    let context = tauri::generate_context!();
    let mut builder =
        tauri::Builder::default().plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }));
    if context.config().plugins.0.contains_key("updater") {
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    }
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        // Its own click handler needs the IPC the UI does not have, and would swallow links before on_new_window.
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .manage(backend::Backend::default())
        .setup(|app| {
            let app = app.handle().clone();
            std::thread::spawn(move || match open(&app) {
                Ok(()) => update::check(&app, false),
                Err(error) => {
                    app.dialog()
                        .message(format!("Supplydrop could not start.\n\n{error}"))
                        .title("Supplydrop")
                        .kind(MessageDialogKind::Error)
                        .blocking_show();
                    app.exit(1);
                }
            });
            Ok(())
        })
        .on_menu_event(|app, event| {
            if event.id().as_ref() == "updates" {
                update::check(app, true);
            }
        })
        .build(context)
        .expect("could not initialize Supplydrop")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                app.state::<backend::Backend>().stop();
            }
        });
}

fn open(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let url = app.state::<backend::Backend>().start(app)?;
    let origin = url.origin();
    let updates = MenuItem::with_id(app, "updates", "Check for Updates…", true, None::<&str>)?;
    let version = format!("Version {}", app.package_info().version);
    let version = MenuItem::new(app, version, false, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let help = Submenu::with_items(app, "Help", true, &[&updates, &separator, &version])?;
    let menu = Menu::with_items(app, &[&help])?;
    let opener = app.clone();
    WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
        .title("Supplydrop")
        .inner_size(1360.0, 900.0)
        .min_inner_size(720.0, 480.0)
        // Windows would open it wherever its last window was, which can put the lower edge behind the taskbar.
        .center()
        .prevent_overflow()
        .menu(menu)
        // The loopback UI has no native IPC permissions. External links belong in the browser.
        .on_navigation(move |url| url.origin() == origin)
        .on_new_window(move |url, _| {
            if url.scheme() == "https" {
                let _ = opener.opener().open_url(url.as_str(), None::<&str>);
            }
            NewWindowResponse::Deny
        })
        .build()?;
    Ok(())
}
