pub mod docker;
pub mod elevated_helper;
pub mod file_locks;
pub mod network_ports;
pub mod process_monitor;
pub mod rules_engine;
pub mod smart_label;
pub mod win_services;
pub mod wsl;

use std::sync::Arc;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager};

use crate::error::{AppError, AppResult};
use crate::models::{
    ActiveView, DockerContainerInfo, InfraSnapshot, PortEntry, PortOwnerKind, PortProtocol,
    WindowLifecycle,
};
use crate::state::AppState;

const PROCESS_WARMUP_MS: u64 = 200;
const SPARKLINE_STALE_PAUSE_SECS: u64 = 10;
const PORTS_POLL_INTERVAL_MS: u64 = 2500;
const DOCKER_MISS_COOLDOWN_SECS: u64 = 5;
const INFRA_POLL_INTERVAL_MS: u64 = 5000;

pub async fn refresh_docker_cache(state: &AppState) -> (bool, Vec<DockerContainerInfo>) {
    match docker::list_containers().await {
        Ok(containers) => {
            if let Ok(mut guard) = state.docker_cache.write() {
                *guard = Some(containers.clone());
            }
            (true, containers)
        }
        Err(_) => {
            if let Ok(mut guard) = state.docker_cache.write() {
                *guard = None;
            }
            (false, Vec::new())
        }
    }
}

pub async fn collect_and_store_ports(state: &AppState) -> AppResult<Vec<PortEntry>> {
    let process_index = state.snapshot_tx.borrow().clone();
    let docker_containers = state
        .docker_cache
        .read()
        .ok()
        .and_then(|guard| guard.clone());

    let ports = tokio::task::spawn_blocking(move || {
        network_ports::collect_ports(&process_index, docker_containers.as_deref())
    })
    .await
    .map_err(|err| AppError::io_error(format!("Port collection task failed: {err}")))??;

    if let Ok(mut guard) = state.all_ports.write() {
        *guard = ports.clone();
    }

    Ok(ports)
}

pub async fn collect_infra_snapshot(state: &AppState) -> InfraSnapshot {
    let docker_fut = refresh_docker_cache(state);
    let wsl_fut = wsl::list_distros();
    let services_fut = tokio::task::spawn_blocking(win_services::list_dev_services);

    let ((docker_available, containers), wsl_res, services_join) =
        tokio::join!(docker_fut, wsl_fut, services_fut);

    let (wsl_available, wsl_distros) = match wsl_res {
        Ok(distros) => (true, distros),
        Err(_) => (false, Vec::new()),
    };

    let services = match services_join {
        Ok(Ok(list)) => list,
        _ => Vec::new(),
    };

    let wsl_vmmem_ram_bytes = state.snapshot_tx.borrow().wsl_vmmem_ram_bytes;

    InfraSnapshot {
        docker_available,
        containers,
        wsl_available,
        wsl_distros,
        wsl_vmmem_ram_bytes,
        services,
    }
}

pub fn spawn_polling_loops(app: AppHandle) {
    spawn_process_loop(app.clone());
    spawn_ports_loop(app.clone());
    spawn_infra_loop(app);
}

fn spawn_process_loop(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let mut control_rx = state.control_tx.subscribe();
        let mut monitor = Some(process_monitor::ProcessMonitor::new());
        let mut was_visible = false;
        let mut paused_at: Option<Instant> = None;

        loop {
            let control = control_rx.borrow_and_update().clone();
            if control.lifecycle != WindowLifecycle::Visible {
                if was_visible {
                    paused_at = Some(Instant::now());
                    was_visible = false;
                }
                if control_rx.changed().await.is_err() {
                    break;
                }
                continue;
            }

            if !was_visible {
                was_visible = true;
                let clear_sparkline = paused_at
                    .map(|t| t.elapsed() > Duration::from_secs(SPARKLINE_STALE_PAUSE_SECS))
                    .unwrap_or(false);
                paused_at = None;

                let mut mon = monitor
                    .take()
                    .unwrap_or_default();
                let warmed = tokio::task::spawn_blocking(move || {
                    if clear_sparkline {
                        mon.clear_history();
                    }
                    mon.warmup_tick();
                    mon
                })
                .await;

                match warmed {
                    Ok(m) => monitor = Some(m),
                    Err(_) => {
                        monitor = Some(process_monitor::ProcessMonitor::new());
                        continue;
                    }
                }

                // Async 200ms warmup sleep, interruptible if window hides.
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_millis(PROCESS_WARMUP_MS)) => {}
                    res = control_rx.changed() => {
                        if res.is_err() {
                            break;
                        }
                        if control_rx.borrow().lifecycle != WindowLifecycle::Visible {
                            continue;
                        }
                    }
                }
            }

            let config = state
                .config
                .read()
                .map(|g| g.clone())
                .unwrap_or_default();
            let poll_interval_ms = config.poll_interval_ms;

            let listening_ports_by_pid = state
                .all_ports
                .read()
                .map(|ports| network_ports::listening_ports_by_pid(&ports))
                .unwrap_or_default();

            let mut mon = monitor
                .take()
                .unwrap_or_default();
            let collected = tokio::task::spawn_blocking(move || {
                let idx = mon.collect_snapshot(&config, &listening_ports_by_pid);
                (mon, idx)
            })
            .await;

            match collected {
                Ok((m, idx)) => {
                    monitor = Some(m);
                    state.snapshot_tx.send_replace(Arc::new(idx));
                    let hide_system = control_rx.borrow().hide_system;
                    let snapshot = state.build_system_snapshot(hide_system);
                    let _ = app.emit("system-snapshot", &snapshot);
                }
                Err(_) => {
                    monitor = Some(process_monitor::ProcessMonitor::new());
                }
            }

            let prev_config_gen = control_rx.borrow().config_gen;
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_millis(poll_interval_ms)) => {}
                res = control_rx.changed() => {
                    if res.is_err() {
                        break;
                    }
                    let next = control_rx.borrow().clone();
                    if next.lifecycle != WindowLifecycle::Visible || next.config_gen != prev_config_gen {
                        continue;
                    }
                }
            }
        }
    });
}

fn has_unmapped_docker_proxy_port(ports: &[PortEntry]) -> bool {
    ports.iter().any(|entry| {
        let is_listening = (entry.protocol == PortProtocol::Tcp && entry.state == "LISTEN")
            || entry.protocol == PortProtocol::Udp;
        is_listening
            && entry
                .process_name
                .as_deref()
                .map(network_ports::is_docker_proxy_process)
                .unwrap_or(false)
            && entry.owner_kind != PortOwnerKind::DockerContainer
    })
}

fn spawn_ports_loop(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let mut control_rx = state.control_tx.subscribe();
        let mut was_visible = false;
        let mut last_docker_proxy_sig: Vec<(PortProtocol, u16, String)> = Vec::new();

        loop {
            let control = control_rx.borrow_and_update().clone();
            if control.lifecycle != WindowLifecycle::Visible {
                was_visible = false;
                if control_rx.changed().await.is_err() {
                    break;
                }
                continue;
            }

            if !was_visible {
                was_visible = true;
                let _ = refresh_docker_cache(&state).await;
            }

            if let Ok(ports) = collect_and_store_ports(&state).await {
                let current_sig = network_ports::docker_proxy_port_signature(&ports);
                let proxy_set_changed = current_sig != last_docker_proxy_sig;
                let has_unmapped = has_unmapped_docker_proxy_port(&ports);
                last_docker_proxy_sig = current_sig;

                if proxy_set_changed || has_unmapped {
                    let can_refresh = state
                        .docker_last_miss_refresh
                        .lock()
                        .map(|mut guard| {
                            let allowed = guard
                                .map(|last| {
                                    last.elapsed() >= Duration::from_secs(DOCKER_MISS_COOLDOWN_SECS)
                                })
                                .unwrap_or(true);
                            if allowed {
                                *guard = Some(Instant::now());
                            }
                            allowed
                        })
                        .unwrap_or(false);

                    if can_refresh {
                        let _ = refresh_docker_cache(&state).await;
                        let _ = collect_and_store_ports(&state).await;
                    }
                }

                let listening_only = control_rx.borrow().listening_only;
                let filtered = state.filtered_ports(listening_only);
                let _ = app.emit("ports-snapshot", &filtered);
            }

            tokio::select! {
                _ = tokio::time::sleep(Duration::from_millis(PORTS_POLL_INTERVAL_MS)) => {}
                res = control_rx.changed() => {
                    if res.is_err() {
                        break;
                    }
                }
            }
        }
    });
}

fn spawn_infra_loop(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let mut control_rx = state.control_tx.subscribe();

        loop {
            let control = control_rx.borrow_and_update().clone();
            if control.lifecycle != WindowLifecycle::Visible
                || control.active_view != ActiveView::Infrastructure
            {
                if control_rx.changed().await.is_err() {
                    break;
                }
                continue;
            }

            let infra = collect_infra_snapshot(&state).await;
            let _ = app.emit("infra-snapshot", &infra);

            tokio::select! {
                _ = tokio::time::sleep(Duration::from_millis(INFRA_POLL_INTERVAL_MS)) => {}
                res = control_rx.changed() => {
                    if res.is_err() {
                        break;
                    }
                }
            }
        }
    });
}
