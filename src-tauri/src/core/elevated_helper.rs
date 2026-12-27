use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;

use windows::core::PCWSTR;
use windows::Win32::Foundation::{
    CloseHandle, GetLastError, ERROR_CANCELLED, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT,
};
use windows::Win32::System::Com::{
    CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
};
use windows::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject};
use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;

use crate::core::win_services;
use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::{
    ServiceAction, ServiceStatus, StackActionError, DEV_SERVICE_PREFIXES,
};

pub const ELEVATED_OP_FLAG: &str = "--elevated-op";
pub const MAX_STOP_SERVICES_BATCH: usize = 32;
const MAX_SERVICE_NAME_LEN: usize = 256;

pub const EXIT_SUCCESS: i32 = 0;
pub const EXIT_SERVICE_ERROR: i32 = 1;
pub const EXIT_DEPENDENT_RUNNING: i32 = 2;
pub const EXIT_TIMEOUT: i32 = 3;
pub const EXIT_ACCESS_DENIED: i32 = 5;
pub const EXIT_INVALID_INPUT: i32 = 6;

const CRITICAL_OS_SERVICE_BLACKLIST: &[&str] = &[
    "rpcss",
    "windefend",
    "eventlog",
    "lsm",
    "lanmanserver",
    "dcomlaunch",
    "bfe",
    "mpssvc",
    "schedule",
    "wuauserv",
    "trustedinstaller",
    "samss",
    "cryptsvc",
    "dhcp",
    "dnscache",
];

struct ComGuard {
    should_uninit: bool,
}

impl ComGuard {
    fn init() -> Self {
        let hr = unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE)
        };
        // S_OK and S_FALSE indicate COM was initialized for this thread and must be balanced.
        // RPC_E_CHANGED_MODE returns Err, meaning COM was already initialized in another mode.
        Self {
            should_uninit: hr.is_ok(),
        }
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.should_uninit {
            unsafe {
                CoUninitialize();
            }
        }
    }
}

struct HandleGuard(HANDLE);

impl HandleGuard {
    fn new(handle: HANDLE) -> Self {
        Self(handle)
    }

    fn raw(&self) -> HANDLE {
        self.0
    }
}

impl Drop for HandleGuard {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
}

/// Independent trust-boundary validation for service names (never reads %APPDATA%).
pub fn validate_service_name(name: &str) -> AppResult<()> {
    if name.is_empty() || name.len() > MAX_SERVICE_NAME_LEN {
        return Err(AppError::invalid_input(format!(
            "Invalid service name length (must be 1..={MAX_SERVICE_NAME_LEN})"
        )));
    }

    if !name
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'$'))
    {
        return Err(AppError::invalid_input(
            "Service name contains disallowed characters",
        ));
    }

    let lower = name.to_ascii_lowercase();
    if CRITICAL_OS_SERVICE_BLACKLIST.contains(&lower.as_str()) {
        return Err(AppError::invalid_input(format!(
            "Service '{name}' is a protected critical OS service"
        )));
    }

    if !DEV_SERVICE_PREFIXES
        .iter()
        .any(|prefix| lower.starts_with(prefix))
    {
        return Err(AppError::invalid_input(format!(
            "Service '{name}' is not in the allowed dev service prefix list"
        )));
    }

    Ok(())
}

pub fn parse_and_validate_service_list(raw: &str) -> AppResult<Vec<String>> {
    if raw.is_empty() {
        return Err(AppError::invalid_input("Service list must not be empty"));
    }

    let items: Vec<&str> = raw.split(',').collect();
    if items.len() > MAX_STOP_SERVICES_BATCH {
        return Err(AppError::invalid_input(format!(
            "Too many services in batch (max {MAX_STOP_SERVICES_BATCH})"
        )));
    }

    let mut validated = Vec::with_capacity(items.len());
    for item in items {
        validate_service_name(item)?;
        validated.push(item.to_string());
    }

    Ok(validated)
}

pub fn quote_win32_arg(arg: &str) -> String {
    if !arg.is_empty() && !arg.bytes().any(|b| matches!(b, b' ' | b'\t' | b'"')) {
        return arg.to_string();
    }

    let mut out = String::with_capacity(arg.len() + 2);
    out.push('"');
    let mut backslashes = 0usize;
    for ch in arg.chars() {
        match ch {
            '\\' => backslashes += 1,
            '"' => {
                for _ in 0..(backslashes * 2 + 1) {
                    out.push('\\');
                }
                out.push('"');
                backslashes = 0;
            }
            _ => {
                for _ in 0..backslashes {
                    out.push('\\');
                }
                backslashes = 0;
                out.push(ch);
            }
        }
    }
    for _ in 0..(backslashes * 2) {
        out.push('\\');
    }
    out.push('"');
    out
}

pub fn build_command_line_params(args: &[&str]) -> String {
    args.iter()
        .map(|arg| quote_win32_arg(arg))
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn compute_wait_timeout_ms(service_count: usize) -> u32 {
    let scaled = (service_count as u64)
        .saturating_mul(15_000)
        .saturating_add(5_000);
    scaled.max(35_000).min(u32::MAX as u64) as u32
}

pub fn error_to_exit_code(err: &AppError) -> i32 {
    match err.code {
        ErrorCode::ServiceDependentRunning => EXIT_DEPENDENT_RUNNING,
        ErrorCode::ServiceTimeout => EXIT_TIMEOUT,
        ErrorCode::AccessDenied => EXIT_ACCESS_DENIED,
        ErrorCode::InvalidInput => EXIT_INVALID_INPUT,
        _ => EXIT_SERVICE_ERROR,
    }
}

pub fn exit_code_to_error_code(exit_code: u32) -> ErrorCode {
    match exit_code as i32 {
        EXIT_DEPENDENT_RUNNING => ErrorCode::ServiceDependentRunning,
        EXIT_TIMEOUT => ErrorCode::ServiceTimeout,
        EXIT_ACCESS_DENIED => ErrorCode::AccessDenied,
        EXIT_INVALID_INPUT => ErrorCode::InvalidInput,
        _ => ErrorCode::ServiceError,
    }
}

pub fn map_exit_code_result(exit_code: u32, context: &str) -> AppResult<()> {
    if exit_code == EXIT_SUCCESS as u32 {
        return Ok(());
    }
    let code = exit_code_to_error_code(exit_code);
    let message = match code {
        ErrorCode::ServiceDependentRunning => {
            format!("{context}: dependent services are running")
        }
        ErrorCode::ServiceTimeout => {
            format!("{context}: service operation timed out")
        }
        ErrorCode::AccessDenied => {
            format!("{context}: access denied")
        }
        ErrorCode::InvalidInput => {
            format!("{context}: rejected by elevated helper validation")
        }
        _ => format!("{context}: elevated helper failed with exit code {exit_code}"),
    };
    Err(AppError::new(code, message))
}

fn parse_action_str(raw: &str) -> Option<ServiceAction> {
    match raw {
        "start" => Some(ServiceAction::Start),
        "stop" => Some(ServiceAction::Stop),
        "restart" => Some(ServiceAction::Restart),
        _ => None,
    }
}

fn action_to_str(action: ServiceAction) -> &'static str {
    match action {
        ServiceAction::Start => "start",
        ServiceAction::Stop => "stop",
        ServiceAction::Restart => "restart",
    }
}

/// Entry point for `--elevated-op` invoked early in `main.rs` before Tauri / single-instance.
/// Returns `Some(exit_code)` when `--elevated-op` is present at `argv[1]`, or `None` otherwise.
pub fn try_handle_elevated_op_from_args<I, S>(args: I) -> Option<i32>
where
    I: IntoIterator<Item = S>,
    S: Into<String>,
{
    let collected: Vec<String> = args.into_iter().map(Into::into).collect();
    if collected.get(1).map(String::as_str) != Some(ELEVATED_OP_FLAG) {
        return None;
    }
    Some(execute_elevated_op(&collected[2..]))
}

pub fn execute_elevated_op(op_args: &[String]) -> i32 {
    match op_args {
        [cmd, action_str, service_name] if cmd == "service-action" => {
            let Some(action) = parse_action_str(action_str) else {
                return EXIT_INVALID_INPUT;
            };
            if validate_service_name(service_name).is_err() {
                return EXIT_INVALID_INPUT;
            }
            match win_services::perform_service_action(service_name, action) {
                Ok(()) => EXIT_SUCCESS,
                Err(err) => error_to_exit_code(&err),
            }
        }
        [cmd, raw_list] if cmd == "stop-services" => {
            let Ok(services) = parse_and_validate_service_list(raw_list) else {
                return EXIT_INVALID_INPUT;
            };
            let mut first_error_code: Option<i32> = None;
            for name in &services {
                if let Err(err) = win_services::stop_service(name) {
                    let code = error_to_exit_code(&err);
                    if first_error_code.is_none() {
                        first_error_code = Some(code);
                    }
                }
            }
            first_error_code.unwrap_or(EXIT_SUCCESS)
        }
        _ => EXIT_INVALID_INPUT,
    }
}

fn to_wide_os(s: &OsStr) -> Vec<u16> {
    s.encode_wide().chain(std::iter::once(0)).collect()
}

fn spawn_elevated_self_sync(params: &str, service_count: usize) -> AppResult<u32> {
    let _com = ComGuard::init();

    let exe_path = std::env::current_exe().map_err(|err| {
        AppError::io_error(format!("Failed to determine current executable path: {err}"))
    })?;

    let verb = to_wide_os(OsStr::new("runas"));
    let file = to_wide_os(exe_path.as_os_str());
    let parameters = to_wide_os(OsStr::new(params));

    let mut sei = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS,
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(file.as_ptr()),
        lpParameters: PCWSTR(parameters.as_ptr()),
        nShow: SW_HIDE.0,
        ..Default::default()
    };

    if let Err(err) = unsafe { ShellExecuteExW(&mut sei) } {
        let code = windows::Win32::Foundation::WIN32_ERROR::from_error(&err)
            .unwrap_or_else(|| unsafe { GetLastError() });
        if code == ERROR_CANCELLED {
            return Err(AppError::new(
                ErrorCode::UacCancelled,
                "UAC elevation was cancelled by the user",
            ));
        }
        return Err(AppError::new(
            ErrorCode::ServiceError,
            format!("ShellExecuteExW failed (Win32 error {})", code.0),
        ));
    }

    if sei.hProcess.is_invalid() {
        return Err(AppError::new(
            ErrorCode::ServiceError,
            "ShellExecuteExW did not return a valid process handle",
        ));
    }
    let process = HandleGuard::new(sei.hProcess);

    let timeout_ms = compute_wait_timeout_ms(service_count);
    let wait_res = unsafe { WaitForSingleObject(process.raw(), timeout_ms) };
    if wait_res == WAIT_TIMEOUT {
        return Err(AppError::new(
            ErrorCode::ServiceTimeout,
            format!("Elevated service helper timed out after {timeout_ms} ms"),
        ));
    }
    if wait_res != WAIT_OBJECT_0 {
        let code = unsafe { GetLastError() };
        return Err(AppError::new(
            ErrorCode::ServiceError,
            format!("WaitForSingleObject failed (Win32 error {})", code.0),
        ));
    }

    let mut exit_code = EXIT_SERVICE_ERROR as u32;
    unsafe { GetExitCodeProcess(process.raw(), &mut exit_code) }.map_err(|err| {
        AppError::new(
            ErrorCode::ServiceError,
            format!("GetExitCodeProcess failed: {err}"),
        )
    })?;

    Ok(exit_code)
}

pub async fn run_elevated_service_action(
    service_name: String,
    action: ServiceAction,
) -> AppResult<()> {
    validate_service_name(&service_name)?;
    let params = build_command_line_params(&[
        ELEVATED_OP_FLAG,
        "service-action",
        action_to_str(action),
        &service_name,
    ]);
    let target_name = service_name.clone();

    let exit_code = tokio::task::spawn_blocking(move || spawn_elevated_self_sync(&params, 1))
        .await
        .map_err(|err| AppError::io_error(format!("Elevated helper task failed: {err}")))??;

    map_exit_code_result(exit_code, &format!("service-action {target_name}"))
}

pub async fn run_elevated_stop_services(
    service_names: Vec<String>,
) -> AppResult<(Vec<String>, Vec<StackActionError>)> {
    if service_names.is_empty() {
        return Ok((Vec::new(), Vec::new()));
    }
    if service_names.len() > MAX_STOP_SERVICES_BATCH {
        return Err(AppError::invalid_input(format!(
            "Too many services in batch (max {MAX_STOP_SERVICES_BATCH})"
        )));
    }
    for name in &service_names {
        validate_service_name(name)?;
    }

    let joined = service_names.join(",");
    let params = build_command_line_params(&[ELEVATED_OP_FLAG, "stop-services", &joined]);
    let count = service_names.len();

    let exit_code = tokio::task::spawn_blocking(move || spawn_elevated_self_sync(&params, count))
        .await
        .map_err(|err| AppError::io_error(format!("Elevated helper task failed: {err}")))??;

    // Re-query SCM in read mode to determine per-service post-status without temp files/IPC.
    let names_for_query = service_names;
    let report = tokio::task::spawn_blocking(move || {
        let mut stopped = Vec::new();
        let mut failed = Vec::new();
        let fallback_code = if exit_code == EXIT_SUCCESS as u32 {
            ErrorCode::ServiceError
        } else {
            exit_code_to_error_code(exit_code)
        };

        for name in names_for_query {
            match win_services::query_service_status(&name) {
                Ok(ServiceStatus::Stopped) => stopped.push(name),
                Ok(status) => failed.push(StackActionError {
                    target: name.clone(),
                    code: fallback_code,
                    message: format!(
                        "Service '{name}' remained in state {status:?} (helper exit code {exit_code})"
                    ),
                }),
                Err(err) => failed.push(StackActionError {
                    target: name,
                    code: err.code,
                    message: err.message,
                }),
            }
        }
        (stopped, failed)
    })
    .await
    .map_err(|err| AppError::io_error(format!("Post-stop SCM query task failed: {err}")))?;

    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_allowed_dev_services() {
        assert!(validate_service_name("postgresql-x64-16").is_ok());
        assert!(validate_service_name("PostgreSQL_17").is_ok());
        assert!(validate_service_name("MySQL80").is_ok());
        assert!(validate_service_name("MariaDB").is_ok());
        assert!(validate_service_name("MongoDB").is_ok());
        assert!(validate_service_name("redis").is_ok());
        assert!(validate_service_name("Memurai").is_ok());
        assert!(validate_service_name("MSSQL$SQLEXPRESS").is_ok());
        assert!(validate_service_name("clickhouse-server").is_ok());
        assert!(validate_service_name("minio.service").is_ok());
        assert!(validate_service_name("com.docker.service").is_ok());
    }

    #[test]
    fn rejects_blacklisted_and_non_dev_services() {
        for critical in [
            "WinDefend",
            "RpcSs",
            "EventLog",
            "LSM",
            "LanmanServer",
            "DcomLaunch",
            "BFE",
            "MpsSvc",
            "Schedule",
            "wuauserv",
            "TrustedInstaller",
            "SamSs",
            "CryptSvc",
            "Dhcp",
            "Dnscache",
        ] {
            let err = validate_service_name(critical).unwrap_err();
            assert_eq!(err.code, ErrorCode::InvalidInput, "should reject {critical}");
        }

        // Non-dev arbitrary service
        assert_eq!(
            validate_service_name("Spooler").unwrap_err().code,
            ErrorCode::InvalidInput
        );
    }

    #[test]
    fn rejects_injection_and_length_violations() {
        for bad in [
            "",
            "postgresql-x64-16 --extra",
            "postgresql\"16",
            "postgresql;calc",
            "postgresql&whoami",
            "postgresql/16",
            "postgresql\\16",
            "postgresql\t16",
        ] {
            let err = validate_service_name(bad).unwrap_err();
            assert_eq!(err.code, ErrorCode::InvalidInput, "should reject {bad:?}");
        }

        let max_len = format!("redis{}", "a".repeat(251));
        assert_eq!(max_len.len(), 256);
        assert!(validate_service_name(&max_len).is_ok());

        let too_long = format!("redis{}", "a".repeat(252));
        assert_eq!(too_long.len(), 257);
        assert!(validate_service_name(&too_long).is_err());
    }

    #[test]
    fn validates_stop_services_batch_limits() {
        assert!(parse_and_validate_service_list("").is_err());
        assert!(parse_and_validate_service_list("postgresql-x64-16,,redis").is_err());
        assert!(parse_and_validate_service_list("postgresql-x64-16,WinDefend").is_err());

        let exact_32 = (0..32)
            .map(|i| format!("redis-{i}"))
            .collect::<Vec<_>>()
            .join(",");
        let parsed = parse_and_validate_service_list(&exact_32).unwrap();
        assert_eq!(parsed.len(), 32);

        let over_32 = (0..33)
            .map(|i| format!("redis-{i}"))
            .collect::<Vec<_>>()
            .join(",");
        assert_eq!(
            parse_and_validate_service_list(&over_32).unwrap_err().code,
            ErrorCode::InvalidInput
        );
    }

    #[test]
    fn quotes_win32_args_safely() {
        assert_eq!(quote_win32_arg("postgresql-x64-16"), "postgresql-x64-16");
        assert_eq!(quote_win32_arg(""), "\"\"");
        assert_eq!(quote_win32_arg("hello world"), "\"hello world\"");
        assert_eq!(quote_win32_arg("a\"b"), "\"a\\\"b\"");
        assert_eq!(quote_win32_arg("a\\\"b"), "\"a\\\\\\\"b\"");
        assert_eq!(quote_win32_arg("trailing\\ "), "\"trailing\\ \"");
        assert_eq!(quote_win32_arg("trailing space\\"), "\"trailing space\\\\\"");
    }

    #[test]
    fn scales_wait_timeout_correctly() {
        assert_eq!(compute_wait_timeout_ms(0), 35_000);
        assert_eq!(compute_wait_timeout_ms(1), 35_000);
        assert_eq!(compute_wait_timeout_ms(2), 35_000);
        assert_eq!(compute_wait_timeout_ms(3), 50_000);
        assert_eq!(compute_wait_timeout_ms(10), 155_000);
    }

    #[test]
    fn maps_exit_codes_correctly() {
        assert!(map_exit_code_result(0, "test").is_ok());
        assert_eq!(
            map_exit_code_result(2, "test").unwrap_err().code,
            ErrorCode::ServiceDependentRunning
        );
        assert_eq!(
            map_exit_code_result(3, "test").unwrap_err().code,
            ErrorCode::ServiceTimeout
        );
        assert_eq!(
            map_exit_code_result(5, "test").unwrap_err().code,
            ErrorCode::AccessDenied
        );
        assert_eq!(
            map_exit_code_result(6, "test").unwrap_err().code,
            ErrorCode::InvalidInput
        );
        assert_eq!(
            map_exit_code_result(1, "test").unwrap_err().code,
            ErrorCode::ServiceError
        );
    }

    #[test]
    fn elevated_op_arg_dispatch_rejects_invalid_before_scm() {
        assert_eq!(
            try_handle_elevated_op_from_args(["baretask.exe"]),
            None
        );
        assert_eq!(
            try_handle_elevated_op_from_args(["baretask.exe", "--elevated-op", "unknown"]),
            Some(EXIT_INVALID_INPUT)
        );
        assert_eq!(
            try_handle_elevated_op_from_args([
                "baretask.exe",
                "--elevated-op",
                "service-action",
                "stop",
                "WinDefend",
            ]),
            Some(EXIT_INVALID_INPUT)
        );
        assert_eq!(
            try_handle_elevated_op_from_args([
                "baretask.exe",
                "--elevated-op",
                "service-action",
                "delete",
                "redis",
            ]),
            Some(EXIT_INVALID_INPUT)
        );
        assert_eq!(
            try_handle_elevated_op_from_args([
                "baretask.exe",
                "--elevated-op",
                "stop-services",
                "RpcSs",
            ]),
            Some(EXIT_INVALID_INPUT)
        );
    }
}
