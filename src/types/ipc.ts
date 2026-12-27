export type ErrorCode =
  | "access_denied"
  | "uac_cancelled"
  | "protected_process"
  | "process_not_found"
  | "pid_reused"
  | "docker_unavailable"
  | "wsl_unavailable"
  | "service_dependent_running"
  | "service_timeout"
  | "service_error"
  | "shortcut_conflict"
  | "invalid_input"
  | "io_error";

export interface AppError {
  code: ErrorCode;
  message: string;
}

export type ActiveView = "processes" | "ports" | "infrastructure";

export type DockerAction = "start" | "stop" | "restart";
export type WslAction = "shutdown" | "terminate";
export type ServiceAction = "start" | "stop" | "restart";

export interface MetricPoint {
  ts_ms: number;
  cpu_pct: number;
  ram_pct: number;
}

export type ProcessCategory =
  | "databases"
  | "docker_wsl"
  | "dev_runtimes"
  | "browsers"
  | "apps"
  | "system";

export interface ProcessSummary {
  pid: number;
  parent_pid: number | null;
  start_time: number;
  name: string;
  display_label: string;
  category: ProcessCategory;
  is_system: boolean;
  is_protected: boolean;
  access_limited: boolean;
  cpu_pct: number;
  ram_bytes: number;
  disk_read_bps: number;
  disk_write_bps: number;
  ports: number[];
}

export interface SystemSnapshot {
  timestamp_ms: number;
  cpu_total_pct: number;
  ram_used_bytes: number;
  ram_total_bytes: number;
  disk_read_bps: number;
  disk_write_bps: number;
  history: MetricPoint[];
  processes: ProcessSummary[];
  hidden_system_count: number;
  docker_running_count: number | null;
  wsl_vm_running: boolean;
  wsl_vmmem_ram_bytes: number;
  shortcut_error: string | null;
  tray_error: string | null;
}

export type PortProtocol = "tcp" | "udp";
export type PortOwnerKind = "process" | "docker_container" | "wsl_relay" | "system";

export interface DockerPortOwner {
  id: string;
  name: string;
  image: string;
}

export interface PortEntry {
  protocol: PortProtocol;
  local_addr: string;
  port: number;
  state: string;
  pid: number | null;
  start_time: number | null;
  process_name: string | null;
  display_label: string | null;
  category: ProcessCategory | null;
  is_protected: boolean;
  owner_kind: PortOwnerKind;
  docker_container: DockerPortOwner | null;
}

export interface InitialUiState {
  active_view: ActiveView;
  hide_system: boolean;
  listening_only: boolean;
  snapshot: SystemSnapshot;
  ports: PortEntry[];
}

export interface ProcessDetails {
  pid: number;
  parent_pid: number | null;
  start_time: number;
  name: string;
  display_label: string;
  category: ProcessCategory;
  is_protected: boolean;
  exe_path: string | null;
  cwd: string | null;
  cmdline: string | null;
  access_denied: boolean;
  ports: PortEntry[];
  child_pids: number[];
}

export interface ProcessEnvResult {
  entries: [string, string][];
  access_denied: boolean;
}

export type FileLockSource = "restart_manager" | "loaded_module" | "working_directory";

export interface FileLockEntry {
  pid: number;
  start_time: number | null;
  name: string;
  display_label: string;
  cwd: string | null;
  lock_source: FileLockSource;
  is_protected: boolean;
}

export interface FileLockResult {
  entries: FileLockEntry[];
  scanned_files: number;
  truncated: boolean;
}

export interface KillFailure {
  pid: number;
  code: ErrorCode;
  message: string;
}

export interface KillTreeReport {
  killed_pids: number[];
  skipped_protected_pids: number[];
  failed: KillFailure[];
}

export interface ContainerPortBinding {
  host_ip: string | null;
  host_port: number;
  container_port: number;
  protocol: PortProtocol;
}

export type DockerContainerState =
  | "running"
  | "exited"
  | "paused"
  | "restarting"
  | "created"
  | "dead"
  | "unknown";

export interface DockerContainerInfo {
  id: string;
  name: string;
  image: string;
  state: DockerContainerState;
  status_text: string;
  ports: ContainerPortBinding[];
}

export type WslDistroState = "running" | "stopped" | "installing" | "unknown";

export interface WslDistroInfo {
  name: string;
  state: WslDistroState;
  version: number;
  is_default: boolean;
}

export type ServiceStatus =
  | "running"
  | "stopped"
  | "start_pending"
  | "stop_pending"
  | "paused"
  | "unknown";

export type ServiceStartType = "auto" | "manual" | "disabled" | "unknown";

export interface WindowsServiceInfo {
  name: string;
  display_name: string;
  status: ServiceStatus;
  start_type: ServiceStartType;
}

export interface InfraSnapshot {
  docker_available: boolean;
  containers: DockerContainerInfo[];
  wsl_available: boolean;
  wsl_distros: WslDistroInfo[];
  wsl_vmmem_ram_bytes: number;
  services: WindowsServiceInfo[];
}

export interface StackActionError {
  target: string;
  code: ErrorCode;
  message: string;
}

export interface StopStackReport {
  docker_stopped: string[];
  docker_failed: StackActionError[];
  services_stopped: string[];
  services_failed: StackActionError[];
  wsl_stopped: boolean;
  wsl_error: StackActionError | null;
}

export interface AppConfig {
  schema_version: number;
  poll_interval_ms: number;
  hide_system_by_default: boolean;
  global_shortcut: string;
  extra_hidden_names: string[];
}
