use std::collections::{HashMap, VecDeque};
use std::ffi::OsStr;
use std::mem::size_of;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::time::{Duration, Instant};

use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{
    CloseHandle, ERROR_BAD_LENGTH, ERROR_MORE_DATA, ERROR_SUCCESS, FILETIME, HANDLE,
    INVALID_HANDLE_VALUE,
};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, GetFinalPathNameByHandleW, FILE_FLAG_BACKUP_SEMANTICS, FILE_NAME_NORMALIZED,
    FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Module32FirstW, Module32NextW, MODULEENTRY32W, TH32CS_SNAPMODULE,
    TH32CS_SNAPMODULE32,
};
use windows::Win32::System::RestartManager::{
    RmEndSession, RmGetList, RmRegisterResources, RmStartSession, CCH_RM_SESSION_KEY,
    RM_PROCESS_INFO,
};

use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::{FileLockEntry, FileLockResult, FileLockSource};
use crate::state::ProcessSnapshotIndex;
use crate::utils::win_guard;

const MAX_BFS_FILES: usize = 512;
const BFS_TIMEOUT: Duration = Duration::from_secs(2);
const TOOLHELP_MAX_RETRIES: usize = 5;
const RM_BATCH_SIZE: usize = 128;
const RM_GET_LIST_MAX_RETRIES: usize = 8;
const WINDOWS_TO_UNIX_EPOCH_SECS: u64 = 11_644_473_600;

struct HandleGuard(HANDLE);

impl Drop for HandleGuard {
    fn drop(&mut self) {
        if !self.0.is_invalid() && self.0 != HANDLE::default() {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
}

struct RmSessionGuard(u32);

impl Drop for RmSessionGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = RmEndSession(self.0);
        }
    }
}

fn to_wide_null(s: &str) -> Vec<u16> {
    OsStr::new(s)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

fn utf16_nul_to_string(slice: &[u16]) -> String {
    let end = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
    String::from_utf16_lossy(&slice[..end])
}

pub fn normalize_windows_path(raw: &str) -> String {
    let mut s = raw.trim().replace('/', "\\");
    let lower = s.to_ascii_lowercase();
    if lower.starts_with(r"\\?\unc\") {
        s = format!(r"\\{}", &s[r"\\?\UNC\".len()..]);
    } else if s.starts_with(r"\\?\") {
        s = s[r"\\?\".len()..].to_string();
    }

    // Strip trailing backslashes unless it is a drive root like "C:\"
    while s.ends_with('\\') && !(s.len() == 3 && s.as_bytes()[1] == b':') {
        s.pop();
    }
    s
}

pub fn canonicalize_windows_path(path: &str) -> AppResult<String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(AppError::invalid_input("Path must not be empty"));
    }

    let wide_path = to_wide_null(trimmed);
    let handle = unsafe {
        CreateFileW(
            PCWSTR(wide_path.as_ptr()),
            0, // dwDesiredAccess = 0 avoids ERROR_SHARING_VIOLATION on exclusively locked files
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            None,
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS,
            None,
        )
    }
    .map_err(|err| {
        AppError::new(
            ErrorCode::IoError,
            format!("Failed to open path '{trimmed}' for canonicalization: {err}"),
        )
    })?;

    let guard = HandleGuard(handle);

    let mut buf = vec![0u16; 512];
    let len = unsafe { GetFinalPathNameByHandleW(guard.0, &mut buf, FILE_NAME_NORMALIZED) };
    if len == 0 {
        return Err(AppError::io_error(format!(
            "GetFinalPathNameByHandleW failed for '{trimmed}'"
        )));
    }

    let final_len = if (len as usize) >= buf.len() {
        buf.resize(len as usize + 1, 0);
        let retry_len =
            unsafe { GetFinalPathNameByHandleW(guard.0, &mut buf, FILE_NAME_NORMALIZED) };
        if retry_len == 0 {
            return Err(AppError::io_error(format!(
                "GetFinalPathNameByHandleW retry failed for '{trimmed}'"
            )));
        }
        retry_len as usize
    } else {
        len as usize
    };

    let raw_final = String::from_utf16_lossy(&buf[..final_len]);
    Ok(normalize_windows_path(&raw_final))
}

pub fn path_matches_target(candidate: &str, target_canonical: &str, target_is_dir: bool) -> bool {
    let cand_norm = normalize_windows_path(candidate).to_lowercase();
    let target_norm = normalize_windows_path(target_canonical).to_lowercase();

    if cand_norm.is_empty() || target_norm.is_empty() {
        return false;
    }

    if !target_is_dir {
        return cand_norm == target_norm;
    }

    if cand_norm == target_norm {
        return true;
    }

    if target_norm.ends_with('\\') {
        return cand_norm.starts_with(&target_norm);
    }

    cand_norm.starts_with(&target_norm)
        && cand_norm
            .as_bytes()
            .get(target_norm.len())
            .copied()
            == Some(b'\\')
}

pub fn filetime_to_unix_secs(ft: FILETIME) -> Option<u64> {
    let ticks = ((ft.dwHighDateTime as u64) << 32) | (ft.dwLowDateTime as u64);
    if ticks == 0 {
        return None;
    }
    Some((ticks / 10_000_000).saturating_sub(WINDOWS_TO_UNIX_EPOCH_SECS))
}

fn lock_source_priority(source: FileLockSource) -> u8 {
    match source {
        FileLockSource::RestartManager => 3,
        FileLockSource::LoadedModule => 2,
        FileLockSource::WorkingDirectory => 1,
    }
}

struct PartialLock {
    pid: u32,
    start_time: Option<u64>,
    name: String,
    cwd: Option<String>,
    lock_source: FileLockSource,
}

fn merge_lock(map: &mut HashMap<u32, PartialLock>, incoming: PartialLock) {
    match map.get_mut(&incoming.pid) {
        Some(existing) => {
            if lock_source_priority(incoming.lock_source)
                > lock_source_priority(existing.lock_source)
            {
                existing.lock_source = incoming.lock_source;
            }
            if existing.start_time.is_none() {
                existing.start_time = incoming.start_time;
            }
            if existing.cwd.is_none() {
                existing.cwd = incoming.cwd;
            }
            if existing.name.is_empty() && !incoming.name.is_empty() {
                existing.name = incoming.name;
            }
        }
        None => {
            map.insert(incoming.pid, incoming);
        }
    }
}

fn scan_loaded_modules_for_pid(pid: u32, target_canonical: &str, target_is_dir: bool) -> bool {
    let mut snapshot = INVALID_HANDLE_VALUE;
    for _ in 0..TOOLHELP_MAX_RETRIES {
        match unsafe {
            CreateToolhelp32Snapshot(TH32CS_SNAPMODULE | TH32CS_SNAPMODULE32, pid)
        } {
            Ok(h) if !h.is_invalid() => {
                snapshot = h;
                break;
            }
            Ok(_) => return false,
            Err(err) => {
                if err.code() == ERROR_BAD_LENGTH.to_hresult() {
                    continue;
                }
                return false;
            }
        }
    }

    if snapshot == INVALID_HANDLE_VALUE {
        return false;
    }

    let guard = HandleGuard(snapshot);
    let mut entry = MODULEENTRY32W {
        dwSize: size_of::<MODULEENTRY32W>() as u32,
        ..Default::default()
    };

    if unsafe { Module32FirstW(guard.0, &mut entry) }.is_err() {
        return false;
    }

    loop {
        let mod_path = utf16_nul_to_string(&entry.szExePath);
        if path_matches_target(&mod_path, target_canonical, target_is_dir) {
            return true;
        }
        if unsafe { Module32NextW(guard.0, &mut entry) }.is_err() {
            break;
        }
    }

    false
}

fn is_binary_module_ext(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|ext| {
            ext.eq_ignore_ascii_case("exe")
                || ext.eq_ignore_ascii_case("dll")
                || ext.eq_ignore_ascii_case("node")
        })
        .unwrap_or(false)
}

fn collect_bfs_files(root: &Path) -> (Vec<String>, bool) {
    let start = Instant::now();
    let mut queue = VecDeque::new();
    queue.push_back(root.to_path_buf());

    let mut files = Vec::new();
    let mut truncated = false;

    while let Some(dir) = queue.pop_front() {
        if start.elapsed() >= BFS_TIMEOUT {
            truncated = true;
            break;
        }

        let Ok(read_dir) = std::fs::read_dir(&dir) else {
            continue;
        };

        for entry_res in read_dir {
            if start.elapsed() >= BFS_TIMEOUT {
                truncated = true;
                break;
            }
            let Ok(entry) = entry_res else {
                continue;
            };
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            // Skip symlinks to prevent directory cycles.
            if file_type.is_symlink() {
                continue;
            }
            let path = entry.path();
            if file_type.is_dir() {
                queue.push_back(path);
            } else if file_type.is_file() {
                if is_binary_module_ext(&path) {
                    continue;
                }
                if files.len() >= MAX_BFS_FILES {
                    truncated = true;
                    break;
                }
                if let Some(path_str) = path.to_str() {
                    files.push(normalize_windows_path(path_str));
                }
            }
        }

        if truncated {
            break;
        }
    }

    (files, truncated)
}

fn query_restart_manager_batch(paths: &[String]) -> AppResult<Vec<PartialLock>> {
    if paths.is_empty() {
        return Ok(Vec::new());
    }

    let mut session_handle: u32 = 0;
    let mut session_key = vec![0u16; (CCH_RM_SESSION_KEY as usize) + 1];

    let start_err =
        unsafe { RmStartSession(&mut session_handle, 0, PWSTR(session_key.as_mut_ptr())) };
    if start_err != ERROR_SUCCESS {
        return Err(AppError::io_error(format!(
            "RmStartSession failed with error code {}",
            start_err.0
        )));
    }
    let _session_guard = RmSessionGuard(session_handle);

    let wide_paths: Vec<Vec<u16>> = paths.iter().map(|p| to_wide_null(p)).collect();
    let pcwstr_paths: Vec<PCWSTR> = wide_paths.iter().map(|w| PCWSTR(w.as_ptr())).collect();

    let reg_err =
        unsafe { RmRegisterResources(session_handle, Some(&pcwstr_paths), None, None) };
    if reg_err != ERROR_SUCCESS {
        return Err(AppError::io_error(format!(
            "RmRegisterResources failed with error code {}",
            reg_err.0
        )));
    }

    let mut needed: u32 = 0;
    let mut count: u32 = 0;
    let mut reboot_reasons: u32 = 0;

    let mut status =
        unsafe { RmGetList(session_handle, &mut needed, &mut count, None, &mut reboot_reasons) };

    let mut buffer: Vec<RM_PROCESS_INFO> = Vec::new();
    let mut retries = 0usize;

    while status == ERROR_MORE_DATA && retries < RM_GET_LIST_MAX_RETRIES {
        retries += 1;
        let alloc_len = (needed as usize).max(count as usize).saturating_add(8);
        buffer.clear();
        buffer.resize(alloc_len, RM_PROCESS_INFO::default());
        count = buffer.len() as u32;

        status = unsafe {
            RmGetList(
                session_handle,
                &mut needed,
                &mut count,
                Some(buffer.as_mut_ptr()),
                &mut reboot_reasons,
            )
        };
    }

    if status != ERROR_SUCCESS {
        return Err(AppError::io_error(format!(
            "RmGetList failed with error code {}",
            status.0
        )));
    }

    let mut results = Vec::with_capacity(count as usize);
    for info in buffer.iter().take(count as usize) {
        let pid = info.Process.dwProcessId;
        let start_time = filetime_to_unix_secs(info.Process.ProcessStartTime);
        let name = utf16_nul_to_string(&info.strAppName);
        results.push(PartialLock {
            pid,
            start_time,
            name,
            cwd: None,
            lock_source: FileLockSource::RestartManager,
        });
    }

    Ok(results)
}

pub fn find_file_locks(
    path: &str,
    process_index: Option<&ProcessSnapshotIndex>,
) -> AppResult<FileLockResult> {
    let target_canonical = canonicalize_windows_path(path)?;
    let meta = std::fs::metadata(&target_canonical).map_err(|err| {
        AppError::io_error(format!(
            "Failed to inspect target path '{target_canonical}': {err}"
        ))
    })?;
    let target_is_dir = meta.is_dir();

    // Local short-lived sysinfo instance (no shared Mutex with background poller).
    let mut sys = System::new();
    sys.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing().with_cwd(UpdateKind::Always),
    );

    let mut live_info_by_pid: HashMap<u32, (String, u64, Option<String>)> =
        HashMap::with_capacity(sys.processes().len());
    for (pid, proc_ref) in sys.processes() {
        let pid_u32 = pid.as_u32();
        let name = proc_ref.name().to_string_lossy().to_string();
        let start_time = proc_ref.start_time();
        let cwd = proc_ref
            .cwd()
            .and_then(|p| p.to_str())
            .map(normalize_windows_path);
        live_info_by_pid.insert(pid_u32, (name, start_time, cwd));
    }

    let mut locks_by_pid: HashMap<u32, PartialLock> = HashMap::new();
    let scanned_files: u32;
    let truncated: bool;

    if target_is_dir {
        // Tier 1: Live CWD matching
        for (&pid, (name, start_time, cwd_opt)) in &live_info_by_pid {
            if pid <= 4 {
                continue;
            }
            if let Some(cwd_raw) = cwd_opt {
                let cwd_canon = canonicalize_windows_path(cwd_raw)
                    .unwrap_or_else(|_| normalize_windows_path(cwd_raw));
                if path_matches_target(&cwd_canon, &target_canonical, true) {
                    merge_lock(
                        &mut locks_by_pid,
                        PartialLock {
                            pid,
                            start_time: if *start_time > 0 {
                                Some(*start_time)
                            } else {
                                None
                            },
                            name: name.clone(),
                            cwd: Some(cwd_canon),
                            lock_source: FileLockSource::WorkingDirectory,
                        },
                    );
                }
            }
        }

        // Tier 2: Loaded modules across accessible 32/64-bit user processes
        for (&pid, (name, start_time, cwd_opt)) in &live_info_by_pid {
            if pid <= 4 {
                continue;
            }
            if scan_loaded_modules_for_pid(pid, &target_canonical, true) {
                merge_lock(
                    &mut locks_by_pid,
                    PartialLock {
                        pid,
                        start_time: if *start_time > 0 {
                            Some(*start_time)
                        } else {
                            None
                        },
                        name: name.clone(),
                        cwd: cwd_opt.clone(),
                        lock_source: FileLockSource::LoadedModule,
                    },
                );
            }
        }

        // Tier 3: Bounded single-pass BFS + Restart Manager
        let (bfs_files, bfs_truncated) = collect_bfs_files(Path::new(&target_canonical));
        scanned_files = bfs_files.len() as u32;
        truncated = bfs_truncated;

        for chunk in bfs_files.chunks(RM_BATCH_SIZE) {
            if let Ok(rm_locks) = query_restart_manager_batch(chunk) {
                for lock in rm_locks {
                    merge_lock(&mut locks_by_pid, lock);
                }
            }
        }
    } else {
        // Single file: Restart Manager on canonical path
        scanned_files = 1;
        truncated = false;
        let rm_locks = query_restart_manager_batch(std::slice::from_ref(&target_canonical))?;
        for lock in rm_locks {
            merge_lock(&mut locks_by_pid, lock);
        }
    }

    let mut entries: Vec<FileLockEntry> = locks_by_pid
        .into_values()
        .map(|partial| {
            let indexed = process_index.and_then(|idx| {
                idx.by_pid
                    .get(&partial.pid)
                    .and_then(|&i| idx.all_processes.get(i))
            });
            let live = live_info_by_pid.get(&partial.pid);

            let name = indexed
                .map(|p| p.name.clone())
                .or_else(|| live.map(|l| l.0.clone()))
                .filter(|n| !n.is_empty())
                .unwrap_or(partial.name);

            let display_label = indexed
                .map(|p| p.display_label.clone())
                .filter(|l| !l.is_empty())
                .unwrap_or_else(|| name.clone());

            let start_time = indexed
                .map(|p| p.start_time)
                .filter(|&t| t > 0)
                .or(partial.start_time)
                .or_else(|| live.map(|l| l.1).filter(|&t| t > 0));

            let cwd = partial.cwd.or_else(|| live.and_then(|l| l.2.clone()));

            let is_protected = indexed.map(|p| p.is_protected).unwrap_or(false)
                || win_guard::is_protected_process(partial.pid, &name);

            FileLockEntry {
                pid: partial.pid,
                start_time,
                name,
                display_label,
                cwd,
                lock_source: partial.lock_source,
                is_protected,
            }
        })
        .collect();

    entries.sort_by(|a, b| {
        lock_source_priority(b.lock_source)
            .cmp(&lock_source_priority(a.lock_source))
            .then_with(|| a.pid.cmp(&b.pid))
    });

    Ok(FileLockResult {
        entries,
        scanned_files,
        truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::OpenOptions;
    use std::io::Write;
    use std::os::windows::fs::OpenOptionsExt;

    #[test]
    fn normalizes_extended_and_unc_paths() {
        assert_eq!(
            normalize_windows_path(r"\\?\C:\Projects\BareTask\"),
            r"C:\Projects\BareTask"
        );
        assert_eq!(
            normalize_windows_path(r"\\?\UNC\server\share\dir\"),
            r"\\server\share\dir"
        );
        assert_eq!(normalize_windows_path(r"\\?\C:\"), r"C:\");
    }

    #[test]
    fn enforces_case_insensitive_path_boundary() {
        assert!(path_matches_target(r"C:\app", r"c:\APP", true));
        assert!(path_matches_target(r"C:\APP\src\main.rs", r"c:\app", true));
        assert!(!path_matches_target(r"C:\app2", r"C:\app", true));
        assert!(!path_matches_target(r"C:\app2\file.txt", r"C:\app", true));
        assert!(path_matches_target(r"C:\foo.txt", r"C:\", true));
        assert!(!path_matches_target(
            r"C:\app\file.txt",
            r"C:\app\file.txt2",
            false
        ));
    }

    #[test]
    fn dedup_priority_prefers_restart_manager_over_module_over_cwd() {
        let mut map = HashMap::new();
        merge_lock(
            &mut map,
            PartialLock {
                pid: 42,
                start_time: Some(1_700_000_000),
                name: "node.exe".to_string(),
                cwd: Some(r"C:\app".to_string()),
                lock_source: FileLockSource::WorkingDirectory,
            },
        );
        merge_lock(
            &mut map,
            PartialLock {
                pid: 42,
                start_time: None,
                name: String::new(),
                cwd: None,
                lock_source: FileLockSource::LoadedModule,
            },
        );
        assert_eq!(map[&42].lock_source, FileLockSource::LoadedModule);
        assert_eq!(map[&42].cwd.as_deref(), Some(r"C:\app"));

        merge_lock(
            &mut map,
            PartialLock {
                pid: 42,
                start_time: None,
                name: String::new(),
                cwd: None,
                lock_source: FileLockSource::RestartManager,
            },
        );
        assert_eq!(map[&42].lock_source, FileLockSource::RestartManager);

        // Lower priority must not overwrite higher priority
        merge_lock(
            &mut map,
            PartialLock {
                pid: 42,
                start_time: None,
                name: String::new(),
                cwd: None,
                lock_source: FileLockSource::WorkingDirectory,
            },
        );
        assert_eq!(map[&42].lock_source, FileLockSource::RestartManager);
    }

    #[test]
    fn detects_exclusively_locked_temp_file_including_extended_prefix() {
        let unique = format!(
            "baretask_lock_test_{}_{}.tmp",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        );
        let temp_path = std::env::temp_dir().join(unique);

        let mut file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .share_mode(0)
            .open(&temp_path)
            .expect("should create exclusively locked temp file");
        file.write_all(b"locked").expect("should write to temp file");
        file.flush().expect("should flush temp file");

        let canonical = canonicalize_windows_path(temp_path.to_str().unwrap())
            .expect("should canonicalize exclusively locked file");
        let extended_path = format!(r"\\?\{canonical}");

        let result = find_file_locks(&extended_path, None)
            .expect("find_file_locks should succeed on exclusively locked file");

        let current_pid = std::process::id();
        let self_entry = result
            .entries
            .iter()
            .find(|e| e.pid == current_pid)
            .expect("current test process should be detected as lock holder");

        assert_eq!(self_entry.lock_source, FileLockSource::RestartManager);
        assert_eq!(result.scanned_files, 1);
        assert!(!result.truncated);

        let start_time = self_entry
            .start_time
            .expect("start_time should be populated in Unix seconds");
        // Sanity check: Unix timestamp after 2020-01-01 and before 2100-01-01
        assert!(
            start_time > 1_577_836_800 && start_time < 4_102_444_800,
            "unexpected start_time: {start_time}"
        );

        drop(file);
        let _ = std::fs::remove_file(&temp_path);
    }
}
