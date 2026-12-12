#[cfg(target_os = "linux")]
mod desktop_drop;
pub mod link_preview;
mod live;
pub mod mcp_clients;
pub mod mcp_server;
pub mod nodal_format;
mod preview;
mod updates;
pub mod social_import;
pub mod starter_data;
pub mod workspace;

use link_preview::LinkMetadata;
use mcp_clients::{AiCanvasLink, McpManualConfig, McpOverview, McpSettings, PinCanvasResult};
use mcp_server::AiLiveEvent;
use nodal_format::{CanvasTemplateId, NodalAssetMap, NodalDocument};
use social_import::SocialImportResult;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use url::Url;
use workspace::{
    CreateCanvasResult, ExportCanvasResult, LoadedCanvas, MoveEntryResult, RenameEntryResult,
    SaveCanvasResult, WorkspaceManager, WorkspaceTree,
};

pub const OPEN_FILE_EVENT: &str = "nodal://open-file";
pub const AI_LIVE_EVENT: &str = "nodal://ai-event";

/// Lightweight JSONL log tailer streaming `AiLiveEvent` records emitted by
/// `nodal-mcp` / `nodal --mcp` directly to the live Tauri frontend.
pub struct AiEventTailer {
    path: PathBuf,
    offset: u64,
    carry: String,
}

impl AiEventTailer {
    /// Seeks to the current end of `path` (if it exists) so stale historical
    /// events from prior sessions are never replayed on app startup.
    pub fn open_at_end(path: PathBuf) -> Self {
        let offset = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        Self {
            path,
            offset,
            carry: String::new(),
        }
    }

    /// Reads newly appended newline-terminated `AiLiveEvent` records, safely
    /// handling log truncation/rotation and partial mid-write flushes.
    pub fn poll_new_events(&mut self) -> Vec<AiLiveEvent> {
        let Ok(meta) = std::fs::metadata(&self.path) else {
            self.offset = 0;
            self.carry.clear();
            return Vec::new();
        };
        let len = meta.len();
        if len < self.offset {
            self.offset = 0;
            self.carry.clear();
        }
        if len == self.offset {
            return Vec::new();
        }

        let Ok(mut file) = std::fs::File::open(&self.path) else {
            return Vec::new();
        };
        if file.seek(SeekFrom::Start(self.offset)).is_err() {
            return Vec::new();
        }
        let mut buf = Vec::new();
        if file.read_to_end(&mut buf).is_err() || buf.is_empty() {
            return Vec::new();
        }
        self.offset = self.offset.saturating_add(buf.len() as u64);
        self.carry.push_str(&String::from_utf8_lossy(&buf));

        let mut events = Vec::new();
        while let Some(nl_pos) = self.carry.find('\n') {
            let line: String = self.carry.drain(..=nl_pos).collect();
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(evt) = serde_json::from_str::<AiLiveEvent>(trimmed) {
                events.push(evt);
            }
        }
        events
    }
}

pub struct AppState {
    pub workspace: WorkspaceManager,
    pub pending_open_file: Mutex<Option<String>>,
}

impl AppState {
    fn peek_pending_open_file(&self) -> Option<String> {
        self.pending_open_file
            .lock()
            .ok()
            .and_then(|guard| guard.clone())
    }

    fn take_pending_open_file(&self) -> Option<String> {
        self.pending_open_file
            .lock()
            .ok()
            .and_then(|mut guard| guard.take())
    }

    #[cfg(any(target_os = "macos", target_os = "ios"))]
    fn set_pending_open_file(&self, path: String) {
        if let Ok(mut guard) = self.pending_open_file.lock() {
            *guard = Some(path);
        }
    }
}

pub fn extract_nodal_path_from_args<I, S>(args: I) -> Option<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    for raw in args {
        let arg = raw.as_ref().trim();
        if arg.is_empty() || arg.starts_with('-') {
            continue;
        }
        let candidate = if arg.starts_with("file://") {
            Url::parse(arg).ok().and_then(|u| u.to_file_path().ok())
        } else {
            Some(PathBuf::from(arg))
        };

        if let Some(pb) = candidate {
            if workspace::is_nodal_path(&pb) && pb.is_file() {
                let canon = pb.canonicalize().unwrap_or(pb);
                return Some(canon.to_string_lossy().to_string());
            }
        }
    }
    None
}

fn focus_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[tauri::command]
fn get_workspace_tree(state: State<'_, AppState>) -> Result<WorkspaceTree, String> {
    state
        .workspace
        .get_workspace_tree(state.peek_pending_open_file())
}

#[tauri::command]
fn set_workspace_root(
    state: State<'_, AppState>,
    root_path: String,
) -> Result<WorkspaceTree, String> {
    state
        .workspace
        .set_workspace_root(root_path, state.peek_pending_open_file())
}

#[tauri::command]
fn create_folder(
    state: State<'_, AppState>,
    parent_rel_path: String,
    name: String,
) -> Result<WorkspaceTree, String> {
    state
        .workspace
        .create_folder(parent_rel_path, name, state.peek_pending_open_file())
}

#[tauri::command]
fn rename_entry(
    state: State<'_, AppState>,
    rel_path: String,
    new_name: String,
) -> Result<RenameEntryResult, String> {
    state
        .workspace
        .rename_entry(rel_path, new_name, state.peek_pending_open_file())
}

#[tauri::command]
fn delete_entry(
    state: State<'_, AppState>,
    rel_path: String,
) -> Result<WorkspaceTree, String> {
    state
        .workspace
        .delete_entry(rel_path, state.peek_pending_open_file())
}

#[tauri::command]
fn move_entry(
    state: State<'_, AppState>,
    source_rel_path: String,
    target_folder_rel_path: String,
) -> Result<MoveEntryResult, String> {
    state.workspace.move_entry(
        source_rel_path,
        target_folder_rel_path,
        state.peek_pending_open_file(),
    )
}

#[tauri::command]
fn create_canvas(
    state: State<'_, AppState>,
    parent_rel_path: String,
    name: String,
    template: Option<CanvasTemplateId>,
) -> Result<CreateCanvasResult, String> {
    state.workspace.create_canvas(
        parent_rel_path,
        name,
        template,
        state.peek_pending_open_file(),
    )
}

#[tauri::command]
async fn preview_canvas(state: State<'_, AppState>, path: String) -> Result<preview::CanvasPreview, String> {
    let path = state.workspace.preview_path(&path)?;
    tauri::async_runtime::spawn_blocking(move || preview::read(&path))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
fn open_canvas(state: State<'_, AppState>, path: String) -> Result<LoadedCanvas, String> {
    state.workspace.open_canvas(path)
}

#[tauri::command]
fn save_canvas(
    state: State<'_, AppState>,
    path: String,
    document: NodalDocument,
    assets: NodalAssetMap,
) -> Result<SaveCanvasResult, String> {
    state.workspace.save_canvas(path, document, assets)
}

#[tauri::command]
fn export_canvas_copy(
    state: State<'_, AppState>,
    source_path: String,
    dest_path: String,
    document: Option<NodalDocument>,
    assets: Option<NodalAssetMap>,
) -> Result<ExportCanvasResult, String> {
    state
        .workspace
        .export_canvas_copy(source_path, dest_path, document, assets)
}

// HTML drop events provide file bytes, not a native path. Decode with the
// same validation and copy-on-import semantics as the file picker.
#[tauri::command]
fn import_canvas_bytes(
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<CreateCanvasResult, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected a .nodal file.".into());
    };
    let header = request.headers().get("x-nodal-import")
        .ok_or("Missing canvas name.")?;
    let params = url::form_urlencoded::parse(header.as_bytes())
        .collect::<std::collections::HashMap<_, _>>();
    let name = params.get("name").ok_or("Missing canvas name.")?;
    let decoded = nodal_format::decode_nodal_bytes(bytes)?;
    state.workspace.import_decoded(
        std::path::Path::new(name.as_ref()),
        decoded,
        params.get("folder").map(|s| s.to_string()),
        state.peek_pending_open_file(),
    )
}

#[tauri::command]
fn import_canvas_file(
    state: State<'_, AppState>,
    source_path: String,
    target_folder_rel_path: Option<String>,
) -> Result<CreateCanvasResult, String> {
    state.workspace.import_canvas_file(
        source_path,
        target_folder_rel_path,
        state.peek_pending_open_file(),
    )
}

#[tauri::command]
async fn fetch_link_metadata(url: String) -> Result<LinkMetadata, String> {
    link_preview::fetch_link_metadata(url).await
}

#[tauri::command]
async fn import_social_url(url: String) -> Result<SocialImportResult, String> {
    social_import::import_social_url(url).await
}

#[tauri::command]
fn mcp_scan_clients(state: State<'_, AppState>) -> Result<McpOverview, String> {
    let root = state.workspace.active_workspace_root()?;
    mcp_clients::scan_clients_overview(&root)
}

#[tauri::command]
fn mcp_connect_client(
    state: State<'_, AppState>,
    client_id: String,
) -> Result<McpOverview, String> {
    let root = state.workspace.active_workspace_root()?;
    mcp_clients::connect_client(&client_id, &root)
}

#[tauri::command]
fn mcp_disconnect_client(
    state: State<'_, AppState>,
    client_id: String,
) -> Result<McpOverview, String> {
    let root = state.workspace.active_workspace_root()?;
    mcp_clients::disconnect_client(&client_id, &root)
}

#[tauri::command]
fn mcp_connect_all_detected(state: State<'_, AppState>) -> Result<McpOverview, String> {
    let root = state.workspace.active_workspace_root()?;
    mcp_clients::connect_all_detected(&root)
}

#[tauri::command]
fn mcp_update_settings(
    state: State<'_, AppState>,
    settings: McpSettings,
) -> Result<McpOverview, String> {
    let root = state.workspace.active_workspace_root()?;
    mcp_clients::update_settings(settings, &root)
}

#[tauri::command]
fn mcp_get_manual_config(state: State<'_, AppState>) -> Result<McpManualConfig, String> {
    let root = state.workspace.active_workspace_root()?;
    Ok(mcp_clients::get_manual_config(&root))
}

#[tauri::command]
fn mcp_pin_canvas_for_client(
    state: State<'_, AppState>,
    client_id: String,
    canvas_path: String,
) -> Result<PinCanvasResult, String> {
    let root = state.workspace.active_workspace_root()?;
    mcp_clients::pin_canvas_for_client(&client_id, &canvas_path, &root)
}

#[tauri::command]
fn mcp_get_active_canvas_links() -> Vec<AiCanvasLink> {
    mcp_clients::get_active_canvas_links()
}

#[tauri::command]
fn startup_invite(app: AppHandle) -> Option<String> {
    app.deep_link()
        .get_current()
        .ok()
        .flatten()?
        .into_iter()
        .find(|url| url.scheme() == "nodal" && matches!(url.host_str(), Some("join" | "friend")))
        .map(|url| url.to_string())
}

#[tauri::command]
fn get_startup_open_file(state: State<'_, AppState>) -> Option<String> {
    state.take_pending_open_file()
}

#[tauri::command]
fn open_external_url(app: AppHandle, url: String) -> Result<(), String> {
    let parsed = link_preview::normalize_http_url(&url)?;
    app.opener()
        .open_url(parsed.as_str(), None::<&str>)
        .map_err(|e| format!("Failed to open URL in browser: {e}"))
}

#[tauri::command]
async fn open_nodal_file_dialog(app: AppHandle) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("Open .nodal Canvas")
        .add_filter("Nodal Canvas", &["nodal"])
        .pick_file(move |picked| {
            let resolved = picked
                .and_then(|fp| fp.into_path().ok())
                .map(|p| p.to_string_lossy().to_string());
            let _ = tx.send(resolved);
        });
    rx.await
        .map_err(|_| "File picker dialog closed unexpectedly.".to_string())
}

#[tauri::command]
async fn pick_workspace_folder_dialog(app: AppHandle) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("Choose Nodal Workspace Folder")
        .pick_folder(move |picked| {
            let resolved = picked
                .and_then(|fp| fp.into_path().ok())
                .map(|p| p.to_string_lossy().to_string());
            let _ = tx.send(resolved);
        });
    rx.await
        .map_err(|_| "Folder picker dialog closed unexpectedly.".to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let initial_open = extract_nodal_path_from_args(std::env::args().skip(1));
    let app_state = AppState {
        workspace: WorkspaceManager::default_desktop(),
        pending_open_file: Mutex::new(initial_open),
    };

    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init());

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            #[cfg(any(target_os = "windows", target_os = "linux"))]
            app.deep_link().handle_cli_arguments(args.iter());
            if let Some(nodal_path) = extract_nodal_path_from_args(args.iter().skip(1)) {
                let _ = app.emit(OPEN_FILE_EVENT, nodal_path);
            }
            focus_main_window(app);
        }));
    }

    let context = tauri::generate_context!();
    #[cfg(target_os = "linux")]
    let context = {
        let mut context = context;
        for window in &mut context.config_mut().app.windows {
            window.drag_drop_enabled = true;
        }
        builder = builder
            .manage(desktop_drop::DroppedImages::default())
            .on_window_event(desktop_drop::handle);
        context
    };

    let app = builder
        .plugin(tauri_plugin_deep_link::init())
        .manage(app_state)
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updates::Updates::default())
        .manage(live::Live::default())
        .manage(live::friends::Friends::default())
        .setup(|app| {
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let mut tailer = AiEventTailer::open_at_end(mcp_server::ai_events_log_path());
                let mut ticker = tokio::time::interval(Duration::from_millis(120));
                ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                loop {
                    ticker.tick().await;
                    for evt in tailer.poll_new_events() {
                        let _ = handle.emit(AI_LIVE_EVENT, &evt);
                    }
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            live::friends::friend_identity,
            live::friends::friends_start,
            live::friends::friends_stop,
            live::friends::friend_connect,
            live::friends::friend_send,
            live::friends::friend_disconnect,
            live::live_start,
            live::live_send,
            live::live_stop,
            get_workspace_tree,
            set_workspace_root,
            create_folder,
            rename_entry,
            delete_entry,
            move_entry,
            create_canvas,
            preview_canvas,
            updates::check_for_updates,
            updates::download_update,
            updates::install_update,
            open_canvas,
            save_canvas,
            export_canvas_copy,
            import_canvas_file,
            import_canvas_bytes,
            #[cfg(target_os = "linux")]
            desktop_drop::take_dropped_image,
            fetch_link_metadata,
            import_social_url,
            mcp_scan_clients,
            mcp_connect_client,
            mcp_disconnect_client,
            mcp_connect_all_detected,
            mcp_update_settings,
            mcp_get_manual_config,
            mcp_pin_canvas_for_client,
            mcp_get_active_canvas_links,
            startup_invite,
            get_startup_open_file,
            open_external_url,
            open_nodal_file_dialog,
            pick_workspace_folder_dialog,
        ])
        .build(context)
        .expect("error while building Nodal Tauri application");

    app.run(|app_handle, event| {
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        if let tauri::RunEvent::Opened { urls } = event {
            for url in urls {
                if let Ok(path) = url.to_file_path() {
                    if workspace::is_nodal_path(&path) && path.is_file() {
                        let path_str = path
                            .canonicalize()
                            .unwrap_or(path)
                            .to_string_lossy()
                            .to_string();
                        if let Some(state) = app_handle.try_state::<AppState>() {
                            state.set_pending_open_file(path_str.clone());
                        }
                        let _ = app_handle.emit(OPEN_FILE_EVENT, path_str);
                        focus_main_window(app_handle);
                        break;
                    }
                }
            }
            return;
        }
        let _ = (app_handle, event);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn extracts_nodal_path_from_cli_and_file_urls() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("Sample Board.nodal");
        fs::write(&file, b"placeholder").unwrap();

        let from_plain = extract_nodal_path_from_args([
            "--flag",
            "/nonexistent/missing.nodal",
            file.to_string_lossy().as_ref(),
        ]);
        assert!(from_plain.is_some());
        assert!(from_plain.unwrap().ends_with("Sample Board.nodal"));

        let file_url = Url::from_file_path(&file).unwrap().to_string();
        let from_url = extract_nodal_path_from_args([file_url.as_str()]);
        assert!(from_url.is_some());
        assert!(from_url.unwrap().ends_with("Sample Board.nodal"));
    }

    #[test]
    fn ai_event_tailer_skips_stale_handles_partials_and_rotation() {
        use crate::mcp_server::{AiChoreographyOp, AiLiveEventPhase};
        use std::io::Write;

        let dir = tempdir().unwrap();
        let log_path = dir.path().join("ai-events.jsonl");

        let make_evt = |id: &str, phase: AiLiveEventPhase, op: Option<AiChoreographyOp>| AiLiveEvent {
            id: id.into(),
            client_id: "antigravity".into(),
            client_name: "Antigravity".into(),
            canvas_path: "/tmp/demo.nodal".into(),
            phase,
            status_text: Some(format!("status {id}")),
            op,
            timestamp: "2026-12-12T16:40:00.000Z".into(),
        };

        // Pre-existing stale line before startup must be skipped
        let stale = serde_json::to_string(&make_evt("stale-0", AiLiveEventPhase::Start, None)).unwrap();
        fs::write(&log_path, format!("{stale}\n")).unwrap();

        let mut tailer = AiEventTailer::open_at_end(log_path.clone());
        assert!(tailer.poll_new_events().is_empty());

        // Append a complete line + a partial line without trailing newline
        let evt1 = serde_json::to_string(&make_evt(
            "evt-1",
            AiLiveEventPhase::Op,
            Some(AiChoreographyOp::Move {
                node_id: "n1".into(),
                to_x: 120.0,
                to_y: 240.0,
                label: Some("Align card".into()),
            }),
        ))
        .unwrap();
        let evt2 = serde_json::to_string(&make_evt("evt-2", AiLiveEventPhase::Finish, None)).unwrap();
        let split_at = evt2.len() / 2;

        {
            let mut f = fs::OpenOptions::new().append(true).open(&log_path).unwrap();
            write!(f, "{evt1}\n{}", &evt2[..split_at]).unwrap();
        }
        let batch1 = tailer.poll_new_events();
        assert_eq!(batch1.len(), 1);
        assert_eq!(batch1[0].id, "evt-1");

        // Flush remaining half of evt-2
        {
            let mut f = fs::OpenOptions::new().append(true).open(&log_path).unwrap();
            writeln!(f, "{}", &evt2[split_at..]).unwrap();
        }
        let batch2 = tailer.poll_new_events();
        assert_eq!(batch2.len(), 1);
        assert_eq!(batch2[0].id, "evt-2");

        // Simulate log truncation/rotation with a shorter fresh event
        let evt3 = serde_json::to_string(&make_evt("evt-3", AiLiveEventPhase::Start, None)).unwrap();
        fs::write(&log_path, format!("{evt3}\n")).unwrap();
        let batch3 = tailer.poll_new_events();
        assert_eq!(batch3.len(), 1);
        assert_eq!(batch3[0].id, "evt-3");
    }
}
