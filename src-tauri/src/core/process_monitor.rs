use std::collections::{HashMap, HashSet, VecDeque};
use std::ffi::OsString;
use std::os::windows::ffi::OsStringExt;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
use windows::core::PWSTR;
use windows::Win32::Foundation::{
    CloseHandle, ERROR_ACCESS_DENIED, ERROR_INVALID_PARAMETER, FILETIME, HANDLE,
    INVALID_HANDLE_VALUE, STILL_ACTIVE,
};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Threading::{
    GetExitCodeProcess, GetProcessTimes, OpenProcess, QueryFullProcessImageNameW,
    TerminateProcess, PROCESS_NAME_FORMAT, PROCESS_QUERY_INFORMATION,
    PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE, PROCESS_VM_READ,
};

use crate::core::{rules_engine, smart_label};
use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::{
    AppConfig, KillFailure, KillTreeReport, MetricPoint, PortEntry, ProcessDetails,
    ProcessEnvResult, ProcessSummary,
};
use crate::state::ProcessSnapshotIndex;
use crate::utils::{redact, win_guard};

const HISTORY_MAX_POINTS: usize = 60;
const ORPHAN_PASS_DELAY_MS: u64 = 50;
const WINDOWS_TO_UNIX_EPOCH_SECS: u64 = 11_644_473_600;
const FILETIME_TICKS_PER_SEC: u64 = 10_000_000;

/// RAII wrapper around a Win32 `HANDLE` that closes it on drop.
struct OwnedHandle(HANDLE);

impl OwnedHandle {
    fn raw(&self) -> HANDLE {
        self.0
    }
}

impl Drop for OwnedHandle {
    fn drop(&mut self) {
        if !self.0.is_invalid() && self.0 != HANDLE::default() {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
}

pub fn filetime_to_unix_secs(ft: FILETIME) -> u64 {
    let ticks = ((ft.dwHighDateTime as u64) << 32) | (ft.dwLowDateTime as u64);
    (ticks / FILETIME_TICKS_PER_SEC).saturating_sub(WINDOWS_TO_UNIX_EPOCH_SECS)
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn query_process_start_time(handle: HANDLE) -> Option<u64> {
    let mut creation = FILETIME::default();
    let mut exit = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();
    unsafe {
        if GetProcessTimes(handle, &mut creation, &mut exit, &mut kernel, &mut user).is_ok() {
            Some(filetime_to_unix_secs(creation))
        } else {
            None
        }
    }
}

fn query_process_image_basename(handle: HANDLE) -> Option<String> {
    let mut buf = vec![0u16; 1024];
    let mut len = buf.len() as u32;
    unsafe {
        if QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_FORMAT(0),
            PWSTR(buf.as_mut_ptr()),
            &mut len,
        )
        .is_ok()
            && len > 0
        {
            let full = OsString::from_wide(&buf[..len as usize])
                .to_string_lossy()
                .to_string();
            let base = full
                .rsplit(['\\', '/'])
                .next()
                .unwrap_or(&full)
                .to_string();
            Some(base)
        } else {
            None
        }
    }
}

fn is_process_already_exited(handle: HANDLE) -> bool {
    let mut exit_code: u32 = 0;
    unsafe {
        GetExitCodeProcess(handle, &mut exit_code).is_ok() && exit_code != STILL_ACTIVE.0 as u32
    }
}

fn open_process_handle(pid: u32, desired_access: windows::Win32::System::Threading::PROCESS_ACCESS_RIGHTS) -> Result<OwnedHandle, u32> {
    unsafe {
        match OpenProcess(desired_access, false, pid) {
            Ok(handle) if !handle.is_invalid() => Ok(OwnedHandle(handle)),
            Ok(_) => Err(ERROR_INVALID_PARAMETER.0),
            Err(err) => Err(err.code().0 as u32 & 0xFFFF),
        }
    }
}

fn cmd_os_strings_to_redacted(cmd: &[OsString]) -> Option<String> {
    if cmd.is_empty() {
        return None;
    }
    let raw_args: Vec<String> = cmd
        .iter()
        .map(|s| s.to_string_lossy().into_owned())
        .collect();
    let redacted_args = redact::redact_cmdline_args(&raw_args);
    let joined = redact::format_cmdline_args(&redacted_args);
    if joined.is_empty() {
        None
    } else {
        Some(joined)
    }
}

pub struct ProcessMonitor {
    sys: System,
    last_sample_at: Option<Instant>,
    history: VecDeque<MetricPoint>,
}

impl Default for ProcessMonitor {
    fn default() -> Self {
        Self::new()
    }
}

impl ProcessMonitor {
    pub fn new() -> Self {
        Self {
            sys: System::new(),
            last_sample_at: None,
            history: VecDeque::with_capacity(HISTORY_MAX_POINTS),
        }
    }

    pub fn clear_history(&mut self) {
        self.history.clear();
    }

    pub fn warmup_tick(&mut self) {
        let refresh_kind = ProcessRefreshKind::nothing()
            .with_cpu()
            .with_memory()
            .with_disk_usage()
            .with_exe(UpdateKind::OnlyIfNotSet)
            .with_cmd(UpdateKind::OnlyIfNotSet)
            .with_cwd(UpdateKind::OnlyIfNotSet);
        self.sys
            .refresh_processes_specifics(ProcessesToUpdate::All, true, refresh_kind);
        self.sys.refresh_cpu_usage();
        self.sys.refresh_memory();
        self.last_sample_at = Some(Instant::now());
    }

    pub fn collect_snapshot(
        &mut self,
        config: &AppConfig,
        listening_ports_by_pid: &HashMap<u32, Vec<u16>>,
    ) -> ProcessSnapshotIndex {
        let now = Instant::now();
        let dt_secs = self
            .last_sample_at
            .map(|prev| now.duration_since(prev).as_secs_f64())
            .unwrap_or(0.0);
        self.last_sample_at = Some(now);

        let refresh_kind = ProcessRefreshKind::nothing()
            .with_cpu()
            .with_memory()
            .with_disk_usage()
            .with_exe(UpdateKind::OnlyIfNotSet)
            .with_cmd(UpdateKind::OnlyIfNotSet)
            .with_cwd(UpdateKind::OnlyIfNotSet);

        self.sys
            .refresh_processes_specifics(ProcessesToUpdate::All, true, refresh_kind);
        self.sys.refresh_cpu_usage();
        self.sys.refresh_memory();

        let logical_cores = self.sys.cpus().len().max(1) as f32;
        let cpu_total_pct = self.sys.global_cpu_usage().clamp(0.0, 100.0);
        let ram_used_bytes = self.sys.used_memory();
        let ram_total_bytes = self.sys.total_memory();
        let ram_pct = if ram_total_bytes > 0 {
            ((ram_used_bytes as f64 / ram_total_bytes as f64) * 100.0).clamp(0.0, 100.0) as f32
        } else {
            0.0
        };

        let mut total_disk_read_bps: u64 = 0;
        let mut total_disk_write_bps: u64 = 0;
        let mut wsl_vm_running = false;
        let mut wsl_vmmem_ram_bytes: u64 = 0;

        let procs_map = self.sys.processes();
        let mut all_processes = Vec::with_capacity(procs_map.len());

        for (&sys_pid, proc_info) in procs_map {
            let pid = sys_pid.as_u32();
            let parent_pid = proc_info.parent().map(|p| p.as_u32());
            let start_time = proc_info.start_time();
            let name = proc_info.name().to_string_lossy().into_owned();
            let lower_name = name.to_ascii_lowercase();

            let ram_bytes = proc_info.memory();
            if lower_name == "vmmemwsl" || lower_name == "vmmem" {
                wsl_vm_running = true;
                wsl_vmmem_ram_bytes = wsl_vmmem_ram_bytes.saturating_add(ram_bytes);
            }

            let exe_path = proc_info
                .exe()
                .map(|p| p.to_string_lossy().into_owned());
            let cwd = proc_info
                .cwd()
                .map(|p| p.to_string_lossy().into_owned());
            let redacted_cmd = cmd_os_strings_to_redacted(proc_info.cmd());

            let display_label = smart_label::compute_display_label(
                &name,
                redacted_cmd.as_deref(),
                cwd.as_deref(),
            );
            let classification = rules_engine::classify_process(
                pid,
                &name,
                exe_path.as_deref(),
                &config.extra_hidden_names,
            );
            let is_protected = win_guard::is_protected_process(pid, &name);

            let cpu_pct = (proc_info.cpu_usage() / logical_cores).clamp(0.0, 100.0);

            let disk_usage = proc_info.disk_usage();
            let (disk_read_bps, disk_write_bps) = if dt_secs >= 0.05 {
                let r = ((disk_usage.read_bytes as f64) / dt_secs).round().max(0.0) as u64;
                let w = ((disk_usage.written_bytes as f64) / dt_secs).round().max(0.0) as u64;
                (r, w)
            } else {
                (0, 0)
            };

            total_disk_read_bps = total_disk_read_bps.saturating_add(disk_read_bps);
            total_disk_write_bps = total_disk_write_bps.saturating_add(disk_write_bps);

            let ports = listening_ports_by_pid
                .get(&pid)
                .cloned()
                .unwrap_or_default();

            all_processes.push(ProcessSummary {
                pid,
                parent_pid,
                start_time,
                name,
                display_label,
                category: classification.category,
                is_system: classification.is_system,
                is_protected,
                access_limited: classification.access_limited,
                cpu_pct,
                ram_bytes,
                disk_read_bps,
                disk_write_bps,
                ports,
            });
        }

        let mut by_pid = HashMap::with_capacity(all_processes.len());
        for (idx, p) in all_processes.iter().enumerate() {
            by_pid.insert(p.pid, idx);
        }

        let timestamp_ms = now_unix_ms();
        if self.history.len() >= HISTORY_MAX_POINTS {
            self.history.pop_front();
        }
        self.history.push_back(MetricPoint {
            ts_ms: timestamp_ms,
            cpu_pct: cpu_total_pct,
            ram_pct,
        });

        ProcessSnapshotIndex {
            timestamp_ms,
            cpu_total_pct,
            ram_used_bytes,
            ram_total_bytes,
            disk_read_bps: total_disk_read_bps,
            disk_write_bps: total_disk_write_bps,
            history: self.history.iter().cloned().collect(),
            all_processes,
            by_pid,
            wsl_vm_running,
            wsl_vmmem_ram_bytes,
        }
    }
}

/// On-demand process details using a local `sysinfo::System::new()` for fresh `cwd` & `cmdline`.
pub fn get_process_details(
    pid: u32,
    start_time: u64,
    config: &AppConfig,
    all_ports: &[PortEntry],
) -> AppResult<ProcessDetails> {
    let mut local_sys = System::new();
    let target_pid = Pid::from_u32(pid);
    let refresh_kind = ProcessRefreshKind::nothing()
        .with_exe(UpdateKind::Always)
        .with_cmd(UpdateKind::Always)
        .with_cwd(UpdateKind::Always);

    local_sys.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[target_pid]),
        false,
        refresh_kind,
    );

    let proc_info = local_sys.process(target_pid).ok_or_else(|| {
        AppError::new(
            ErrorCode::ProcessNotFound,
            format!("Process {pid} was not found"),
        )
    })?;

    let actual_start = proc_info.start_time();
    if actual_start != start_time {
        return Err(AppError::new(
            ErrorCode::PidReused,
            format!("Process {pid} start_time mismatch (expected {start_time}, got {actual_start})"),
        ));
    }

    let name = proc_info.name().to_string_lossy().into_owned();
    let parent_pid = proc_info.parent().map(|p| p.as_u32());
    let exe_path = proc_info.exe().map(|p| p.to_string_lossy().into_owned());
    let cwd = proc_info.cwd().map(|p| p.to_string_lossy().into_owned());
    let cmdline = cmd_os_strings_to_redacted(proc_info.cmd());

    let display_label =
        smart_label::compute_display_label(&name, cmdline.as_deref(), cwd.as_deref());
    let classification =
        rules_engine::classify_process(pid, &name, exe_path.as_deref(), &config.extra_hidden_names);
    let is_protected = win_guard::is_protected_process(pid, &name);

    let access_denied = match open_process_handle(pid, PROCESS_QUERY_LIMITED_INFORMATION) {
        Ok(_) => exe_path.is_none() && cwd.is_none() && cmdline.is_none(),
        Err(code) => code == ERROR_ACCESS_DENIED.0,
    };

    let ports = all_ports
        .iter()
        .filter(|p| p.pid == Some(pid))
        .cloned()
        .collect();

    let mut child_pids = Vec::new();
    if let Ok(nodes) = snapshot_process_nodes() {
        for node in nodes {
            if node.parent_pid == pid && node.pid != pid && node.start_time >= start_time {
                child_pids.push(node.pid);
            }
        }
    }
    child_pids.sort_unstable();

    Ok(ProcessDetails {
        pid,
        parent_pid,
        start_time: actual_start,
        name,
        display_label,
        category: classification.category,
        is_protected,
        exe_path,
        cwd,
        cmdline,
        access_denied,
        ports,
        child_pids,
    })
}

/// On-demand redacted environment reader using a local `sysinfo::System::new()` + `OpenProcess` check.
pub fn read_process_env(pid: u32, start_time: u64) -> AppResult<ProcessEnvResult> {
    let mut local_sys = System::new();
    let target_pid = Pid::from_u32(pid);
    let refresh_kind = ProcessRefreshKind::nothing().with_environ(UpdateKind::Always);

    local_sys.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[target_pid]),
        false,
        refresh_kind,
    );

    let proc_info = local_sys.process(target_pid).ok_or_else(|| {
        AppError::new(
            ErrorCode::ProcessNotFound,
            format!("Process {pid} was not found"),
        )
    })?;

    let actual_start = proc_info.start_time();
    if actual_start != start_time {
        return Err(AppError::new(
            ErrorCode::PidReused,
            format!("Process {pid} start_time mismatch (expected {start_time}, got {actual_start})"),
        ));
    }

    let raw_env = proc_info.environ();
    if raw_env.is_empty() {
        if let Err(err_code) =
            open_process_handle(pid, PROCESS_QUERY_INFORMATION | PROCESS_VM_READ)
        {
            if err_code == ERROR_ACCESS_DENIED.0 {
                return Ok(ProcessEnvResult {
                    entries: Vec::new(),
                    access_denied: true,
                });
            }
        }
    }

    let parsed = raw_env.iter().filter_map(|os_str| {
        let s = os_str.to_string_lossy();
        let (k, v) = s.split_once('=')?;
        if k.is_empty() {
            return None;
        }
        Some((k.to_string(), v.to_string()))
    });

    let mut entries = redact::redact_env_entries(parsed);
    entries.sort_by_key(|a| a.0.to_ascii_lowercase());

    Ok(ProcessEnvResult {
        entries,
        access_denied: false,
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessTreeNode {
    pub pid: u32,
    pub parent_pid: u32,
    pub start_time: u64,
    pub name: String,
}

/// Pure top-down BFS descendant tree builder enforcing `child.start_time >= parent.start_time`
/// on every edge to defend against PPID reuse.
pub fn build_descendant_tree_top_down(
    root_pid: u32,
    root_start_time: u64,
    snapshot: &[ProcessTreeNode],
) -> Vec<ProcessTreeNode> {
    let mut children_by_parent: HashMap<u32, Vec<&ProcessTreeNode>> = HashMap::new();
    let mut root_name = String::new();

    for node in snapshot {
        if node.pid == root_pid {
            root_name = node.name.clone();
        }
        if node.parent_pid != node.pid {
            children_by_parent
                .entry(node.parent_pid)
                .or_default()
                .push(node);
        }
    }

    let mut ordered = Vec::new();
    let mut visited = HashSet::new();
    let mut queue = VecDeque::new();

    visited.insert(root_pid);
    let root_node = ProcessTreeNode {
        pid: root_pid,
        parent_pid: 0,
        start_time: root_start_time,
        name: root_name,
    };
    ordered.push(root_node.clone());
    queue.push_back(root_node);

    while let Some(parent) = queue.pop_front() {
        if let Some(children) = children_by_parent.get(&parent.pid) {
            for &child in children {
                if child.start_time < parent.start_time {
                    continue;
                }
                if visited.insert(child.pid) {
                    ordered.push(child.clone());
                    queue.push_back(child.clone());
                }
            }
        }
    }

    ordered
}

fn snapshot_process_nodes() -> AppResult<Vec<ProcessTreeNode>> {
    let snap_handle = unsafe {
        CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).map_err(|e| {
            AppError::io_error(format!("CreateToolhelp32Snapshot failed: {e}"))
        })?
    };
    if snap_handle == INVALID_HANDLE_VALUE {
        return Err(AppError::io_error("CreateToolhelp32Snapshot returned invalid handle"));
    }
    let _snap_guard = OwnedHandle(snap_handle);

    let mut entry = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };

    let mut nodes = Vec::new();
    let mut ok = unsafe { Process32FirstW(snap_handle, &mut entry).is_ok() };
    while ok {
        let pid = entry.th32ProcessID;
        let parent_pid = entry.th32ParentProcessID;
        let nul_pos = entry
            .szExeFile
            .iter()
            .position(|&c| c == 0)
            .unwrap_or(entry.szExeFile.len());
        let name = OsString::from_wide(&entry.szExeFile[..nul_pos])
            .to_string_lossy()
            .into_owned();

        let start_time = open_process_handle(pid, PROCESS_QUERY_LIMITED_INFORMATION)
            .ok()
            .and_then(|h| query_process_start_time(h.raw()))
            .unwrap_or(0);

        nodes.push(ProcessTreeNode {
            pid,
            parent_pid,
            start_time,
            name,
        });

        ok = unsafe { Process32NextW(snap_handle, &mut entry).is_ok() };
    }

    Ok(nodes)
}

fn validate_and_open_for_kill(
    pid: u32,
    expected_start_time: u64,
    hint_name: &str,
) -> AppResult<OwnedHandle> {
    if win_guard::is_protected_process(pid, hint_name) {
        return Err(AppError::new(
            ErrorCode::ProtectedProcess,
            format!("Process {pid} ({hint_name}) is protected"),
        ));
    }

    let handle = open_process_handle(pid, PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION)
        .map_err(|code| {
            if code == ERROR_ACCESS_DENIED.0 {
                AppError::access_denied(format!("Access denied opening process {pid}"))
            } else if code == ERROR_INVALID_PARAMETER.0 {
                AppError::new(
                    ErrorCode::ProcessNotFound,
                    format!("Process {pid} no longer exists"),
                )
            } else {
                AppError::io_error(format!("OpenProcess({pid}) failed with Win32 error {code}"))
            }
        })?;

    if let Some(image_name) = query_process_image_basename(handle.raw()) {
        if win_guard::is_protected_process(pid, &image_name) {
            return Err(AppError::new(
                ErrorCode::ProtectedProcess,
                format!("Process {pid} ({image_name}) is protected"),
            ));
        }
    }

    if win_guard::is_process_critical(handle.raw()) {
        return Err(AppError::new(
            ErrorCode::ProtectedProcess,
            format!("Process {pid} is marked critical by Windows"),
        ));
    }

    let actual_start = query_process_start_time(handle.raw()).ok_or_else(|| {
        AppError::io_error(format!("Failed to query creation time for process {pid}"))
    })?;
    if actual_start != expected_start_time {
        return Err(AppError::new(
            ErrorCode::PidReused,
            format!(
                "Process {pid} start_time mismatch (expected {expected_start_time}, got {actual_start})"
            ),
        ));
    }

    Ok(handle)
}

fn terminate_open_handle(pid: u32, handle: HANDLE) -> AppResult<()> {
    let res = unsafe { TerminateProcess(handle, 1) };
    match res {
        Ok(()) => Ok(()),
        Err(err) => {
            let win_code = err.code().0 as u32 & 0xFFFF;
            if win_code == ERROR_ACCESS_DENIED.0 {
                if is_process_already_exited(handle) {
                    return Ok(());
                }
                return Err(AppError::access_denied(format!(
                    "Access denied terminating process {pid}"
                )));
            }
            Err(AppError::io_error(format!(
                "TerminateProcess({pid}) failed: {err}"
            )))
        }
    }
}

/// Safely terminates a single process after verifying `win_guard`, `IsProcessCritical`, and `start_time`.
pub fn kill_process(pid: u32, start_time: u64) -> AppResult<()> {
    let handle = validate_and_open_for_kill(pid, start_time, "")?;
    terminate_open_handle(pid, handle.raw())
}

/// Top-down `Kill Tree` with pre-opened RAII handles held across a 50 ms orphan pass.
pub fn kill_process_tree(pid: u32, start_time: u64) -> AppResult<KillTreeReport> {
    // Validate and hold root handle first so root PID cannot be reused.
    let root_handle = validate_and_open_for_kill(pid, start_time, "")?;

    let snapshot = snapshot_process_nodes()?;
    let tree = build_descendant_tree_top_down(pid, start_time, &snapshot);

    let mut report = KillTreeReport {
        killed_pids: Vec::new(),
        skipped_protected_pids: Vec::new(),
        failed: Vec::new(),
    };

    // Pre-open all descendant handles in top-down order.
    let mut prepared: Vec<(u32, u64, OwnedHandle)> = Vec::with_capacity(tree.len());
    let mut seen_pids: HashSet<u32> = HashSet::new();
    seen_pids.insert(pid);
    prepared.push((pid, start_time, root_handle));

    for node in tree.into_iter().skip(1) {
        if !seen_pids.insert(node.pid) {
            continue;
        }
        match validate_and_open_for_kill(node.pid, node.start_time, &node.name) {
            Ok(h) => prepared.push((node.pid, node.start_time, h)),
            Err(err) => match err.code {
                ErrorCode::ProtectedProcess => report.skipped_protected_pids.push(node.pid),
                ErrorCode::ProcessNotFound | ErrorCode::PidReused => {}
                _ => report.failed.push(KillFailure {
                    pid: node.pid,
                    code: err.code,
                    message: err.message,
                }),
            },
        }
    }

    // Terminate top-down while keeping all handles open.
    let mut killed_start_times: HashMap<u32, u64> = HashMap::new();
    for (target_pid, target_start, handle) in &prepared {
        match terminate_open_handle(*target_pid, handle.raw()) {
            Ok(()) => {
                report.killed_pids.push(*target_pid);
                killed_start_times.insert(*target_pid, *target_start);
            }
            Err(err) => report.failed.push(KillFailure {
                pid: *target_pid,
                code: err.code,
                message: err.message,
            }),
        }
    }

    // 50 ms orphan pass while parent handles remain open (preventing PID reuse).
    std::thread::sleep(Duration::from_millis(ORPHAN_PASS_DELAY_MS));

    let mut orphan_handles: Vec<(u32, OwnedHandle)> = Vec::new();
    if let Ok(orphan_snapshot) = snapshot_process_nodes() {
        for (&parent_pid, &parent_start) in &killed_start_times {
            let sub_tree = build_descendant_tree_top_down(parent_pid, parent_start, &orphan_snapshot);
            for node in sub_tree.into_iter().skip(1) {
                if !seen_pids.insert(node.pid) {
                    continue;
                }
                match validate_and_open_for_kill(node.pid, node.start_time, &node.name) {
                    Ok(h) => orphan_handles.push((node.pid, h)),
                    Err(err) => match err.code {
                        ErrorCode::ProtectedProcess => report.skipped_protected_pids.push(node.pid),
                        ErrorCode::ProcessNotFound | ErrorCode::PidReused => {}
                        _ => report.failed.push(KillFailure {
                            pid: node.pid,
                            code: err.code,
                            message: err.message,
                        }),
                    },
                }
            }
        }
    }

    for (orphan_pid, handle) in &orphan_handles {
        match terminate_open_handle(*orphan_pid, handle.raw()) {
            Ok(()) => report.killed_pids.push(*orphan_pid),
            Err(err) => report.failed.push(KillFailure {
                pid: *orphan_pid,
                code: err.code,
                message: err.message,
            }),
        }
    }

    // Handles in `prepared` and `orphan_handles` are dropped here (RAII CloseHandle).
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn excludes_child_with_reused_ppid_earlier_start_time() {
        let snapshot = vec![
            ProcessTreeNode {
                pid: 100,
                parent_pid: 10,
                start_time: 1000,
                name: "supervisor.exe".to_string(),
            },
            ProcessTreeNode {
                pid: 200,
                parent_pid: 100,
                start_time: 1005,
                name: "worker.exe".to_string(),
            },
            ProcessTreeNode {
                pid: 300,
                parent_pid: 200,
                start_time: 1010,
                name: "grandchild.exe".to_string(),
            },
            // Reused PPID: claims parent_pid == 100, but started BEFORE pid 100!
            ProcessTreeNode {
                pid: 400,
                parent_pid: 100,
                start_time: 950,
                name: "unrelated_old.exe".to_string(),
            },
            // Child of the unrelated process should also be excluded.
            ProcessTreeNode {
                pid: 401,
                parent_pid: 400,
                start_time: 1020,
                name: "unrelated_child.exe".to_string(),
            },
        ];

        let tree = build_descendant_tree_top_down(100, 1000, &snapshot);
        let pids: Vec<u32> = tree.iter().map(|n| n.pid).collect();
        assert_eq!(pids, vec![100, 200, 300]);
    }

    #[test]
    fn rejects_killing_current_process_and_kernel_pid() {
        let err_kernel = kill_process(4, 0).unwrap_err();
        assert_eq!(err_kernel.code, ErrorCode::ProtectedProcess);

        let err_self = kill_process(std::process::id(), 0).unwrap_err();
        assert_eq!(err_self.code, ErrorCode::ProtectedProcess);
    }

    #[test]
    fn filetime_unix_secs_matches_sysinfo_for_current_process() {
        let pid = std::process::id();
        let mut sys = System::new();
        sys.refresh_processes_specifics(
            ProcessesToUpdate::Some(&[Pid::from_u32(pid)]),
            false,
            ProcessRefreshKind::nothing(),
        );
        let sysinfo_start = sys.process(Pid::from_u32(pid)).unwrap().start_time();

        let handle = open_process_handle(pid, PROCESS_QUERY_LIMITED_INFORMATION).unwrap();
        let win32_start = query_process_start_time(handle.raw()).unwrap();

        assert_eq!(win32_start, sysinfo_start);
    }
}
