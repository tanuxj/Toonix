//! Small filesystem helpers shared by project and app-data code.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use crate::error::{AppError, AppResult};

/// Writes `bytes` to `path` so that readers see either the old file or the complete new one, never a
/// half-written file: write a sibling temp file, flush it to disk, then rename it over the target.
pub fn atomic_write(path: &Path, bytes: &[u8]) -> AppResult<()> {
    let parent = path.parent().ok_or_else(|| {
        AppError::InvalidInput(format!("{} has no parent folder", path.display()))
    })?;
    let file_name = path
        .file_name()
        .ok_or_else(|| AppError::InvalidInput(format!("{} is not a file path", path.display())))?
        .to_string_lossy()
        .into_owned();
    let tmp = parent.join(format!(".{file_name}.{}.tmp", std::process::id()));
    {
        let mut file = fs::File::create(&tmp)
            .map_err(|e| AppError::io(&format!("Could not write {file_name}"), e))?;
        file.write_all(bytes)
            .map_err(|e| AppError::io(&format!("Could not write {file_name}"), e))?;
        file.sync_all()
            .map_err(|e| AppError::io(&format!("Could not flush {file_name}"), e))?;
    }
    if let Err(e) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(AppError::io(&format!("Could not replace {file_name}"), e));
    }
    Ok(())
}

const WINDOWS_RESERVED: [&str; 22] = [
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// Turns a project name into a folder name that is valid on Windows, macOS and Linux.
/// Returns an error when nothing usable is left (e.g. the name was only punctuation).
pub fn folder_name_for(name: &str) -> AppResult<String> {
    let cleaned: String = name
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => ' ',
            c if c.is_control() => ' ',
            c => c,
        })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut folder: String = collapsed
        .trim_matches(|c: char| c == '.' || c == ' ')
        .chars()
        .take(80)
        .collect();
    folder = folder.trim_end_matches(['.', ' ']).to_string();
    if folder.is_empty() {
        return Err(AppError::InvalidInput(
            "Choose a project name with at least one letter or number.".into(),
        ));
    }
    let stem = folder.split('.').next().unwrap_or("").to_ascii_uppercase();
    if WINDOWS_RESERVED.contains(&stem.as_str()) {
        folder.push_str(" project");
    }
    Ok(folder)
}

/// `base`, or `base (2)`, `base (3)`... whichever does not exist yet inside `parent`.
pub fn unique_child(parent: &Path, base: &str) -> PathBuf {
    let first = parent.join(base);
    if !first.exists() {
        return first;
    }
    (2..)
        .map(|n| parent.join(format!("{base} ({n})")))
        .find(|candidate| !candidate.exists())
        .expect("an unused folder name exists")
}

/// Copies a directory tree. Symlinks are skipped so a project can never smuggle in outside files.
pub fn copy_dir(from: &Path, to: &Path) -> AppResult<u64> {
    fs::create_dir_all(to).map_err(|e| AppError::io("Could not create folder", e))?;
    let mut copied = 0;
    for entry in fs::read_dir(from).map_err(|e| AppError::io("Could not read folder", e))? {
        let entry = entry.map_err(|e| AppError::io("Could not read folder", e))?;
        let kind = entry
            .file_type()
            .map_err(|e| AppError::io("Could not read folder", e))?;
        let target = to.join(entry.file_name());
        if kind.is_dir() {
            copied += copy_dir(&entry.path(), &target)?;
        } else if kind.is_file() {
            copied += fs::copy(entry.path(), &target)
                .map_err(|e| AppError::io("Could not copy file", e))?;
        }
    }
    Ok(copied)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_write_replaces_content_and_leaves_no_temp_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("project.json");
        atomic_write(&path, b"one").unwrap();
        atomic_write(&path, b"two").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "two");
        let names: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec!["project.json"]);
    }

    #[test]
    fn folder_names_are_cleaned() {
        assert_eq!(folder_name_for("My Story").unwrap(), "My Story");
        assert_eq!(folder_name_for("  a/b:c*?  ").unwrap(), "a b c");
        assert_eq!(
            folder_name_for("Ends with dots...").unwrap(),
            "Ends with dots"
        );
        assert_eq!(folder_name_for("con").unwrap(), "con project");
        assert_eq!(folder_name_for("Bärchen & Co").unwrap(), "Bärchen & Co");
        assert!(folder_name_for(" ... ").is_err());
        assert!(folder_name_for("???").is_err());
        assert_eq!(folder_name_for(&"x".repeat(200)).unwrap().len(), 80);
    }

    #[test]
    fn unique_child_appends_a_counter() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(unique_child(dir.path(), "A"), dir.path().join("A"));
        fs::create_dir(dir.path().join("A")).unwrap();
        fs::create_dir(dir.path().join("A (2)")).unwrap();
        assert_eq!(unique_child(dir.path(), "A"), dir.path().join("A (3)"));
    }

    #[test]
    fn copy_dir_copies_nested_files() {
        let src = tempfile::tempdir().unwrap();
        fs::create_dir_all(src.path().join("assets/images")).unwrap();
        fs::write(src.path().join("project.json"), "{}").unwrap();
        fs::write(src.path().join("assets/images/a.png"), [1, 2, 3]).unwrap();
        let dst = tempfile::tempdir().unwrap();
        let target = dst.path().join("copy");
        assert_eq!(copy_dir(src.path(), &target).unwrap(), 5);
        assert_eq!(
            fs::read(target.join("assets/images/a.png")).unwrap(),
            [1, 2, 3]
        );
    }
}
