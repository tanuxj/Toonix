//! Native file dialogs, opened from Rust so the WebView needs no dialog permission.
//! The paths returned were chosen by the user in an OS dialog.

use std::path::PathBuf;

use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

use crate::error::{AppError, AppResult};

#[tauri::command]
pub async fn pick_folder(
    app: AppHandle,
    title: String,
    start_dir: Option<String>,
) -> AppResult<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = app.dialog().file().set_title(title);
        if let Some(window) = app.get_webview_window("main") {
            dialog = dialog.set_parent(&window);
        }
        if let Some(dir) = start_dir.map(PathBuf::from).filter(|d| d.is_dir()) {
            dialog = dialog.set_directory(dir);
        }
        match dialog.blocking_pick_folder() {
            None => Ok(None),
            Some(path) => path
                .into_path()
                .map(|p| Some(p.display().to_string()))
                .map_err(|e| AppError::Unavailable(format!("Unsupported folder: {e}"))),
        }
    })
    .await
    .map_err(|e| AppError::Unavailable(e.to_string()))?
}

/// Extensions offered by the import dialog. The content is still checked on import (see `assets`).
const IMPORT_EXTENSIONS: [&str; 15] = [
    "png", "jpg", "jpeg", "gif", "webp", "svg", "wav", "mp3", "ogg", "flac", "ttf", "otf", "woff",
    "woff2", "jfif",
];

#[tauri::command]
pub async fn pick_asset_files(app: AppHandle, title: String) -> AppResult<Vec<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = app
            .dialog()
            .file()
            .set_title(title)
            .add_filter("Images, SVG, audio and fonts", &IMPORT_EXTENSIONS)
            .add_filter("Images", &["png", "jpg", "jpeg", "jfif", "gif", "webp"])
            .add_filter("SVG", &["svg"])
            .add_filter("Audio", &["wav", "mp3", "ogg", "flac"])
            .add_filter("Fonts", &["ttf", "otf", "woff", "woff2"]);
        if let Some(window) = app.get_webview_window("main") {
            dialog = dialog.set_parent(&window);
        }
        Ok(dialog
            .blocking_pick_files()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|p| p.into_path().ok())
            .map(|p| p.display().to_string())
            .collect())
    })
    .await
    .map_err(|e| AppError::Unavailable(e.to_string()))?
}
