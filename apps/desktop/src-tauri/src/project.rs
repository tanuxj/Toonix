//! Project folders on disk: create, open, save and import.
//!
//! The document itself is built and validated by the TypeScript core (`parseProject`). Rust only checks
//! enough to never write garbage or write outside a project folder: the JSON must parse, must say it is
//! a Toonix project, and must fit the size limit. Writes are atomic (see `fsutil::atomic_write`).

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::State;

use crate::assets::ActiveProject;
use crate::error::{AppError, AppResult};
use crate::fsutil::{atomic_write, copy_dir, folder_name_for, unique_child};
use crate::storage::{backup_before_save, discard_autosaves, find_recovery, now_millis, Recovery};

pub const PROJECT_FILE: &str = "project.json";
pub const PROJECT_FORMAT: &str = "toonix-project";
/// A project.json this large means something is wrong (assets embedded, runaway data).
pub const MAX_PROJECT_BYTES: usize = 64 * 1024 * 1024;

/// Folders every project has, so later phases can rely on them.
pub const PROJECT_SUBFOLDERS: [&str; 10] = [
    "assets/images",
    "assets/svg",
    "assets/audio",
    "assets/fonts",
    "assets/generated",
    "previews",
    "autosaves",
    "backups",
    "versions",
    "exports",
];

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OpenedProject {
    /// The project folder (not the project.json path).
    pub path: String,
    pub document: String,
    /// Unsaved work from a session that ended without saving, if any.
    pub recovery: Option<Recovery>,
}

/// Checks that `document` is plausibly a Toonix project before it touches the disk.
pub fn check_document(document: &str) -> AppResult<()> {
    if document.len() > MAX_PROJECT_BYTES {
        return Err(AppError::TooLarge(format!(
            "The project data is larger than {} MB.",
            MAX_PROJECT_BYTES / 1024 / 1024
        )));
    }
    let value: serde_json::Value = serde_json::from_str(document)
        .map_err(|e| AppError::InvalidInput(format!("The project data is not valid JSON: {e}")))?;
    if value.get("format").and_then(|f| f.as_str()) != Some(PROJECT_FORMAT) {
        return Err(AppError::InvalidInput(
            "The data is not a Toonix project.".into(),
        ));
    }
    Ok(())
}

/// Accepts a project folder or the project.json inside it; returns the folder.
pub fn resolve_project_dir(path: &Path) -> AppResult<PathBuf> {
    let dir = if path.file_name().is_some_and(|n| n == PROJECT_FILE) {
        path.parent().map(Path::to_path_buf).unwrap_or_default()
    } else {
        path.to_path_buf()
    };
    if !dir.is_dir() {
        return Err(AppError::NotFound(format!(
            "The folder {} no longer exists.",
            dir.display()
        )));
    }
    if !dir.join(PROJECT_FILE).is_file() {
        return Err(AppError::NotFound(format!(
            "{} is not a Toonix project (it has no project.json).",
            dir.display()
        )));
    }
    Ok(dir)
}

pub fn create_project(parent: &Path, name: &str, document: &str) -> AppResult<OpenedProject> {
    check_document(document)?;
    if !parent.is_absolute() {
        return Err(AppError::InvalidInput(
            "Choose a full folder path for the project location.".into(),
        ));
    }
    fs::create_dir_all(parent).map_err(|e| AppError::io("Could not create the location", e))?;
    let dir = unique_child(parent, &folder_name_for(name)?);
    fs::create_dir(&dir).map_err(|e| AppError::io("Could not create the project folder", e))?;
    for sub in PROJECT_SUBFOLDERS {
        fs::create_dir_all(dir.join(sub))
            .map_err(|e| AppError::io("Could not create the project folders", e))?;
    }
    atomic_write(&dir.join(PROJECT_FILE), document.as_bytes())?;
    Ok(OpenedProject {
        path: dir.display().to_string(),
        document: document.to_string(),
        recovery: None,
    })
}

pub fn open_project(path: &Path) -> AppResult<OpenedProject> {
    let dir = resolve_project_dir(path)?;
    let file = dir.join(PROJECT_FILE);
    let size = fs::metadata(&file)
        .map_err(|e| AppError::io("Could not read project.json", e))?
        .len();
    if size > MAX_PROJECT_BYTES as u64 {
        return Err(AppError::TooLarge(format!(
            "project.json is {} MB, more than Toonix can open.",
            size / 1024 / 1024
        )));
    }
    let document =
        fs::read_to_string(&file).map_err(|e| AppError::io("Could not read project.json", e))?;
    Ok(OpenedProject {
        path: dir.display().to_string(),
        document,
        recovery: find_recovery(&dir),
    })
}

/// Saves over an existing project only: the folder must already contain a project.json.
/// The previous file is backed up first (throttled, see `storage`); autosaves are dropped after, since
/// they only exist to hold unsaved work.
pub fn save_project(path: &Path, document: &str) -> AppResult<()> {
    save_project_at(path, document, now_millis())
}

pub fn save_project_at(path: &Path, document: &str, now: u64) -> AppResult<()> {
    check_document(document)?;
    let dir = resolve_project_dir(path)?;
    for sub in PROJECT_SUBFOLDERS {
        // Recreate folders a user may have deleted by hand; cheap and keeps later phases simple.
        fs::create_dir_all(dir.join(sub))
            .map_err(|e| AppError::io("Could not create the project folders", e))?;
    }
    // A failed backup must not block saving the user's work; it is retried on the next save.
    let _ = backup_before_save(&dir, now);
    atomic_write(&dir.join(PROJECT_FILE), document.as_bytes())?;
    discard_autosaves(&dir);
    Ok(())
}

/// Copies a project folder from elsewhere (a USB stick, a download) into `destination_parent`.
pub fn import_project(source: &Path, destination_parent: &Path) -> AppResult<OpenedProject> {
    let src = resolve_project_dir(source)?;
    fs::create_dir_all(destination_parent)
        .map_err(|e| AppError::io("Could not create the projects folder", e))?;
    let dst_parent = destination_parent
        .canonicalize()
        .map_err(|e| AppError::io("Could not open the projects folder", e))?;
    let src_canon = src
        .canonicalize()
        .map_err(|e| AppError::io("Could not open the project", e))?;
    if dst_parent.starts_with(&src_canon) {
        return Err(AppError::InvalidInput(
            "A project cannot be imported into its own folder.".into(),
        ));
    }
    let base = src
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "Imported project".into());
    let target = unique_child(destination_parent, &folder_name_for(&base)?);
    if let Err(err) = copy_dir(&src, &target) {
        let _ = fs::remove_dir_all(&target);
        return Err(err);
    }
    open_project(&target)
}

#[tauri::command]
pub async fn project_create(
    active: State<'_, ActiveProject>,
    parent_dir: String,
    name: String,
    document: String,
) -> AppResult<OpenedProject> {
    let opened = tauri::async_runtime::spawn_blocking(move || {
        create_project(Path::new(&parent_dir), &name, &document)
    })
    .await
    .map_err(|e| AppError::Unavailable(e.to_string()))??;
    active.set(Some(PathBuf::from(&opened.path)));
    Ok(opened)
}

#[tauri::command]
pub async fn project_open(
    active: State<'_, ActiveProject>,
    path: String,
) -> AppResult<OpenedProject> {
    let opened = tauri::async_runtime::spawn_blocking(move || open_project(Path::new(&path)))
        .await
        .map_err(|e| AppError::Unavailable(e.to_string()))??;
    active.set(Some(PathBuf::from(&opened.path)));
    Ok(opened)
}

/// Stops serving the project's files to the window. Called when the project is closed.
#[tauri::command]
pub fn project_close(active: State<'_, ActiveProject>) {
    active.set(None);
}

#[tauri::command]
pub async fn project_save(path: String, document: String) -> AppResult<()> {
    tauri::async_runtime::spawn_blocking(move || save_project(Path::new(&path), &document))
        .await
        .map_err(|e| AppError::Unavailable(e.to_string()))?
}

#[tauri::command]
pub async fn project_import(
    active: State<'_, ActiveProject>,
    source: String,
    destination_parent: String,
) -> AppResult<OpenedProject> {
    let opened = tauri::async_runtime::spawn_blocking(move || {
        import_project(Path::new(&source), Path::new(&destination_parent))
    })
    .await
    .map_err(|e| AppError::Unavailable(e.to_string()))??;
    active.set(Some(PathBuf::from(&opened.path)));
    Ok(opened)
}

#[cfg(test)]
mod tests {
    use super::*;

    const DOC: &str = r#"{"format":"toonix-project","schemaVersion":1}"#;

    #[test]
    fn create_makes_the_folder_structure_and_writes_the_document() {
        let root = tempfile::tempdir().unwrap();
        let opened = create_project(root.path(), "Wake Up!", DOC).unwrap();
        let dir = PathBuf::from(&opened.path);
        assert_eq!(dir, root.path().join("Wake Up!"));
        assert_eq!(fs::read_to_string(dir.join(PROJECT_FILE)).unwrap(), DOC);
        for sub in PROJECT_SUBFOLDERS {
            assert!(dir.join(sub).is_dir(), "missing {sub}");
        }
    }

    #[test]
    fn create_never_overwrites_an_existing_folder() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("Story")).unwrap();
        fs::write(root.path().join("Story/keep.txt"), "mine").unwrap();
        let opened = create_project(root.path(), "Story", DOC).unwrap();
        assert!(opened.path.ends_with("Story (2)"));
        assert_eq!(
            fs::read_to_string(root.path().join("Story/keep.txt")).unwrap(),
            "mine"
        );
    }

    #[test]
    fn create_rejects_non_projects_and_relative_locations() {
        let root = tempfile::tempdir().unwrap();
        assert_eq!(
            create_project(root.path(), "A", r#"{"hello":1}"#)
                .unwrap_err()
                .code(),
            "invalid_input"
        );
        assert_eq!(
            create_project(root.path(), "A", "not json")
                .unwrap_err()
                .code(),
            "invalid_input"
        );
        assert_eq!(
            create_project(Path::new("relative/dir"), "A", DOC)
                .unwrap_err()
                .code(),
            "invalid_input"
        );
    }

    #[test]
    fn open_accepts_folder_or_project_json_path() {
        let root = tempfile::tempdir().unwrap();
        let created = create_project(root.path(), "A", DOC).unwrap();
        let by_dir = open_project(Path::new(&created.path)).unwrap();
        let by_file = open_project(&Path::new(&created.path).join(PROJECT_FILE)).unwrap();
        assert_eq!(by_dir, by_file);
        assert_eq!(by_dir.document, DOC);
    }

    #[test]
    fn open_explains_missing_folders_and_non_projects() {
        let root = tempfile::tempdir().unwrap();
        let err = open_project(&root.path().join("gone")).unwrap_err();
        assert_eq!(err.code(), "not_found");
        assert!(err.to_string().contains("no longer exists"));
        let err = open_project(root.path()).unwrap_err();
        assert!(err.to_string().contains("no project.json"));
    }

    #[test]
    fn save_only_writes_into_existing_projects() {
        let root = tempfile::tempdir().unwrap();
        let created = create_project(root.path(), "A", DOC).unwrap();
        let updated = r#"{"format":"toonix-project","schemaVersion":1,"x":2}"#;
        save_project(Path::new(&created.path), updated).unwrap();
        assert_eq!(
            open_project(Path::new(&created.path)).unwrap().document,
            updated
        );
        assert_eq!(
            save_project(root.path(), DOC).unwrap_err().code(),
            "not_found"
        );
    }

    #[test]
    fn import_copies_into_a_fresh_folder() {
        let src_root = tempfile::tempdir().unwrap();
        let created = create_project(src_root.path(), "Shared", DOC).unwrap();
        fs::write(Path::new(&created.path).join("assets/images/a.png"), [9, 9]).unwrap();
        let library = tempfile::tempdir().unwrap();
        let first = import_project(Path::new(&created.path), library.path()).unwrap();
        let second = import_project(Path::new(&created.path), library.path()).unwrap();
        assert!(first.path.ends_with("Shared"));
        assert!(second.path.ends_with("Shared (2)"));
        assert_eq!(
            fs::read(Path::new(&first.path).join("assets/images/a.png")).unwrap(),
            [9, 9]
        );
    }

    #[test]
    fn import_refuses_copying_into_itself() {
        let root = tempfile::tempdir().unwrap();
        let created = create_project(root.path(), "A", DOC).unwrap();
        let inside = Path::new(&created.path).join("exports");
        assert_eq!(
            import_project(Path::new(&created.path), &inside)
                .unwrap_err()
                .code(),
            "invalid_input"
        );
    }

    #[test]
    fn save_backs_up_the_previous_file_and_clears_autosaves() {
        let root = tempfile::tempdir().unwrap();
        let created = create_project(root.path(), "A", DOC).unwrap();
        let dir = PathBuf::from(&created.path);
        crate::storage::autosave(&dir, DOC, 5).unwrap();
        assert!(open_project(&dir).unwrap().recovery.is_some());
        let updated = r#"{"format":"toonix-project","schemaVersion":1,"v":2}"#;
        save_project_at(&dir, updated, 1_000_000).unwrap();
        let backups: Vec<_> = fs::read_dir(dir.join("backups")).unwrap().collect();
        assert_eq!(backups.len(), 1);
        let backup = backups.into_iter().next().unwrap().unwrap().path();
        assert_eq!(fs::read_to_string(backup).unwrap(), DOC);
        let reopened = open_project(&dir).unwrap();
        assert_eq!(reopened.document, updated);
        assert_eq!(reopened.recovery, None);
    }
}
