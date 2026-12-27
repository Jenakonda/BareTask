use serde::{Deserialize, Serialize};

use crate::error::ErrorCode;

pub const DEFAULT_POLL_INTERVAL_MS: u64 = 1500;
pub const MIN_POLL_INTERVAL_MS: u64 = 1000;
pub const MAX_POLL_INTERVAL_MS: u64 = 5000;
pub const DEFAULT_GLOBAL_SHORTCUT: &str = "Ctrl+Alt+P";
pub const CONFIG_SCHEMA_VERSION: u32 = 1;

pub const DEV_SERVICE_PREFIXES: &[&str] = &[
    "postgresql",
    "mysql",
    "mariadb",
    "mongodb",
    "redis",
    "memurai",
    "mssql",
    "clickhouse",
    "minio",
    "com.docker.service",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ActiveView {
    #[default]
    Processes,
    Ports,
    Infrastructure,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowLifecycle {
    Visible,
    HiddenGrace,
    Destroyed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DockerAction {
    Start,
    Stop,
    Restart,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WslAction {
    Shutdown,
    Terminate,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ServiceAction {
    Start,
    Stop,
    Restart,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct MetricPoint {
    pub ts_ms: u64,
    pub cpu_pct: f32,
    pub ram_pct: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProcessCategory {
    Databases,
    DockerWsl,
    DevRuntimes,
    Browsers,
    Apps,
    System,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct ProcessSummary {
    pub pid: u32,
    pub parent_pid: Option<u32>,
    pub start_time: u64,
    pub name: String,
    pub display_label: String,
    pub category: ProcessCategory,
    pub is_system: bool,
    pub is_protected: bool,
    pub access_limited: bool,
    pub cpu_pct: f32,
    pub ram_bytes: u64,
    pub disk_read_bps: u64,
    pub disk_write_bps: u64,
    pub ports: Vec<u16>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub struct SystemSnapshot {
    pub timestamp_ms: u64,
    pub cpu_total_pct: f32,
    pub ram_used_bytes: u64,
    pub ram_total_bytes: u64,
    pub disk_read_bps: u64,
    pub disk_write_bps: u64,
    pub history: Vec<MetricPoint>,
    pub processes: Vec<ProcessSummary>,
    pub hidden_system_count: u32,
    pub docker_running_count: Option<u32>,
    pub wsl_vm_running: bool,
    pub wsl_vmmem_ram_bytes: u64,
    pub shortcut_error: Option<String>,
    pub tray_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct InitialUiState {
    pub active_view: ActiveView,
    pub hide_system: bool,
    pub listening_only: bool,
    pub snapshot: SystemSnapshot,
    pub ports: Vec<PortEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct ProcessDetails {
    pub pid: u32,
    pub parent_pid: Option<u32>,
    pub start_time: u64,
    pub name: String,
    pub display_label: String,
    pub category: ProcessCategory,
    pub is_protected: bool,
    pub exe_path: Option<String>,
    pub cwd: Option<String>,
    pub cmdline: Option<String>,
    pub access_denied: bool,
    pub ports: Vec<PortEntry>,
    pub child_pids: Vec<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct ProcessEnvResult {
    pub entries: Vec<(String, String)>,
    pub access_denied: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PortProtocol {
    Tcp,
    Udp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PortOwnerKind {
    Process,
    DockerContainer,
    WslRelay,
    System,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct DockerPortOwner {
    pub id: String,
    pub name: String,
    pub image: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct PortEntry {
    pub protocol: PortProtocol,
    pub local_addr: String,
    pub port: u16,
    pub state: String,
    pub pid: Option<u32>,
    pub start_time: Option<u64>,
    pub process_name: Option<String>,
    pub display_label: Option<String>,
    pub category: Option<ProcessCategory>,
    pub is_protected: bool,
    pub owner_kind: PortOwnerKind,
    pub docker_container: Option<DockerPortOwner>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FileLockSource {
    RestartManager,
    LoadedModule,
    WorkingDirectory,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct FileLockEntry {
    pub pid: u32,
    pub start_time: Option<u64>,
    pub name: String,
    pub display_label: String,
    pub cwd: Option<String>,
    pub lock_source: FileLockSource,
    pub is_protected: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct FileLockResult {
    pub entries: Vec<FileLockEntry>,
    pub scanned_files: u32,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct KillFailure {
    pub pid: u32,
    pub code: ErrorCode,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct KillTreeReport {
    pub killed_pids: Vec<u32>,
    pub skipped_protected_pids: Vec<u32>,
    pub failed: Vec<KillFailure>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct ContainerPortBinding {
    pub host_ip: Option<String>,
    pub host_port: u16,
    pub container_port: u16,
    pub protocol: PortProtocol,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DockerContainerState {
    Running,
    Exited,
    Paused,
    Restarting,
    Created,
    Dead,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct DockerContainerInfo {
    pub id: String,
    pub name: String,
    pub image: String,
    pub state: DockerContainerState,
    pub status_text: String,
    pub ports: Vec<ContainerPortBinding>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WslDistroState {
    Running,
    Stopped,
    Installing,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct WslDistroInfo {
    pub name: String,
    pub state: WslDistroState,
    pub version: u8,
    pub is_default: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ServiceStatus {
    Running,
    Stopped,
    StartPending,
    StopPending,
    Paused,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ServiceStartType {
    Auto,
    Manual,
    Disabled,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct WindowsServiceInfo {
    pub name: String,
    pub display_name: String,
    pub status: ServiceStatus,
    pub start_type: ServiceStartType,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub struct InfraSnapshot {
    pub docker_available: bool,
    pub containers: Vec<DockerContainerInfo>,
    pub wsl_available: bool,
    pub wsl_distros: Vec<WslDistroInfo>,
    pub wsl_vmmem_ram_bytes: u64,
    pub services: Vec<WindowsServiceInfo>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct StackActionError {
    pub target: String,
    pub code: ErrorCode,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "snake_case")]
pub struct StopStackReport {
    pub docker_stopped: Vec<String>,
    pub docker_failed: Vec<StackActionError>,
    pub services_stopped: Vec<String>,
    pub services_failed: Vec<StackActionError>,
    pub wsl_stopped: bool,
    pub wsl_error: Option<StackActionError>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct AppConfig {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default = "default_poll_interval_ms")]
    pub poll_interval_ms: u64,
    #[serde(default = "default_hide_system")]
    pub hide_system_by_default: bool,
    #[serde(default = "default_global_shortcut")]
    pub global_shortcut: String,
    #[serde(default)]
    pub extra_hidden_names: Vec<String>,
}

fn default_schema_version() -> u32 {
    CONFIG_SCHEMA_VERSION
}

fn default_poll_interval_ms() -> u64 {
    DEFAULT_POLL_INTERVAL_MS
}

fn default_hide_system() -> bool {
    true
}

fn default_global_shortcut() -> String {
    DEFAULT_GLOBAL_SHORTCUT.to_string()
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            schema_version: CONFIG_SCHEMA_VERSION,
            poll_interval_ms: DEFAULT_POLL_INTERVAL_MS,
            hide_system_by_default: true,
            global_shortcut: DEFAULT_GLOBAL_SHORTCUT.to_string(),
            extra_hidden_names: Vec::new(),
        }
    }
}

impl AppConfig {
    pub fn normalize(mut self) -> Self {
        self.schema_version = CONFIG_SCHEMA_VERSION;
        self.poll_interval_ms = self
            .poll_interval_ms
            .clamp(MIN_POLL_INTERVAL_MS, MAX_POLL_INTERVAL_MS);
        let trimmed = self.global_shortcut.trim().to_string();
        self.global_shortcut = if trimmed.is_empty() {
            DEFAULT_GLOBAL_SHORTCUT.to_string()
        } else {
            trimmed
        };
        self.extra_hidden_names = self
            .extra_hidden_names
            .into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        self
    }
}
