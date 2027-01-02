use std::fs::{self, OpenOptions};
use std::io::{Seek, SeekFrom, Write};
use std::path::{Component, Path, PathBuf};

use crate::video::ffmpeg::frames::extract_clipper_segment_to_path_blocking;
use crate::video::ffmpeg::studio_clip::{
    extract_studio_clip_blocking, ExtractClipperStudioClipResult,
};
use crate::video::ffmpeg::studio_thumbnails::{
    extract_studio_thumbnails_blocking, ExtractClipperStudioThumbnailsResult,
};
use tauri::{AppHandle, Manager};

pub(crate) const CLIPPER_TRIMMED_SEGMENT_FILE: &str = "clip-trimmed.mp4";
const CLIPPER_TRIM_METADATA_FILE: &str = "trim_metadata.json";
const CLIPPER_EXPORTS_SUBDIR: &str = "exports";

pub(crate) fn clipper_projects_root(app: &AppHandle) -> Result<PathBuf, String> {
    let documents = app
        .path()
        .document_dir()
        .map_err(|error| format!("Cannot resolve Documents directory: {error}"))?;
    Ok(documents.join("OpenClipper").join("projects"))
}

pub(crate) fn clipper_project_root(app: &AppHandle, project_id: &str) -> Result<PathBuf, String> {
    if project_id.is_empty() || project_id.len() > 160
        || !project_id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err("Invalid project id".into());
    }
    Ok(clipper_projects_root(app)?.join(project_id))
}

pub(crate) fn clipper_project_data_dir(
    app: &AppHandle,
    project_id: &str,
) -> Result<PathBuf, String> {
    Ok(clipper_project_root(app, project_id)?.join("data"))
}

pub(crate) fn clipper_project_exports_dir(
    app: &AppHandle,
    project_id: &str,
) -> Result<PathBuf, String> {
    Ok(clipper_project_data_dir(app, project_id)?.join(CLIPPER_EXPORTS_SUBDIR))
}

pub(crate) fn validate_export_file_name(file_name: &str) -> Result<(), String> {
    if file_name.is_empty() {
        return Err("Export file name is empty.".to_string());
    }
    if file_name.contains("..") || file_name.contains('/') || file_name.contains('\\') {
        return Err(format!("Invalid export file name: {file_name}"));
    }
    let path = Path::new(file_name);
    if path
        .components()
        .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err(format!("Invalid export file name: {file_name}"));
    }
    Ok(())
}

pub(crate) fn clipper_export_file_path(
    app: &AppHandle,
    project_id: &str,
    file_name: &str,
) -> Result<PathBuf, String> {
    validate_export_file_name(file_name)?;
    Ok(clipper_project_exports_dir(app, project_id)?.join(file_name))
}

pub(crate) fn clipper_export_file_exists(
    app: &AppHandle,
    project_id: &str,
    file_name: &str,
) -> bool {
    clipper_export_file_path(app, project_id, file_name)
        .map(|path| path.is_file())
        .unwrap_or(false)
}

pub(crate) fn validate_clipper_audio_path(app: &AppHandle, path: &str) -> Result<PathBuf, String> {
    let candidate = Path::new(path);
    if !candidate.is_absolute() {
        return Err("Audio path must be absolute.".to_string());
    }
    let root = clipper_projects_root(app)?
        .canonicalize()
        .map_err(|error| format!("Cannot resolve clipper projects root: {error}"))?;
    let resolved = candidate
        .canonicalize()
        .map_err(|error| format!("Invalid audio path: {error}"))?;
    if !resolved.starts_with(&root) {
        return Err("Audio path is outside clipper project data.".to_string());
    }
    if !resolved.is_file() {
        return Err("Audio file not found.".to_string());
    }
    Ok(resolved)
}

pub(crate) async fn extract_segment_to_project_data(
    app: &AppHandle,
    project_id: &str,
    file_path: String,
    start_time: f64,
    end_time: f64,
) -> Result<String, String> {
    let dir = clipper_project_data_dir(app, project_id)?;
    tokio::task::spawn_blocking(move || {
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let output_path = dir.join(CLIPPER_TRIMMED_SEGMENT_FILE);
        let partial_path = dir.join(format!(
            "{}.{}.part.mp4",
            CLIPPER_TRIMMED_SEGMENT_FILE,
            uuid::Uuid::new_v4()
        ));
        if let Err(error) =
            extract_clipper_segment_to_path_blocking(file_path, start_time, end_time, &partial_path)
        {
            let _ = fs::remove_file(&partial_path);
            return Err(error);
        }
        if let Err(error) = fs::rename(&partial_path, &output_path) {
            let _ = fs::remove_file(&partial_path);
            return Err(format!("Cannot finalize trimmed segment: {error}"));
        }
        let metadata = serde_json::json!({
            "clipStart": start_time,
            "clipEnd": end_time,
        });
        fs::write(dir.join(CLIPPER_TRIM_METADATA_FILE), metadata.to_string())
            .map_err(|e| e.to_string())?;
        Ok(output_path.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

pub(crate) async fn extract_studio_clip_for_project(
    app: &AppHandle,
    project_id: &str,
    start_sec: f64,
    end_sec: f64,
) -> Result<ExtractClipperStudioClipResult, String> {
    let dir = clipper_project_data_dir(app, project_id)?;
    tokio::task::spawn_blocking(move || extract_studio_clip_blocking(&dir, start_sec, end_sec))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

pub(crate) async fn extract_studio_thumbnails_for_project(
    app: &AppHandle,
    project_id: &str,
    video_file_name: String,
    force: bool,
) -> Result<ExtractClipperStudioThumbnailsResult, String> {
    validate_export_file_name(&video_file_name)?;
    let dir = clipper_project_data_dir(app, project_id)?;
    let app_for_blocking = app.clone();
    let project_id_for_blocking = project_id.to_string();
    tokio::task::spawn_blocking(move || {
        extract_studio_thumbnails_blocking(
            dir,
            video_file_name,
            force,
            Some(app_for_blocking),
            project_id_for_blocking,
        )
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

/// Windows `ERROR_SHARING_VIOLATION` / `ERROR_LOCK_VIOLATION`: another process (antivirus,
/// indexer, backup) briefly holds the file with a deny-write share mode while we stream chunks.
const TRANSIENT_LOCK_OS_ERRORS: [i32; 2] = [32, 33];
const TRANSIENT_LOCK_RETRY_DELAYS_MS: [u64; 6] = [25, 50, 100, 200, 400, 800];

/// Repeats a file operation while another process briefly locks the file.
pub(crate) fn retry_transient_lock<T>(
    mut operation: impl FnMut() -> std::io::Result<T>,
) -> std::io::Result<T> {
    let mut result = operation();
    for delay_ms in TRANSIENT_LOCK_RETRY_DELAYS_MS {
        match &result {
            Err(error)
                if error
                    .raw_os_error()
                    .is_some_and(|code| TRANSIENT_LOCK_OS_ERRORS.contains(&code)) =>
            {
                std::thread::sleep(std::time::Duration::from_millis(delay_ms));
                result = operation();
            }
            _ => break,
        }
    }
    result
}

/// Every positional chunk write reopens the file, so a transient external lock must not fail
/// the whole stream (mediabunny cannot recover from a rejected chunk write).
fn open_for_positional_write(path: &Path) -> Result<fs::File, String> {
    retry_transient_lock(|| OpenOptions::new().create(true).read(true).write(true).open(path))
        .map_err(|e| e.to_string())
}

pub(crate) fn write_export_file_bytes_at(
    app: &AppHandle,
    project_id: &str,
    file_name: &str,
    position: u64,
    contents: &[u8],
) -> Result<(), String> {
    let dir = clipper_project_exports_dir(app, project_id)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = clipper_export_file_path(app, project_id, file_name)?;
    let mut file = open_for_positional_write(&path)?;
    file.seek(SeekFrom::Start(position))
        .map_err(|e| e.to_string())?;
    file.write_all(contents).map_err(|e| e.to_string())?;
    Ok(())
}

pub(crate) fn write_project_data_file_bytes_at(
    app: &AppHandle,
    project_id: &str,
    file_name: &str,
    position: u64,
    contents: &[u8],
) -> Result<(), String> {
    validate_export_file_name(file_name)?;
    let dir = clipper_project_data_dir(app, project_id)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(file_name);
    let mut file = open_for_positional_write(&path)?;
    if position == 0 {
        file.set_len(0).map_err(|e| e.to_string())?;
    }
    file.seek(SeekFrom::Start(position))
        .map_err(|e| e.to_string())?;
    file.write_all(contents).map_err(|e| e.to_string())?;
    Ok(())
}
