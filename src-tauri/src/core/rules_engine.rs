use std::sync::OnceLock;

use crate::models::ProcessCategory;

const FIXED_SYSTEM_PROCESSES: &[&str] = &[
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
    "sihost.exe",
    "taskhostw.exe",
    "ctfmon.exe",
    "searchhost.exe",
    "startmenuexperiencehost.exe",
    "runtimebroker.exe",
    "msmpeng.exe",
    "nissrv.exe",
    "securityhealthservice.exe",
    "audiodg.exe",
    "spoolsv.exe",
    "conhost.exe",
    "dllhost.exe",
    "wmiprvse.exe",
];

const DATABASE_PROCESSES: &[&str] = &[
    "postgres.exe",
    "mysqld.exe",
    "mariadbd.exe",
    "mongod.exe",
    "redis-server.exe",
    "memurai.exe",
    "sqlservr.exe",
    "clickhouse-server.exe",
];

const DOCKER_WSL_PROCESSES: &[&str] = &[
    "com.docker.backend.exe",
    "docker desktop.exe",
    "dockerd.exe",
    "vpnkit.exe",
    "docker-proxy.exe",
    "vmmemwsl",
    "vmmem",
    "wslrelay.exe",
    "wslhost.exe",
    "wslservice.exe",
    "wsl.exe",
];

const DEV_RUNTIME_PROCESSES: &[&str] = &[
    "node.exe",
    "bun.exe",
    "deno.exe",
    "python.exe",
    "python3.exe",
    "java.exe",
    "javaw.exe",
    "dotnet.exe",
    "ruby.exe",
    "go.exe",
    "cargo.exe",
    "rustc.exe",
    "rust-analyzer.exe",
    "esbuild.exe",
    "pwsh.exe",
    "powershell.exe",
    "cmd.exe",
    "code.exe",
    "idea64.exe",
    "rider64.exe",
    "devenv.exe",
];

const BROWSER_PROCESSES: &[&str] = &[
    "chrome.exe",
    "msedge.exe",
    "firefox.exe",
    "brave.exe",
    "opera.exe",
    "arc.exe",
    "vivaldi.exe",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProcessClassification {
    pub category: ProcessCategory,
    pub is_system: bool,
    pub access_limited: bool,
}

fn system_root_prefix() -> &'static str {
    static SYSTEM_ROOT: OnceLock<String> = OnceLock::new();
    SYSTEM_ROOT.get_or_init(|| {
        let raw = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
        normalize_system_root_prefix(&raw)
    })
}

fn normalize_system_root_prefix(system_root: &str) -> String {
    let cleaned = system_root
        .trim()
        .trim_start_matches(r"\\?\")
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_ascii_lowercase();
    format!("{cleaned}\\")
}

fn is_under_system_root(exe_path: &str, system_root_with_slash: &str) -> bool {
    let normalized = exe_path
        .trim()
        .trim_start_matches(r"\\?\")
        .replace('/', "\\")
        .to_ascii_lowercase();
    normalized.starts_with(system_root_with_slash)
}

pub fn classify_process_with_system_root(
    pid: u32,
    name: &str,
    exe_path: Option<&str>,
    extra_hidden_names: &[String],
    system_root: &str,
) -> ProcessClassification {
    let trimmed_name = name.trim();
    let lower_name = trimmed_name.to_ascii_lowercase();
    let access_limited = exe_path.is_none();

    // Step 1: User-configured extra hidden names.
    let extra_hidden = extra_hidden_names
        .iter()
        .any(|h| h.trim().eq_ignore_ascii_case(trimmed_name));

    // Step 2: Kernel PIDs and fixed OS system processes.
    if pid <= 4 || FIXED_SYSTEM_PROCESSES.contains(&lower_name.as_str()) {
        return ProcessClassification {
            category: ProcessCategory::System,
            is_system: true,
            access_limited,
        };
    }

    // Step 3: Explicit developer categories (evaluated BEFORE %SystemRoot%\).
    let dev_category = if DATABASE_PROCESSES.contains(&lower_name.as_str()) {
        Some(ProcessCategory::Databases)
    } else if DOCKER_WSL_PROCESSES.contains(&lower_name.as_str()) {
        Some(ProcessCategory::DockerWsl)
    } else if DEV_RUNTIME_PROCESSES.contains(&lower_name.as_str()) {
        Some(ProcessCategory::DevRuntimes)
    } else if BROWSER_PROCESSES.contains(&lower_name.as_str()) {
        Some(ProcessCategory::Browsers)
    } else {
        None
    };

    if let Some(category) = dev_category {
        return ProcessClassification {
            category,
            is_system: extra_hidden,
            access_limited,
        };
    }

    // Step 4: %SystemRoot%\ path check (mandatory trailing backslash).
    if let Some(path) = exe_path {
        let prefix = normalize_system_root_prefix(system_root);
        if is_under_system_root(path, &prefix) {
            return ProcessClassification {
                category: ProcessCategory::System,
                is_system: true,
                access_limited: false,
            };
        }
    }

    // Step 5: Fallback.
    ProcessClassification {
        category: ProcessCategory::Apps,
        is_system: extra_hidden,
        access_limited,
    }
}

/// Strict 5-step process categorization and `is_system` pipeline.
pub fn classify_process(
    pid: u32,
    name: &str,
    exe_path: Option<&str>,
    extra_hidden_names: &[String],
) -> ProcessClassification {
    classify_process_with_system_root(pid, name, exe_path, extra_hidden_names, system_root_prefix())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_dev_categories_take_priority_over_system_root() {
        let wsl = classify_process_with_system_root(
            1200,
            "wsl.exe",
            Some(r"C:\Windows\System32\wsl.exe"),
            &[],
            r"C:\Windows",
        );
        assert_eq!(wsl.category, ProcessCategory::DockerWsl);
        assert!(!wsl.is_system);

        let cmd = classify_process_with_system_root(
            1201,
            "CMD.EXE",
            Some(r"C:\Windows\System32\cmd.exe"),
            &[],
            r"C:\Windows",
        );
        assert_eq!(cmd.category, ProcessCategory::DevRuntimes);
        assert!(!cmd.is_system);
    }

    #[test]
    fn system_root_check_requires_trailing_backslash() {
        let windows_app = classify_process_with_system_root(
            2000,
            "MyStoreApp.exe",
            Some(r"C:\WindowsApps\MyStoreApp\MyStoreApp.exe"),
            &[],
            r"C:\Windows",
        );
        assert_eq!(windows_app.category, ProcessCategory::Apps);
        assert!(!windows_app.is_system);

        let under_windows = classify_process_with_system_root(
            2001,
            "notepad.exe",
            Some(r"C:\Windows\System32\notepad.exe"),
            &[],
            r"C:\Windows",
        );
        assert_eq!(under_windows.category, ProcessCategory::System);
        assert!(under_windows.is_system);
    }

    #[test]
    fn handles_missing_exe_path_for_kernel_vs_normal_process() {
        let kernel = classify_process_with_system_root(4, "System", None, &[], r"C:\Windows");
        assert_eq!(kernel.category, ProcessCategory::System);
        assert!(kernel.is_system);

        let limited =
            classify_process_with_system_root(5555, "ElevatedTool.exe", None, &[], r"C:\Windows");
        assert_eq!(limited.category, ProcessCategory::Apps);
        assert!(!limited.is_system);
        assert!(limited.access_limited);
    }

    #[test]
    fn applies_extra_hidden_names_without_changing_category() {
        let extra = vec!["msedge.exe".to_string()];
        let edge = classify_process_with_system_root(
            3000,
            "MSEdge.exe",
            Some(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
            &extra,
            r"C:\Windows",
        );
        assert_eq!(edge.category, ProcessCategory::Browsers);
        assert!(edge.is_system);
    }
}
