use std::path::Path;

use tauri::{AppHandle, State};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};
use tauri_plugin_opener::OpenerExt;

use crate::error::{AppError, AppResult};
use crate::models::{ActiveView, AppConfig, InitialUiState};
use crate::state::AppState;
use crate::utils::config_io;

#[tauri::command(rename_all = "snake_case")]
pub fn get_initial_state(state: State<'_, AppState>) -> AppResult<InitialUiState> {
    Ok(state.build_initial_ui_state())
}

#[tauri::command(rename_all = "snake_case")]
pub fn set_ui_filters(
    state: State<'_, AppState>,
    active_view: ActiveView,
    hide_system: bool,
    listening_only: bool,
) -> AppResult<InitialUiState> {
    state.control_tx.send_modify(|ctrl| {
        ctrl.active_view = active_view;
        ctrl.hide_system = hide_system;
        ctrl.listening_only = listening_only;
    });
    Ok(state.build_initial_ui_state())
}

#[tauri::command(rename_all = "snake_case")]
pub fn dismiss_tray_error(state: State<'_, AppState>) -> AppResult<()> {
    if let Ok(mut guard) = state.pending_tray_error.lock() {
        *guard = None;
    }
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub fn get_config(state: State<'_, AppState>) -> AppResult<AppConfig> {
    let cfg = state
        .config
        .read()
        .map_err(|_| AppError::io_error("Config lock poisoned"))?
        .clone();
    Ok(cfg)
}

#[tauri::command(rename_all = "snake_case")]
pub fn save_config(
    app: AppHandle,
    state: State<'_, AppState>,
    cfg: AppConfig,
) -> AppResult<AppConfig> {
    let normalized = cfg.normalize();
    let current = state
        .config
        .read()
        .map_err(|_| AppError::io_error("Config lock poisoned"))?
        .clone();

    let has_shortcut_error = state
        .shortcut_error
        .lock()
        .map(|g| g.is_some())
        .unwrap_or(false);

    let shortcut_changed = normalized.global_shortcut != current.global_shortcut;
    if shortcut_changed || has_shortcut_error {
        let new_shortcut: Shortcut = normalized
            .global_shortcut
            .parse()
            .map_err(|e| AppError::invalid_input(format!("Invalid global shortcut: {e}")))?;

        let manager = app.global_shortcut();
        manager.register(new_shortcut).map_err(|e| {
            AppError::shortcut_conflict(format!(
                "Failed to register shortcut '{}': {e}",
                normalized.global_shortcut
            ))
        })?;

        if shortcut_changed {
            if let Ok(old_shortcut) = current.global_shortcut.parse::<Shortcut>() {
                let _ = manager.unregister(old_shortcut);
            }
        }

        if let Ok(mut err_guard) = state.shortcut_error.lock() {
            *err_guard = None;
        }
    }

    let saved = config_io::save_config(&normalized)?;
    {
        let mut cfg_guard = state
            .config
            .write()
            .map_err(|_| AppError::io_error("Config lock poisoned"))?;
        *cfg_guard = saved.clone();
    }

    state.control_tx.send_modify(|ctrl| {
        ctrl.config_gen = ctrl.config_gen.saturating_add(1);
    });

    Ok(saved)
}

#[tauri::command(rename_all = "snake_case")]
pub fn open_path(app: AppHandle, path: String, reveal: bool) -> AppResult<()> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(AppError::invalid_input("Path cannot be empty"));
    }
    if !Path::new(trimmed).exists() {
        return Err(AppError::invalid_input(format!(
            "Path does not exist: {trimmed}"
        )));
    }
    if reveal {
        app.opener()
            .reveal_item_in_dir(trimmed)
            .map_err(|e| AppError::io_error(format!("Failed to reveal path: {e}")))?;
    } else {
        app.opener()
            .open_path(trimmed, None::<&str>)
            .map_err(|e| AppError::io_error(format!("Failed to open path: {e}")))?;
    }
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub fn open_localhost_url(app: AppHandle, port: u16) -> AppResult<()> {
    if port == 0 {
        return Err(AppError::invalid_input("Port must be greater than 0"));
    }
    let url = format!("http://localhost:{port}");
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| AppError::io_error(format!("Failed to open browser URL: {e}")))?;
    Ok(())
}
