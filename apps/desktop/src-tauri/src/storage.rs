//! Safety nets around `project.json`: rotating backups, autosave + crash recovery, named versions and
//! the clean-up of asset files nothing refers to any more.
//!
//! File naming carries the time (`<prefix>-<unix millis>.json`), so listing and pruning never depend on
//! filesystem timestamps, which copies and sync tools rewrite.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::fsutil::atomic_write;
use crate::project::{check_document, resolve_project_dir, PROJECT_FILE};

pub const BACKUPS_DIR: &str = "backups";
pub const AUTOSAVES_DIR: &str = "autosaves";
pub const VERSIONS_DIR: &str = "versions";
/// Backups kept per project; older ones are deleted.
pub const MAX_BACKUPS: usize = 10;
/// At most one backup per this interval, so frequent Ctrl+S does not push useful backups out.
pub const BACKUP_INTERVAL_MS: u64 = 5 * 60 * 1000;
pub const MAX_AUTOSAVES: usize = 3;
pub const MAX_VERSIONS: usize = 100;
const VERSION_FORMAT: &str = "toonix-version";

pub fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// `<prefix>-<millis>.json` files in `dir`, newest first.
fn stamped_files(dir: &Path, prefix: &str) -> Vec<(u64, PathBuf)> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut files: Vec<(u64, PathBuf)> = entries
        .filter_map(Result::ok)
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let stamp = name
                .strip_prefix(prefix)?
                .strip_prefix('-')?
                .strip_suffix(".json")?
                .parse::<u64>()
                .ok()?;
            e.file_type().ok()?.is_file().then(|| (stamp, e.path()))
        })
        .collect();
    files.sort_by_key(|f| std::cmp::Reverse(f.0));
    files
}

fn prune(dir: &Path, prefix: &str, keep: usize) {
    for (_, path) in stamped_files(dir, prefix).into_iter().skip(keep) {
        let _ = fs::remove_file(path);
    }
}

/// Writes a new stamped file, bumping the stamp if two writes land in the same millisecond.
fn write_stamped(dir: &Path, prefix: &str, now: u64, bytes: &[u8]) -> AppResult<(u64, PathBuf)> {
    fs::create_dir_all(dir).map_err(|e| AppError::io("Could not create a project folder", e))?;
    let mut stamp = now;
    let newest = stamped_files(dir, prefix).first().map(|f| f.0);
    if let Some(newest) = newest {
        stamp = stamp.max(newest + 1);
    }
    let path = dir.join(format!("{prefix}-{stamp}.json"));
    atomic_write(&path, bytes)?;
    Ok((stamp, path))
}

// ------------------------------------------------------------------------------------- Backups

/// Copies the current project.json into `backups/` unless a backup was made in the last interval.
/// Called before every save. Returns whether a backup was written.
pub fn backup_before_save(dir: &Path, now: u64) -> AppResult<bool> {
    let current = dir.join(PROJECT_FILE);
    if !current.is_file() {
        return Ok(false);
    }
    let backups = dir.join(BACKUPS_DIR);
    if let Some((newest, _)) = stamped_files(&backups, "project").first() {
        if now.saturating_sub(*newest) < BACKUP_INTERVAL_MS {
            return Ok(false);
        }
    }
    let bytes =
        fs::read(&current).map_err(|e| AppError::io("Could not back up project.json", e))?;
    write_stamped(&backups, "project", now, &bytes)?;
    prune(&backups, "project", MAX_BACKUPS);
    Ok(true)
}

// ----------------------------------------------------------------------------- Autosave/recovery

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Recovery {
    /// When the autosave was written (unix millis).
    pub saved_at: u64,
    pub document: String,
}

pub fn autosave(dir: &Path, document: &str, now: u64) -> AppResult<u64> {
    check_document(document)?;
    let (stamp, _) = write_stamped(
        &dir.join(AUTOSAVES_DIR),
        "autosave",
        now,
        document.as_bytes(),
    )?;
    prune(&dir.join(AUTOSAVES_DIR), "autosave", MAX_AUTOSAVES);
    Ok(stamp)
}

/// Autosaves only exist while there is unsaved work: saving or discarding removes them. So an
/// autosave found when a project opens means the last session ended without saving.
pub fn discard_autosaves(dir: &Path) {
    for (_, path) in stamped_files(&dir.join(AUTOSAVES_DIR), "autosave") {
        let _ = fs::remove_file(path);
    }
}

/// The newest readable autosave, if any. Unreadable or non-project files are skipped, not fatal.
pub fn find_recovery(dir: &Path) -> Option<Recovery> {
    stamped_files(&dir.join(AUTOSAVES_DIR), "autosave")
        .into_iter()
        .find_map(|(stamp, path)| {
            let document = fs::read_to_string(path).ok()?;
            check_document(&document).ok()?;
            Some(Recovery {
                saved_at: stamp,
                document,
            })
        })
}

// ------------------------------------------------------------------------------------ History

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VersionFile {
    format: String,
    name: String,
    created_at: u64,
    document: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VersionHeader {
    format: String,
    name: String,
}

#[derive(Debug, Serialize, PartialEq, Eq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    /// File name; pass back to read or delete.
    pub id: String,
    /// "version" (named by the user) or "backup" (automatic).
    pub kind: &'static str,
    pub name: Option<String>,
    pub saved_at: u64,
    pub bytes: u64,
}

pub fn create_version(dir: &Path, name: &str, document: &str, now: u64) -> AppResult<HistoryEntry> {
    check_document(document)?;
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 120 {
        return Err(AppError::InvalidInput(
            "Give the version a name of up to 120 characters.".into(),
        ));
    }
    let versions = dir.join(VERSIONS_DIR);
    if stamped_files(&versions, "version").len() >= MAX_VERSIONS {
        return Err(AppError::InvalidInput(format!(
            "A project can keep {MAX_VERSIONS} versions. Delete some old ones first."
        )));
    }
    let file = VersionFile {
        format: VERSION_FORMAT.into(),
        name: name.into(),
        created_at: now,
        document: document.into(),
    };
    let bytes = serde_json::to_vec(&file).map_err(|e| AppError::Unavailable(e.to_string()))?;
    let (stamp, path) = write_stamped(&versions, "version", now, &bytes)?;
    Ok(HistoryEntry {
        id: file_name(&path),
        kind: "version",
        name: Some(file.name),
        saved_at: stamp,
        bytes: bytes.len() as u64,
    })
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// Named versions and automatic backups, newest first.
pub fn list_history(dir: &Path) -> Vec<HistoryEntry> {
    let mut entries = Vec::new();
    for (stamp, path) in stamped_files(&dir.join(VERSIONS_DIR), "version") {
        let Ok(text) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(header) = serde_json::from_str::<VersionHeader>(&text) else {
            continue;
        };
        if header.format != VERSION_FORMAT {
            continue;
        }
        entries.push(HistoryEntry {
            id: file_name(&path),
            kind: "version",
            name: Some(header.name),
            saved_at: stamp,
            bytes: text.len() as u64,
        });
    }
    for (stamp, path) in stamped_files(&dir.join(BACKUPS_DIR), "project") {
        let bytes = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        entries.push(HistoryEntry {
            id: file_name(&path),
            kind: "backup",
            name: None,
            saved_at: stamp,
            bytes,
        });
    }
    entries.sort_by_key(|e| std::cmp::Reverse(e.saved_at));
    entries
}

/// Maps an id from `list_history` back to its file. Anything that is not exactly such a file name
/// (separators, `..`, other prefixes) is refused, so ids cannot point outside the history folders.
fn history_path(dir: &Path, id: &str) -> AppResult<(PathBuf, &'static str)> {
    let valid = |prefix: &str| {
        id.strip_prefix(prefix)
            .and_then(|r| r.strip_suffix(".json"))
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
    };
    let (folder, kind) = if valid("version-") {
        (VERSIONS_DIR, "version")
    } else if valid("project-") {
        (BACKUPS_DIR, "backup")
    } else {
        return Err(AppError::InvalidInput("Unknown history entry.".into()));
    };
    let path = dir.join(folder).join(id);
    if !path.is_file() {
        return Err(AppError::NotFound(
            "That version is no longer in the project folder.".into(),
        ));
    }
    Ok((path, kind))
}

pub fn read_history(dir: &Path, id: &str) -> AppResult<String> {
    let (path, kind) = history_path(dir, id)?;
    let text =
        fs::read_to_string(&path).map_err(|e| AppError::io("Could not read the version", e))?;
    let document = if kind == "version" {
        let file: VersionFile = serde_json::from_str(&text)
            .map_err(|_| AppError::InvalidInput("The version file is damaged.".into()))?;
        file.document
    } else {
        text
    };
    check_document(&document)?;
    Ok(document)
}

pub fn delete_version(dir: &Path, id: &str) -> AppResult<()> {
    let (path, kind) = history_path(dir, id)?;
    if kind != "version" {
        return Err(AppError::InvalidInput(
            "Automatic backups are removed by Toonix itself.".into(),
        ));
    }
    fs::remove_file(path).map_err(|e| AppError::io("Could not delete the version", e))
}

// ------------------------------------------------------------------------------ Asset clean-up

#[derive(Debug, Serialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct CleanupReport {
    pub files: u32,
    pub bytes: u64,
}

/// Asset folders scanned by the clean-up. Everything else in the project folder is left alone.
const ASSET_FOLDERS: [&str; 5] = [
    "assets/images",
    "assets/svg",
    "assets/audio",
    "assets/fonts",
    "assets/generated",
];

/// Adds every `assets.*.file` path of a project document (JSON text) to `into`.
fn collect_asset_files(document: &str, into: &mut HashSet<String>) {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(document) else {
        return;
    };
    if let Some(assets) = value.get("assets").and_then(|a| a.as_object()) {
        for asset in assets.values() {
            if let Some(file) = asset.get("file").and_then(|f| f.as_str()) {
                into.insert(file.to_string());
            }
        }
    }
}

/// Finds (and with `apply`, deletes) asset files that no document refers to: not the open document
/// (`referenced`), not project.json, and not any autosave, backup or version, so restoring an old
/// version never meets a missing file.
pub fn cleanup_assets(dir: &Path, referenced: &[String], apply: bool) -> AppResult<CleanupReport> {
    let mut keep: HashSet<String> = referenced.iter().cloned().collect();
    if let Ok(text) = fs::read_to_string(dir.join(PROJECT_FILE)) {
        collect_asset_files(&text, &mut keep);
    }
    for (folder, prefix) in [(AUTOSAVES_DIR, "autosave"), (BACKUPS_DIR, "project")] {
        for (_, path) in stamped_files(&dir.join(folder), prefix) {
            if let Ok(text) = fs::read_to_string(path) {
                collect_asset_files(&text, &mut keep);
            }
        }
    }
    for (_, path) in stamped_files(&dir.join(VERSIONS_DIR), "version") {
        if let Some(file) = fs::read_to_string(path)
            .ok()
            .and_then(|t| serde_json::from_str::<VersionFile>(&t).ok())
        {
            collect_asset_files(&file.document, &mut keep);
        }
    }

    let mut report = CleanupReport::default();
    for folder in ASSET_FOLDERS {
        let Ok(entries) = fs::read_dir(dir.join(folder)) else {
            continue;
        };
        for entry in entries.filter_map(Result::ok) {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if !kind.is_file() {
                continue;
            }
            let rel = format!("{folder}/{}", entry.file_name().to_string_lossy());
            if keep.contains(&rel) {
                continue;
            }
            report.files += 1;
            report.bytes += entry.metadata().map(|m| m.len()).unwrap_or(0);
            if apply {
                fs::remove_file(entry.path())
                    .map_err(|e| AppError::io("Could not delete an unused file", e))?;
            }
        }
    }
    Ok(report)
}

// ----------------------------------------------------------------------------------- Commands

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| AppError::Unavailable(e.to_string()))?
}

#[tauri::command]
pub async fn project_autosave(path: String, document: String) -> AppResult<u64> {
    blocking(move || {
        autosave(
            &resolve_project_dir(Path::new(&path))?,
            &document,
            now_millis(),
        )
    })
    .await
}

#[tauri::command]
pub async fn project_discard_autosaves(path: String) -> AppResult<()> {
    blocking(move || {
        discard_autosaves(&resolve_project_dir(Path::new(&path))?);
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn history_list(path: String) -> AppResult<Vec<HistoryEntry>> {
    blocking(move || Ok(list_history(&resolve_project_dir(Path::new(&path))?))).await
}

#[tauri::command]
pub async fn history_read(path: String, id: String) -> AppResult<String> {
    blocking(move || read_history(&resolve_project_dir(Path::new(&path))?, &id)).await
}

#[tauri::command]
pub async fn version_create(
    path: String,
    name: String,
    document: String,
) -> AppResult<HistoryEntry> {
    blocking(move || {
        create_version(
            &resolve_project_dir(Path::new(&path))?,
            &name,
            &document,
            now_millis(),
        )
    })
    .await
}

#[tauri::command]
pub async fn version_delete(path: String, id: String) -> AppResult<()> {
    blocking(move || delete_version(&resolve_project_dir(Path::new(&path))?, &id)).await
}

#[tauri::command]
pub async fn assets_cleanup(
    path: String,
    referenced: Vec<String>,
    apply: bool,
) -> AppResult<CleanupReport> {
    blocking(move || cleanup_assets(&resolve_project_dir(Path::new(&path))?, &referenced, apply))
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    const DOC: &str = r#"{"format":"toonix-project","schemaVersion":1,"assets":{}}"#;

    fn project() -> tempfile::TempDir {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join(PROJECT_FILE), DOC).unwrap();
        root
    }

    #[test]
    fn backups_are_throttled_and_pruned() {
        let p = project();
        let t0 = 1_000_000_000_000;
        assert!(backup_before_save(p.path(), t0).unwrap());
        // A save two minutes later does not push another backup.
        assert!(!backup_before_save(p.path(), t0 + 120_000).unwrap());
        for i in 1..=12 {
            assert!(backup_before_save(p.path(), t0 + i * BACKUP_INTERVAL_MS).unwrap());
        }
        let backups = stamped_files(&p.path().join(BACKUPS_DIR), "project");
        assert_eq!(backups.len(), MAX_BACKUPS);
        assert_eq!(backups[0].0, t0 + 12 * BACKUP_INTERVAL_MS);
    }

    #[test]
    fn no_backup_without_a_project_file() {
        let root = tempfile::tempdir().unwrap();
        assert!(!backup_before_save(root.path(), 1).unwrap());
    }

    #[test]
    fn autosave_ring_recovery_and_discard() {
        let p = project();
        assert_eq!(find_recovery(p.path()), None);
        for i in 0..5 {
            let doc = format!(r#"{{"format":"toonix-project","n":{i}}}"#);
            autosave(p.path(), &doc, 100 + i).unwrap();
        }
        assert_eq!(
            stamped_files(&p.path().join(AUTOSAVES_DIR), "autosave").len(),
            MAX_AUTOSAVES
        );
        let recovery = find_recovery(p.path()).unwrap();
        assert_eq!(recovery.saved_at, 104);
        assert!(recovery.document.contains(r#""n":4"#));
        discard_autosaves(p.path());
        assert_eq!(find_recovery(p.path()), None);
    }

    #[test]
    fn autosave_refuses_non_projects_and_recovery_skips_damaged_files() {
        let p = project();
        assert!(autosave(p.path(), "{}", 1).is_err());
        autosave(p.path(), DOC, 10).unwrap();
        fs::write(
            p.path().join(AUTOSAVES_DIR).join("autosave-20.json"),
            "{ torn wri",
        )
        .unwrap();
        assert_eq!(find_recovery(p.path()).unwrap().saved_at, 10);
    }

    #[test]
    fn same_millisecond_writes_do_not_collide() {
        let p = project();
        let a = autosave(p.path(), DOC, 50).unwrap();
        let b = autosave(p.path(), DOC, 50).unwrap();
        assert_eq!((a, b), (50, 51));
    }

    #[test]
    fn versions_and_backups_are_listed_read_and_deleted() {
        let p = project();
        backup_before_save(p.path(), 1_000).unwrap();
        let v = create_version(p.path(), "  Before redesign ", DOC, 2_000).unwrap();
        assert_eq!(v.name.as_deref(), Some("Before redesign"));
        let list = list_history(p.path());
        assert_eq!(list.len(), 2);
        assert_eq!((list[0].kind, list[1].kind), ("version", "backup"));
        assert_eq!(read_history(p.path(), &list[0].id).unwrap(), DOC);
        assert_eq!(read_history(p.path(), &list[1].id).unwrap(), DOC);
        assert_eq!(
            delete_version(p.path(), &list[1].id).unwrap_err().code(),
            "invalid_input"
        );
        delete_version(p.path(), &v.id).unwrap();
        assert_eq!(list_history(p.path()).len(), 1);
    }

    #[test]
    fn history_ids_cannot_escape_the_project() {
        let p = project();
        for id in [
            "../project.json",
            "version-1.json/../../x",
            "project-.json",
            "other-1.json",
            "version-1a.json",
        ] {
            assert!(read_history(p.path(), id).is_err(), "{id} accepted");
        }
        assert_eq!(
            read_history(p.path(), "version-5.json").unwrap_err().code(),
            "not_found"
        );
    }

    #[test]
    fn version_names_are_required() {
        let p = project();
        assert!(create_version(p.path(), "   ", DOC, 1).is_err());
        assert!(create_version(p.path(), &"x".repeat(121), DOC, 1).is_err());
    }

    #[test]
    fn cleanup_keeps_files_any_document_still_uses() {
        let p = project();
        let images = p.path().join("assets/images");
        fs::create_dir_all(&images).unwrap();
        for name in ["live.png", "in-version.png", "in-backup.png", "orphan.png"] {
            fs::write(images.join(name), "12345").unwrap();
        }
        let doc_with = |file: &str| {
            format!(
                r#"{{"format":"toonix-project","assets":{{"a":{{"file":"assets/images/{file}"}}}}}}"#
            )
        };
        create_version(p.path(), "v", &doc_with("in-version.png"), 5).unwrap();
        fs::create_dir_all(p.path().join(BACKUPS_DIR)).unwrap();
        fs::write(
            p.path().join(BACKUPS_DIR).join("project-9.json"),
            doc_with("in-backup.png"),
        )
        .unwrap();
        let live = vec!["assets/images/live.png".to_string()];
        let dry = cleanup_assets(p.path(), &live, false).unwrap();
        assert_eq!(dry, CleanupReport { files: 1, bytes: 5 });
        assert!(images.join("orphan.png").exists());
        cleanup_assets(p.path(), &live, true).unwrap();
        assert!(!images.join("orphan.png").exists());
        for kept in ["live.png", "in-version.png", "in-backup.png"] {
            assert!(images.join(kept).exists(), "{kept} deleted");
        }
    }
}
