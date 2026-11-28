// Token Guard desktop app: guards are on while this app runs, off when it quits.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod lifecycle;

use lifecycle::Lifecycle;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use token_guard_core::{flags, server};

fn ui_dir(app: &tauri::AppHandle) -> PathBuf {
    let bundled = app
        .path()
        .resource_dir()
        .map(|d| d.join("ui"))
        .unwrap_or_default();
    if bundled.join("index.html").exists() {
        bundled
    } else {
        // `cargo run` during development
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../ui/dist")
    }
}

fn main() {
    let lifecycle: Arc<Mutex<Option<Lifecycle>>> = Arc::new(Mutex::new(None));
    let lc_setup = lifecycle.clone();

    let app = tauri::Builder::default()
        .setup(move |app| {
            let handle = app.handle().clone();
            let state_dir = app.path().app_data_dir()?;
            let lc = Lifecycle::new(flags::default_flags_path(), state_dir);
            let unclean = lc.start().map_err(|e| format!("Could not turn guards on: {e}"))?;

            let addr = server::serve(server::ServerConfig {
                flags_path: lc.flags_path.clone(),
                home: flags::home(),
                ui_dir: ui_dir(&handle),
                port: 0,
            })?;
            *lc_setup.lock().unwrap() = Some(lc);

            let mut url = format!("http://{addr}/");
            if unclean {
                url.push_str("?recovered=1");
            }
            eprintln!("Token Guard: serving UI at {url}");
            let win = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url.parse()?))
                .title("Token Guard — guards on")
                .inner_size(1280.0, 860.0)
                .min_inner_size(400.0, 600.0)
                .visible(true)
                .focused(true)
                .build()?;
            #[cfg(debug_assertions)]
            win.open_devtools();
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to start Token Guard");

    app.run(move |handle, event| match event {
        // Closing the window quits the app (and so switches guards off).
        RunEvent::WindowEvent {
            event: WindowEvent::CloseRequested { .. },
            ..
        } => handle.exit(0),
        RunEvent::Exit => {
            if let Some(lc) = lifecycle.lock().unwrap().take() {
                if let Err(e) = lc.stop() {
                    eprintln!("Token Guard: could not switch guards off: {e}");
                }
            }
        }
        _ => {}
    });
}
