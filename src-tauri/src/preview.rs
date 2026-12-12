//! Read-only Home thumbnails. Only a small graph and downsampled local media
//! cross the webview boundary, regardless of the size of the original images.
use crate::nodal_format::{
    encode_bytes_as_data_url, parse_nodal_bytes, ImageFit, NodalEdge, NodalNodePayload,
};
use image::{ImageFormat, ImageReader};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::{Cursor, Read};
use std::path::Path;

const MAX_NODES: usize = 80;
const MAX_EDGES: usize = 160;
const MAX_IMAGES: usize = 8;
const MAX_FILE_BYTES: u64 = 128 * 1024 * 1024;

#[derive(Serialize)]
pub(crate) struct CanvasPreview {
    nodes: Vec<Value>,
    edges: Vec<NodalEdge>,
    images: BTreeMap<String, String>,
}

fn thumbnail(mime: &str, bytes: &[u8]) -> Option<String> {
    // SVGs are displayed in an SVG image element, never as markup.
    if mime == "image/svg+xml" {
        return (bytes.len() <= 64 * 1024).then(|| encode_bytes_as_data_url(mime, bytes));
    }
    let reader = || {
        ImageReader::new(Cursor::new(bytes))
            .with_guessed_format()
            .ok()
    };
    let (w, h) = reader()?.into_dimensions().ok()?;
    if w.max(h) > 8192 || w.saturating_mul(h) > 16_777_216 {
        return None;
    }
    let image = reader()?.decode().ok()?;
    let thumb = if w.max(h) > 192 {
        image.thumbnail(192, 192)
    } else {
        image
    };
    let mut out = Cursor::new(Vec::new());
    thumb.to_rgba8().write_to(&mut out, ImageFormat::Png).ok()?;
    Some(encode_bytes_as_data_url("image/png", out.get_ref()))
}

pub(crate) fn read(path: &Path) -> Result<CanvasPreview, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    if file.metadata().map_err(|e| e.to_string())?.len() > MAX_FILE_BYTES {
        return Err("Canvas exceeds preview budget.".into());
    }
    let mut bytes = Vec::new();
    file.take(MAX_FILE_BYTES)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    let (document, media) = parse_nodal_bytes(&bytes)?;
    let mut images = BTreeMap::new();
    let mut nodes = Vec::new();
    let mut attempts = 0;
    for n in document.nodes.iter().take(MAX_NODES) {
        use NodalNodePayload::*;
        let mut asset_ids = Vec::new();
        let mut colors = Vec::new();
        let mut checks = Vec::new();
        let mut cover = false;
        let (kind, title, body): (&str, &str, &str) = match &n.payload {
            Text(v) => ("text", &v.title, &v.body),
            Image(v) => {
                asset_ids.extend(v.asset_id.as_deref());
                cover = matches!(v.fit, Some(ImageFit::Cover));
                ("image", &v.title, "")
            }
            Code(v) => ("code", &v.title, &v.code),
            Group(v) => ("group", &v.title, ""),
            Link(v) => {
                asset_ids.extend(v.preview_asset_id.as_deref());
                ("link", &v.title, &v.description)
            }
            Checklist(v) => {
                checks.extend(v.items.iter().take(6).map(|i| i.done));
                ("checklist", &v.title, "")
            }
            Palette(v) => {
                colors.extend(
                    v.swatches
                        .iter()
                        .take(8)
                        .map(|s| s.hex.chars().take(9).collect::<String>()),
                );
                ("palette", &v.title, "")
            }
            Creator(v) => {
                asset_ids.extend(
                    v.attachments
                        .iter()
                        .chain(v.posts.iter().flat_map(|p| &p.attachments))
                        .filter_map(|a| a.asset_id.as_deref())
                        .take(4),
                );
                ("creator", &v.name, &v.summary)
            }
            Post(v) => {
                asset_ids.extend(
                    v.attachments
                        .iter()
                        .filter_map(|a| a.asset_id.as_deref())
                        .take(4),
                );
                (
                    "post",
                    v.title.as_deref().unwrap_or(&v.author_name),
                    &v.text,
                )
            }
        };
        asset_ids.retain(|id| {
            if images.contains_key(*id) {
                return true;
            }
            if attempts >= MAX_IMAGES {
                return false;
            }
            if let Some((mime, bytes)) = media.get(*id) {
                attempts += 1;
                if let Some(data) = thumbnail(mime, bytes) {
                    images.insert(id.to_string(), data);
                    return true;
                }
            }
            false
        });
        nodes.push(json!({
            "id":n.id, "type":kind, "x":n.x, "y":n.y, "width":n.width, "height":n.height,
            "zIndex":n.z_index,"accent":n.accent, "title":title.chars().take(52).collect::<String>(),
            "body":body.chars().take(200).collect::<String>(), "colors":colors, "checks":checks,
            "media":asset_ids, "cover":cover,
        }));
    }
    let edges = document
        .edges
        .into_iter()
        .take(MAX_EDGES)
        .map(|mut e| {
            e.label = None;
            e
        })
        .collect();
    Ok(CanvasPreview {
        nodes,
        edges,
        images,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::WorkspaceManager;

    #[test]
    fn preview_preserves_recents_and_limits_external_reads() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("config.json");
        let manager = WorkspaceManager::with_paths(config.clone(), dir.path().join("boards"));
        let tree = manager.get_workspace_tree(None).unwrap();
        let before = std::fs::read(&config).unwrap();
        let entry = tree
            .recent_files
            .iter()
            .find(|e| e.name == "UI & Icon References.nodal")
            .unwrap();
        let path = manager.preview_path(&entry.abs_path).unwrap();
        let preview = read(&path).unwrap();
        assert_eq!(preview.nodes.len(), entry.node_count);
        assert!(!preview.edges.is_empty());
        assert!(preview.images["asset-ui-ref-sheet"].starts_with("data:image/svg+xml;"));
        assert_eq!(before, std::fs::read(&config).unwrap());
        let other = dir.path().join("outside.nodal");
        std::fs::copy(path, &other).unwrap();
        assert!(manager.preview_path(other.to_str().unwrap()).is_err());
        manager
            .open_canvas(other.to_string_lossy().into_owned())
            .unwrap();
        assert!(manager.preview_path(other.to_str().unwrap()).is_ok());
    }

    #[test]
    fn raster_thumbnail_preserves_aspect_and_alpha() {
        let mut data = Cursor::new(Vec::new());
        image::RgbaImage::new(960, 480)
            .write_to(&mut data, ImageFormat::Png)
            .unwrap();
        let url = thumbnail("image/png", data.get_ref()).unwrap();
        use base64::Engine;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(url.split_once(',').unwrap().1)
            .unwrap();
        let img = image::load_from_memory(&bytes).unwrap();
        assert_eq!((img.width(), img.height()), (192, 96));
        assert!(img.color().has_alpha());
        assert!(thumbnail("image/png", b"invalid").is_none());
    }
}
