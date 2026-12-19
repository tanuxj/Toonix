//! The recent-projects list shown on Home, stored as `recent-projects.json` in the app data folder.
//!
//! This is a convenience index, not project data: losing or corrupting it never loses work. A corrupt
//! file is moved aside (`.corrupt`) and the list starts empty. (A small JSON file is enough here;
//! SQLite arrives if and when Toonix needs real queries over many projects.)

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime};

use crate::error::{AppError, AppResult};
use crate::fsutil::atomic_write;

const FILE_NAME: &str = "recent-projects.json";
pub const MAX_RECENT: usize = 30;

/// What Home needs to draw a project card without opening the project.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectPreview {
    pub width: u32,
    pub height: u32,
    pub background: String,
    pub scene_count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RecentProject {
    pub path: String,
    pub name: String,
    /// ISO timestamp supplied by the frontend clock.
    pub opened_at: String,
    pub preview: ProjectPreview,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RecentEntry {
    #[serde(flatten)]
    pub project: RecentProject,
    /// False when the folder was moved or deleted since it was last opened.
    pub exists: bool,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct RecentFile {
    version: u32,
    projects: Vec<RecentProject>,
}

fn same_path(a: &str, b: &str) -> bool {
    let norm = |p: &str| {
        let trimmed = p.trim_end_matches(['/', '\\']).replace('\\', "/");
        if cfg!(windows) {
            trimmed.to_lowercase()
        } else {
            trimmed
        }
    };
    norm(a) == norm(b)
}

fn validate(entry: &RecentProject) -> AppResult<()> {
    if entry.path.is_empty() || entry.path.len() > 2000 {
        return Err(AppError::InvalidInput("Invalid project path.".into()));
    }
    if entry.name.chars().count() > 200 || entry.preview.background.len() > 16 {
        return Err(AppError::InvalidInput(
            "Invalid recent project entry.".into(),
        ));
    }
    Ok(())
}

pub fn load(file: &Path) -> Vec<RecentProject> {
    let Ok(text) = fs::read_to_string(file) else {
        return Vec::new();
    };
    match serde_json::from_str::<RecentFile>(&text) {
        Ok(parsed) => parsed.projects,
        Err(err) => {
            eprintln!("toonix: recent projects list is unreadable ({err}); starting a new one");
            let _ = fs::rename(file, file.with_extension("json.corrupt"));
            Vec::new()
        }
    }
}

fn store(file: &Path, projects: &[RecentProject]) -> AppResult<()> {
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)
            .map_err(|e| AppError::io("Could not create the app data folder", e))?;
    }
    let body = serde_json::to_vec_pretty(&RecentFile {
        version: 1,
        projects: projects.to_vec(),
    })
    .map_err(|e| AppError::Unavailable(e.to_string()))?;
    atomic_write(file, &body)
}

pub fn list(file: &Path) -> Vec<RecentEntry> {
    load(file)
        .into_iter()
        .map(|project| {
            let exists = Path::new(&project.path).join("project.json").is_file();
            RecentEntry { project, exists }
        })
        .collect()
}

pub fn touch(file: &Path, entry: RecentProject) -> AppResult<()> {
    validate(&entry)?;
    let mut projects = load(file);
    projects.retain(|p| !same_path(&p.path, &entry.path));
    projects.insert(0, entry);
    projects.truncate(MAX_RECENT);
    store(file, &projects)
}

pub fn remove(file: &Path, path: &str) -> AppResult<()> {
    let mut projects = load(file);
    projects.retain(|p| !same_path(&p.path, path));
    store(file, &projects)
}

fn recent_file<R: Runtime>(app: &AppHandle<R>) -> AppResult<PathBuf> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| AppError::Unavailable(format!("App data folder unavailable: {e}")))?
        .join(FILE_NAME))
}

#[tauri::command]
pub fn recent_list(app: AppHandle) -> AppResult<Vec<RecentEntry>> {
    Ok(list(&recent_file(&app)?))
}

#[tauri::command]
pub fn recent_touch(app: AppHandle, entry: RecentProject) -> AppResult<()> {
    touch(&recent_file(&app)?, entry)
}

#[tauri::command]
pub fn recent_remove(app: AppHandle, path: String) -> AppResult<()> {
    remove(&recent_file(&app)?, &path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(path: &str, name: &str) -> RecentProject {
        RecentProject {
            path: path.into(),
            name: name.into(),
            opened_at: "2026-01-01T00:00:00.000Z".into(),
            preview: ProjectPreview {
                width: 1920,
                height: 1080,
                background: "#ffffff".into(),
                scene_count: 1,
            },
        }
    }

    #[test]
    fn touch_moves_entries_to_the_front_without_duplicates() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(FILE_NAME);
        touch(&file, entry("C:/p/a", "A")).unwrap();
        touch(&file, entry("C:/p/b", "B")).unwrap();
        touch(&file, entry("C:/p/a/", "A renamed")).unwrap();
        let names: Vec<_> = load(&file).into_iter().map(|p| p.name).collect();
        assert_eq!(names, vec!["A renamed", "B"]);
    }

    #[test]
    fn list_is_capped_and_reports_missing_folders() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(FILE_NAME);
        let real = dir.path().join("real");
        fs::create_dir(&real).unwrap();
        fs::write(real.join("project.json"), "{}").unwrap();
        for i in 0..40 {
            touch(&file, entry(&format!("C:/nowhere/{i}"), "X")).unwrap();
        }
        touch(&file, entry(&real.display().to_string(), "Real")).unwrap();
        let entries = list(&file);
        assert_eq!(entries.len(), MAX_RECENT);
        assert!(entries[0].exists);
        assert!(!entries[1].exists);
    }

    #[test]
    fn remove_drops_an_entry() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(FILE_NAME);
        touch(&file, entry("C:/p/a", "A")).unwrap();
        remove(&file, "C:/p/a").unwrap();
        assert!(load(&file).is_empty());
    }

    #[test]
    fn a_corrupt_file_is_moved_aside() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(FILE_NAME);
        fs::write(&file, "{ not json").unwrap();
        assert!(load(&file).is_empty());
        assert!(dir.path().join("recent-projects.json.corrupt").exists());
        touch(&file, entry("C:/p/a", "A")).unwrap();
        assert_eq!(load(&file).len(), 1);
    }

    #[test]
    fn serializes_flat_with_exists_flag() {
        let json = serde_json::to_value(RecentEntry {
            project: entry("C:/p/a", "A"),
            exists: false,
        })
        .unwrap();
        assert_eq!(json["name"], "A");
        assert_eq!(json["exists"], false);
        assert_eq!(json["preview"]["sceneCount"], 1);
    }
}
