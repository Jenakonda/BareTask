pub mod commands;
pub mod core;
pub mod error;
pub mod models;
pub mod state;
pub mod utils;

use std::sync::atomic::Ordering;
use std::time::Duration;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::models::WindowLifecycle;
use crate::state::AppState;
use crate::utils::config_io;

const GRACE_TEARDOWN_SECS: u64 = 30;
const TRAY_MENU_OPEN: &str = "tray_open";
const TRAY_MENU_STOP_WSL: &str = "tray_stop_wsl";
const TRAY_MENU_QUIT: &str = "tray_quit";

pub fn run_elevated_op<I, S>(args: I) -> Option<i32>
where
    I: IntoIterator<Item = S>,
    S: Into<String>,
{
    core::elevated_helper::try_handle_elevated_op_from_args(args)
}

pub fn show_or_recreate_main_window(app: &AppHandle) {
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let state = app_handle.state::<AppState>();

        if let Ok(mut task_guard) = state.grace_destroy_task.lock() {
            if let Some(handle) = task_guard.take() {
                handle.abort();
            }
        }

        state.control_tx.send_modify(|ctrl| {
            ctrl.lifecycle = WindowLifecycle::Visible;
            ctrl.lifecycle_epoch = ctrl.lifecycle_epoch.saturating_add(1);
        });

        if let Some(window) = app_handle.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
            return;
        }

        if let Some(win_cfg) = app_handle.config().app.windows.first() {
            match WebviewWindowBuilder::from_config(&app_handle, win_cfg)
                .and_then(|builder| builder.build())
            {
                Ok(window) => {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
                Err(err) => {
                    if let Ok(mut guard) = state.pending_tray_error.lock() {
                        *guard = Some(format!("Failed to recreate window: {err}"));
                    }
                }
            }
        }
    });
}

fn handle_main_window_close_requested(app: &AppHandle, window: &tauri::Window) {
    let _ = window.hide();
    let state = app.state::<AppState>();

    if let Ok(mut task_guard) = state.grace_destroy_task.lock() {
        if let Some(handle) = task_guard.take() {
            handle.abort();
        }
    }

    let mut expected_epoch = 0u64;
    state.control_tx.send_modify(|ctrl| {
        ctrl.lifecycle = WindowLifecycle::HiddenGrace;
        ctrl.lifecycle_epoch = ctrl.lifecycle_epoch.saturating_add(1);
        expected_epoch = ctrl.lifecycle_epoch;
    });

    let app_for_task = app.clone();
    let join_handle = tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(GRACE_TEARDOWN_SECS)).await;

        let app_for_main = app_for_task.clone();
        let _ = app_for_task.run_on_main_thread(move || {
            let should_destroy = {
                let state = app_for_main.state::<AppState>();
                let current = state.control_tx.borrow().clone();
                if current.lifecycle == WindowLifecycle::HiddenGrace
                    && current.lifecycle_epoch == expected_epoch
                {
                    state.control_tx.send_modify(|ctrl| {
                        ctrl.lifecycle = WindowLifecycle::Destroyed;
                    });
                    true
                } else {
                    false
                }
            };

            if should_destroy {
                if let Some(win) = app_for_main.get_webview_window("main") {
                    let _ = win.destroy();
                }
            }
        });
    });

    if let Ok(mut task_guard) = state.grace_destroy_task.lock() {
        *task_guard = Some(join_handle);
    };
}

fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let open_item = MenuItem::with_id(app, TRAY_MENU_OPEN, "Open BareTask", true, None::<&str>)?;
    let stop_wsl_item =
        MenuItem::with_id(app, TRAY_MENU_STOP_WSL, "Stop WSL2", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, TRAY_MENU_QUIT, "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open_item, &stop_wsl_item, &quit_item])?;

    let mut builder = TrayIconBuilder::with_id("baretask-tray")
        .tooltip("BareTask")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            TRAY_MENU_OPEN => show_or_recreate_main_window(app),
            TRAY_MENU_STOP_WSL => {
                let app_handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(err) = core::wsl::shutdown_wsl().await {
                        let state = app_handle.state::<AppState>();
                        if let Ok(mut guard) = state.pending_tray_error.lock() {
                            *guard = Some(format!("Stop WSL2 failed: {}", err.message));
                        };
                    }
                });
            }
            TRAY_MENU_QUIT => {
                let state = app.state::<AppState>();
                state.allow_exit.store(true, Ordering::SeqCst);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_or_recreate_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    builder.build(app)?;
    Ok(())
}

fn register_initial_shortcut(app: &AppHandle, shortcut_str: &str) {
    let state = app.state::<AppState>();
    match shortcut_str.parse::<Shortcut>() {
        Ok(shortcut) => {
            if let Err(err) = app.global_shortcut().register(shortcut) {
                if let Ok(mut guard) = state.shortcut_error.lock() {
                    *guard = Some(format!(
                        "Global shortcut '{shortcut_str}' could not be registered: {err}"
                    ));
                }
            }
        }
        Err(err) => {
            if let Ok(mut guard) = state.shortcut_error.lock() {
                *guard = Some(format!("Invalid global shortcut '{shortcut_str}': {err}"));
            }
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let config = config_io::load_config();
    let initial_shortcut = config.global_shortcut.clone();
    let app_state = AppState::new(config);

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_or_recreate_main_window(app);
        }))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        show_or_recreate_main_window(app);
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(app_state)
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    handle_main_window_close_requested(window.app_handle(), window);
                }
            }
        })
        .setup(move |app| {
            setup_tray(app.handle())?;
            register_initial_shortcut(app.handle(), &initial_shortcut);
            core::spawn_polling_loops(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_initial_state,
            commands::set_ui_filters,
            commands::dismiss_tray_error,
            commands::get_process_details,
            commands::get_process_env,
            commands::kill_process,
            commands::kill_process_tree,
            commands::find_file_locks,
            commands::list_ports_now,
            commands::get_infra_now,
            commands::docker_action,
            commands::wsl_action,
            commands::service_action,
            commands::stop_dev_stack,
            commands::open_path,
            commands::open_localhost_url,
            commands::get_config,
            commands::save_config,
        ])
        .build(tauri::generate_context!())
        .expect("error while building BareTask application");

    app.run(|app_handle, event| {
        if let RunEvent::ExitRequested { api, .. } = event {
            let state = app_handle.state::<AppState>();
            if !state.allow_exit.load(Ordering::SeqCst) {
                api.prevent_exit();
            }
        }
    });
}
