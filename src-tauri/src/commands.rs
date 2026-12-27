use std::path::Path;

use tauri::{AppHandle, State};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};
use tauri_plugin_opener::OpenerExt;

use crate::core::{
    self, docker, elevated_helper, file_locks, process_monitor, win_services, wsl,
};
use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::{
    ActiveView, AppConfig, DockerAction, FileLockResult, InfraSnapshot, InitialUiState,
    KillTreeReport, PortEntry, ProcessDetails, ProcessEnvResult, ServiceAction, StackActionError,
    StopStackReport, WslAction,
};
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
pub async fn get_process_details(
    state: State<'_, AppState>,
    pid: u32,
    start_time: u64,
) -> AppResult<ProcessDetails> {
    let config = state
        .config
        .read()
        .map_err(|_| AppError::io_error("Config lock poisoned"))?
        .clone();
    let all_ports = state
        .all_ports
        .read()
        .map_err(|_| AppError::io_error("Ports lock poisoned"))?
        .clone();

    tokio::task::spawn_blocking(move || {
        process_monitor::get_process_details(pid, start_time, &config, &all_ports)
    })
    .await
    .map_err(|err| AppError::io_error(format!("Process details task failed: {err}")))?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_process_env(pid: u32, start_time: u64) -> AppResult<ProcessEnvResult> {
    tokio::task::spawn_blocking(move || process_monitor::read_process_env(pid, start_time))
        .await
        .map_err(|err| AppError::io_error(format!("Process env task failed: {err}")))?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn kill_process(pid: u32, start_time: u64) -> AppResult<()> {
    tokio::task::spawn_blocking(move || process_monitor::kill_process(pid, start_time))
        .await
        .map_err(|err| AppError::io_error(format!("Kill process task failed: {err}")))?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn kill_process_tree(pid: u32, start_time: u64) -> AppResult<KillTreeReport> {
    tokio::task::spawn_blocking(move || process_monitor::kill_process_tree(pid, start_time))
        .await
        .map_err(|err| AppError::io_error(format!("Kill process tree task failed: {err}")))?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn find_file_locks(
    state: State<'_, AppState>,
    path: String,
) -> AppResult<FileLockResult> {
    let process_index = state.snapshot_tx.borrow().clone();
    tokio::task::spawn_blocking(move || file_locks::find_file_locks(&path, Some(&process_index)))
        .await
        .map_err(|err| AppError::io_error(format!("File locks task failed: {err}")))?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_ports_now(state: State<'_, AppState>) -> AppResult<Vec<PortEntry>> {
    let _ = core::collect_and_store_ports(&state).await?;
    let listening_only = state.control_tx.borrow().listening_only;
    Ok(state.filtered_ports(listening_only))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_infra_now(state: State<'_, AppState>) -> AppResult<InfraSnapshot> {
    Ok(core::collect_infra_snapshot(&state).await)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn docker_action(
    state: State<'_, AppState>,
    container_id: String,
    action: DockerAction,
) -> AppResult<()> {
    docker::container_action(&container_id, action).await?;
    let _ = core::refresh_docker_cache(&state).await;
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn wsl_action(action: WslAction, distro: Option<String>) -> AppResult<()> {
    wsl::execute_wsl_action(action, distro).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn service_action(service_name: String, action: ServiceAction) -> AppResult<()> {
    elevated_helper::validate_service_name(&service_name)?;

    let name_for_scm = service_name.clone();
    let direct_result =
        tokio::task::spawn_blocking(move || win_services::perform_service_action(&name_for_scm, action))
            .await
            .map_err(|err| AppError::io_error(format!("Service action task failed: {err}")))?;

    match direct_result {
        Ok(()) => Ok(()),
        Err(err) if err.code == ErrorCode::AccessDenied => {
            elevated_helper::run_elevated_service_action(service_name, action).await
        }
        Err(err) => Err(err),
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn stop_dev_stack(
    state: State<'_, AppState>,
    container_ids: Vec<String>,
    service_names: Vec<String>,
    stop_wsl: bool,
) -> AppResult<StopStackReport> {
    let mut report = StopStackReport::default();

    // 1. Stop Docker containers first
    if !container_ids.is_empty() {
        for id in container_ids {
            match docker::container_action(&id, DockerAction::Stop).await {
                Ok(()) => report.docker_stopped.push(id),
                Err(err) => report.docker_failed.push(StackActionError {
                    target: id,
                    code: err.code,
                    message: err.message,
                }),
            }
        }
        let _ = core::refresh_docker_cache(&state).await;
    }

    // 2. Batch stop Windows Services via single UAC elevated helper + SCM post-query
    if !service_names.is_empty() {
        match elevated_helper::run_elevated_stop_services(service_names.clone()).await {
            Ok((stopped, failed)) => {
                report.services_stopped = stopped;
                report.services_failed = failed;
            }
            Err(err) => {
                for name in service_names {
                    report.services_failed.push(StackActionError {
                        target: name,
                        code: err.code,
                        message: err.message.clone(),
                    });
                }
            }
        }
    }

    // 3. Shutdown WSL2 last
    if stop_wsl {
        match wsl::shutdown_wsl().await {
            Ok(()) => report.wsl_stopped = true,
            Err(err) => {
                report.wsl_error = Some(StackActionError {
                    target: "WSL2".to_string(),
                    code: err.code,
                    message: err.message,
                });
            }
        }
    }

    Ok(report)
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
