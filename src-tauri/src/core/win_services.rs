use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::time::{Duration, Instant};

use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{
    GetLastError, ERROR_ACCESS_DENIED, ERROR_DEPENDENT_SERVICES_RUNNING, ERROR_INSUFFICIENT_BUFFER,
    ERROR_MORE_DATA, ERROR_SERVICE_ALREADY_RUNNING, ERROR_SERVICE_NOT_ACTIVE, WIN32_ERROR,
};
use windows::Win32::System::Services::{
    CloseServiceHandle, ControlService, EnumServicesStatusExW, OpenSCManagerW, OpenServiceW,
    QueryServiceConfigW, QueryServiceStatusEx, StartServiceW, ENUM_SERVICE_STATUS_PROCESSW,
    QUERY_SERVICE_CONFIGW, SC_ENUM_PROCESS_INFO, SC_HANDLE, SC_MANAGER_CONNECT,
    SC_MANAGER_ENUMERATE_SERVICE, SC_STATUS_PROCESS_INFO, SERVICE_AUTO_START, SERVICE_BOOT_START,
    SERVICE_CONTINUE_PENDING, SERVICE_CONTROL_STOP, SERVICE_DEMAND_START, SERVICE_DISABLED,
    SERVICE_PAUSED, SERVICE_PAUSE_PENDING, SERVICE_QUERY_CONFIG, SERVICE_QUERY_STATUS,
    SERVICE_RUNNING, SERVICE_START, SERVICE_START_PENDING, SERVICE_STATE_ALL, SERVICE_STATUS,
    SERVICE_STATUS_CURRENT_STATE, SERVICE_STATUS_PROCESS, SERVICE_STOP, SERVICE_STOPPED,
    SERVICE_STOP_PENDING, SERVICE_SYSTEM_START, SERVICE_WIN32,
};

use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::{
    ServiceAction, ServiceStartType, ServiceStatus, WindowsServiceInfo, DEV_SERVICE_PREFIXES,
};

const POLL_TIMEOUT: Duration = Duration::from_secs(15);
const POLL_INTERVAL: Duration = Duration::from_millis(200);
const MAX_ENUM_RETRIES: usize = 4;

struct ScHandleGuard(SC_HANDLE);

impl ScHandleGuard {
    fn new(handle: SC_HANDLE) -> Self {
        Self(handle)
    }

    fn raw(&self) -> SC_HANDLE {
        self.0
    }
}

impl Drop for ScHandleGuard {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            unsafe {
                let _ = CloseServiceHandle(self.0);
            }
        }
    }
}

fn to_wide_null(s: &str) -> Vec<u16> {
    OsStr::new(s)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

unsafe fn pwstr_to_string(ptr: PWSTR) -> String {
    if ptr.is_null() {
        return String::new();
    }
    ptr.to_string().unwrap_or_default()
}

pub fn is_dev_service_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    DEV_SERVICE_PREFIXES
        .iter()
        .any(|prefix| lower.starts_with(prefix))
}

fn map_service_state(state: SERVICE_STATUS_CURRENT_STATE) -> ServiceStatus {
    match state {
        SERVICE_RUNNING => ServiceStatus::Running,
        SERVICE_STOPPED => ServiceStatus::Stopped,
        SERVICE_START_PENDING => ServiceStatus::StartPending,
        SERVICE_STOP_PENDING => ServiceStatus::StopPending,
        SERVICE_PAUSED | SERVICE_PAUSE_PENDING | SERVICE_CONTINUE_PENDING => ServiceStatus::Paused,
        _ => ServiceStatus::Unknown,
    }
}

fn map_win32_error(err: WIN32_ERROR, context: &str) -> AppError {
    if err == ERROR_ACCESS_DENIED {
        AppError::access_denied(format!("{context}: access denied (Win32 error {})", err.0))
    } else if err == ERROR_DEPENDENT_SERVICES_RUNNING {
        AppError::new(
            ErrorCode::ServiceDependentRunning,
            format!("{context}: dependent services are still running"),
        )
    } else {
        AppError::new(
            ErrorCode::ServiceError,
            format!("{context}: Win32 error {}", err.0),
        )
    }
}

fn extract_win32_error(err: &windows::core::Error) -> WIN32_ERROR {
    WIN32_ERROR::from_error(err).unwrap_or_else(|| unsafe { GetLastError() })
}

fn query_start_type(scm: SC_HANDLE, service_name: &str) -> ServiceStartType {
    let wide_name = to_wide_null(service_name);
    let svc_handle = unsafe {
        OpenServiceW(scm, PCWSTR(wide_name.as_ptr()), SERVICE_QUERY_CONFIG)
    };
    let Ok(raw_svc) = svc_handle else {
        return ServiceStartType::Unknown;
    };
    let svc = ScHandleGuard::new(raw_svc);

    let mut bytes_needed = 0u32;
    let first = unsafe { QueryServiceConfigW(svc.raw(), None, 0, &mut bytes_needed) };
    if first.is_err() {
        let code = unsafe { GetLastError() };
        if code != ERROR_INSUFFICIENT_BUFFER || bytes_needed == 0 {
            return ServiceStartType::Unknown;
        }
    }
    if bytes_needed == 0 {
        return ServiceStartType::Unknown;
    }

    let mut buf = vec![0u8; bytes_needed as usize];
    let second = unsafe {
        QueryServiceConfigW(
            svc.raw(),
            Some(buf.as_mut_ptr().cast::<QUERY_SERVICE_CONFIGW>()),
            bytes_needed,
            &mut bytes_needed,
        )
    };
    if second.is_err() {
        return ServiceStartType::Unknown;
    }

    let config = unsafe { &*buf.as_ptr().cast::<QUERY_SERVICE_CONFIGW>() };
    match config.dwStartType {
        SERVICE_AUTO_START | SERVICE_BOOT_START | SERVICE_SYSTEM_START => ServiceStartType::Auto,
        SERVICE_DEMAND_START => ServiceStartType::Manual,
        SERVICE_DISABLED => ServiceStartType::Disabled,
        _ => ServiceStartType::Unknown,
    }
}

pub fn list_dev_services() -> AppResult<Vec<WindowsServiceInfo>> {
    let raw_scm = unsafe {
        OpenSCManagerW(
            PCWSTR::null(),
            PCWSTR::null(),
            SC_MANAGER_CONNECT | SC_MANAGER_ENUMERATE_SERVICE,
        )
    }
    .map_err(|err| map_win32_error(extract_win32_error(&err), "OpenSCManagerW"))?;
    let scm = ScHandleGuard::new(raw_scm);

    let mut buf: Vec<u8> = Vec::new();
    let mut services_returned = 0u32;

    for _ in 0..MAX_ENUM_RETRIES {
        let mut bytes_needed = 0u32;
        let mut resume_handle = 0u32;
        let res = unsafe {
            EnumServicesStatusExW(
                scm.raw(),
                SC_ENUM_PROCESS_INFO,
                SERVICE_WIN32,
                SERVICE_STATE_ALL,
                if buf.is_empty() {
                    None
                } else {
                    Some(buf.as_mut_slice())
                },
                &mut bytes_needed,
                &mut services_returned,
                Some(&mut resume_handle),
                PCWSTR::null(),
            )
        };

        match res {
            Ok(()) => break,
            Err(err) => {
                let code = extract_win32_error(&err);
                if code == ERROR_MORE_DATA && bytes_needed > 0 {
                    buf.resize(bytes_needed as usize, 0);
                } else {
                    return Err(map_win32_error(code, "EnumServicesStatusExW"));
                }
            }
        }
    }

    let mut result = Vec::new();
    if services_returned > 0 && !buf.is_empty() {
        let entries = unsafe {
            std::slice::from_raw_parts(
                buf.as_ptr().cast::<ENUM_SERVICE_STATUS_PROCESSW>(),
                services_returned as usize,
            )
        };

        for entry in entries {
            let name = unsafe { pwstr_to_string(entry.lpServiceName) };
            if !is_dev_service_name(&name) {
                continue;
            }
            let display_name = unsafe { pwstr_to_string(entry.lpDisplayName) };
            let status = map_service_state(entry.ServiceStatusProcess.dwCurrentState);
            let start_type = query_start_type(scm.raw(), &name);

            result.push(WindowsServiceInfo {
                name,
                display_name,
                status,
                start_type,
            });
        }
    }

    result.sort_by(|a, b| {
        a.name
            .to_ascii_lowercase()
            .cmp(&b.name.to_ascii_lowercase())
    });

    Ok(result)
}

fn query_status_on_handle(svc: SC_HANDLE, service_name: &str) -> AppResult<ServiceStatus> {
    let mut status_proc = SERVICE_STATUS_PROCESS::default();
    let mut bytes_needed = 0u32;
    let buf = unsafe {
        std::slice::from_raw_parts_mut(
            std::ptr::from_mut(&mut status_proc).cast::<u8>(),
            std::mem::size_of::<SERVICE_STATUS_PROCESS>(),
        )
    };

    unsafe {
        QueryServiceStatusEx(
            svc,
            SC_STATUS_PROCESS_INFO,
            Some(buf),
            &mut bytes_needed,
        )
    }
    .map_err(|err| {
        map_win32_error(
            extract_win32_error(&err),
            &format!("QueryServiceStatusEx({service_name})"),
        )
    })?;

    Ok(map_service_state(status_proc.dwCurrentState))
}

pub fn query_service_status(service_name: &str) -> AppResult<ServiceStatus> {
    let raw_scm = unsafe { OpenSCManagerW(PCWSTR::null(), PCWSTR::null(), SC_MANAGER_CONNECT) }
        .map_err(|err| map_win32_error(extract_win32_error(&err), "OpenSCManagerW"))?;
    let scm = ScHandleGuard::new(raw_scm);

    let wide_name = to_wide_null(service_name);
    let raw_svc =
        unsafe { OpenServiceW(scm.raw(), PCWSTR(wide_name.as_ptr()), SERVICE_QUERY_STATUS) }
            .map_err(|err| {
                map_win32_error(
                    extract_win32_error(&err),
                    &format!("OpenServiceW({service_name})"),
                )
            })?;
    let svc = ScHandleGuard::new(raw_svc);

    query_status_on_handle(svc.raw(), service_name)
}

fn wait_for_service_state(
    svc: SC_HANDLE,
    service_name: &str,
    target: ServiceStatus,
    timeout: Duration,
) -> AppResult<()> {
    let deadline = Instant::now() + timeout;
    loop {
        let current = query_status_on_handle(svc, service_name)?;
        if current == target {
            return Ok(());
        }
        if Instant::now() >= deadline {
            return Err(AppError::new(
                ErrorCode::ServiceTimeout,
                format!(
                    "Timed out waiting for service '{service_name}' to reach {target:?} (current: {current:?})"
                ),
            ));
        }
        std::thread::sleep(POLL_INTERVAL);
    }
}

pub fn start_service(service_name: &str) -> AppResult<()> {
    let raw_scm = unsafe { OpenSCManagerW(PCWSTR::null(), PCWSTR::null(), SC_MANAGER_CONNECT) }
        .map_err(|err| map_win32_error(extract_win32_error(&err), "OpenSCManagerW"))?;
    let scm = ScHandleGuard::new(raw_scm);

    let wide_name = to_wide_null(service_name);
    let raw_svc = unsafe {
        OpenServiceW(
            scm.raw(),
            PCWSTR(wide_name.as_ptr()),
            SERVICE_START | SERVICE_QUERY_STATUS,
        )
    }
    .map_err(|err| {
        map_win32_error(
            extract_win32_error(&err),
            &format!("OpenServiceW({service_name})"),
        )
    })?;
    let svc = ScHandleGuard::new(raw_svc);

    if let Err(err) = unsafe { StartServiceW(svc.raw(), None) } {
        let code = extract_win32_error(&err);
        if code == ERROR_SERVICE_ALREADY_RUNNING {
            return Ok(());
        }
        return Err(map_win32_error(
            code,
            &format!("StartServiceW({service_name})"),
        ));
    }

    wait_for_service_state(svc.raw(), service_name, ServiceStatus::Running, POLL_TIMEOUT)
}

pub fn stop_service(service_name: &str) -> AppResult<()> {
    let raw_scm = unsafe { OpenSCManagerW(PCWSTR::null(), PCWSTR::null(), SC_MANAGER_CONNECT) }
        .map_err(|err| map_win32_error(extract_win32_error(&err), "OpenSCManagerW"))?;
    let scm = ScHandleGuard::new(raw_scm);

    let wide_name = to_wide_null(service_name);
    let raw_svc = unsafe {
        OpenServiceW(
            scm.raw(),
            PCWSTR(wide_name.as_ptr()),
            SERVICE_STOP | SERVICE_QUERY_STATUS,
        )
    }
    .map_err(|err| {
        map_win32_error(
            extract_win32_error(&err),
            &format!("OpenServiceW({service_name})"),
        )
    })?;
    let svc = ScHandleGuard::new(raw_svc);

    let mut status = SERVICE_STATUS::default();
    if let Err(err) = unsafe { ControlService(svc.raw(), SERVICE_CONTROL_STOP, &mut status) } {
        let code = extract_win32_error(&err);
        if code == ERROR_SERVICE_NOT_ACTIVE {
            return Ok(());
        }
        return Err(map_win32_error(
            code,
            &format!("ControlService(STOP, {service_name})"),
        ));
    }

    wait_for_service_state(svc.raw(), service_name, ServiceStatus::Stopped, POLL_TIMEOUT)
}

pub fn restart_service(service_name: &str) -> AppResult<()> {
    stop_service(service_name)?;
    start_service(service_name)
}

pub fn perform_service_action(service_name: &str, action: ServiceAction) -> AppResult<()> {
    match action {
        ServiceAction::Start => start_service(service_name),
        ServiceAction::Stop => stop_service(service_name),
        ServiceAction::Restart => restart_service(service_name),
    }
}
