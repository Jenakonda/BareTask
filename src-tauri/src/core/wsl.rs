use std::process::Stdio;
use std::sync::LazyLock;
use std::time::Duration;

use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};
use tokio::process::Command;
use tokio::sync::Mutex;

use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::{WslAction, WslDistroInfo, WslDistroState};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const LIST_TIMEOUT: Duration = Duration::from_secs(3);
const ACTION_TIMEOUT: Duration = Duration::from_secs(15);
const DOCKER_DESKTOP_STOP_TIMEOUT: Duration = Duration::from_secs(6);
const MAX_DISTRO_NAME_LEN: usize = 128;

const DOCKER_DESKTOP_SUPERVISORS: &[&str] = &[
    "docker desktop.exe",
    "com.docker.backend.exe",
];

const DOCKER_DESKTOP_PROCESS_NAMES: &[&str] = &[
    "docker desktop.exe",
    "com.docker.backend.exe",
    "com.docker.build.exe",
    "com.docker.dev-envs.exe",
    "com.docker.extensions.exe",
    "docker-agent.exe",
    "vpnkit.exe",
    "docker-proxy.exe",
];

static LIST_SINGLE_FLIGHT: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

pub fn validate_distro_name(name: &str) -> AppResult<()> {
    if name.is_empty() || name.len() > MAX_DISTRO_NAME_LEN {
        return Err(AppError::invalid_input(format!(
            "Invalid WSL distro name length (must be 1..={MAX_DISTRO_NAME_LEN})"
        )));
    }
    if name.starts_with('-') {
        return Err(AppError::invalid_input(
            "WSL distro name must not start with '-'",
        ));
    }
    if name.trim().is_empty() {
        return Err(AppError::invalid_input(
            "WSL distro name must not be blank",
        ));
    }
    if !name
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b' '))
    {
        return Err(AppError::invalid_input(
            "WSL distro name contains disallowed characters",
        ));
    }
    Ok(())
}

pub fn decode_wsl_output(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }

    // UTF-16LE BOM
    if bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE {
        return decode_utf16le(&bytes[2..]);
    }
    // UTF-16BE BOM
    if bytes.len() >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF {
        return decode_utf16be(&bytes[2..]);
    }
    // UTF-8 BOM
    if bytes.len() >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF {
        return String::from_utf8_lossy(&bytes[3..]).replace('\0', "");
    }

    // Heuristic for BOM-less UTF-16LE (common on older Windows 10 wsl.exe builds)
    if bytes.len() >= 2 && bytes.len() % 2 == 0 {
        let odd_nuls = bytes
            .iter()
            .skip(1)
            .step_by(2)
            .filter(|&&b| b == 0)
            .count();
        let pairs = bytes.len() / 2;
        if odd_nuls > 0 && odd_nuls * 4 >= pairs {
            return decode_utf16le(bytes);
        }
    }

    let text = String::from_utf8_lossy(bytes);
    text.trim_start_matches('\u{feff}').replace('\0', "")
}

fn decode_utf16le(bytes: &[u8]) -> String {
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
        .collect();
    String::from_utf16_lossy(&units)
        .trim_start_matches('\u{feff}')
        .replace('\0', "")
}

fn decode_utf16be(bytes: &[u8]) -> String {
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|chunk| u16::from_be_bytes([chunk[0], chunk[1]]))
        .collect();
    String::from_utf16_lossy(&units)
        .trim_start_matches('\u{feff}')
        .replace('\0', "")
}

fn parse_distro_state(raw: &str) -> WslDistroState {
    match raw.to_ascii_lowercase().as_str() {
        "running" => WslDistroState::Running,
        "stopped" => WslDistroState::Stopped,
        "installing" => WslDistroState::Installing,
        _ => WslDistroState::Unknown,
    }
}

pub fn parse_wsl_list_verbose(output: &str) -> Vec<WslDistroInfo> {
    let mut distros = Vec::new();

    for raw_line in output.lines() {
        let line = raw_line.trim_end();
        if line.trim().is_empty() {
            continue;
        }

        let trimmed_start = line.trim_start();
        let (is_default, after_marker) = if let Some(rest) = trimmed_start.strip_prefix('*') {
            (true, rest.trim_start())
        } else {
            (false, trimmed_start)
        };

        // Parse from the right so distro names containing spaces remain intact:
        // "<name>   <state>   <version>"
        let Some((before_version, version_str)) = after_marker.rsplit_once(char::is_whitespace)
        else {
            continue;
        };
        let Ok(version) = version_str.trim().parse::<u8>() else {
            // Skips header line ("NAME STATE VERSION") or informational messages.
            continue;
        };

        let before_version = before_version.trim_end();
        let Some((name_part, state_str)) = before_version.rsplit_once(char::is_whitespace) else {
            continue;
        };

        let name = name_part.trim();
        if name.is_empty() {
            continue;
        }

        distros.push(WslDistroInfo {
            name: name.to_string(),
            state: parse_distro_state(state_str.trim()),
            version,
            is_default,
        });
    }

    distros
}

async fn run_wsl_command(args: &[&str], timeout: Duration) -> AppResult<String> {
    let mut cmd = Command::new("wsl.exe");
    cmd.args(args)
        .env("WSL_UTF8", "1")
        .creation_flags(CREATE_NO_WINDOW)
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let child = cmd.spawn().map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            AppError::new(ErrorCode::WslUnavailable, "wsl.exe is not installed")
        } else {
            AppError::new(
                ErrorCode::WslUnavailable,
                format!("Failed to launch wsl.exe: {err}"),
            )
        }
    })?;

    let output = tokio::time::timeout(timeout, child.wait_with_output())
        .await
        .map_err(|_| {
            AppError::new(
                ErrorCode::WslUnavailable,
                format!("wsl.exe {:?} timed out after {}s", args, timeout.as_secs()),
            )
        })?
        .map_err(|err| {
            AppError::new(
                ErrorCode::WslUnavailable,
                format!("Failed waiting for wsl.exe: {err}"),
            )
        })?;

    let stdout = decode_wsl_output(&output.stdout);
    if output.status.success() {
        return Ok(stdout);
    }

    let stderr = decode_wsl_output(&output.stderr);
    let detail = if !stderr.trim().is_empty() {
        stderr.trim().to_string()
    } else if !stdout.trim().is_empty() {
        stdout.trim().to_string()
    } else {
        format!("wsl.exe exited with status {}", output.status)
    };

    Err(AppError::new(ErrorCode::WslUnavailable, detail))
}

pub async fn list_distros() -> AppResult<Vec<WslDistroInfo>> {
    let _guard = LIST_SINGLE_FLIGHT.lock().await;
    let stdout = run_wsl_command(&["--list", "--verbose"], LIST_TIMEOUT).await?;
    Ok(parse_wsl_list_verbose(&stdout))
}

fn is_docker_desktop_running() -> bool {
    let mut sys = System::new();
    sys.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing(),
    );
    sys.processes().values().any(|p| {
        let lower = p.name().to_string_lossy().to_ascii_lowercase();
        DOCKER_DESKTOP_PROCESS_NAMES.contains(&lower.as_str())
    })
}

fn terminate_remaining_docker_desktop_processes() {
    let mut sys = System::new();
    sys.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing(),
    );

    let mut target_pids = std::collections::HashSet::new();
    let mut supervisor_pids = Vec::new();
    let mut other_pids = Vec::new();

    for (pid, proc_item) in sys.processes() {
        let lower = proc_item.name().to_string_lossy().to_ascii_lowercase();
        if DOCKER_DESKTOP_SUPERVISORS.contains(&lower.as_str()) {
            supervisor_pids.push(*pid);
            target_pids.insert(*pid);
        } else if DOCKER_DESKTOP_PROCESS_NAMES.contains(&lower.as_str()) {
            other_pids.push(*pid);
            target_pids.insert(*pid);
        }
    }

    // Collect any descendant processes (e.g. Electron renderer/GPU children of Docker Desktop)
    let mut added = true;
    while added {
        added = false;
        for (pid, proc_item) in sys.processes() {
            if !target_pids.contains(pid) {
                if let Some(parent) = proc_item.parent() {
                    if target_pids.contains(&parent) {
                        target_pids.insert(*pid);
                        other_pids.push(*pid);
                        added = true;
                    }
                }
            }
        }
    }

    // Terminate supervisors top-down first so they do not respawn backend workers
    for pid in supervisor_pids {
        if let Some(proc_item) = sys.process(pid) {
            let _ = proc_item.kill();
        }
    }
    for pid in other_pids {
        if let Some(proc_item) = sys.process(pid) {
            let _ = proc_item.kill();
        }
    }
}

async fn shutdown_docker_desktop_if_running() {
    let running = tokio::task::spawn_blocking(is_docker_desktop_running)
        .await
        .unwrap_or(false);
    if !running {
        return;
    }

    // 1. Attempt graceful engine stop first so containers/volumes flush cleanly.
    let mut cmd = Command::new("docker.exe");
    cmd.args(["desktop", "stop"])
        .creation_flags(CREATE_NO_WINDOW)
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    if let Ok(mut child) = cmd.spawn() {
        let _ = tokio::time::timeout(DOCKER_DESKTOP_STOP_TIMEOUT, child.wait()).await;
    }

    // 2. Always close Docker Desktop UI & backend processes top-down so the GUI
    // never stays stuck on "Turning off the Docker Engine..." after `wsl --shutdown`.
    for _ in 0..5 {
        let still_running = tokio::task::spawn_blocking(is_docker_desktop_running)
            .await
            .unwrap_or(false);
        if !still_running {
            return;
        }
        let _ = tokio::task::spawn_blocking(terminate_remaining_docker_desktop_processes).await;
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
}

fn is_docker_desktop_distro(distro: &str) -> bool {
    let lower = distro.trim().to_ascii_lowercase();
    lower == "docker-desktop" || lower == "docker-desktop-data"
}

pub async fn execute_wsl_action(action: WslAction, distro: Option<String>) -> AppResult<()> {
    match action {
        WslAction::Shutdown => {
            shutdown_docker_desktop_if_running().await;
            let _ = run_wsl_command(&["--shutdown"], ACTION_TIMEOUT).await?;
            Ok(())
        }
        WslAction::Terminate => {
            let distro_name = distro
                .as_deref()
                .ok_or_else(|| AppError::invalid_input("Distro name is required for terminate"))?;
            validate_distro_name(distro_name)?;
            if is_docker_desktop_distro(distro_name) {
                shutdown_docker_desktop_if_running().await;
            }
            let _ = run_wsl_command(&["--terminate", distro_name], ACTION_TIMEOUT).await?;
            Ok(())
        }
    }
}

pub async fn shutdown_wsl() -> AppResult<()> {
    execute_wsl_action(WslAction::Shutdown, None).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encode_utf16le(s: &str, with_bom: bool) -> Vec<u8> {
        let mut out = Vec::new();
        if with_bom {
            out.extend_from_slice(&[0xFF, 0xFE]);
        }
        for unit in s.encode_utf16() {
            out.extend_from_slice(&unit.to_le_bytes());
        }
        out
    }

    #[test]
    fn parses_utf8_wsl_list_verbose() {
        let sample = "\
  NAME                   STATE           VERSION\r\n\
* Ubuntu-22.04           Running         2\r\n\
  docker-desktop         Stopped         2\r\n\
  Ubuntu 24.04 LTS       Installing      2\r\n\
  LegacyDistro           Stopped         1\r\n";

        let decoded = decode_wsl_output(sample.as_bytes());
        let distros = parse_wsl_list_verbose(&decoded);

        assert_eq!(distros.len(), 4);

        assert_eq!(distros[0].name, "Ubuntu-22.04");
        assert_eq!(distros[0].state, WslDistroState::Running);
        assert_eq!(distros[0].version, 2);
        assert!(distros[0].is_default);

        assert_eq!(distros[1].name, "docker-desktop");
        assert_eq!(distros[1].state, WslDistroState::Stopped);
        assert_eq!(distros[1].version, 2);
        assert!(!distros[1].is_default);

        assert_eq!(distros[2].name, "Ubuntu 24.04 LTS");
        assert_eq!(distros[2].state, WslDistroState::Installing);
        assert_eq!(distros[2].version, 2);
        assert!(!distros[2].is_default);

        assert_eq!(distros[3].name, "LegacyDistro");
        assert_eq!(distros[3].state, WslDistroState::Stopped);
        assert_eq!(distros[3].version, 1);
        assert!(!distros[3].is_default);
    }

    #[test]
    fn parses_utf16le_with_and_without_bom() {
        let sample = "  NAME            STATE           VERSION\r\n* Debian GNU      Running         2\r\n  Alpine_3.19     UnknownState    2\r\n";

        for with_bom in [true, false] {
            let bytes = encode_utf16le(sample, with_bom);
            let decoded = decode_wsl_output(&bytes);
            let distros = parse_wsl_list_verbose(&decoded);

            assert_eq!(distros.len(), 2, "with_bom={with_bom}");
            assert_eq!(distros[0].name, "Debian GNU");
            assert_eq!(distros[0].state, WslDistroState::Running);
            assert_eq!(distros[0].version, 2);
            assert!(distros[0].is_default);

            assert_eq!(distros[1].name, "Alpine_3.19");
            assert_eq!(distros[1].state, WslDistroState::Unknown);
            assert_eq!(distros[1].version, 2);
            assert!(!distros[1].is_default);
        }
    }

    #[test]
    fn parses_empty_or_no_distro_message() {
        let msg = "Windows Subsystem for Linux has no installed distributions.\r\n";
        assert!(parse_wsl_list_verbose(msg).is_empty());
        assert!(parse_wsl_list_verbose("").is_empty());
    }

    #[test]
    fn validates_distro_names() {
        assert!(validate_distro_name("Ubuntu-22.04").is_ok());
        assert!(validate_distro_name("Ubuntu 24.04 LTS").is_ok());
        assert!(validate_distro_name("docker_desktop.v2").is_ok());
        assert!(validate_distro_name(&"a".repeat(128)).is_ok());

        assert!(validate_distro_name("").is_err());
        assert!(validate_distro_name("   ").is_err());
        assert!(validate_distro_name(&"a".repeat(129)).is_err());
        assert!(validate_distro_name("-Ubuntu").is_err());
        assert!(validate_distro_name("--shutdown").is_err());
        assert!(validate_distro_name("Ubuntu;whoami").is_err());
        assert!(validate_distro_name("Ubuntu&calc").is_err());
        assert!(validate_distro_name("Ubuntu/22").is_err());
        assert!(validate_distro_name("Ubuntu\\22").is_err());
        assert!(validate_distro_name("Ubuntu\"22").is_err());
    }
}
