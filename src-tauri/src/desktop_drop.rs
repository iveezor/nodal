// WebKitGTK can deliver file:// strings without any DOM File objects.
// Pass only the files received through the native window drop event.
use serde::Serialize;
use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::sync::Mutex;
use tauri::{Emitter, Manager, State};

const MAX_IMAGE_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Default)]
pub struct DroppedImages(Mutex<HashMap<String, File>>);

#[derive(Serialize, Clone)]
struct Image {
    id: String,
    name: String,
    mime: &'static str,
}

fn image_at(path: &Path, remaining: &mut u64) -> Option<(Image, File)> {
    let mime = match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        _ => return None,
    };
    if !path.is_absolute() || !path.symlink_metadata().ok()?.is_file() {
        return None;
    }
    let file = File::open(path).ok()?;
    let size = file.metadata().ok()?.len();
    *remaining = remaining.checked_sub(size)?;
    let name = path.file_name()?.to_string_lossy().into_owned();
    let id = uuid::Uuid::new_v4().to_string();
    Some((Image { id, name, mime }, file))
}

pub fn handle(window: &tauri::Window, event: &tauri::WindowEvent) {
    let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, position }) = event else {
        return;
    };
    let state = window.state::<DroppedImages>();
    let Ok(mut pending) = state.0.lock() else {
        return;
    };
    pending.clear();
    let board = paths
        .iter()
        .find(|p| p.is_absolute() && crate::workspace::is_nodal_path(p) && p.is_file());
    let mut remaining = MAX_IMAGE_BYTES;
    let mut images = Vec::new();
    let mut skipped = false;
    for path in paths.iter().take(32) {
        if let Some((image, file)) = image_at(path, &mut remaining) {
            pending.insert(image.id.clone(), file);
            images.push(image);
        } else if !crate::workspace::is_nodal_path(path) {
            skipped = true;
        }
    }
    // Unused drops (for example over a modal) must not keep files open.
    if !pending.is_empty() {
        let ids: Vec<_> = pending.keys().cloned().collect();
        let handle = window.app_handle().clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(30)).await;
            if let Ok(mut files) = handle.state::<DroppedImages>().0.lock() {
                for id in ids {
                    files.remove(&id);
                }
            }
        });
    }
    drop(pending);
    let _ = window.emit(
        "nodal://desktop-drop",
        serde_json::json!({
            "x": position.x, "y": position.y, "board": board, "images": images,
            "skipped": skipped || paths.len() > 32
        }),
    );
}

// Use a one-time handle so the webview cannot specify a filesystem path.
#[tauri::command]
pub async fn take_dropped_image(
    state: State<'_, DroppedImages>,
    id: String,
) -> Result<tauri::ipc::Response, String> {
    let file = state
        .0
        .lock()
        .map_err(|_| "Image unavailable")?
        .remove(&id)
        .ok_or("Drop expired")?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut bytes = Vec::new();
        file.take(MAX_IMAGE_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() as u64 > MAX_IMAGE_BYTES {
            return Err("Dropped image is too large.".to_string());
        }
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_only_regular_images_within_the_drop_budget() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Art + שלום.PNG");
        std::fs::write(&path, [1, 2, 3]).unwrap();
        let mut left = 3;
        let (image, _) = image_at(&path, &mut left).unwrap();
        assert_eq!(image.name, "Art + שלום.PNG");
        assert_eq!(image.mime, "image/png");
        assert_eq!(left, 0);
        assert!(image_at(&path, &mut left).is_none());
        let other = path.with_extension("txt");
        std::fs::write(&other, [1]).unwrap();
        let mut left = 100;
        assert!(image_at(&other, &mut left).is_none());
        let link = path.with_extension("gif");
        std::os::unix::fs::symlink(&path, &link).unwrap();
        assert!(image_at(&link, &mut left).is_none());
    }
}
