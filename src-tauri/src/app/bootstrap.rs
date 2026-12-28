use std::sync::Arc;

#[cfg(any(windows, target_os = "linux"))]
use crate::app::distribution;
use crate::app::{protocols, window};
use crate::invoke_handler;
use crate::storage::database;
use crate::transcription::ParakeetService;
use crate::video::jobs::registry::NativeJobRegistry;
use tauri::Manager;
use tauri_plugin_log::{Target, TargetKind};

/// Logs to stderr and ignores write failures. The built-in stderr target panics when
/// the other end of the pipe is gone, which would close the whole app.
fn stderr_log_target() -> Target {
    use std::io::Write;
    use tauri_plugin_log::fern;

    let output = fern::Output::call(|record| {
        let _ = writeln!(std::io::stderr(), "{}", record.args());
    });
    Target::new(TargetKind::Dispatch(fern::Dispatch::new().chain(output)))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().plugin(
        tauri_plugin_log::Builder::new()
            .targets([stderr_log_target()])
            .build(),
    );
    #[cfg(any(windows, target_os = "linux"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
        window::focus_main_window(app);
    }));
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_deep_link::init());
    #[cfg(all(desktop, feature = "updater"))]
    let builder = if crate::commands::app_updates::should_register_updater_plugin() {
        builder.plugin(tauri_plugin_updater::Builder::new().build())
    } else {
        builder
    };
    protocols::register(builder)
        .manage(NativeJobRegistry::default())
        .manage(crate::commands::app_updates::PendingUpdate::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(invoke_handler!())
        .setup(|app| {
            app.manage(crate::infra::sandbox_bookmarks::SandboxBookmarkStore::load(app.handle()));
            app.manage(ParakeetService::new(app.handle().clone()));
            let local_db = tauri::async_runtime::block_on(database::initialize_database(app.handle())).map_err(std::io::Error::other)?;
            let recovery = crate::clipper::data::clipper_projects_root(app.handle()).and_then(|root| {
                tauri::async_runtime::block_on(crate::clipper::range_reset::recover_all(&local_db.database, &root))
            });
            if let Err(error) = recovery {
                log::warn!("Some staged range files could not be recovered: {error}");
            }
            let db_for_mcp = Arc::new(local_db.database.clone());
            let db_for_cleanup = local_db.database.clone();
            let app_for_cleanup = app.handle().clone();
            app.manage(local_db);
            tauri::async_runtime::spawn(async move {
                match crate::storage::export_cleanup::purge_missing_on_disk(
                    &app_for_cleanup,
                    &db_for_cleanup,
                    None,
                )
                .await
                {
                    Ok(count) if count > 0 => {
                        log::info!("Purged {count} clipper exports missing on disk");
                    }
                    Ok(_) => {}
                    Err(error) => {
                        log::warn!("Failed to purge missing clipper exports: {error}");
                    }
                }

                match crate::storage::export_cleanup::delete_orphaned_project_exports(&db_for_cleanup)
                    .await
                {
                    Ok(count) if count > 0 => {
                        log::info!("Purged {count} orphaned clipper exports");
                    }
                    Ok(_) => {}
                    Err(error) => {
                        log::warn!("Failed to purge orphaned clipper exports: {error}");
                    }
                }
            });
            let mcp_port = crate::mcp::resolve_mcp_http_port();
            if let Ok(mcp_http) = tauri::async_runtime::block_on(
                crate::mcp::start_mcp_http_server(app.handle().clone(), db_for_mcp, mcp_port),
            ) {
                app.manage(mcp_http);
            } else {
                log::error!("Open Clipper MCP HTTP server failed to start on port {mcp_port}");
            }
            #[cfg(any(windows, target_os = "linux"))]
            if !distribution::is_packaged() {
                use tauri_plugin_deep_link::DeepLinkExt;
                app.deep_link().register_all()?;
            }
            #[cfg(windows)]
            if let Some(window) = app.get_webview_window("main") {
                window::apply_webview_background(&window);
                window::attach_webview_crash_recovery(&window);
            }
            #[cfg(windows)]
            super::touchpad_gestures::start(app.handle().clone());
            // The main window is intentionally created hidden to avoid a white WebView
            // flash. Always reveal it once native initialization has completed: without
            // this fallback a production/preview launch can remain running but invisible.
            window::show_main_window(app.handle());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Tauri application")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            match event {
                tauri::RunEvent::Opened { urls } => {
                    let summary: Vec<String> = urls
                        .iter()
                        .map(|url| {
                            format!(
                                "{}://{}{}",
                                url.scheme(),
                                url.host_str().unwrap_or(""),
                                url.path()
                            )
                        })
                        .collect();
                    log::info!("Received macOS deep link(s): {summary:?}");
                    window::focus_main_window(app);
                }
                tauri::RunEvent::Exit => {
                    if let Some(bookmarks) =
                        app.try_state::<crate::infra::sandbox_bookmarks::SandboxBookmarkStore>()
                    {
                        bookmarks.release_all();
                    }
                }
                _ => {}
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}
