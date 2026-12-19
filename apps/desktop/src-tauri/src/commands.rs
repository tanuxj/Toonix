//! Tauri commands exposed to the frontend.
//!
//! Phase 0 has one: `app_info`, which proves the React <-> Rust bridge and reports facts later phases
//! build on (where app data and projects live). Each later subsystem gets its own module
//! (`project`, `assets`, `secrets`, `export`, `ai`) and registers its commands in `lib.rs`.

use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};

use crate::error::{AppError, AppResult};

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: String,
    pub version: String,
    pub tauri_version: String,
    pub os: String,
    pub arch: String,
    pub debug: bool,
    /// Per-user app data folder (settings, recent-projects index, caches). Not created here.
    pub app_data_dir: String,
    /// Where new projects go by default: `Documents/Toonix`. Not created here.
    pub default_projects_dir: String,
}

pub fn build_app_info<R: Runtime>(app: &AppHandle<R>) -> AppResult<AppInfo> {
    let paths = app.path();
    let app_data_dir = paths
        .app_data_dir()
        .map_err(|e| AppError::Unavailable(format!("App data folder unavailable: {e}")))?;
    let documents = paths
        .document_dir()
        .map_err(|e| AppError::Unavailable(format!("Documents folder unavailable: {e}")))?;
    let package = app.package_info();
    Ok(AppInfo {
        name: package.name.clone(),
        version: package.version.to_string(),
        tauri_version: tauri::VERSION.to_string(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        debug: cfg!(debug_assertions),
        app_data_dir: app_data_dir.display().to_string(),
        default_projects_dir: documents.join("Toonix").display().to_string(),
    })
}

#[tauri::command]
pub fn app_info(app: AppHandle) -> AppResult<AppInfo> {
    build_app_info(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_package_and_platform() {
        let app = tauri::test::mock_app();
        let info = build_app_info(app.handle()).expect("app info");
        assert_eq!(info.os, std::env::consts::OS);
        assert_eq!(info.arch, std::env::consts::ARCH);
        assert_eq!(info.tauri_version, tauri::VERSION);
        assert!(info.default_projects_dir.ends_with("Toonix"));
        assert!(!info.app_data_dir.is_empty());
    }

    #[test]
    fn serializes_with_camel_case_keys() {
        let app = tauri::test::mock_app();
        let json = serde_json::to_value(build_app_info(app.handle()).unwrap()).unwrap();
        for key in ["tauriVersion", "appDataDir", "defaultProjectsDir"] {
            assert!(json.get(key).is_some(), "missing {key}");
        }
    }
}
