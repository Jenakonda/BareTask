use windows::Win32::Foundation::{BOOL, HANDLE};
use windows::Win32::System::Threading::IsProcessCritical;

const PROTECTED_PROCESS_NAMES: &[&str] = &[
    "system",
    "idle",
    "registry",
    "memory compression",
    "smss.exe",
    "csrss.exe",
    "wininit.exe",
    "services.exe",
    "lsass.exe",
    "winlogon.exe",
    "svchost.exe",
    "dwm.exe",
    "fontdrvhost.exe",
    "explorer.exe",
    "com.docker.backend.exe",
    "vpnkit.exe",
    "docker-proxy.exe",
    "vmmemwsl",
    "vmmem",
    "wslrelay.exe",
];

pub fn is_protected_process(pid: u32, name: &str) -> bool {
    if pid <= 4 || pid == std::process::id() {
        return true;
    }
    let lower = name.trim().to_ascii_lowercase();
    PROTECTED_PROCESS_NAMES.iter().any(|&p| p == lower)
}

pub fn is_process_critical(handle: HANDLE) -> bool {
    let mut critical = BOOL(0);
    unsafe {
        if IsProcessCritical(handle, &mut critical).is_ok() {
            critical.as_bool()
        } else {
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protects_critical_os_and_infra_processes() {
        let protected = [
            "lsass.exe",
            "CSRSS.EXE",
            "explorer.exe",
            "com.docker.backend.exe",
            "vpnkit.exe",
            "docker-proxy.exe",
            "vmmemWSL",
            "Vmmem",
            "wslrelay.exe",
        ];
        for name in protected {
            assert!(
                is_protected_process(1234, name),
                "expected {name} to be protected"
            );
        }
    }

    #[test]
    fn protects_kernel_and_current_pid() {
        assert!(is_protected_process(0, "anything.exe"));
        assert!(is_protected_process(4, "anything.exe"));
        assert!(is_protected_process(std::process::id(), "baretask.exe"));
    }

    #[test]
    fn allows_dev_processes() {
        assert!(!is_protected_process(99999, "node.exe"));
        assert!(!is_protected_process(99998, "python.exe"));
    }
}
