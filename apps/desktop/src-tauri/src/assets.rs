//! Asset files: import into the project folder, and serve them to the window.
//!
//! Import never trusts the file name: the type comes from the file's first bytes, sizes are capped per
//! kind, SVGs with scripts are refused, and files are stored by content hash so the same file imported
//! twice (or into two assets) is stored once. The window reads files through the `toonix:` protocol,
//! which serves only `assets/` and `previews/` of the project that is open, and nothing else.

use std::borrow::Cow;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::http::{header, Request, Response, StatusCode};
use tauri::{AppHandle, Manager};

use crate::error::{AppError, AppResult};
use crate::project::resolve_project_dir;

/// The project whose files the `toonix:` protocol may serve. `None` while no project is open.
#[derive(Default)]
pub struct ActiveProject(Mutex<Option<PathBuf>>);

impl ActiveProject {
    pub fn set(&self, dir: Option<PathBuf>) {
        let canonical = dir.and_then(|d| d.canonicalize().ok());
        if let Ok(mut guard) = self.0.lock() {
            *guard = canonical;
        }
    }

    pub fn get(&self) -> Option<PathBuf> {
        self.0.lock().ok().and_then(|g| g.clone())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Sniffed {
    pub kind: &'static str,
    pub mime: &'static str,
    pub ext: &'static str,
}

const fn sniffed(kind: &'static str, mime: &'static str, ext: &'static str) -> Option<Sniffed> {
    Some(Sniffed { kind, mime, ext })
}

/// Identifies a file from its first bytes. `ext` (lower case, from the name) only breaks ties for
/// formats without a reliable signature (bare MPEG audio frames).
pub fn sniff(head: &[u8], ext: &str) -> Option<Sniffed> {
    let starts = |sig: &[u8]| head.starts_with(sig);
    let riff = |form: &[u8]| head.len() >= 12 && &head[0..4] == b"RIFF" && &head[8..12] == form;
    if starts(b"\x89PNG\r\n\x1a\n") {
        return sniffed("image", "image/png", "png");
    }
    if starts(&[0xFF, 0xD8, 0xFF]) {
        return sniffed("image", "image/jpeg", "jpg");
    }
    if starts(b"GIF87a") || starts(b"GIF89a") {
        return sniffed("image", "image/gif", "gif");
    }
    if riff(b"WEBP") {
        return sniffed("image", "image/webp", "webp");
    }
    if riff(b"WAVE") {
        return sniffed("audio", "audio/wav", "wav");
    }
    if starts(b"ID3")
        || (ext == "mp3" && head.len() > 1 && head[0] == 0xFF && head[1] & 0xE0 == 0xE0)
    {
        return sniffed("audio", "audio/mpeg", "mp3");
    }
    if starts(b"OggS") {
        return sniffed("audio", "audio/ogg", "ogg");
    }
    if starts(b"fLaC") {
        return sniffed("audio", "audio/flac", "flac");
    }
    if starts(b"wOF2") {
        return sniffed("font", "font/woff2", "woff2");
    }
    if starts(b"wOFF") {
        return sniffed("font", "font/woff", "woff");
    }
    if starts(b"OTTO") {
        return sniffed("font", "font/otf", "otf");
    }
    if starts(&[0x00, 0x01, 0x00, 0x00]) && (ext == "ttf" || ext == "otf") {
        return sniffed("font", "font/ttf", "ttf");
    }
    if looks_like_svg(head) {
        return sniffed("svg", "image/svg+xml", "svg");
    }
    None
}

fn looks_like_svg(head: &[u8]) -> bool {
    let text = String::from_utf8_lossy(head);
    let text = text.trim_start_matches('\u{feff}').trim_start();
    text.starts_with('<') && text.contains("<svg")
}

/// Largest file accepted per kind.
pub fn max_bytes(kind: &str) -> u64 {
    match kind {
        "image" => 100 * 1024 * 1024,
        "svg" => 16 * 1024 * 1024,
        "audio" => 1024 * 1024 * 1024,
        _ => 32 * 1024 * 1024,
    }
}

fn folder_for(kind: &str) -> &'static str {
    match kind {
        "image" => "assets/images",
        "svg" => "assets/svg",
        "audio" => "assets/audio",
        _ => "assets/fonts",
    }
}

/// Intrinsic size of an SVG from its root element: width/height when given in plain user units or px,
/// otherwise the viewBox. Percentages and other units fall back to the viewBox.
pub fn svg_size(text: &str) -> Option<(f64, f64)> {
    let start = text.find("<svg")?;
    let tag = &text[start..start + text[start..].find('>')?];
    let attr = |name: &str| -> Option<&str> {
        let mut rest = tag;
        loop {
            let i = rest.find(name)?;
            let before = rest[..i].chars().last();
            let after = &rest[i + name.len()..];
            let after_trim = after.trim_start();
            if matches!(before, Some(c) if c.is_whitespace()) && after_trim.starts_with('=') {
                let value = after_trim[1..].trim_start();
                let quote = value.chars().next()?;
                if quote != '"' && quote != '\'' {
                    return None;
                }
                let end = value[1..].find(quote)?;
                return Some(&value[1..1 + end]);
            }
            rest = after;
        }
    };
    let length = |v: &str| -> Option<f64> {
        let v = v.trim();
        let v = v.strip_suffix("px").unwrap_or(v);
        v.parse::<f64>().ok().filter(|n| *n > 0.0 && n.is_finite())
    };
    if let (Some(w), Some(h)) = (
        attr("width").and_then(length),
        attr("height").and_then(length),
    ) {
        return Some((w, h));
    }
    let view_box: Vec<f64> = attr("viewBox")?
        .split(|c: char| c.is_whitespace() || c == ',')
        .filter(|s| !s.is_empty())
        .filter_map(|s| s.parse().ok())
        .collect();
    match view_box.as_slice() {
        [_, _, w, h] if *w > 0.0 && *h > 0.0 => Some((*w, *h)),
        _ => None,
    }
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImportedFile {
    pub kind: &'static str,
    /// Display name: the source file name without extension.
    pub name: String,
    /// Project-relative POSIX path of the stored copy.
    pub file: String,
    pub mime: &'static str,
    pub bytes: u64,
    pub sha256: String,
    pub width: Option<f64>,
    pub height: Option<f64>,
    /// The same content was already stored, so nothing was copied.
    pub reused: bool,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum ImportOutcome {
    Imported { source: String, asset: ImportedFile },
    Failed { source: String, message: String },
}

/// Copies one file into the project. Hashes while streaming, so large audio never sits in memory.
pub fn import_file(project_dir: &Path, source: &Path) -> AppResult<ImportedFile> {
    let meta = fs::metadata(source).map_err(|e| AppError::io("Could not read the file", e))?;
    if !meta.is_file() {
        return Err(AppError::InvalidInput("Only files can be imported.".into()));
    }
    if meta.len() == 0 {
        return Err(AppError::InvalidInput("The file is empty.".into()));
    }
    let ext = source
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    let mut file = File::open(source).map_err(|e| AppError::io("Could not open the file", e))?;
    let mut head = vec![0u8; 4096];
    let n = read_up_to(&mut file, &mut head)?;
    head.truncate(n);
    let kind = sniff(&head, &ext).ok_or_else(|| {
        AppError::InvalidInput(
            "This file type is not supported. Toonix imports PNG, JPEG, GIF, WebP, SVG, WAV, MP3, OGG, FLAC and font files."
                .into(),
        )
    })?;
    if meta.len() > max_bytes(kind.kind) {
        return Err(AppError::TooLarge(format!(
            "The file is {} MB; {} files can be up to {} MB.",
            meta.len() / 1024 / 1024,
            kind.kind,
            max_bytes(kind.kind) / 1024 / 1024
        )));
    }

    let (mut width, mut height) = (None, None);
    if kind.kind == "svg" {
        let text = fs::read_to_string(source)
            .map_err(|_| AppError::InvalidInput("The SVG is not valid UTF-8 text.".into()))?;
        let lower = text.to_ascii_lowercase();
        if lower.contains("<script") || lower.contains("javascript:") {
            return Err(AppError::InvalidInput(
                "This SVG contains scripts. Toonix only imports SVGs without scripts.".into(),
            ));
        }
        if let Some((w, h)) = svg_size(&text) {
            (width, height) = (Some(w), Some(h));
        }
    } else if kind.kind == "image" {
        let size = imagesize::size(source)
            .map_err(|_| AppError::InvalidInput("The image is damaged or incomplete.".into()))?;
        (width, height) = (Some(size.width as f64), Some(size.height as f64));
    }

    file.seek(SeekFrom::Start(0))
        .map_err(|e| AppError::io("Could not read the file", e))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| AppError::io("Could not read the file", e))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let sha256 = format!("{:x}", hasher.finalize());

    let folder = folder_for(kind.kind);
    let rel = format!("{folder}/{}.{}", &sha256[..24], kind.ext);
    let dest = project_dir.join(&rel);
    let reused = dest.is_file() && fs::metadata(&dest).map(|m| m.len()).unwrap_or(0) == meta.len();
    if !reused {
        fs::create_dir_all(project_dir.join(folder))
            .map_err(|e| AppError::io("Could not create the assets folder", e))?;
        let tmp = dest.with_extension(format!("{}.part", kind.ext));
        if let Err(e) = fs::copy(source, &tmp) {
            let _ = fs::remove_file(&tmp);
            return Err(AppError::io("Could not copy the file into the project", e));
        }
        fs::rename(&tmp, &dest).map_err(|e| {
            let _ = fs::remove_file(&tmp);
            AppError::io("Could not store the file in the project", e)
        })?;
    }

    let name: String = source
        .file_stem()
        .map(|s| s.to_string_lossy().trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Asset".into())
        .chars()
        .take(120)
        .collect();
    Ok(ImportedFile {
        kind: kind.kind,
        name,
        file: rel,
        mime: kind.mime,
        bytes: meta.len(),
        sha256,
        width,
        height,
        reused,
    })
}

/**
 * Stores audio made in memory (generated speech) in the project like an imported file: content-hashed
 * under assets/audio, written atomically, reused when the same bytes are already there.
 */
pub fn store_audio_bytes(project_dir: &Path, bytes: &[u8], name: &str) -> AppResult<ImportedFile> {
    if bytes.is_empty() {
        return Err(AppError::InvalidInput("The audio is empty.".into()));
    }
    let head = &bytes[..bytes.len().min(4096)];
    let kind = sniff(head, "mp3")
        .filter(|k| k.kind == "audio")
        .ok_or_else(|| {
            AppError::InvalidInput("The provider sent something that is not audio.".into())
        })?;
    if bytes.len() as u64 > max_bytes("audio") {
        return Err(AppError::TooLarge(
            "The generated audio is too large.".into(),
        ));
    }
    let sha256 = format!("{:x}", Sha256::digest(bytes));
    let folder = folder_for("audio");
    let rel = format!("{folder}/{}.{}", &sha256[..24], kind.ext);
    let dest = project_dir.join(&rel);
    let reused =
        dest.is_file() && fs::metadata(&dest).map(|m| m.len()).unwrap_or(0) == bytes.len() as u64;
    if !reused {
        fs::create_dir_all(project_dir.join(folder))
            .map_err(|e| AppError::io("Could not create the assets folder", e))?;
        let tmp = dest.with_extension(format!("{}.part", kind.ext));
        if let Err(e) = fs::write(&tmp, bytes) {
            let _ = fs::remove_file(&tmp);
            return Err(AppError::io("Could not save the audio in the project", e));
        }
        fs::rename(&tmp, &dest).map_err(|e| {
            let _ = fs::remove_file(&tmp);
            AppError::io("Could not save the audio in the project", e)
        })?;
    }
    let name: String = name.trim().chars().take(120).collect();
    Ok(ImportedFile {
        kind: kind.kind,
        name: if name.is_empty() {
            "Speech".into()
        } else {
            name
        },
        file: rel,
        mime: kind.mime,
        bytes: bytes.len() as u64,
        sha256,
        width: None,
        height: None,
        reused,
    })
}

fn read_up_to(file: &mut File, buf: &mut [u8]) -> AppResult<usize> {
    let mut total = 0;
    while total < buf.len() {
        let n = file
            .read(&mut buf[total..])
            .map_err(|e| AppError::io("Could not read the file", e))?;
        if n == 0 {
            break;
        }
        total += n;
    }
    Ok(total)
}

/// Validates a project-relative POSIX path from the document: no absolute paths, no `..`, and only
/// inside the folders the window may read.
pub fn safe_relative(rel: &str) -> Option<PathBuf> {
    if rel.is_empty() || rel.contains('\\') || rel.contains('\0') {
        return None;
    }
    let path = Path::new(rel);
    if !path.components().all(|c| matches!(c, Component::Normal(_))) {
        return None;
    }
    let first = rel.split('/').next()?;
    matches!(first, "assets" | "previews").then(|| path.to_path_buf())
}

/// Which of `files` are missing from the project folder (deleted or moved by hand).
pub fn missing_files(project_dir: &Path, files: &[String]) -> Vec<String> {
    files
        .iter()
        .filter(|f| match safe_relative(f) {
            Some(rel) => !project_dir.join(rel).is_file(),
            None => true,
        })
        .cloned()
        .collect()
}

#[tauri::command]
pub async fn asset_import(project: String, sources: Vec<String>) -> AppResult<Vec<ImportOutcome>> {
    if sources.len() > 500 {
        return Err(AppError::InvalidInput(
            "Import up to 500 files at a time.".into(),
        ));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let dir = resolve_project_dir(Path::new(&project))?;
        Ok(sources
            .into_iter()
            .map(|source| match import_file(&dir, Path::new(&source)) {
                Ok(asset) => ImportOutcome::Imported { source, asset },
                Err(err) => ImportOutcome::Failed {
                    source,
                    message: err.to_string(),
                },
            })
            .collect())
    })
    .await
    .map_err(|e| AppError::Unavailable(e.to_string()))?
}

#[tauri::command]
pub async fn assets_missing(project: String, files: Vec<String>) -> AppResult<Vec<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = resolve_project_dir(Path::new(&project))?;
        Ok(missing_files(&dir, &files))
    })
    .await
    .map_err(|e| AppError::Unavailable(e.to_string()))?
}

// ------------------------------------------------------------------------------ toonix: protocol

fn mime_for(path: &Path) -> &'static str {
    match path
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("svg") => "image/svg+xml",
        Some("wav") => "audio/wav",
        Some("mp3") => "audio/mpeg",
        Some("ogg") => "audio/ogg",
        Some("flac") => "audio/flac",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("otf") => "font/otf",
        Some("ttf") => "font/ttf",
        _ => "application/octet-stream",
    }
}

fn status(code: StatusCode) -> Response<Vec<u8>> {
    Response::builder()
        .status(code)
        .body(Vec::new())
        .unwrap_or_default()
}

/// Parses `bytes=start-end` (one range) against a file length.
fn parse_range(value: &str, len: u64) -> Option<(u64, u64)> {
    let spec = value.strip_prefix("bytes=")?;
    if spec.contains(',') || len == 0 {
        return None;
    }
    let (a, b) = spec.split_once('-')?;
    let (start, end) = if a.is_empty() {
        let suffix: u64 = b.parse().ok()?;
        (len.saturating_sub(suffix), len - 1)
    } else {
        let start: u64 = a.parse().ok()?;
        let end = if b.is_empty() {
            len - 1
        } else {
            b.parse::<u64>().ok()?.min(len - 1)
        };
        (start, end)
    };
    (start <= end && start < len).then_some((start, end))
}

/// Origins of the app's own pages. Only they may read project files with `fetch` or draw them
/// into a canvas that is read back (export), which the browser treats as cross-origin.
fn allowed_origin(origin: &str) -> bool {
    matches!(
        origin,
        "tauri://localhost" | "http://tauri.localhost" | "https://tauri.localhost"
    ) || (cfg!(debug_assertions) && origin == "http://localhost:1430")
}

/// Serves `toonix://localhost/<project-relative path>` (on Windows `http://toonix.localhost/...`).
pub fn serve(active: Option<PathBuf>, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let mut response = serve_file(active, request);
    let origin = request
        .headers()
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .filter(|o| allowed_origin(o))
        .and_then(|o| header::HeaderValue::from_str(o).ok());
    if let Some(origin) = origin {
        let headers = response.headers_mut();
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
        headers.insert(header::VARY, header::HeaderValue::from_static("Origin"));
    }
    response
}

fn serve_file(active: Option<PathBuf>, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let Some(root) = active else {
        return status(StatusCode::NOT_FOUND);
    };
    let raw = request.uri().path().trim_start_matches('/');
    let decoded: Cow<str> = percent_encoding::percent_decode_str(raw).decode_utf8_lossy();
    let Some(rel) = safe_relative(&decoded) else {
        return status(StatusCode::FORBIDDEN);
    };
    let Ok(path) = root.join(rel).canonicalize() else {
        return status(StatusCode::NOT_FOUND);
    };
    // Symlinks or junctions inside the project must not lead outside it.
    if !path.starts_with(&root) || !path.is_file() {
        return status(StatusCode::NOT_FOUND);
    }
    let Ok(mut file) = File::open(&path) else {
        return status(StatusCode::NOT_FOUND);
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    // Asset files are named by content hash, so they never change; previews can.
    let cache = if decoded.starts_with("assets/") {
        "max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    let builder = Response::builder()
        .header(header::CONTENT_TYPE, mime_for(&path))
        .header(header::CACHE_CONTROL, cache)
        .header(header::ACCEPT_RANGES, "bytes")
        .header("X-Content-Type-Options", "nosniff");

    let range = request
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(|v| parse_range(v, len));
    match range {
        Some(None) => Response::builder()
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{len}"))
            .body(Vec::new())
            .unwrap_or_default(),
        Some(Some((start, end))) => {
            let mut body = vec![0u8; (end - start + 1) as usize];
            if file.seek(SeekFrom::Start(start)).is_err() || file.read_exact(&mut body).is_err() {
                return status(StatusCode::INTERNAL_SERVER_ERROR);
            }
            builder
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}"))
                .body(body)
                .unwrap_or_default()
        }
        None => {
            let mut body = Vec::with_capacity(len as usize);
            if file.read_to_end(&mut body).is_err() {
                return status(StatusCode::INTERNAL_SERVER_ERROR);
            }
            builder
                .status(StatusCode::OK)
                .body(body)
                .unwrap_or_default()
        }
    }
}

pub fn register<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder.register_asynchronous_uri_scheme_protocol("toonix", |ctx, request, responder| {
        let app: AppHandle<R> = ctx.app_handle().clone();
        tauri::async_runtime::spawn_blocking(move || {
            let active = app.state::<ActiveProject>().get();
            responder.respond(serve(active, &request));
        });
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG_1X1: &[u8] = &[
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x03, 0x00, 0x00, 0x00, 0x02, 0x08, 0x06, 0x00, 0x00, 0x00, 0x9D,
        0x74, 0x66, 0x1A, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00,
        0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49,
        0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ];

    fn wav() -> Vec<u8> {
        let mut v = b"RIFF\x24\x00\x00\x00WAVEfmt ".to_vec();
        v.extend_from_slice(&[
            16, 0, 0, 0, 1, 0, 1, 0, 0x40, 0x1F, 0, 0, 0x80, 0x3E, 0, 0, 2, 0, 16, 0,
        ]);
        v.extend_from_slice(b"data\x00\x00\x00\x00");
        v
    }

    fn setup() -> (tempfile::TempDir, PathBuf) {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("P");
        fs::create_dir_all(&project).unwrap();
        fs::write(project.join("project.json"), "{}").unwrap();
        (root, project)
    }

    #[test]
    fn sniffs_by_content_not_name() {
        assert_eq!(sniff(PNG_1X1, "jpg").unwrap().mime, "image/png");
        assert_eq!(sniff(&[0xFF, 0xD8, 0xFF, 0xE0], "").unwrap().ext, "jpg");
        assert_eq!(sniff(&wav(), "mp3").unwrap().mime, "audio/wav");
        assert_eq!(sniff(b"ID3\x04", "").unwrap().ext, "mp3");
        assert_eq!(sniff(&[0xFF, 0xFB, 0x90], "mp3").unwrap().ext, "mp3");
        assert_eq!(sniff(&[0xFF, 0xFB, 0x90], "bin"), None);
        assert_eq!(
            sniff(b"\xEF\xBB\xBF  <?xml version='1.0'?><svg>", "")
                .unwrap()
                .kind,
            "svg"
        );
        assert_eq!(sniff(b"MZ\x90\x00 executable", "png"), None);
        assert_eq!(sniff(b"<html><body>", "svg"), None);
    }

    #[test]
    fn reads_svg_sizes() {
        assert_eq!(
            svg_size(r#"<svg width="120" height="80px">"#),
            Some((120.0, 80.0))
        );
        assert_eq!(
            svg_size(r#"<svg width="100%" viewBox="0 0 64 32">"#),
            Some((64.0, 32.0))
        );
        assert_eq!(
            svg_size(r#"<svg stroke-width="3" viewBox='0,0,10,20'>"#),
            Some((10.0, 20.0))
        );
        assert_eq!(svg_size(r#"<svg>"#), None);
    }

    #[test]
    fn imports_dedupes_and_reports_dimensions() {
        let (root, project) = setup();
        let a = root.path().join("hero.png");
        let b = root.path().join("hero copy.PNG");
        fs::write(&a, PNG_1X1).unwrap();
        fs::write(&b, PNG_1X1).unwrap();
        let first = import_file(&project, &a).unwrap();
        assert_eq!(
            (first.kind, first.width, first.height),
            ("image", Some(3.0), Some(2.0))
        );
        assert_eq!(first.name, "hero");
        assert!(first.file.starts_with("assets/images/") && first.file.ends_with(".png"));
        assert!(!first.reused);
        assert_eq!(fs::read(project.join(&first.file)).unwrap(), PNG_1X1);
        let second = import_file(&project, &b).unwrap();
        assert_eq!(second.file, first.file);
        assert!(second.reused);
        assert_eq!(
            fs::read_dir(project.join("assets/images")).unwrap().count(),
            1
        );
    }

    #[test]
    fn imports_audio_and_svg() {
        let (root, project) = setup();
        let w = root.path().join("line.wav");
        fs::write(&w, wav()).unwrap();
        let audio = import_file(&project, &w).unwrap();
        assert_eq!((audio.kind, audio.mime), ("audio", "audio/wav"));
        assert!(audio.file.starts_with("assets/audio/"));
        let s = root.path().join("tree.svg");
        fs::write(
            &s,
            r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 50"><rect/></svg>"#,
        )
        .unwrap();
        let svg = import_file(&project, &s).unwrap();
        assert_eq!(
            (svg.kind, svg.width, svg.height),
            ("svg", Some(40.0), Some(50.0))
        );
    }

    #[test]
    fn refuses_unsafe_or_unsupported_files() {
        let (root, project) = setup();
        let cases: [(&str, &[u8], &str); 4] = [
            (
                "evil.svg",
                b"<svg><script>alert(1)</script></svg>",
                "invalid_input",
            ),
            ("run.png", b"MZ\x90\x00 not an image", "invalid_input"),
            ("empty.wav", b"", "invalid_input"),
            ("broken.png", b"\x89PNG\r\n\x1a\n\x00\x00", "invalid_input"),
        ];
        for (name, bytes, code) in cases {
            let path = root.path().join(name);
            fs::write(&path, bytes).unwrap();
            assert_eq!(
                import_file(&project, &path).unwrap_err().code(),
                code,
                "{name}"
            );
        }
        assert!(import_file(&project, root.path()).is_err());
        assert_eq!(
            fs::read_dir(project.join("assets/images"))
                .map(|d| d.count())
                .unwrap_or(0),
            0
        );
    }

    #[test]
    fn relative_paths_stay_inside_served_folders() {
        assert!(safe_relative("assets/images/a.png").is_some());
        assert!(safe_relative("previews/scene.png").is_some());
        for bad in [
            "project.json",
            "../x/assets/a.png",
            "assets/../project.json",
            "/assets/a.png",
            "C:/x",
            "assets\\a.png",
            "",
        ] {
            assert!(safe_relative(bad).is_none(), "{bad} accepted");
        }
    }

    #[test]
    fn reports_missing_files() {
        let (_root, project) = setup();
        fs::create_dir_all(project.join("assets/images")).unwrap();
        fs::write(project.join("assets/images/a.png"), "x").unwrap();
        let files = vec![
            "assets/images/a.png".to_string(),
            "assets/images/b.png".into(),
            "../x".into(),
        ];
        assert_eq!(
            missing_files(&project, &files),
            vec!["assets/images/b.png".to_string(), "../x".into()]
        );
    }

    #[test]
    fn protocol_allows_only_the_app_origin_to_read_files() {
        let (_root, project) = setup();
        fs::create_dir_all(project.join("assets/images")).unwrap();
        fs::write(project.join("assets/images/a.png"), PNG_1X1).unwrap();
        let root = Some(project.canonicalize().unwrap());
        let from = |origin: &str, path: &str| {
            let req = Request::builder()
                .uri(format!("http://toonix.localhost/{path}"))
                .header(header::ORIGIN, origin)
                .body(Vec::new())
                .unwrap();
            serve(root.clone(), &req)
        };
        let app = from("http://tauri.localhost", "assets/images/a.png");
        assert_eq!(
            app.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN],
            "http://tauri.localhost"
        );
        let refused = from("http://tauri.localhost", "project.json");
        assert_eq!(refused.status(), StatusCode::FORBIDDEN);
        assert!(refused
            .headers()
            .contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN));
        let stranger = from("https://example.com", "assets/images/a.png");
        assert!(!stranger
            .headers()
            .contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN));
    }

    fn get(uri: &str, range: Option<&str>) -> Request<Vec<u8>> {
        let mut b = Request::builder().uri(uri);
        if let Some(r) = range {
            b = b.header(header::RANGE, r);
        }
        b.body(Vec::new()).unwrap()
    }

    #[test]
    fn protocol_serves_only_the_open_project_assets() {
        let (_root, project) = setup();
        fs::create_dir_all(project.join("assets/audio")).unwrap();
        fs::write(project.join("assets/audio/a b.wav"), b"0123456789").unwrap();
        let root = Some(project.canonicalize().unwrap());

        let ok = serve(
            root.clone(),
            &get("http://toonix.localhost/assets%2Faudio%2Fa%20b.wav", None),
        );
        assert_eq!(ok.status(), StatusCode::OK);
        assert_eq!(ok.body(), b"0123456789");
        assert_eq!(ok.headers()[header::CONTENT_TYPE], "audio/wav");

        let part = serve(
            root.clone(),
            &get(
                "toonix://localhost/assets/audio/a%20b.wav",
                Some("bytes=2-4"),
            ),
        );
        assert_eq!(part.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(part.body(), b"234");
        assert_eq!(part.headers()[header::CONTENT_RANGE], "bytes 2-4/10");
        let tail = serve(
            root.clone(),
            &get(
                "toonix://localhost/assets/audio/a%20b.wav",
                Some("bytes=-3"),
            ),
        );
        assert_eq!(tail.body(), b"789");
        let bad = serve(
            root.clone(),
            &get(
                "toonix://localhost/assets/audio/a%20b.wav",
                Some("bytes=50-"),
            ),
        );
        assert_eq!(bad.status(), StatusCode::RANGE_NOT_SATISFIABLE);

        assert_eq!(
            serve(root.clone(), &get("toonix://localhost/project.json", None)).status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            serve(
                root.clone(),
                &get("toonix://localhost/assets%2F..%2Fproject.json", None)
            )
            .status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            serve(root, &get("toonix://localhost/assets/audio/nope.wav", None)).status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            serve(
                None,
                &get("toonix://localhost/assets/audio/a%20b.wav", None)
            )
            .status(),
            StatusCode::NOT_FOUND
        );
    }

    #[test]
    fn range_parsing() {
        assert_eq!(parse_range("bytes=0-", 10), Some((0, 9)));
        assert_eq!(parse_range("bytes=5-100", 10), Some((5, 9)));
        assert_eq!(parse_range("bytes=-4", 10), Some((6, 9)));
        assert_eq!(parse_range("bytes=9-3", 10), None);
        assert_eq!(parse_range("bytes=0-1,4-5", 10), None);
        assert_eq!(parse_range("items=0-1", 10), None);
    }
}
