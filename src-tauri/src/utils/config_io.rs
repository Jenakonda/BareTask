use std::ffi::OsStr;
use std::fs;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};

use windows::core::PCWSTR;
use windows::Win32::Storage::FileSystem::{
    MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
};

use crate::error::{AppError, AppResult};
use crate::models::AppConfig;

pub fn config_path() -> AppResult<PathBuf> {
    let base = dirs::config_dir()
        .ok_or_else(|| AppError::io_error("Failed to resolve user config directory (%APPDATA%)"))?;
    Ok(base.join("BareTask").join("config.toml"))
}

pub fn load_config() -> AppConfig {
    match config_path() {
        Ok(path) => load_config_from(&path),
        Err(_) => AppConfig::default(),
    }
}

pub fn load_config_from(path: &Path) -> AppConfig {
    let Ok(raw) = fs::read_to_string(path) else {
        return AppConfig::default();
    };
    match toml::from_str::<AppConfig>(&raw) {
        Ok(cfg) => cfg.normalize(),
        Err(_) => {
            let backup_path = path.with_file_name("config.toml.bak");
            let _ = fs::copy(path, backup_path);
            AppConfig::default()
        }
    }
}

pub fn save_config(cfg: &AppConfig) -> AppResult<AppConfig> {
    let path = config_path()?;
    save_config_to(&path, cfg)
}

pub fn save_config_to(path: &Path, cfg: &AppConfig) -> AppResult<AppConfig> {
    let normalized = cfg.clone().normalize();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let serialized = toml::to_string_pretty(&normalized)
        .map_err(|e| AppError::io_error(format!("Failed to serialize config: {e}")))?;

    let tmp_path = path.with_file_name(format!("config.toml.{}.tmp", std::process::id()));
    fs::write(&tmp_path, serialized)?;
    atomic_replace(&tmp_path, path)?;
    Ok(normalized)
}

fn to_wide_null(s: &OsStr) -> Vec<u16> {
    s.encode_wide().chain(std::iter::once(0)).collect()
}

fn atomic_replace(src: &Path, dst: &Path) -> AppResult<()> {
    let src_w = to_wide_null(src.as_os_str());
    let dst_w = to_wide_null(dst.as_os_str());
    unsafe {
        MoveFileExW(
            PCWSTR(src_w.as_ptr()),
            PCWSTR(dst_w.as_ptr()),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
        .map_err(|e| AppError::io_error(format!("Atomic config replace failed: {e}")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("baretask_cfg_test_{label}_{nanos}"))
    }

    #[test]
    fn returns_default_when_missing() {
        let dir = unique_temp_dir("missing");
        let cfg = load_config_from(&dir.join("config.toml"));
        assert_eq!(cfg, AppConfig::default());
    }

    #[test]
    fn clamps_poll_interval_and_atomic_overwrite_works() {
        let dir = unique_temp_dir("clamp");
        let path = dir.join("config.toml");

        let input = AppConfig {
            poll_interval_ms: 200,
            hide_system_by_default: false,
            global_shortcut: "Ctrl+Shift+B".to_string(),
            extra_hidden_names: vec!["msedge.exe".to_string()],
            ..AppConfig::default()
        };
        let saved = save_config_to(&path, &input).expect("save should succeed");
        assert_eq!(saved.poll_interval_ms, 1000);

        let loaded = load_config_from(&path);
        assert_eq!(loaded, saved);

        let input2 = AppConfig {
            poll_interval_ms: 99999,
            ..saved
        };
        let saved2 = save_config_to(&path, &input2).expect("overwrite should succeed");
        assert_eq!(saved2.poll_interval_ms, 5000);
        assert_eq!(load_config_from(&path).poll_interval_ms, 5000);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn backs_up_invalid_toml() {
        let dir = unique_temp_dir("corrupt");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.toml");
        fs::write(&path, "not valid = [ toml").unwrap();

        let loaded = load_config_from(&path);
        assert_eq!(loaded, AppConfig::default());
        assert!(dir.join("config.toml.bak").exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
