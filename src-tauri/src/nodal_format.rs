use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::Path;
use uuid::Uuid;

/// 8-byte magic header: ASCII "NODAL" + major(0) + minor(1) + flags(0).
/// Byte-identical to `NODAL_BINARY_MAGIC` in `src/lib/ipc.ts`.
pub const NODAL_MAGIC_PREFIX: &[u8; 5] = b"NODAL";
pub const NODAL_FORMAT_MAJOR: u8 = 0;
pub const NODAL_FORMAT_MINOR: u8 = 1;
pub const NODAL_FORMAT_FLAGS: u8 = 0;
pub const NODAL_HEADER_LEN: usize = 8;
pub const NODAL_HEADER: [u8; NODAL_HEADER_LEN] = [
    b'N',
    b'O',
    b'D',
    b'A',
    b'L',
    NODAL_FORMAT_MAJOR,
    NODAL_FORMAT_MINOR,
    NODAL_FORMAT_FLAGS,
];

/// Defensive upper bounds to avoid OOM on malformed/hostile binary files.
const MAX_MANIFEST_BYTES: usize = 64 * 1024 * 1024; // 64 MiB
const MAX_ASSET_COUNT: u32 = 10_000;
const MAX_SINGLE_ASSET_BYTES: u64 = 256 * 1024 * 1024; // 256 MiB

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum NodeAccent {
    Default,
    Blue,
    Teal,
    Amber,
    Rose,
    Violet,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PortSide {
    Top,
    Right,
    Bottom,
    Left,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum EdgeStyle {
    Solid,
    Dashed,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum CodeLanguage {
    Luau,
    Typescript,
    Rust,
    Json,
    Css,
    Plain,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum CanvasTemplateId {
    Blank,
    RobloxResearch,
    UiInspiration,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ImageFit {
    Cover,
    Contain,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SocialPlatform {
    Twitter,
    Artstation,
    Dribbble,
    Behance,
    Github,
    Youtube,
    Web,
}

impl SocialPlatform {
    pub fn short_code(&self) -> &'static str {
        match self {
            SocialPlatform::Twitter => "x",
            SocialPlatform::Artstation => "artstation",
            SocialPlatform::Dribbble => "dribbble",
            SocialPlatform::Behance => "behance",
            SocialPlatform::Github => "github",
            SocialPlatform::Youtube => "youtube",
            SocialPlatform::Web => "web",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SocialAttachmentKind {
    Image,
    Video,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SocialAttachment {
    pub id: String,
    pub kind: SocialAttachmentKind,
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumbnail_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asset_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_sec: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CreatorPostSummary {
    pub id: String,
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default)]
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub published_at: Option<String>,
    #[serde(default)]
    pub attachments: Vec<SocialAttachment>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CreatorNodeData {
    pub platform: SocialPlatform,
    pub url: String,
    pub name: String,
    pub handle: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub banner_url: Option<String>,
    #[serde(default)]
    pub bio: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub ai_notes: String,
    #[serde(default)]
    pub posts: Vec<CreatorPostSummary>,
    #[serde(default)]
    pub attachments: Vec<SocialAttachment>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expanded: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stats_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fetched_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PostNodeData {
    pub platform: SocialPlatform,
    pub url: String,
    pub author_name: String,
    pub author_handle: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author_avatar: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default)]
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub published_at: Option<String>,
    #[serde(default)]
    pub attachments: Vec<SocialAttachment>,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fetched_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TextNodeData {
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImageNodeData {
    pub title: String,
    #[serde(default)]
    pub caption: String,
    /// Serialized explicitly as `null` when empty to match `assetId: string | null`.
    pub asset_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub natural_width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub natural_height: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fit: Option<ImageFit>,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LinkNodeData {
    pub url: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handle: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub site_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub favicon_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_image: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_asset_id: Option<String>,
    #[serde(default)]
    pub is_twitter: bool,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChecklistItem {
    pub id: String,
    pub text: String,
    pub done: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChecklistNodeData {
    pub title: String,
    #[serde(default)]
    pub items: Vec<ChecklistItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CodeNodeData {
    pub title: String,
    pub language: CodeLanguage,
    #[serde(default)]
    pub code: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PaletteSwatch {
    pub id: String,
    pub hex: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PaletteNodeData {
    pub title: String,
    #[serde(default)]
    pub swatches: Vec<PaletteSwatch>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GroupNodeData {
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitle: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", content = "data", rename_all = "lowercase")]
pub enum NodalNodePayload {
    Text(TextNodeData),
    Image(ImageNodeData),
    Link(LinkNodeData),
    Checklist(ChecklistNodeData),
    Code(CodeNodeData),
    Palette(PaletteNodeData),
    Group(GroupNodeData),
    Creator(CreatorNodeData),
    Post(PostNodeData),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NodalNode {
    pub id: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub z_index: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accent: Option<NodeAccent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub locked: Option<bool>,
    pub created_at: String,
    pub updated_at: String,
    #[serde(flatten)]
    pub payload: NodalNodePayload,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NodalEdge {
    pub id: String,
    pub from_node_id: String,
    pub from_side: PortSide,
    pub to_node_id: String,
    pub to_side: PortSide,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<EdgeStyle>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ViewportState {
    pub x: f64,
    pub y: f64,
    pub zoom: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GridSettings {
    pub visible: bool,
    pub snap: bool,
    pub size: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NodalDocument {
    pub version: u32,
    pub id: String,
    pub title: String,
    pub created_at: String,
    pub updated_at: String,
    pub viewport: ViewportState,
    pub grid: GridSettings,
    #[serde(default)]
    pub nodes: Vec<NodalNode>,
    #[serde(default)]
    pub edges: Vec<NodalEdge>,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NodalAssetEntry {
    pub mime_type: String,
    pub data_url: String,
}

pub type NodalAssetMap = BTreeMap<String, NodalAssetEntry>;

#[derive(Debug, Clone, PartialEq)]
pub struct DecodedNodalFile {
    pub document: NodalDocument,
    pub assets: NodalAssetMap,
}

#[derive(Debug, Clone)]
pub struct NodalFileSummary {
    pub updated_at: String,
    pub node_count: usize,
    pub tags: Vec<String>,
}

fn decode_data_url(data_url: &str, fallback_mime: &str) -> Result<(String, Vec<u8>), String> {
    if let Some(rest) = data_url.strip_prefix("data:") {
        if let Some((meta, payload)) = rest.split_once(',') {
            let is_base64 = meta.contains(";base64");
            let parsed_mime = meta
                .replace(";base64", "")
                .replace(";charset=utf-8", "")
                .replace(";charset=UTF-8", "");
            let mime = if !fallback_mime.trim().is_empty() {
                fallback_mime.trim().to_string()
            } else if !parsed_mime.trim().is_empty() {
                parsed_mime.trim().to_string()
            } else {
                "application/octet-stream".to_string()
            };

            if is_base64 {
                let compact: String = payload.chars().filter(|c| !c.is_whitespace()).collect();
                let bytes = BASE64_STANDARD
                    .decode(compact.as_bytes())
                    .map_err(|e| format!("Invalid base64 asset payload: {e}"))?;
                return Ok((mime, bytes));
            }

            let decoded = percent_decode(payload);
            return Ok((mime, decoded));
        }
    }

    let mime = if fallback_mime.trim().is_empty() {
        "application/octet-stream".to_string()
    } else {
        fallback_mime.trim().to_string()
    };
    Ok((mime, data_url.as_bytes().to_vec()))
}

fn percent_decode(input: &str) -> Vec<u8> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    out
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

pub fn encode_bytes_as_data_url(mime_type: &str, bytes: &[u8]) -> String {
    format!("data:{mime_type};base64,{}", BASE64_STANDARD.encode(bytes))
}

/// Encodes a `NodalDocument` and its embedded `NodalAssetMap` into the custom
/// binary `.nodal` container format with trailing IEEE CRC32 checksum.
pub fn encode_nodal_bytes(
    document: &NodalDocument,
    assets: &NodalAssetMap,
) -> Result<Vec<u8>, String> {
    let manifest_bytes = serde_json::to_vec(document)
        .map_err(|e| format!("Failed to serialize .nodal manifest: {e}"))?;
    let manifest_len = u32::try_from(manifest_bytes.len())
        .map_err(|_| "Nodal manifest exceeds maximum u32 byte length".to_string())?;

    let mut prepared_assets: Vec<(&[u8], String, Vec<u8>)> = Vec::with_capacity(assets.len());
    let mut total_asset_bytes: usize = 0;
    for (id, entry) in assets {
        let (mime, raw_bytes) = decode_data_url(&entry.data_url, &entry.mime_type)?;
        total_asset_bytes = total_asset_bytes
            .saturating_add(4 + id.len() + 4 + mime.len() + 8 + raw_bytes.len());
        prepared_assets.push((id.as_bytes(), mime, raw_bytes));
    }

    let asset_count = u32::try_from(prepared_assets.len())
        .map_err(|_| "Asset count exceeds maximum u32 limit".to_string())?;

    let mut out = Vec::with_capacity(
        NODAL_HEADER_LEN + 4 + manifest_bytes.len() + 4 + total_asset_bytes + 4,
    );

    // 1. Magic header (8 bytes)
    out.extend_from_slice(&NODAL_HEADER);

    // 2. Manifest length (u32 LE) + UTF-8 JSON manifest
    out.extend_from_slice(&manifest_len.to_le_bytes());
    out.extend_from_slice(&manifest_bytes);

    // 3. Asset count (u32 LE) + each asset entry
    out.extend_from_slice(&asset_count.to_le_bytes());
    for (id_bytes, mime, raw_bytes) in prepared_assets {
        let id_len = u32::try_from(id_bytes.len())
            .map_err(|_| "Asset ID exceeds u32 length".to_string())?;
        let mime_bytes = mime.as_bytes();
        let mime_len = u32::try_from(mime_bytes.len())
            .map_err(|_| "Asset MIME exceeds u32 length".to_string())?;
        let data_len = raw_bytes.len() as u64;

        out.extend_from_slice(&id_len.to_le_bytes());
        out.extend_from_slice(id_bytes);
        out.extend_from_slice(&mime_len.to_le_bytes());
        out.extend_from_slice(mime_bytes);
        out.extend_from_slice(&data_len.to_le_bytes());
        out.extend_from_slice(&raw_bytes);
    }

    // 4. Trailing IEEE CRC32 checksum (u32 LE) over all preceding bytes
    let crc = crc32fast::hash(&out);
    out.extend_from_slice(&crc.to_le_bytes());

    Ok(out)
}

fn validate_header_and_crc(bytes: &[u8]) -> Result<usize, String> {
    let min_len = NODAL_HEADER_LEN + 4 + 4 + 4;
    if bytes.len() < min_len {
        return Err("Invalid .nodal file: file is truncated or too small.".to_string());
    }

    if &bytes[..5] != NODAL_MAGIC_PREFIX {
        return Err("Invalid .nodal file: unrecognized magic header.".to_string());
    }

    let major = bytes[5];
    let minor = bytes[6];
    if major != NODAL_FORMAT_MAJOR || minor != NODAL_FORMAT_MINOR {
        return Err(format!(
            "Unsupported .nodal format version {major}.{minor} (expected {NODAL_FORMAT_MAJOR}.{NODAL_FORMAT_MINOR})."
        ));
    }

    let payload_end = bytes.len() - 4;
    let expected_crc = u32::from_le_bytes([
        bytes[payload_end],
        bytes[payload_end + 1],
        bytes[payload_end + 2],
        bytes[payload_end + 3],
    ]);
    let actual_crc = crc32fast::hash(&bytes[..payload_end]);
    if expected_crc != actual_crc {
        return Err(format!(
            "Corrupted .nodal file: CRC32 checksum mismatch (expected 0x{expected_crc:08x}, got 0x{actual_crc:08x})."
        ));
    }

    Ok(payload_end)
}

fn read_u32_le(bytes: &[u8], offset: &mut usize, limit: usize) -> Result<u32, String> {
    let end = offset
        .checked_add(4)
        .ok_or_else(|| "Invalid .nodal file: offset overflow.".to_string())?;
    if end > limit {
        return Err("Invalid .nodal file: unexpected end of binary payload.".to_string());
    }
    let val = u32::from_le_bytes([
        bytes[*offset],
        bytes[*offset + 1],
        bytes[*offset + 2],
        bytes[*offset + 3],
    ]);
    *offset = end;
    Ok(val)
}

fn read_u64_le(bytes: &[u8], offset: &mut usize, limit: usize) -> Result<u64, String> {
    let end = offset
        .checked_add(8)
        .ok_or_else(|| "Invalid .nodal file: offset overflow.".to_string())?;
    if end > limit {
        return Err("Invalid .nodal file: unexpected end of binary payload.".to_string());
    }
    let val = u64::from_le_bytes([
        bytes[*offset],
        bytes[*offset + 1],
        bytes[*offset + 2],
        bytes[*offset + 3],
        bytes[*offset + 4],
        bytes[*offset + 5],
        bytes[*offset + 6],
        bytes[*offset + 7],
    ]);
    *offset = end;
    Ok(val)
}

fn read_slice<'a>(bytes: &'a [u8], offset: &mut usize, len: usize, limit: usize) -> Result<&'a [u8], String> {
    let end = offset
        .checked_add(len)
        .ok_or_else(|| "Invalid .nodal file: length overflow.".to_string())?;
    if end > limit {
        return Err("Invalid .nodal file: unexpected end of binary payload.".to_string());
    }
    let slice = &bytes[*offset..end];
    *offset = end;
    Ok(slice)
}

/// Decodes and strictly validates a `.nodal` binary buffer.
pub fn decode_nodal_bytes(bytes: &[u8]) -> Result<DecodedNodalFile, String> {
    let (document, media) = parse_nodal_bytes(bytes)?;
    let assets = media.into_iter().map(|(id, (mime, data))| {
        (id.to_owned(), NodalAssetEntry {
            data_url: encode_bytes_as_data_url(mime, data),
            mime_type: mime.to_owned(),
        })
    }).collect();
    Ok(DecodedNodalFile { document, assets })
}

// Keep asset payloads borrowed until the caller chooses which to decode.
// Home only needs thumbnails, not base64 copies of every embedded file.
type MediaSlices<'a> = BTreeMap<&'a str, (&'a str, &'a [u8])>;

pub(crate) fn parse_nodal_bytes(bytes: &[u8]) -> Result<(NodalDocument, MediaSlices<'_>), String> {
    let payload_end = validate_header_and_crc(bytes)?;
    let mut offset = NODAL_HEADER_LEN;

    let manifest_len = read_u32_le(bytes, &mut offset, payload_end)? as usize;
    if manifest_len > MAX_MANIFEST_BYTES {
        return Err(format!(
            "Invalid .nodal file: manifest size ({manifest_len} bytes) exceeds safety limit."
        ));
    }
    let manifest_slice = read_slice(bytes, &mut offset, manifest_len, payload_end)?;
    let document: NodalDocument = serde_json::from_slice(manifest_slice)
        .map_err(|e| format!("Corrupted .nodal manifest JSON: {e}"))?;

    let asset_count = read_u32_le(bytes, &mut offset, payload_end)?;
    if asset_count > MAX_ASSET_COUNT {
        return Err(format!(
            "Invalid .nodal file: asset count ({asset_count}) exceeds safety limit."
        ));
    }

    let mut media = MediaSlices::new();
    for _ in 0..asset_count {
        let id_len = read_u32_le(bytes, &mut offset, payload_end)? as usize;
        let id_slice = read_slice(bytes, &mut offset, id_len, payload_end)?;
        let id = std::str::from_utf8(id_slice)
            .map_err(|e| format!("Invalid UTF-8 asset ID in .nodal file: {e}"))?;

        let mime_len = read_u32_le(bytes, &mut offset, payload_end)? as usize;
        let mime_slice = read_slice(bytes, &mut offset, mime_len, payload_end)?;
        let mime_type = std::str::from_utf8(mime_slice)
            .map_err(|e| format!("Invalid UTF-8 asset MIME in .nodal file: {e}"))?;

        let data_len_u64 = read_u64_le(bytes, &mut offset, payload_end)?;
        if data_len_u64 > MAX_SINGLE_ASSET_BYTES {
            return Err(format!(
                "Invalid .nodal file: asset '{id}' exceeds maximum size limit."
            ));
        }
        let data_len = usize::try_from(data_len_u64)
            .map_err(|_| "Invalid .nodal file: asset size does not fit platform pointer width.".to_string())?;
        let raw_data = read_slice(bytes, &mut offset, data_len, payload_end)?;

        media.insert(id, (mime_type, raw_data));
    }

    if offset != payload_end {
        return Err(format!(
            "Invalid .nodal file: {} unexpected trailing bytes before CRC32.",
            payload_end - offset
        ));
    }

    Ok((document, media))
}

/// Atomically writes a `.nodal` binary file via a sibling temporary file + rename
/// so existing `.nodal` files can never be left half-written or corrupted on crash.
pub fn write_nodal_file_atomic(
    path: &Path,
    document: &NodalDocument,
    assets: &NodalAssetMap,
) -> Result<u64, String> {
    let encoded = encode_nodal_bytes(document, assets)?;
    let parent = path
        .parent()
        .ok_or_else(|| format!("Invalid target path without parent directory: {}", path.display()))?;
    fs::create_dir_all(parent)
        .map_err(|e| format!("Failed to create parent directory {}: {e}", parent.display()))?;

    let file_stem = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("canvas.nodal");
    let tmp_name = format!(".{file_stem}.{}.tmp", Uuid::new_v4().simple());
    let tmp_path = parent.join(tmp_name);

    let write_result = (|| -> Result<(), String> {
        let mut file = File::create(&tmp_path)
            .map_err(|e| format!("Failed to create temp file {}: {e}", tmp_path.display()))?;
        file.write_all(&encoded)
            .map_err(|e| format!("Failed to write temp .nodal file: {e}"))?;
        file.sync_all()
            .map_err(|e| format!("Failed to sync temp .nodal file: {e}"))?;
        Ok(())
    })();

    if let Err(err) = write_result {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(rename_err) = fs::rename(&tmp_path, path) {
        // An unsuccessful replacement must leave the original intact.
        let _ = fs::remove_file(&tmp_path);
        return Err(format!(
            "Failed to atomically replace {}: {rename_err}",
            path.display()
        ));
    }

    Ok(encoded.len() as u64)
}

/// Reads and strictly validates a `.nodal` file from disk.
pub fn read_nodal_file(path: &Path) -> Result<DecodedNodalFile, String> {
    let bytes = fs::read(path)
        .map_err(|e| format!("Failed to read .nodal file {}: {e}", path.display()))?;
    decode_nodal_bytes(&bytes)
}

/// Workspace and MCP indexes need the manifest and a valid checksum. Stream
/// past the embedded assets so a large board does not consume its size in RAM.
pub(crate) fn read_nodal_manifest_only(path: &Path) -> Result<NodalDocument, String> {
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    let mut header = [0u8; NODAL_HEADER_LEN + 4];
    file.read_exact(&mut header).map_err(|e| e.to_string())?;
    if header[..5] != *NODAL_MAGIC_PREFIX
        || header[5] != NODAL_FORMAT_MAJOR || header[6] != NODAL_FORMAT_MINOR
    {
        return Err("Invalid or unsupported .nodal header.".into());
    }
    let len = u32::from_le_bytes(header[NODAL_HEADER_LEN..].try_into().unwrap()) as usize;
    if len > MAX_MANIFEST_BYTES || size < (header.len() + len + 8) as u64 {
        return Err("Invalid .nodal manifest length.".into());
    }
    let mut manifest = vec![0; len];
    file.read_exact(&mut manifest).map_err(|e| e.to_string())?;
    let mut crc = crc32fast::Hasher::new();
    crc.update(&header);
    crc.update(&manifest);
    let mut remaining = size - (header.len() + len + 4) as u64;
    let mut buffer = [0; 32768];
    while remaining != 0 {
        let n = remaining.min(buffer.len() as u64) as usize;
        file.read_exact(&mut buffer[..n]).map_err(|e| e.to_string())?;
        crc.update(&buffer[..n]);
        remaining -= n as u64;
    }
    let mut checksum = [0; 4];
    file.read_exact(&mut checksum).map_err(|e| e.to_string())?;
    if crc.finalize() != u32::from_le_bytes(checksum) {
        return Err("Invalid .nodal checksum.".into());
    }
    serde_json::from_slice(&manifest).map_err(|e| format!("Invalid .nodal manifest JSON: {e}"))
}

pub fn read_nodal_summary(path: &Path) -> Result<NodalFileSummary, String> {
    let doc = read_nodal_manifest_only(path)?;
    Ok(NodalFileSummary {
        updated_at: doc.updated_at,
        node_count: doc.nodes.len(),
        tags: doc.tags,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn sample_full_document() -> NodalDocument {
        let ts = "2026-12-12T12:00:00.000Z".to_string();
        NodalDocument {
            version: 1,
            id: "doc-test-01".to_string(),
            title: "All 7 Node Types Test".to_string(),
            created_at: ts.clone(),
            updated_at: ts.clone(),
            viewport: ViewportState {
                x: -120.5,
                y: 84.25,
                zoom: 1.15,
            },
            grid: GridSettings {
                visible: true,
                snap: true,
                size: 24.0,
            },
            tags: vec!["roblox".into(), "ui".into(), "test".into()],
            nodes: vec![
                NodalNode {
                    id: "node-group".into(),
                    x: 20.0,
                    y: 20.0,
                    width: 800.0,
                    height: 500.0,
                    z_index: 0,
                    accent: Some(NodeAccent::Blue),
                    locked: Some(false),
                    created_at: ts.clone(),
                    updated_at: ts.clone(),
                    payload: NodalNodePayload::Group(GroupNodeData {
                        title: "UI References".into(),
                        subtitle: Some("Grouped references".into()),
                    }),
                },
                NodalNode {
                    id: "node-text".into(),
                    x: 40.0,
                    y: 80.0,
                    width: 320.0,
                    height: 200.0,
                    z_index: 1,
                    accent: Some(NodeAccent::Default),
                    locked: None,
                    created_at: ts.clone(),
                    updated_at: ts.clone(),
                    payload: NodalNodePayload::Text(TextNodeData {
                        title: "Design Note".into(),
                        body: "# Clean Surfaces\nUse 1px hairline borders.".into(),
                        tags: vec!["notes".into()],
                    }),
                },
                NodalNode {
                    id: "node-image".into(),
                    x: 380.0,
                    y: 80.0,
                    width: 340.0,
                    height: 260.0,
                    z_index: 2,
                    accent: Some(NodeAccent::Teal),
                    locked: None,
                    created_at: ts.clone(),
                    updated_at: ts.clone(),
                    payload: NodalNodePayload::Image(ImageNodeData {
                        title: "Badge Sheet".into(),
                        caption: "Embedded PNG asset".into(),
                        asset_id: Some("asset-png".into()),
                        natural_width: Some(2),
                        natural_height: Some(2),
                        fit: Some(ImageFit::Contain),
                        tags: vec!["png".into()],
                    }),
                },
                NodalNode {
                    id: "node-link".into(),
                    x: 40.0,
                    y: 310.0,
                    width: 340.0,
                    height: 200.0,
                    z_index: 3,
                    accent: Some(NodeAccent::Blue),
                    locked: None,
                    created_at: ts.clone(),
                    updated_at: ts.clone(),
                    payload: NodalNodePayload::Link(LinkNodeData {
                        url: "https://x.com/471bit/status/123456".into(),
                        title: "471bit on X".into(),
                        description: "Clean vector silhouettes".into(),
                        author: Some("471bit".into()),
                        handle: Some("@471bit".into()),
                        site_name: Some("X (Twitter)".into()),
                        favicon_url: Some("https://abs.twimg.com/favicons/twitter.3.ico".into()),
                        preview_image: None,
                        preview_asset_id: None,
                        is_twitter: true,
                        note: "Study stroke ratios".into(),
                        tags: vec!["twitter".into(), "vectors".into()],
                    }),
                },
                NodalNode {
                    id: "node-checklist".into(),
                    x: 400.0,
                    y: 360.0,
                    width: 300.0,
                    height: 210.0,
                    z_index: 4,
                    accent: Some(NodeAccent::Amber),
                    locked: None,
                    created_at: ts.clone(),
                    updated_at: ts.clone(),
                    payload: NodalNodePayload::Checklist(ChecklistNodeData {
                        title: "Polish Tasks".into(),
                        items: vec![
                            ChecklistItem {
                                id: "c1".into(),
                                text: "Verify binary format".into(),
                                done: true,
                            },
                            ChecklistItem {
                                id: "c2".into(),
                                text: "Test CRC32 check".into(),
                                done: false,
                            },
                        ],
                    }),
                },
                NodalNode {
                    id: "node-code".into(),
                    x: 760.0,
                    y: 80.0,
                    width: 360.0,
                    height: 230.0,
                    z_index: 5,
                    accent: Some(NodeAccent::Violet),
                    locked: None,
                    created_at: ts.clone(),
                    updated_at: ts.clone(),
                    payload: NodalNodePayload::Code(CodeNodeData {
                        title: "Spring Tween".into(),
                        language: CodeLanguage::Luau,
                        code: "local TweenService = game:GetService(\"TweenService\")".into(),
                    }),
                },
                NodalNode {
                    id: "node-palette".into(),
                    x: 760.0,
                    y: 340.0,
                    width: 320.0,
                    height: 180.0,
                    z_index: 6,
                    accent: Some(NodeAccent::Rose),
                    locked: Some(true),
                    created_at: ts.clone(),
                    updated_at: ts,
                    payload: NodalNodePayload::Palette(PaletteNodeData {
                        title: "Surface Tokens".into(),
                        swatches: vec![
                            PaletteSwatch {
                                id: "s1".into(),
                                hex: "#131314".into(),
                                label: "Base".into(),
                            },
                            PaletteSwatch {
                                id: "s2".into(),
                                hex: "#8AB4F8".into(),
                                label: "Accent".into(),
                            },
                        ],
                    }),
                },
            ],
            edges: vec![
                NodalEdge {
                    id: "edge-1".into(),
                    from_node_id: "node-text".into(),
                    from_side: PortSide::Right,
                    to_node_id: "node-image".into(),
                    to_side: PortSide::Left,
                    label: Some("inspires".into()),
                    style: Some(EdgeStyle::Solid),
                },
                NodalEdge {
                    id: "edge-2".into(),
                    from_node_id: "node-link".into(),
                    from_side: PortSide::Right,
                    to_node_id: "node-checklist".into(),
                    to_side: PortSide::Left,
                    label: None,
                    style: Some(EdgeStyle::Dashed),
                },
            ],
        }
    }

    #[test]
    fn round_trips_all_seven_node_types_edges_and_binary_assets() {
        let doc = sample_full_document();

        // 1x1 transparent PNG bytes + raw SVG bytes
        let png_bytes: &[u8] = &[
            0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48,
            0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00,
            0x00, 0x1F, 0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78,
            0x9C, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00,
            0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
        ];
        let svg_bytes = b"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"><circle cx=\"12\" cy=\"12\" r=\"10\" fill=\"#8AB4F8\"/></svg>";

        let mut assets = NodalAssetMap::new();
        assets.insert(
            "asset-png".into(),
            NodalAssetEntry {
                mime_type: "image/png".into(),
                data_url: encode_bytes_as_data_url("image/png", png_bytes),
            },
        );
        assets.insert(
            "asset-svg".into(),
            NodalAssetEntry {
                mime_type: "image/svg+xml".into(),
                data_url: encode_bytes_as_data_url("image/svg+xml", svg_bytes),
            },
        );

        let encoded = encode_nodal_bytes(&doc, &assets).expect("encode should succeed");
        assert_eq!(&encoded[..8], &NODAL_HEADER);

        let decoded = decode_nodal_bytes(&encoded).expect("decode should succeed");
        assert_eq!(decoded.document, doc);
        assert_eq!(decoded.assets, assets);
        assert_eq!(decoded.document.nodes.len(), 7);
        assert_eq!(decoded.document.edges.len(), 2);

        // Verify JSON wire compatibility with TypeScript camelCase + tagged union
        let json_val = serde_json::to_value(&decoded.document).unwrap();
        assert_eq!(json_val["nodes"][0]["type"], "group");
        assert_eq!(json_val["nodes"][0]["zIndex"], 0);
        assert_eq!(json_val["nodes"][0]["data"]["title"], "UI References");
        assert_eq!(json_val["nodes"][2]["type"], "image");
        assert_eq!(json_val["nodes"][2]["data"]["assetId"], "asset-png");
        assert_eq!(json_val["nodes"][3]["data"]["isTwitter"], true);
        assert_eq!(json_val["edges"][0]["fromNodeId"], "node-text");
        assert_eq!(json_val["edges"][0]["fromSide"], "right");
    }

    #[test]
    fn rejects_invalid_magic_header_and_unsupported_version() {
        let mut bad_magic = encode_nodal_bytes(&sample_full_document(), &BTreeMap::new()).unwrap();
        bad_magic[0] = b'X';
        let err = decode_nodal_bytes(&bad_magic).unwrap_err();
        assert!(err.contains("magic header"), "unexpected error: {err}");

        let mut bad_ver = encode_nodal_bytes(&sample_full_document(), &BTreeMap::new()).unwrap();
        bad_ver[5] = 9; // major=9
        let payload_len = bad_ver.len() - 4;
        let new_crc = crc32fast::hash(&bad_ver[..payload_len]);
        bad_ver[payload_len..].copy_from_slice(&new_crc.to_le_bytes());
        let err_ver = decode_nodal_bytes(&bad_ver).unwrap_err();
        assert!(err_ver.contains("Unsupported .nodal format version"), "unexpected error: {err_ver}");
    }

    #[test]
    fn rejects_corrupted_crc32_and_truncated_files() {
        let mut encoded = encode_nodal_bytes(&sample_full_document(), &BTreeMap::new()).unwrap();
        // Flip a single bit inside the JSON manifest
        encoded[20] ^= 0x01;
        let err = decode_nodal_bytes(&encoded).unwrap_err();
        assert!(err.contains("CRC32"), "unexpected error: {err}");

        let truncated = &encoded[..10];
        let err_short = decode_nodal_bytes(truncated).unwrap_err();
        assert!(err_short.contains("truncated"), "unexpected error: {err_short}");
    }

    #[test]
    fn indexing_streams_media_and_checks_for_corruption() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("board.nodal");
        let doc = sample_full_document();
        let mut media = NodalAssetMap::new();
        media.insert("picture".into(), NodalAssetEntry {
            data_url: encode_bytes_as_data_url("image/png", &[12; 90000]),
            mime_type: "image/png".into(),
        });
        let mut bytes = encode_nodal_bytes(&doc, &media).unwrap();
        fs::write(&path, &bytes).unwrap();
        assert_eq!(read_nodal_manifest_only(&path).unwrap().id, doc.id);
        let last = bytes.len() - 5;
        bytes[last] ^= 1;
        fs::write(&path, &bytes).unwrap();
        assert!(read_nodal_summary(&path).is_err());
        fs::write(&path, &bytes[..16]).unwrap();
        assert!(read_nodal_manifest_only(&path).is_err());
    }

    #[test]
    fn atomic_save_and_load_leaves_no_temp_files() {
        let dir = tempdir().unwrap();
        let target = dir.path().join("Roblox Refs").join("HUD Sheet.nodal");
        let doc = sample_full_document();
        let mut assets = NodalAssetMap::new();
        assets.insert(
            "icon-1".into(),
            NodalAssetEntry {
                mime_type: "image/svg+xml".into(),
                data_url: encode_bytes_as_data_url("image/svg+xml", b"<svg/>"),
            },
        );

        let bytes_written = write_nodal_file_atomic(&target, &doc, &assets).unwrap();
        assert!(bytes_written > 100);
        assert!(target.exists());

        // Overwrite atomically and check summary + full read
        let mut doc2 = doc.clone();
        doc2.title = "HUD Sheet Updated".into();
        write_nodal_file_atomic(&target, &doc2, &assets).unwrap();

        let loaded = read_nodal_file(&target).unwrap();
        assert_eq!(loaded.document.title, "HUD Sheet Updated");
        assert_eq!(loaded.assets.len(), 1);

        let summary = read_nodal_summary(&target).unwrap();
        assert_eq!(summary.node_count, 7);
        assert_eq!(summary.tags, vec!["roblox", "ui", "test"]);

        // Ensure no leftover .tmp files remain in the parent directory
        let entries: Vec<_> = fs::read_dir(target.parent().unwrap())
            .unwrap()
            .filter_map(Result::ok)
            .collect();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].file_name(), "HUD Sheet.nodal");
    }

    #[test]
    fn round_trips_creator_and_post_nodes_with_attachments() {
        let ts = "2026-12-12T15:00:00.000Z".to_string();
        let svg_thumb = b"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\"><rect width=\"64\" height=\"64\" fill=\"#8AB4F8\"/></svg>";

        let mut assets = NodalAssetMap::new();
        assets.insert(
            "asset-creator-thumb-1".into(),
            NodalAssetEntry {
                mime_type: "image/svg+xml".into(),
                data_url: encode_bytes_as_data_url("image/svg+xml", svg_thumb),
            },
        );

        let doc = NodalDocument {
            version: 1,
            id: "doc-social-v2".into(),
            title: "Social & Creator Round-Trip".into(),
            created_at: ts.clone(),
            updated_at: ts.clone(),
            viewport: ViewportState {
                x: 0.0,
                y: 0.0,
                zoom: 1.0,
            },
            grid: GridSettings {
                visible: true,
                snap: true,
                size: 24.0,
            },
            tags: vec!["creator".into(), "artstation".into()],
            nodes: vec![
                NodalNode {
                    id: "crt-kuro".into(),
                    x: 72.0,
                    y: 72.0,
                    width: 348.0,
                    height: 312.0,
                    z_index: 1,
                    accent: Some(NodeAccent::Blue),
                    locked: None,
                    created_at: ts.clone(),
                    updated_at: ts.clone(),
                    payload: NodalNodePayload::Creator(CreatorNodeData {
                        platform: SocialPlatform::Twitter,
                        url: "https://x.com/kurovectors".into(),
                        name: "Kuro Vectors".into(),
                        handle: "@kurovectors".into(),
                        avatar_url: None,
                        banner_url: None,
                        bio: "Vector HUD & voxel icon designer.".into(),
                        summary: "Clean 2px outline UI badges and chunky Roblox icons.".into(),
                        ai_notes: "Study silhouette contrast and bevel proportions.".into(),
                        posts: vec![CreatorPostSummary {
                            id: "p1".into(),
                            url: "https://x.com/kurovectors/status/1901".into(),
                            title: Some("HUD Icon Grid".into()),
                            text: "New 48px shop icon sheet breakdown.".into(),
                            published_at: Some(ts.clone()),
                            attachments: vec![SocialAttachment {
                                id: "att-1".into(),
                                kind: SocialAttachmentKind::Image,
                                url: "https://example.com/sheet.png".into(),
                                thumbnail_url: None,
                                asset_id: Some("asset-creator-thumb-1".into()),
                                alt: Some("Shop icons".into()),
                                width: Some(640),
                                height: Some(400),
                                duration_sec: None,
                            }],
                        }],
                        attachments: vec![SocialAttachment {
                            id: "att-1".into(),
                            kind: SocialAttachmentKind::Image,
                            url: "https://example.com/sheet.png".into(),
                            thumbnail_url: None,
                            asset_id: Some("asset-creator-thumb-1".into()),
                            alt: Some("Shop icons".into()),
                            width: Some(640),
                            height: Some(400),
                            duration_sec: None,
                        }],
                        tags: vec!["icons".into(), "vectors".into()],
                        expanded: Some(false),
                        stats_label: Some("18.4K followers".into()),
                        fetched_at: Some(ts.clone()),
                    }),
                },
                NodalNode {
                    id: "pst-artstation-1".into(),
                    x: 456.0,
                    y: 72.0,
                    width: 348.0,
                    height: 340.0,
                    z_index: 2,
                    accent: Some(NodeAccent::Teal),
                    locked: None,
                    created_at: ts.clone(),
                    updated_at: ts.clone(),
                    payload: NodalNodePayload::Post(PostNodeData {
                        platform: SocialPlatform::Artstation,
                        url: "https://www.artstation.com/artwork/abc123".into(),
                        author_name: "Mina Studio".into(),
                        author_handle: "@minastudio".into(),
                        author_avatar: None,
                        title: Some("Stylized Voxel Environment Props".into()),
                        text: "Modular trim sheets with crisp bevel normals and daylight value balance.".into(),
                        published_at: Some(ts.clone()),
                        attachments: vec![SocialAttachment {
                            id: "att-vid".into(),
                            kind: SocialAttachmentKind::Video,
                            url: "https://example.com/turntable.mp4".into(),
                            thumbnail_url: Some("https://example.com/thumb.jpg".into()),
                            asset_id: None,
                            alt: Some("Turntable video".into()),
                            width: Some(1280),
                            height: Some(720),
                            duration_sec: Some(18.5),
                        }],
                        note: "Great lighting reference for Home World.".into(),
                        tags: vec!["artstation".into(), "voxel".into()],
                        fetched_at: Some(ts),
                    }),
                },
            ],
            edges: vec![NodalEdge {
                id: "edge-social-1".into(),
                from_node_id: "crt-kuro".into(),
                from_side: PortSide::Right,
                to_node_id: "pst-artstation-1".into(),
                to_side: PortSide::Left,
                label: Some("palette ref".into()),
                style: Some(EdgeStyle::Solid),
            }],
        };

        let encoded = encode_nodal_bytes(&doc, &assets).expect("encode creator/post should succeed");
        let decoded = decode_nodal_bytes(&encoded).expect("decode creator/post should succeed");
        assert_eq!(decoded.document, doc);
        assert_eq!(decoded.assets, assets);

        let val = serde_json::to_value(&decoded.document).unwrap();
        assert_eq!(val["nodes"][0]["type"], "creator");
        assert_eq!(val["nodes"][0]["data"]["platform"], "twitter");
        assert_eq!(val["nodes"][0]["data"]["aiNotes"], "Study silhouette contrast and bevel proportions.");
        assert_eq!(val["nodes"][1]["type"], "post");
        assert_eq!(val["nodes"][1]["data"]["platform"], "artstation");
        assert_eq!(val["nodes"][1]["data"]["attachments"][0]["kind"], "video");
        assert_eq!(val["nodes"][1]["data"]["attachments"][0]["durationSec"], 18.5);
    }
}
