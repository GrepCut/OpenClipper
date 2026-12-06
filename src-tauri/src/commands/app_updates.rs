use serde::Serialize;
#[cfg(feature = "updater")]
use std::sync::Mutex;
use tauri::{ipc::Channel, AppHandle, State};
#[cfg(feature = "updater")]
use tauri_plugin_updater::{Update, UpdaterExt};
#[cfg(feature = "updater")]
use url::Url;

use crate::app::distribution;

#[cfg(feature = "updater")]
const FALLBACK_UPDATER_ENDPOINT: &str =
    "https://api.grepcut.com/api/app-updates/check/{{target}}/{{arch}}/{{current_version}}?channel=stable&product=open-clipper";

fn store_update_message() -> String {
    format!(
        "Updates for this installation are managed by {}.",
        distribution::store_name()
    )
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMetadata {
    version: String,
    current_version: String,
    date: Option<String>,
    body: Option<String>,
}

#[cfg_attr(not(feature = "updater"), allow(dead_code))]
#[derive(Clone, Serialize)]
#[serde(tag = "event", content = "data")]
pub enum DownloadEvent {
    #[serde(rename_all = "camelCase")]
    Started {
        content_length: Option<u64>,
    },
    #[serde(rename_all = "camelCase")]
    Progress {
        chunk_length: usize,
    },
    Finished,
}

#[cfg(feature = "updater")]
#[derive(Default)]
pub struct PendingUpdate(pub Mutex<Option<Update>>);

#[cfg(not(feature = "updater"))]
#[derive(Default)]
pub struct PendingUpdate;

#[tauri::command]
pub fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[tauri::command]
pub fn get_app_name() -> String {
    "Open Clipper".to_string()
}

#[cfg(feature = "updater")]
pub(crate) fn should_register_updater_plugin() -> bool {
    !distribution::is_packaged()
        && (cfg!(windows)
            || option_env!("OPEN_CLIPPER_UPDATER_PUBKEY")
                .is_some_and(|value| !value.trim().is_empty()))
}

#[tauri::command]
pub fn is_app_updater_enabled() -> bool {
    #[cfg(feature = "updater")]
    {
        should_register_updater_plugin()
    }
    #[cfg(not(feature = "updater"))]
    {
        false
    }
}

#[cfg(feature = "updater")]
#[tauri::command]
pub async fn check_for_app_update(
    app: AppHandle,
    pending_update: State<'_, PendingUpdate>,
) -> Result<Option<UpdateMetadata>, String> {
    if !is_app_updater_enabled() {
        return Err(store_update_message());
    }

    let update = app
        .updater_builder()
        .endpoints(vec![updater_endpoint()?])
        .map_err(|error| error.to_string())?
        .pubkey(updater_pubkey()?)
        .build()
        .map_err(|error| error.to_string())?
        .check()
        .await
        .map_err(|error| error.to_string())?;

    let metadata = update.as_ref().map(|update| UpdateMetadata {
        version: update.version.clone(),
        current_version: update.current_version.clone(),
        date: update.date.map(|date| date.to_string()),
        body: update.body.clone(),
    });

    *pending_update.0.lock().map_err(|error| error.to_string())? = update;

    Ok(metadata)
}

#[cfg(not(feature = "updater"))]
#[tauri::command]
pub async fn check_for_app_update(
    _app: AppHandle,
    _pending_update: State<'_, PendingUpdate>,
) -> Result<Option<UpdateMetadata>, String> {
    Err(store_update_message())
}

#[cfg(feature = "updater")]
#[tauri::command]
pub async fn install_app_update(
    app: AppHandle,
    pending_update: State<'_, PendingUpdate>,
    on_event: Channel<DownloadEvent>,
) -> Result<(), String> {
    if !is_app_updater_enabled() {
        return Err(store_update_message());
    }

    #[cfg(target_os = "windows")]
    let _ = &app;

    let Some(update) = pending_update
        .0
        .lock()
        .map_err(|error| error.to_string())?
        .take()
    else {
        return Err("There is no pending update to install".to_string());
    };

    let mut started = false;

    update
        .download_and_install(
            |chunk_length, content_length| {
                if !started {
                    let _ = on_event.send(DownloadEvent::Started { content_length });
                    started = true;
                }

                let _ = on_event.send(DownloadEvent::Progress { chunk_length });
            },
            || {
                let _ = on_event.send(DownloadEvent::Finished);
            },
        )
        .await
        .map_err(|error| error.to_string())?;

    #[cfg(not(target_os = "windows"))]
    app.restart();

    #[cfg(target_os = "windows")]
    return Ok(());
}

#[cfg(not(feature = "updater"))]
#[tauri::command]
pub async fn install_app_update(
    _app: AppHandle,
    _pending_update: State<'_, PendingUpdate>,
    _on_event: Channel<DownloadEvent>,
) -> Result<(), String> {
    Err(store_update_message())
}

#[cfg(feature = "updater")]
fn updater_endpoint() -> Result<Url, String> {
    let endpoint = option_env!("OPEN_CLIPPER_UPDATER_ENDPOINT")
        .filter(|value| !value.trim().is_empty())
        .unwrap_or(FALLBACK_UPDATER_ENDPOINT)
        .to_string();

    Url::parse(&endpoint).map_err(|error| error.to_string())
}

#[cfg(feature = "updater")]
fn updater_pubkey() -> Result<&'static str, String> {
    option_env!("OPEN_CLIPPER_UPDATER_PUBKEY")
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| {
            "Updater is not configured: OPEN_CLIPPER_UPDATER_PUBKEY is missing from the build environment."
                .to_string()
        })
}
