//! Persistent macOS App-Scoped Security-Scoped Bookmarks.
//!
//! Under the Mac App Store / TestFlight App Sandbox, `NSOpenPanel` grants access
//! to user-selected files (e.g. `~/Downloads/video.mp4`) only for the lifetime of
//! the current process. Creating a read-only security-scoped bookmark when the
//! user picks a file and resolving it on reopen preserves access across restarts
//! (and even across moves/renames on the same volume).
//!
//! Non-macOS targets and non-sandboxed macOS builds treat all operations as no-ops.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

#[cfg(target_os = "macos")]
use objc2::rc::{autoreleasepool, Retained};
#[cfg(target_os = "macos")]
use objc2::runtime::Bool;
#[cfg(target_os = "macos")]
use objc2_foundation::{
    NSData, NSString, NSURL, NSURLBookmarkCreationOptions, NSURLBookmarkResolutionOptions,
};

const BOOKMARKS_FILE_NAME: &str = "sandbox_bookmarks.json";
const BOOKMARKS_VERSION: u32 = 1;

#[derive(Debug, Default, Serialize, Deserialize)]
struct PersistedBookmarks {
    version: u32,
    entries: HashMap<String, String>,
}

#[cfg(target_os = "macos")]
struct ScopedUrl {
    url: Retained<NSURL>,
    active: bool,
}

// SAFETY: NSURL is immutable and thread-safe; mutations to the map holding
// ScopedUrl instances are serialized by the store's Mutex.
#[cfg(target_os = "macos")]
unsafe impl Send for ScopedUrl {}

#[cfg(target_os = "macos")]
impl Drop for ScopedUrl {
    fn drop(&mut self) {
        if self.active {
            unsafe {
                self.url.stopAccessingSecurityScopedResource();
            }
        }
    }
}

#[cfg(target_os = "macos")]
struct ActiveScope {
    _url: ScopedUrl,
    resolved_path: PathBuf,
}

struct BookmarkState {
    entries: HashMap<String, String>,
    #[cfg(target_os = "macos")]
    active: HashMap<String, ActiveScope>,
    #[cfg(target_os = "macos")]
    active_aliases: HashMap<String, PathBuf>,
}

pub struct SandboxBookmarkStore {
    storage_path: Option<PathBuf>,
    state: Mutex<BookmarkState>,
}

impl SandboxBookmarkStore {
    pub fn load(app: &AppHandle) -> Self {
        let storage_path = app
            .path()
            .app_data_dir()
            .ok()
            .map(|dir| dir.join(BOOKMARKS_FILE_NAME));
        Self::from_storage_path(storage_path)
    }

    pub fn from_storage_path(storage_path: Option<PathBuf>) -> Self {
        let entries = storage_path
            .as_deref()
            .map(load_persisted_entries)
            .unwrap_or_default();
        Self {
            storage_path,
            state: Mutex::new(BookmarkState {
                entries,
                #[cfg(target_os = "macos")]
                active: HashMap::new(),
                #[cfg(target_os = "macos")]
                active_aliases: HashMap::new(),
            }),
        }
    }

    /// Creates and persists a read-only security-scoped bookmark for `path`.
    /// No-op outside a macOS App Sandbox or for paths inside the sandbox container.
    pub fn save_bookmark(&self, path: &Path) -> Result<(), String> {
        #[cfg(target_os = "macos")]
        {
            if !is_sandboxed() || is_inside_sandbox_container(path) {
                return Ok(());
            }
            let encoded = create_security_scoped_bookmark_base64(path)?;
            self.store_encoded_bookmark(path, encoded)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = path;
            Ok(())
        }
    }

    /// Saves a bookmark only when no bookmark is already recorded for `path`.
    pub fn save_bookmark_if_missing(&self, path: &Path) -> Result<(), String> {
        #[cfg(target_os = "macos")]
        {
            if !is_sandboxed() || is_inside_sandbox_container(path) {
                return Ok(());
            }
            let key = normalize_key(path);
            let already_present = self
                .state
                .lock()
                .map_err(|error| error.to_string())?
                .entries
                .contains_key(&key);
            if already_present {
                return Ok(());
            }
            self.save_bookmark(path)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = path;
            Ok(())
        }
    }

    /// Resolves any saved security-scoped bookmark for `path` and starts
    /// security-scoped access for the process lifetime. Returns the resolved
    /// path (which may differ from `path` if the file was moved/renamed on disk),
    /// or the original `path` when no bookmark applies.
    pub fn ensure_access(&self, path: &Path) -> PathBuf {
        #[cfg(target_os = "macos")]
        {
            if !is_sandboxed() || is_inside_sandbox_container(path) {
                return path.to_path_buf();
            }

            let key = normalize_key(path);
            let encoded = {
                let Ok(guard) = self.state.lock() else {
                    return path.to_path_buf();
                };
                if let Some(scope) = guard.active.get(&key) {
                    return scope.resolved_path.clone();
                }
                if let Some(resolved) = guard.active_aliases.get(&key) {
                    return resolved.clone();
                }
                guard.entries.get(&key).cloned()
            };

            let Some(encoded) = encoded else {
                return path.to_path_buf();
            };

            let Ok(bytes) = BASE64.decode(&encoded) else {
                log::warn!("Invalid base64 bookmark data for '{}'", path.display());
                return path.to_path_buf();
            };

            match resolve_security_scoped_bookmark(&bytes) {
                Ok(resolved) => {
                    let resolved_path = resolved.resolved_path.clone();
                    let resolved_key = normalize_key(&resolved_path);
                    let mut updated_entries: Option<HashMap<String, String>> = None;

                    if let Ok(mut guard) = self.state.lock() {
                        if let Some(refreshed) = resolved.refreshed_base64 {
                            guard.entries.insert(key.clone(), refreshed.clone());
                            guard.entries.insert(resolved_key.clone(), refreshed);
                            updated_entries = Some(guard.entries.clone());
                        } else if resolved_key != key {
                            guard.entries.insert(resolved_key.clone(), encoded);
                            updated_entries = Some(guard.entries.clone());
                        }

                        if resolved_key != key {
                            guard
                                .active_aliases
                                .insert(resolved_key, resolved_path.clone());
                        }
                        guard.active.insert(
                            key,
                            ActiveScope {
                                _url: resolved.scoped_url,
                                resolved_path: resolved_path.clone(),
                            },
                        );
                    }

                    if let (Some(storage_path), Some(entries)) =
                        (self.storage_path.as_deref(), updated_entries)
                    {
                        if let Err(error) = persist_entries(storage_path, &entries) {
                            log::warn!("Could not persist refreshed sandbox bookmark: {error}");
                        }
                    }

                    resolved_path
                }
                Err(error) => {
                    log::warn!(
                        "Could not resolve security-scoped bookmark for '{}': {error}",
                        path.display()
                    );
                    path.to_path_buf()
                }
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            path.to_path_buf()
        }
    }

    /// Stops security-scoped access for all active bookmarks (called on app exit).
    pub fn release_all(&self) {
        #[cfg(target_os = "macos")]
        if let Ok(mut guard) = self.state.lock() {
            guard.active.clear();
            guard.active_aliases.clear();
        }
    }

    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    fn store_encoded_bookmark(&self, path: &Path, encoded: String) -> Result<(), String> {
        let mut keys = vec![normalize_key(path)];
        if let Ok(canonical) = std::fs::canonicalize(path) {
            let canonical_key = normalize_key(&canonical);
            if !keys.contains(&canonical_key) {
                keys.push(canonical_key);
            }
        }

        let snapshot = {
            let mut guard = self.state.lock().map_err(|error| error.to_string())?;
            for key in keys {
                guard.entries.insert(key, encoded.clone());
            }
            guard.entries.clone()
        };

        if let Some(storage_path) = self.storage_path.as_deref() {
            persist_entries(storage_path, &snapshot)?;
        }
        Ok(())
    }
}

#[tauri::command]
pub fn save_file_bookmark(
    path: String,
    bookmarks: State<'_, SandboxBookmarkStore>,
) -> Result<(), String> {
    if path.trim().is_empty() {
        return Ok(());
    }
    bookmarks.save_bookmark(Path::new(&path))
}

#[cfg(target_os = "macos")]
fn is_sandboxed() -> bool {
    std::env::var_os("APP_SANDBOX_CONTAINER_ID").is_some()
}

#[cfg(target_os = "macos")]
fn is_inside_sandbox_container(path: &Path) -> bool {
    // Inside a macOS App Sandbox, HOME resolves to ~/Library/Containers/<bundle-id>/Data.
    let Some(home) = std::env::var_os("HOME") else {
        return false;
    };
    let container_root = PathBuf::from(home);
    if path.starts_with(&container_root) {
        return true;
    }
    if let (Ok(canonical_path), Ok(canonical_root)) = (
        std::fs::canonicalize(path),
        std::fs::canonicalize(&container_root),
    ) {
        return canonical_path.starts_with(&canonical_root);
    }
    false
}

fn normalize_key(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let trimmed = raw.trim_end_matches('/');
    if trimmed.is_empty() && raw.starts_with('/') {
        "/".to_string()
    } else {
        trimmed.to_string()
    }
}

fn load_persisted_entries(path: &Path) -> HashMap<String, String> {
    let Ok(contents) = std::fs::read_to_string(path) else {
        return HashMap::new();
    };
    match serde_json::from_str::<PersistedBookmarks>(&contents) {
        Ok(parsed) => parsed.entries,
        Err(error) => {
            log::warn!(
                "Could not parse sandbox bookmarks file '{}': {error}",
                path.display()
            );
            HashMap::new()
        }
    }
}

fn persist_entries(path: &Path, entries: &HashMap<String, String>) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let payload = PersistedBookmarks {
        version: BOOKMARKS_VERSION,
        entries: entries.clone(),
    };
    let serialized = serde_json::to_string(&payload).map_err(|error| error.to_string())?;
    let temp_path = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    std::fs::write(&temp_path, serialized).map_err(|error| error.to_string())?;
    if let Err(error) = std::fs::rename(&temp_path, path) {
        let _ = std::fs::remove_file(&temp_path);
        return Err(error.to_string());
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn create_security_scoped_bookmark_base64(path: &Path) -> Result<String, String> {
    create_bookmark_base64_with_options(
        path,
        NSURLBookmarkCreationOptions::WithSecurityScope
            | NSURLBookmarkCreationOptions::SecurityScopeAllowOnlyReadAccess,
    )
}

#[cfg(target_os = "macos")]
fn create_bookmark_base64_with_options(
    path: &Path,
    options: NSURLBookmarkCreationOptions,
) -> Result<String, String> {
    autoreleasepool(|_| {
        let ns_path = NSString::from_str(&path.to_string_lossy());
        let url = NSURL::fileURLWithPath(&ns_path);
        let data = url
            .bookmarkDataWithOptions_includingResourceValuesForKeys_relativeToURL_error(
                options, None, None,
            )
            .map_err(|error| {
                format!(
                    "Failed to create bookmark for '{}': {}",
                    path.display(),
                    error.localizedDescription()
                )
            })?;
        Ok(BASE64.encode(data.to_vec()))
    })
}

#[cfg(target_os = "macos")]
struct ResolvedBookmark {
    scoped_url: ScopedUrl,
    resolved_path: PathBuf,
    refreshed_base64: Option<String>,
}

#[cfg(target_os = "macos")]
fn resolve_security_scoped_bookmark(bytes: &[u8]) -> Result<ResolvedBookmark, String> {
    resolve_bookmark_with_options(
        bytes,
        NSURLBookmarkResolutionOptions::WithSecurityScope
            | NSURLBookmarkResolutionOptions::WithoutUI,
        true,
    )
}

#[cfg(target_os = "macos")]
fn resolve_bookmark_with_options(
    bytes: &[u8],
    options: NSURLBookmarkResolutionOptions,
    security_scoped: bool,
) -> Result<ResolvedBookmark, String> {
    autoreleasepool(|_| {
        let data = NSData::with_bytes(bytes);
        let mut is_stale = Bool::NO;
        let url = unsafe {
            NSURL::URLByResolvingBookmarkData_options_relativeToURL_bookmarkDataIsStale_error(
                &data,
                options,
                None,
                &mut is_stale,
            )
        }
        .map_err(|error| format!("Failed to resolve bookmark: {}", error.localizedDescription()))?;

        let started = if security_scoped {
            let ok = unsafe { url.startAccessingSecurityScopedResource() };
            if !ok {
                log::warn!("startAccessingSecurityScopedResource returned false");
            }
            ok
        } else {
            false
        };

        let resolved_path = url
            .path()
            .map(|p| PathBuf::from(p.to_string()))
            .ok_or_else(|| "Resolved bookmark URL has no filesystem path".to_string())?;

        let refreshed_base64 = if is_stale.as_bool() {
            let create_options = if security_scoped {
                NSURLBookmarkCreationOptions::WithSecurityScope
                    | NSURLBookmarkCreationOptions::SecurityScopeAllowOnlyReadAccess
            } else {
                NSURLBookmarkCreationOptions::empty()
            };
            url.bookmarkDataWithOptions_includingResourceValuesForKeys_relativeToURL_error(
                create_options,
                None,
                None,
            )
            .ok()
            .map(|fresh| BASE64.encode(fresh.to_vec()))
        } else {
            None
        };

        Ok(ResolvedBookmark {
            scoped_url: ScopedUrl {
                url,
                active: started,
            },
            resolved_path,
            refreshed_base64,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_trailing_slashes_without_breaking_root() {
        assert_eq!(normalize_key(Path::new("/Users/test/Downloads/doom.mp4")), "/Users/test/Downloads/doom.mp4");
        assert_eq!(normalize_key(Path::new("/Users/test/Downloads/")), "/Users/test/Downloads");
        assert_eq!(normalize_key(Path::new("/")), "/");
    }

    #[test]
    fn persists_and_reloads_bookmarks_atomically() {
        let dir = std::env::temp_dir().join(format!("clipper-bookmarks-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let storage = dir.join(BOOKMARKS_FILE_NAME);
        let sample_file = dir.join("doom.mp4");
        std::fs::write(&sample_file, b"video").unwrap();

        let store = SandboxBookmarkStore::from_storage_path(Some(storage.clone()));
        store
            .store_encoded_bookmark(&sample_file, BASE64.encode(b"bookmark-bytes"))
            .unwrap();

        let reloaded = SandboxBookmarkStore::from_storage_path(Some(storage.clone()));
        let guard = reloaded.state.lock().unwrap();
        assert_eq!(
            guard.entries.get(&normalize_key(&sample_file)).map(String::as_str),
            Some(BASE64.encode(b"bookmark-bytes").as_str())
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn tolerates_corrupt_bookmarks_file() {
        let dir = std::env::temp_dir().join(format!("clipper-bookmarks-bad-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let storage = dir.join(BOOKMARKS_FILE_NAME);
        std::fs::write(&storage, "{not valid json").unwrap();

        let store = SandboxBookmarkStore::from_storage_path(Some(storage));
        assert!(store.state.lock().unwrap().entries.is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn roundtrips_macos_url_bookmark_and_tracks_renamed_file() {
        let dir = std::env::temp_dir().join(format!("clipper-nsurl-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let original = dir.join("doom.mp4");
        std::fs::write(&original, b"doom-clip").unwrap();

        let encoded =
            create_bookmark_base64_with_options(&original, NSURLBookmarkCreationOptions::empty())
                .unwrap();
        let bytes = BASE64.decode(&encoded).unwrap();

        let renamed = dir.join("doom-renamed.mp4");
        std::fs::rename(&original, &renamed).unwrap();

        let resolved = resolve_bookmark_with_options(
            &bytes,
            NSURLBookmarkResolutionOptions::WithoutUI,
            false,
        )
        .unwrap();
        assert_eq!(
            std::fs::canonicalize(&resolved.resolved_path).unwrap(),
            std::fs::canonicalize(&renamed).unwrap()
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
