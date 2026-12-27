use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, RwLock};
use std::time::Instant;

use tokio::sync::watch;

use crate::models::{
    ActiveView, AppConfig, DockerContainerInfo, DockerContainerState, InitialUiState, MetricPoint,
    PortEntry, PortProtocol, ProcessSummary, SystemSnapshot, WindowLifecycle,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MonitorControl {
    pub lifecycle: WindowLifecycle,
    pub lifecycle_epoch: u64,
    pub active_view: ActiveView,
    pub hide_system: bool,
    pub listening_only: bool,
    pub config_gen: u64,
}

#[derive(Debug, Clone, Default)]
pub struct ProcessSnapshotIndex {
    pub timestamp_ms: u64,
    pub cpu_total_pct: f32,
    pub ram_used_bytes: u64,
    pub ram_total_bytes: u64,
    pub disk_read_bps: u64,
    pub disk_write_bps: u64,
    pub history: Vec<MetricPoint>,
    pub all_processes: Vec<ProcessSummary>,
    pub by_pid: HashMap<u32, usize>,
    pub wsl_vm_running: bool,
    pub wsl_vmmem_ram_bytes: u64,
}

pub struct AppState {
    pub config: RwLock<AppConfig>,
    pub control_tx: watch::Sender<MonitorControl>,
    pub snapshot_tx: watch::Sender<Arc<ProcessSnapshotIndex>>,
    pub all_ports: RwLock<Vec<PortEntry>>,
    pub docker_cache: RwLock<Option<Vec<DockerContainerInfo>>>,
    pub docker_last_miss_refresh: Mutex<Option<Instant>>,
    pub shortcut_error: Mutex<Option<String>>,
    pub pending_tray_error: Mutex<Option<String>>,
    pub grace_destroy_task: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
    pub allow_exit: AtomicBool,
}

impl AppState {
    pub fn new(config: AppConfig) -> Self {
        let initial_control = MonitorControl {
            lifecycle: WindowLifecycle::Visible,
            lifecycle_epoch: 0,
            active_view: ActiveView::Processes,
            hide_system: config.hide_system_by_default,
            listening_only: true,
            config_gen: 0,
        };
        let (control_tx, _) = watch::channel(initial_control);
        let (snapshot_tx, _) = watch::channel(Arc::new(ProcessSnapshotIndex::default()));

        Self {
            config: RwLock::new(config),
            control_tx,
            snapshot_tx,
            all_ports: RwLock::new(Vec::new()),
            docker_cache: RwLock::new(None),
            docker_last_miss_refresh: Mutex::new(None),
            shortcut_error: Mutex::new(None),
            pending_tray_error: Mutex::new(None),
            grace_destroy_task: Mutex::new(None),
            allow_exit: AtomicBool::new(false),
        }
    }

    pub fn build_system_snapshot(&self, hide_system: bool) -> SystemSnapshot {
        let index = self.snapshot_tx.borrow().clone();
        let mut hidden_system_count: u32 = 0;
        let processes = if hide_system {
            let mut visible = Vec::with_capacity(index.all_processes.len());
            for proc_item in &index.all_processes {
                if proc_item.is_system {
                    hidden_system_count = hidden_system_count.saturating_add(1);
                } else {
                    visible.push(proc_item.clone());
                }
            }
            visible
        } else {
            index.all_processes.clone()
        };

        let docker_running_count = self
            .docker_cache
            .read()
            .ok()
            .and_then(|guard| {
                guard.as_ref().map(|containers| {
                    containers
                        .iter()
                        .filter(|c| c.state == DockerContainerState::Running)
                        .count() as u32
                })
            });

        let shortcut_error = self
            .shortcut_error
            .lock()
            .ok()
            .and_then(|guard| guard.clone());
        let tray_error = self
            .pending_tray_error
            .lock()
            .ok()
            .and_then(|guard| guard.clone());

        SystemSnapshot {
            timestamp_ms: index.timestamp_ms,
            cpu_total_pct: index.cpu_total_pct,
            ram_used_bytes: index.ram_used_bytes,
            ram_total_bytes: index.ram_total_bytes,
            disk_read_bps: index.disk_read_bps,
            disk_write_bps: index.disk_write_bps,
            history: index.history.clone(),
            processes,
            hidden_system_count,
            docker_running_count,
            wsl_vm_running: index.wsl_vm_running,
            wsl_vmmem_ram_bytes: index.wsl_vmmem_ram_bytes,
            shortcut_error,
            tray_error,
        }
    }

    pub fn filtered_ports(&self, listening_only: bool) -> Vec<PortEntry> {
        let Ok(guard) = self.all_ports.read() else {
            return Vec::new();
        };
        if !listening_only {
            return guard.clone();
        }
        guard
            .iter()
            .filter(|p| {
                (p.protocol == PortProtocol::Tcp && p.state == "LISTEN")
                    || p.protocol == PortProtocol::Udp
            })
            .cloned()
            .collect()
    }

    pub fn build_initial_ui_state(&self) -> InitialUiState {
        let control = self.control_tx.borrow().clone();
        InitialUiState {
            active_view: control.active_view,
            hide_system: control.hide_system,
            listening_only: control.listening_only,
            snapshot: self.build_system_snapshot(control.hide_system),
            ports: self.filtered_ports(control.listening_only),
        }
    }
}
