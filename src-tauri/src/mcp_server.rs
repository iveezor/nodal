use crate::mcp_clients::{
    active_canvas_path, get_active_canvas_links_at, latest_pinned_canvas_path_at,
    latest_pinned_client_at, load_mcp_settings_from, mcp_settings_path, nodal_config_dir,
    resolve_default_workspace_root, McpSettings, McpTokenMode,
};
use crate::nodal_format::{
    read_nodal_file, write_nodal_file_atomic, CodeLanguage, CreatorNodeData, EdgeStyle,
    NodalDocument, NodalEdge, NodalNode, NodalNodePayload, NodeAccent, PortSide,
    SocialAttachment, SocialAttachmentKind, TextNodeData, NODAL_FORMAT_MAJOR, NODAL_FORMAT_MINOR,
    NODAL_HEADER_LEN, NODAL_MAGIC_PREFIX,
};
use crate::starter_data::now_iso;
use crate::workspace::{compute_rel_path, is_nodal_path};
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use image::imageops::FilterType;
use image::ImageFormat;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::{self, BufRead, BufReader, Cursor, Write};
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub const MCP_PROTOCOL_VERSION: &str = "2024-11-05";
const MAX_MANIFEST_BYTES: usize = 64 * 1024 * 1024;
const MAX_AI_EVENTS_LOG_BYTES: u64 = 256 * 1024; // 256 KiB auto-rotation cap

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AiLiveEventPhase {
    Start,
    Op,
    Finish,
}

/// Choreographed live AI canvas operation.
/// Matches `AiChoreographyOp` in `src/types/nodal.ts` 1:1 (camelCase tag & fields).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AiChoreographyOp {
    #[serde(rename_all = "camelCase")]
    Inspect {
        node_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Move {
        node_id: String,
        to_x: f64,
        to_y: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Resize {
        node_id: String,
        to_width: f64,
        to_height: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Connect {
        from_node_id: String,
        from_side: PortSide,
        to_node_id: String,
        to_side: PortSide,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        edge_label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        style: Option<EdgeStyle>,
    },
    #[serde(rename_all = "camelCase")]
    Create {
        node: NodalNode,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Update {
        node_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        body: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        accent: Option<NodeAccent>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
}

/// Real-time AI activity event written to `ai-events.jsonl` and tailed by Tauri (`nodal://ai-event`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AiLiveEvent {
    pub id: String,
    pub client_id: String,
    pub client_name: String,
    pub canvas_path: String,
    pub phase: AiLiveEventPhase,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status_text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub op: Option<AiChoreographyOp>,
    pub timestamp: String,
}

#[derive(Debug, Clone)]
struct McpRuntimePaths {
    workspace_root: PathBuf,
    settings_path: PathBuf,
    active_canvas_path: PathBuf,
    ai_events_path: PathBuf,
}

impl McpRuntimePaths {
    fn default_for_workspace(workspace_root: PathBuf) -> Self {
        Self {
            workspace_root,
            settings_path: mcp_settings_path(),
            active_canvas_path: active_canvas_path(),
            ai_events_path: ai_events_log_path(),
        }
    }

    fn derived_from_settings(workspace_root: PathBuf, settings_path: PathBuf) -> Self {
        let base_dir = settings_path
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(std::env::temp_dir);
        Self {
            workspace_root,
            settings_path,
            active_canvas_path: base_dir.join("active-canvas.json"),
            ai_events_path: base_dir.join("ai-events.jsonl"),
        }
    }
}

/// Canonical JSONL event stream path shared by `nodal-mcp` (writer) and Nodal Tauri app (tailer).
pub fn ai_events_log_path() -> PathBuf {
    nodal_config_dir().join("ai-events.jsonl")
}

/// Appends a real-time `AiLiveEvent` JSONL line to the default `ai-events.jsonl` log.
pub fn emit_ai_event(event: &AiLiveEvent) -> Result<(), String> {
    emit_ai_event_to(&ai_events_log_path(), event)
}

fn emit_ai_event_to(path: &Path, event: &AiLiveEvent) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed creating AI event log dir {}: {e}", parent.display()))?;
    }
    let line = serde_json::to_string(event)
        .map_err(|e| format!("Failed serializing AiLiveEvent: {e}"))?;

    // Auto-truncate when exceeding 256 KiB so the log stays strictly bounded.
    let should_truncate = fs::metadata(path)
        .map(|m| m.len() >= MAX_AI_EVENTS_LOG_BYTES)
        .unwrap_or(false);

    let mut file = if should_truncate {
        OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(path)
    } else {
        OpenOptions::new().create(true).append(true).open(path)
    }
    .map_err(|e| format!("Failed opening AI event log {}: {e}", path.display()))?;

    file.write_all(line.as_bytes())
        .and_then(|_| file.write_all(b"\n"))
        .and_then(|_| file.flush())
        .map_err(|e| format!("Failed writing AI event log: {e}"))?;
    Ok(())
}

fn make_ai_event(
    client_id: &str,
    client_name: &str,
    canvas_path: &str,
    phase: AiLiveEventPhase,
    status_text: Option<String>,
    op: Option<AiChoreographyOp>,
) -> AiLiveEvent {
    AiLiveEvent {
        id: format!("aievt-{}", &Uuid::new_v4().simple().to_string()[..10]),
        client_id: client_id.to_string(),
        client_name: client_name.to_string(),
        canvas_path: canvas_path.to_string(),
        phase,
        status_text,
        op,
        timestamp: now_iso(),
    }
}

fn resolve_event_client(
    active_path: &Path,
    explicit_client_name: Option<&str>,
) -> (String, String) {
    if let Some(name) = explicit_client_name.map(str::trim).filter(|s| !s.is_empty()) {
        let id = name
            .to_lowercase()
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
            .collect::<String>()
            .trim_matches('-')
            .to_string();
        return (
            if id.is_empty() {
                "ai-copilot".to_string()
            } else {
                id
            },
            name.to_string(),
        );
    }
    latest_pinned_client_at(active_path)
        .unwrap_or_else(|| ("nodal-mcp".to_string(), "AI Co-Pilot".to_string()))
}

fn emit_inspect_sequence(
    paths: &McpRuntimePaths,
    canvas_abs_path: &Path,
    node_ids: &[String],
    start_status: String,
    finish_status: String,
) {
    let (client_id, client_name) = resolve_event_client(&paths.active_canvas_path, None);
    let canvas_str = canvas_abs_path
        .canonicalize()
        .unwrap_or_else(|_| canvas_abs_path.to_path_buf())
        .to_string_lossy()
        .to_string();

    let _ = emit_ai_event_to(
        &paths.ai_events_path,
        &make_ai_event(
            &client_id,
            &client_name,
            &canvas_str,
            AiLiveEventPhase::Start,
            Some(start_status),
            None,
        ),
    );

    for node_id in node_ids {
        let _ = emit_ai_event_to(
            &paths.ai_events_path,
            &make_ai_event(
                &client_id,
                &client_name,
                &canvas_str,
                AiLiveEventPhase::Op,
                Some("Inspecting node".to_string()),
                Some(AiChoreographyOp::Inspect {
                    node_id: node_id.clone(),
                    label: Some("AI reading".to_string()),
                }),
            ),
        );
    }

    let _ = emit_ai_event_to(
        &paths.ai_events_path,
        &make_ai_event(
            &client_id,
            &client_name,
            &canvas_str,
            AiLiveEventPhase::Finish,
            Some(finish_status),
            None,
        ),
    );
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EfficiencyPreview {
    pub sample_index_preview: String,
    pub estimated_savings_pct: u32,
    pub raw_bytes_estimate: u64,
    pub compact_bytes_estimate: u64,
}

#[derive(Debug, Clone)]
struct CanvasFileInfo {
    rel_path: String,
    abs_path: PathBuf,
    document: NodalDocument,
}

#[derive(Debug, Clone)]
struct CanvasHandles {
    /// node.id -> short handle ("n1", "g1", ...)
    id_to_handle: HashMap<String, String>,
    /// Ordered groups: (handle, node index in doc.nodes)
    groups: Vec<(String, usize)>,
    /// Ordered non-group nodes: (handle, node index in doc.nodes)
    nodes: Vec<(String, usize)>,
    /// group handle -> member node handles
    group_members: BTreeMap<String, Vec<String>>,
}

// ============================================================================
// CLI Argument Helpers (shared by `main.rs --mcp` and `bin/nodal_mcp.rs`)
// ============================================================================

pub fn should_run_mcp_from_args<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter().skip(1).any(|a| a.as_ref().trim() == "--mcp")
}

pub fn parse_workspace_arg<I, S>(args: I) -> Option<PathBuf>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let items: Vec<String> = args
        .into_iter()
        .skip(1)
        .map(|s| s.as_ref().to_string())
        .collect();
    let mut i = 0;
    while i < items.len() {
        let arg = items[i].trim();
        if let Some(rest) = arg.strip_prefix("--workspace=") {
            let trimmed = rest.trim();
            if !trimmed.is_empty() {
                return Some(PathBuf::from(trimmed));
            }
        } else if arg == "--workspace" || arg == "-w" {
            if let Some(next) = items.get(i + 1) {
                let trimmed = next.trim();
                if !trimmed.is_empty() {
                    return Some(PathBuf::from(trimmed));
                }
            }
        }
        i += 1;
    }
    None
}

/// Runs the stdio JSON-RPC 2.0 MCP server on process stdin/stdout.
/// Never writes diagnostic text to stdout (stderr only).
pub fn run_stdio(workspace_override: Option<PathBuf>) -> Result<(), String> {
    let workspace_root = workspace_override
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(resolve_default_workspace_root);
    let paths = McpRuntimePaths::default_for_workspace(workspace_root);

    let stdin = io::stdin();
    let stdout = io::stdout();
    let reader = BufReader::new(stdin.lock());
    let writer = stdout.lock();

    run_stdio_with_paths(reader, writer, &paths)
}

/// Testable stdio JSON-RPC 2.0 loop over arbitrary `BufRead` / `Write` streams.
/// Uses sibling `active-canvas.json` and `ai-events.jsonl` next to `settings_path`
/// so tests run completely isolated from user desktop state.
pub fn run_stdio_with_io<R: BufRead, W: Write>(
    reader: R,
    writer: W,
    workspace_root: PathBuf,
    settings_path: PathBuf,
) -> Result<(), String> {
    let paths = McpRuntimePaths::derived_from_settings(workspace_root, settings_path);
    run_stdio_with_paths(reader, writer, &paths)
}

fn run_stdio_with_paths<R: BufRead, W: Write>(
    mut reader: R,
    mut writer: W,
    paths: &McpRuntimePaths,
) -> Result<(), String> {
    let mut line = String::new();
    loop {
        line.clear();
        let read_bytes = reader
            .read_line(&mut line)
            .map_err(|e| format!("Failed reading MCP stdin: {e}"))?;
        if read_bytes == 0 {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        let response_opt = handle_jsonrpc_line(trimmed, paths);
        if let Some(response) = response_opt {
            let compact = serde_json::to_string(&response)
                .map_err(|e| format!("Failed serializing JSON-RPC response: {e}"))?;
            writer
                .write_all(compact.as_bytes())
                .and_then(|_| writer.write_all(b"\n"))
                .and_then(|_| writer.flush())
                .map_err(|e| format!("Failed writing MCP stdout: {e}"))?;
        }
    }
    Ok(())
}

// ============================================================================
// JSON-RPC 2.0 Dispatcher
// ============================================================================

fn jsonrpc_ok(id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result
    })
}

fn jsonrpc_err(id: Value, code: i64, message: impl Into<String>) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message.into()
        }
    })
}

fn handle_jsonrpc_line(line: &str, paths: &McpRuntimePaths) -> Option<Value> {
    let msg: Value = match serde_json::from_str(line) {
        Ok(v) => v,
        Err(e) => {
            return Some(jsonrpc_err(
                Value::Null,
                -32700,
                format!("Parse error: {e}"),
            ));
        }
    };

    let id = msg.get("id").cloned();
    let method = match msg.get("method").and_then(|v| v.as_str()) {
        Some(m) => m,
        None => {
            return id.map(|req_id| jsonrpc_err(req_id, -32600, "Invalid Request: missing method"));
        }
    };
    let params = msg.get("params").cloned().unwrap_or(Value::Null);

    // Notifications without an `id` never produce a JSON-RPC response.
    if id.is_none() || method.starts_with("notifications/") {
        if id.is_none() {
            return None;
        }
        return Some(jsonrpc_ok(id.unwrap(), json!({})));
    }
    let req_id = id.unwrap();

    match method {
        "initialize" => Some(jsonrpc_ok(
            req_id,
            json!({
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": {
                    "tools": { "listChanged": false },
                    "resources": { "subscribe": false, "listChanged": false }
                },
                "serverInfo": {
                    "name": "nodal-mcp",
                    "version": env!("CARGO_PKG_VERSION")
                },
                "instructions": "Nodal ultra-compact MCP server. Start with nodal_active (zero-search pinned canvas) or nodal_index -> nodal_outline -> nodal_read -> nodal_image. Use nodal_arrange to move, resize, connect, or edit nodes live."
            }),
        )),
        "ping" => Some(jsonrpc_ok(req_id, json!({}))),
        "tools/list" => Some(jsonrpc_ok(req_id, json!({ "tools": tool_definitions() }))),
        "tools/call" => {
            let Some(name) = params.get("name").and_then(|v| v.as_str()) else {
                return Some(jsonrpc_err(
                    req_id,
                    -32602,
                    "Invalid params: missing tool 'name'",
                ));
            };
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            let settings = load_mcp_settings_from(&paths.settings_path);
            let call_result = dispatch_tool_call(name, &args, paths, &settings);
            Some(jsonrpc_ok(req_id, call_result))
        }
        "resources/list" => {
            let settings = load_mcp_settings_from(&paths.settings_path);
            match handle_resources_list(&paths.workspace_root, &settings) {
                Ok(res) => Some(jsonrpc_ok(req_id, res)),
                Err(err) => Some(jsonrpc_err(req_id, -32000, err)),
            }
        }
        "resources/read" => {
            let Some(uri) = params.get("uri").and_then(|v| v.as_str()) else {
                return Some(jsonrpc_err(
                    req_id,
                    -32602,
                    "Invalid params: missing resource 'uri'",
                ));
            };
            let settings = load_mcp_settings_from(&paths.settings_path);
            match handle_resources_read(uri, paths, &settings) {
                Ok(res) => Some(jsonrpc_ok(req_id, res)),
                Err(err) => Some(jsonrpc_err(req_id, -32000, err)),
            }
        }
        _ => Some(jsonrpc_err(
            req_id,
            -32601,
            format!("Method not found: {method}"),
        )),
    }
}

fn tool_definitions() -> Value {
    Value::Array(vec![
        json!({
            "name": "nodal_active",
            "description": "Zero-search shortcut: immediately returns the exact pinned active .nodal canvas path and compact structural outline.",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        }),
        json!({
            "name": "nodal_index",
            "description": "Compact list of all .nodal canvases in the workspace (pinned canvases starred at top: relPath | title | nodes | edges | tags).",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        }),
        json!({
            "name": "nodal_outline",
            "description": "Ultra-compact structural graph of one canvas: groups, 1-line node summaries with short handles (n1,n2,g1), and directed edges.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "canvas": {
                        "type": "string",
                        "description": "Canvas relPath, filename, or title (fuzzy matched; defaults to pinned canvas if omitted)."
                    }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "nodal_read",
            "description": "Read full structured content ONLY for requested node handles (e.g. ['n1','n3']) or titles. Leads with AI Style Notes & Summary for creators.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "canvas": { "type": "string", "description": "Canvas relPath or fuzzy name (defaults to pinned canvas if omitted)." },
                    "nodes": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Short handles (['n1','n3']), node titles, or @handles."
                    },
                    "max_chars": {
                        "type": "integer",
                        "minimum": 200,
                        "maximum": 100000,
                        "description": "Optional total output character budget."
                    }
                },
                "required": ["nodes"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "nodal_search",
            "description": "Fast search across all workspace canvases returning compact (canvas | handle | type | match_snippet) rows.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Search keywords (case-insensitive)." },
                    "node_type": {
                        "type": "string",
                        "enum": ["text", "image", "link", "checklist", "code", "palette", "group", "creator", "post"],
                        "description": "Optional node type filter."
                    }
                },
                "required": ["query"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "nodal_image",
            "description": "Fetch an embedded image (downscaled cleanly to <= max_dim for low vision token cost) or external media URL metadata for a node.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "canvas": { "type": "string", "description": "Canvas relPath or fuzzy name (defaults to pinned canvas if omitted)." },
                    "node": { "type": "string", "description": "Short handle (e.g. 'n1') or node title." },
                    "attachment_index": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "0-based attachment index for creator/post nodes (default 0)."
                    },
                    "max_dim": {
                        "type": "integer",
                        "minimum": 64,
                        "maximum": 2048,
                        "description": "Optional max width/height in pixels (defaults to Settings imageMaxDim)."
                    }
                },
                "required": ["node"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "nodal_write_note",
            "description": "Add a cleanly positioned Text note node (and optional edge) to a canvas. Requires Allow AI Write-Back enabled in Nodal Settings.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "canvas": { "type": "string", "description": "Target canvas relPath or fuzzy name (defaults to pinned canvas if omitted)." },
                    "title": { "type": "string", "description": "Note card title." },
                    "body": { "type": "string", "description": "Markdown note body." },
                    "tags": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Optional tags."
                    },
                    "connect_to": {
                        "type": "string",
                        "description": "Optional existing node handle or title to connect from."
                    }
                },
                "required": ["title", "body"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "nodal_arrange",
            "description": "Live-choreographed batch canvas editor: move, resize, connect, create_note, or update_note using short handles (n1,n2,g1) or UUIDs. Streams step-by-step live animations to Nodal and commits atomically. Requires Allow AI Write-Back.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "canvas": {
                        "type": "string",
                        "description": "Optional canvas relPath or fuzzy name (defaults to active pinned canvas)."
                    },
                    "client_name": {
                        "type": "string",
                        "description": "Optional AI client display name shown on the live Nodal co-pilot cursor."
                    },
                    "ops": {
                        "type": "array",
                        "description": "Ordered sequence of move, resize, connect, create_note, and update_note operations.",
                        "items": {
                            "type": "object",
                            "properties": {
                                "kind": {
                                    "type": "string",
                                    "enum": ["move", "resize", "connect", "create_note", "create", "update_note", "update"]
                                },
                                "nodeId": { "type": "string" },
                                "toX": { "type": "number" },
                                "toY": { "type": "number" },
                                "toWidth": { "type": "number" },
                                "toHeight": { "type": "number" },
                                "fromNodeId": { "type": "string" },
                                "fromSide": { "type": "string", "enum": ["top", "right", "bottom", "left"] },
                                "toNodeId": { "type": "string" },
                                "toSide": { "type": "string", "enum": ["top", "right", "bottom", "left"] },
                                "edgeLabel": { "type": "string" },
                                "style": { "type": "string", "enum": ["solid", "dashed"] },
                                "title": { "type": "string" },
                                "body": { "type": "string" },
                                "x": { "type": "number" },
                                "y": { "type": "number" },
                                "accent": { "type": "string", "enum": ["default", "blue", "teal", "amber", "rose", "violet"] },
                                "tags": { "type": "array", "items": { "type": "string" } },
                                "label": { "type": "string" }
                            },
                            "required": ["kind"]
                        }
                    }
                },
                "required": ["ops"],
                "additionalProperties": false
            }
        }),
    ])
}

fn tool_text_ok(text: impl Into<String>) -> Value {
    json!({
        "content": [{ "type": "text", "text": text.into() }],
        "isError": false
    })
}

fn tool_error(msg: impl Into<String>) -> Value {
    json!({
        "content": [{ "type": "text", "text": msg.into() }],
        "isError": true
    })
}

fn dispatch_tool_call(
    name: &str,
    args: &Value,
    paths: &McpRuntimePaths,
    settings: &McpSettings,
) -> Value {
    if !settings.enabled {
        return tool_error(
            "Nodal MCP server is currently disabled in Nodal Settings -> MCP Servers.",
        );
    }

    let result = match name {
        "nodal_active" => tool_nodal_active(paths, settings).map(tool_text_ok),
        "nodal_index" => tool_nodal_index(paths, settings).map(tool_text_ok),
        "nodal_outline" => {
            let canvas = args
                .get("canvas")
                .and_then(|v| v.as_str())
                .unwrap_or_default();
            tool_nodal_outline(paths, canvas, settings).map(tool_text_ok)
        }
        "nodal_read" => {
            let canvas = args
                .get("canvas")
                .and_then(|v| v.as_str())
                .unwrap_or_default();
            let nodes: Vec<String> = args
                .get("nodes")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default();
            let max_chars = args
                .get("max_chars")
                .and_then(|v| v.as_u64())
                .map(|n| n as usize);
            tool_nodal_read(paths, canvas, &nodes, max_chars, settings).map(tool_text_ok)
        }
        "nodal_search" => {
            let query = args
                .get("query")
                .and_then(|v| v.as_str())
                .unwrap_or_default();
            let node_type = args.get("node_type").and_then(|v| v.as_str());
            tool_nodal_search(&paths.workspace_root, query, node_type, settings).map(tool_text_ok)
        }
        "nodal_image" => {
            let canvas = args
                .get("canvas")
                .and_then(|v| v.as_str())
                .unwrap_or_default();
            let node = args
                .get("node")
                .and_then(|v| v.as_str())
                .unwrap_or_default();
            let attachment_index = args
                .get("attachment_index")
                .and_then(|v| v.as_u64())
                .unwrap_or(0) as usize;
            let max_dim = args
                .get("max_dim")
                .and_then(|v| v.as_u64())
                .map(|n| n as u32);
            tool_nodal_image(paths, canvas, node, attachment_index, max_dim, settings)
        }
        "nodal_write_note" => {
            let canvas = args
                .get("canvas")
                .and_then(|v| v.as_str())
                .unwrap_or_default();
            let title = args
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or_default();
            let body = args
                .get("body")
                .and_then(|v| v.as_str())
                .unwrap_or_default();
            let tags: Vec<String> = args
                .get("tags")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
                        .filter(|s| !s.is_empty())
                        .collect()
                })
                .unwrap_or_default();
            let connect_to = args.get("connect_to").and_then(|v| v.as_str());
            tool_nodal_write_note(paths, canvas, title, body, tags, connect_to, settings)
                .map(tool_text_ok)
        }
        "nodal_arrange" => {
            let canvas = args.get("canvas").and_then(|v| v.as_str());
            let client_name = args
                .get("client_name")
                .or_else(|| args.get("clientName"))
                .and_then(|v| v.as_str());
            let ops = args
                .get("ops")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            tool_nodal_arrange(paths, canvas, client_name, &ops, settings).map(tool_text_ok)
        }
        _ => Err(format!("Unknown tool: '{name}'")),
    };

    match result {
        Ok(val) => val,
        Err(msg) => tool_error(msg),
    }
}

// ============================================================================
// Resources Support (`resources/list` & `resources/read`)
// ============================================================================

fn encode_resource_uri(rel_path: &str) -> String {
    let encoded: String = rel_path
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'/' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect();
    format!("nodal://canvas/{encoded}")
}

fn decode_resource_uri(uri: &str) -> Result<String, String> {
    let rest = uri
        .strip_prefix("nodal://canvas/")
        .ok_or_else(|| format!("Unsupported resource URI '{uri}' (expected nodal://canvas/...)"))?;
    let bytes = rest.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex_digit(bytes[i + 1]), hex_digit(bytes[i + 2])) {
                out.push((h << 4) | l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).map_err(|e| format!("Invalid UTF-8 in resource URI: {e}"))
}

fn hex_digit(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn handle_resources_list(workspace_root: &Path, settings: &McpSettings) -> Result<Value, String> {
    if !settings.enabled {
        return Err("Nodal MCP server is disabled in Settings.".to_string());
    }
    if !settings.allow_read_canvases {
        return Err("Canvas reading is disabled in Nodal Settings (allowReadCanvases = false).".to_string());
    }
    let canvases = scan_workspace_canvases(workspace_root)?;
    let resources: Vec<Value> = canvases
        .iter()
        .map(|c| {
            json!({
                "uri": encode_resource_uri(&c.rel_path),
                "name": c.document.title,
                "description": format!("{} nodes, {} edges", c.document.nodes.len(), c.document.edges.len()),
                "mimeType": "text/plain"
            })
        })
        .collect();
    Ok(json!({ "resources": resources }))
}

fn handle_resources_read(
    uri: &str,
    paths: &McpRuntimePaths,
    settings: &McpSettings,
) -> Result<Value, String> {
    if !settings.enabled {
        return Err("Nodal MCP server is disabled in Settings.".to_string());
    }
    if !settings.allow_read_canvases {
        return Err("Canvas reading is disabled in Nodal Settings (allowReadCanvases = false).".to_string());
    }
    let canvas_query = decode_resource_uri(uri)?;
    let text = tool_nodal_outline(paths, &canvas_query, settings)?;
    Ok(json!({
        "contents": [{
            "uri": uri,
            "mimeType": "text/plain",
            "text": text
        }]
    }))
}

// ============================================================================
// Fast Manifest-Only Workspace Scanner & Canvas Resolver
// ============================================================================

/// Validates the `.nodal` binary header and CRC32 and parses ONLY the JSON manifest
/// (skipping embedded binary assets so indexing/outlining/searching is instantaneous).
fn read_nodal_manifest_only(path: &Path) -> Result<NodalDocument, String> {
    let bytes = fs::read(path)
        .map_err(|e| format!("Failed to read .nodal file {}: {e}", path.display()))?;
    let min_len = NODAL_HEADER_LEN + 4 + 4 + 4;
    if bytes.len() < min_len {
        return Err("Invalid .nodal file: truncated.".to_string());
    }
    if &bytes[..5] != NODAL_MAGIC_PREFIX {
        return Err("Invalid .nodal file: unrecognized magic header.".to_string());
    }
    if bytes[5] != NODAL_FORMAT_MAJOR || bytes[6] != NODAL_FORMAT_MINOR {
        return Err(format!(
            "Unsupported .nodal version {}.{}",
            bytes[5], bytes[6]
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
        return Err("Corrupted .nodal file: CRC32 mismatch.".to_string());
    }

    let manifest_len = u32::from_le_bytes([
        bytes[NODAL_HEADER_LEN],
        bytes[NODAL_HEADER_LEN + 1],
        bytes[NODAL_HEADER_LEN + 2],
        bytes[NODAL_HEADER_LEN + 3],
    ]) as usize;
    let manifest_start = NODAL_HEADER_LEN + 4;
    let manifest_end = manifest_start
        .checked_add(manifest_len)
        .ok_or_else(|| "Invalid .nodal manifest length.".to_string())?;
    if manifest_len > MAX_MANIFEST_BYTES || manifest_end > payload_end {
        return Err("Invalid .nodal manifest bounds.".to_string());
    }
    serde_json::from_slice::<NodalDocument>(&bytes[manifest_start..manifest_end])
        .map_err(|e| format!("Corrupted .nodal manifest JSON: {e}"))
}

fn scan_workspace_canvases(workspace_root: &Path) -> Result<Vec<CanvasFileInfo>, String> {
    if !workspace_root.exists() {
        return Ok(Vec::new());
    }
    let canon_root = workspace_root
        .canonicalize()
        .unwrap_or_else(|_| workspace_root.to_path_buf());
    let mut results = Vec::new();
    walk_canvases(&canon_root, &canon_root, &mut results)?;
    results.sort_by(|a, b| a.rel_path.to_lowercase().cmp(&b.rel_path.to_lowercase()));
    Ok(results)
}

fn walk_canvases(root: &Path, dir: &Path, out: &mut Vec<CanvasFileInfo>) -> Result<(), String> {
    let entries = match fs::read_dir(dir) {
        Ok(rd) => rd,
        Err(_) => return Ok(()),
    };

    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let path = entry.path();
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            let Ok(canon) = path.canonicalize() else {
                continue;
            };
            if !canon.starts_with(root) {
                continue;
            }
        }

        if path.is_dir() {
            walk_canvases(root, &path, out)?;
        } else if path.is_file() && is_nodal_path(&path) {
            if let (Some(rel_path), Ok(document)) = (
                compute_rel_path(root, &path),
                read_nodal_manifest_only(&path),
            ) {
                out.push(CanvasFileInfo {
                    rel_path,
                    abs_path: path,
                    document,
                });
            }
        }
    }
    Ok(())
}

fn resolve_canvas<'a>(
    canvases: &'a [CanvasFileInfo],
    query: &str,
) -> Result<&'a CanvasFileInfo, String> {
    let q = query
        .trim()
        .trim_start_matches('★')
        .trim()
        .replace('\\', "/");
    if q.is_empty() {
        return Err("Missing 'canvas' argument. Call nodal_active or nodal_index first.".to_string());
    }
    let q_lower = q.to_lowercase();
    let q_no_ext = q_lower.strip_suffix(".nodal").unwrap_or(&q_lower);

    // 0. Exact absolute path match
    if let Some(c) = canvases.iter().find(|c| {
        let abs = c
            .abs_path
            .canonicalize()
            .unwrap_or_else(|_| c.abs_path.clone())
            .to_string_lossy()
            .replace('\\', "/")
            .to_lowercase();
        abs == q_lower
    }) {
        return Ok(c);
    }

    // 1. Exact relPath match (with or without .nodal)
    if let Some(c) = canvases.iter().find(|c| {
        let rp = c.rel_path.to_lowercase();
        rp == q_lower || rp.strip_suffix(".nodal").unwrap_or(&rp) == q_no_ext
    }) {
        return Ok(c);
    }

    // 2. Exact filename or document title match
    if let Some(c) = canvases.iter().find(|c| {
        let fname = c
            .rel_path
            .rsplit('/')
            .next()
            .unwrap_or(&c.rel_path)
            .to_lowercase();
        let fname_no_ext = fname.strip_suffix(".nodal").unwrap_or(&fname);
        fname == q_lower || fname_no_ext == q_no_ext || c.document.title.to_lowercase() == q_no_ext
    }) {
        return Ok(c);
    }

    // 3. Substring fuzzy match on relPath or title (shortest relPath wins)
    let mut fuzzy: Vec<&CanvasFileInfo> = canvases
        .iter()
        .filter(|c| {
            c.rel_path.to_lowercase().contains(&q_lower)
                || c.document.title.to_lowercase().contains(&q_lower)
        })
        .collect();
    fuzzy.sort_by_key(|c| c.rel_path.len());
    if let Some(best) = fuzzy.first() {
        return Ok(best);
    }

    let available: Vec<&str> = canvases.iter().map(|c| c.rel_path.as_str()).collect();
    if available.is_empty() {
        Err(format!("Canvas '{query}' not found (workspace has no .nodal files)."))
    } else {
        Err(format!(
            "Canvas '{query}' not found. Available: {}",
            available.join(", ")
        ))
    }
}

/// Resolves either an explicit `canvas_query` or falls back to the pinned active canvas
/// (supporting both workspace canvases and external double-clicked `.nodal` files).
fn resolve_target_canvas(
    paths: &McpRuntimePaths,
    canvas_query: Option<&str>,
) -> Result<CanvasFileInfo, String> {
    let explicit = canvas_query.map(str::trim).filter(|s| !s.is_empty());
    let query_owned = match explicit {
        Some(q) => q.to_string(),
        None => latest_pinned_canvas_path_at(&paths.active_canvas_path).ok_or_else(|| {
            "No 'canvas' specified and no active canvas is pinned yet. Pass 'canvas' or click 'Connect Canvas' in Nodal."
                .to_string()
        })?,
    };

    // Fast path: direct absolute `.nodal` file path (works for pinned & external canvases)
    let candidate_pb = PathBuf::from(query_owned.trim_start_matches('★').trim());
    if candidate_pb.is_absolute() && candidate_pb.is_file() && is_nodal_path(&candidate_pb) {
        let canon = candidate_pb.canonicalize().unwrap_or(candidate_pb);
        let document = read_nodal_manifest_only(&canon)?;
        let rel_path = compute_rel_path(&paths.workspace_root, &canon).unwrap_or_else(|| {
            canon
                .file_name()
                .and_then(|n| n.to_str())
                .map(String::from)
                .unwrap_or_else(|| canon.to_string_lossy().to_string())
        });
        return Ok(CanvasFileInfo {
            rel_path,
            abs_path: canon,
            document,
        });
    }

    let canvases = scan_workspace_canvases(&paths.workspace_root)?;
    let matched = resolve_canvas(&canvases, &query_owned)?;
    Ok(matched.clone())
}

fn canonical_path_key(path: &Path) -> String {
    path.canonicalize()
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .replace('\\', "/")
        .to_lowercase()
}

fn pinned_canvas_keys(active_path: &Path) -> HashSet<String> {
    let mut keys = HashSet::new();
    if let Some(latest) = latest_pinned_canvas_path_at(active_path) {
        keys.insert(canonical_path_key(Path::new(&latest)));
    }
    for link in get_active_canvas_links_at(active_path) {
        keys.insert(canonical_path_key(Path::new(&link.canvas_path)));
        if !link.canvas_rel_path.trim().is_empty() {
            keys.insert(link.canvas_rel_path.replace('\\', "/").to_lowercase());
        }
    }
    keys
}

fn is_canvas_pinned(canvas: &CanvasFileInfo, pinned_keys: &HashSet<String>) -> bool {
    pinned_keys.contains(&canonical_path_key(&canvas.abs_path))
        || pinned_keys.contains(&canvas.rel_path.replace('\\', "/").to_lowercase())
}

// ============================================================================
// Deterministic Handle Assignment & Spatial Grouping
// ============================================================================

fn build_canvas_handles(doc: &NodalDocument) -> CanvasHandles {
    let mut id_to_handle = HashMap::with_capacity(doc.nodes.len());
    let mut groups = Vec::new();
    let mut nodes = Vec::new();

    let mut g_idx = 0usize;
    let mut n_idx = 0usize;
    for (idx, node) in doc.nodes.iter().enumerate() {
        match &node.payload {
            NodalNodePayload::Group(_) => {
                g_idx += 1;
                let handle = format!("g{g_idx}");
                id_to_handle.insert(node.id.clone(), handle.clone());
                groups.push((handle, idx));
            }
            _ => {
                n_idx += 1;
                let handle = format!("n{n_idx}");
                id_to_handle.insert(node.id.clone(), handle.clone());
                nodes.push((handle, idx));
            }
        }
    }

    let mut group_members: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (gh, _) in &groups {
        group_members.insert(gh.clone(), Vec::new());
    }

    for (nh, n_node_idx) in &nodes {
        let node = &doc.nodes[*n_node_idx];
        let cx = node.x + node.width * 0.5;
        let cy = node.y + node.height * 0.5;

        let mut best_group: Option<(&str, f64)> = None;
        for (gh, g_node_idx) in &groups {
            let grp = &doc.nodes[*g_node_idx];
            if cx >= grp.x
                && cx <= grp.x + grp.width
                && cy >= grp.y
                && cy <= grp.y + grp.height
            {
                let area = (grp.width.max(1.0)) * (grp.height.max(1.0));
                if best_group.map(|(_, a)| area < a).unwrap_or(true) {
                    best_group = Some((gh.as_str(), area));
                }
            }
        }

        if let Some((gh, _)) = best_group {
            if let Some(list) = group_members.get_mut(gh) {
                list.push(nh.clone());
            }
        }
    }

    CanvasHandles {
        id_to_handle,
        groups,
        nodes,
        group_members,
    }
}

fn node_type_tag(node: &NodalNode) -> String {
    match &node.payload {
        NodalNodePayload::Text(_) => "text".to_string(),
        NodalNodePayload::Image(_) => "image".to_string(),
        NodalNodePayload::Link(d) => {
            if d.is_twitter {
                "link:x".to_string()
            } else {
                "link".to_string()
            }
        }
        NodalNodePayload::Checklist(_) => "checklist".to_string(),
        NodalNodePayload::Code(d) => format!("code:{}", code_lang_str(d.language)),
        NodalNodePayload::Palette(_) => "palette".to_string(),
        NodalNodePayload::Group(_) => "group".to_string(),
        NodalNodePayload::Creator(d) => format!("creator:{}", d.platform.short_code()),
        NodalNodePayload::Post(d) => format!("post:{}", d.platform.short_code()),
    }
}

fn node_base_type(node: &NodalNode) -> &'static str {
    match &node.payload {
        NodalNodePayload::Text(_) => "text",
        NodalNodePayload::Image(_) => "image",
        NodalNodePayload::Link(_) => "link",
        NodalNodePayload::Checklist(_) => "checklist",
        NodalNodePayload::Code(_) => "code",
        NodalNodePayload::Palette(_) => "palette",
        NodalNodePayload::Group(_) => "group",
        NodalNodePayload::Creator(_) => "creator",
        NodalNodePayload::Post(_) => "post",
    }
}

fn code_lang_str(lang: CodeLanguage) -> &'static str {
    match lang {
        CodeLanguage::Luau => "luau",
        CodeLanguage::Typescript => "typescript",
        CodeLanguage::Rust => "rust",
        CodeLanguage::Json => "json",
        CodeLanguage::Css => "css",
        CodeLanguage::Plain => "plain",
    }
}

fn node_primary_title(node: &NodalNode) -> String {
    match &node.payload {
        NodalNodePayload::Text(d) => d.title.clone(),
        NodalNodePayload::Image(d) => d.title.clone(),
        NodalNodePayload::Link(d) => d.title.clone(),
        NodalNodePayload::Checklist(d) => d.title.clone(),
        NodalNodePayload::Code(d) => d.title.clone(),
        NodalNodePayload::Palette(d) => d.title.clone(),
        NodalNodePayload::Group(d) => d.title.clone(),
        NodalNodePayload::Creator(d) => {
            if !d.handle.is_empty() {
                format_handle(&d.handle)
            } else {
                d.name.clone()
            }
        }
        NodalNodePayload::Post(d) => d
            .title
            .clone()
            .filter(|t| !t.trim().is_empty())
            .unwrap_or_else(|| format_handle(&d.author_handle)),
    }
}

fn format_handle(raw: &str) -> String {
    let t = raw.trim();
    if t.is_empty() {
        return String::new();
    }
    if t.starts_with('@') {
        t.to_string()
    } else {
        format!("@{t}")
    }
}

fn resolve_node_selector(
    doc: &NodalDocument,
    handles: &CanvasHandles,
    selector: &str,
) -> Option<(String, usize)> {
    let q = selector.trim();
    if q.is_empty() {
        return None;
    }
    let q_lower = q.to_lowercase();
    let q_stripped = q_lower.trim_start_matches('@');

    let all: Vec<(&str, usize)> = handles
        .nodes
        .iter()
        .chain(handles.groups.iter())
        .map(|(h, i)| (h.as_str(), *i))
        .collect();

    // 1. Exact short handle (n1, g1)
    for (h, idx) in &all {
        if h.eq_ignore_ascii_case(&q_lower) {
            return Some(((*h).to_string(), *idx));
        }
    }

    // 2. Exact node UUID
    for (h, idx) in &all {
        if doc.nodes[*idx].id.eq_ignore_ascii_case(&q_lower) {
            return Some(((*h).to_string(), *idx));
        }
    }

    // 3. Exact creator/post handle or exact title
    for (h, idx) in &all {
        let node = &doc.nodes[*idx];
        if node_primary_title(node).to_lowercase() == q_lower {
            return Some(((*h).to_string(), *idx));
        }
        match &node.payload {
            NodalNodePayload::Creator(d) => {
                if d.handle.trim_start_matches('@').eq_ignore_ascii_case(q_stripped)
                    || d.name.eq_ignore_ascii_case(&q_lower)
                {
                    return Some(((*h).to_string(), *idx));
                }
            }
            NodalNodePayload::Post(d) => {
                if d.author_handle
                    .trim_start_matches('@')
                    .eq_ignore_ascii_case(q_stripped)
                {
                    return Some(((*h).to_string(), *idx));
                }
            }
            NodalNodePayload::Link(d) => {
                if let Some(lh) = &d.handle {
                    if lh.trim_start_matches('@').eq_ignore_ascii_case(q_stripped) {
                        return Some(((*h).to_string(), *idx));
                    }
                }
            }
            _ => {}
        }
    }

    // 4. Substring title match
    for (h, idx) in &all {
        let title = node_primary_title(&doc.nodes[*idx]).to_lowercase();
        if title.contains(&q_lower) {
            return Some(((*h).to_string(), *idx));
        }
    }

    None
}

fn compact_snippet(raw: &str, max_chars: usize) -> String {
    let mut cleaned = String::with_capacity(raw.len().min(max_chars + 16));
    let mut prev_space = true;
    for ch in raw.chars() {
        let mapped = match ch {
            '\n' | '\r' | '\t' => ' ',
            '|' => '/',
            c => c,
        };
        if mapped.is_whitespace() {
            if !prev_space {
                cleaned.push(' ');
                prev_space = true;
            }
        } else {
            cleaned.push(mapped);
            prev_space = false;
        }
    }
    let trimmed = cleaned.trim();
    let count = trimmed.chars().count();
    if count <= max_chars {
        trimmed.to_string()
    } else {
        let cut: String = trimmed.chars().take(max_chars.saturating_sub(1)).collect();
        format!("{}…", cut.trim_end())
    }
}

fn mode_snippet_limit(mode: McpTokenMode) -> usize {
    match mode {
        McpTokenMode::UltraCompact => 76,
        McpTokenMode::Balanced => 150,
        McpTokenMode::Full => 280,
    }
}

fn count_attachments(attachments: &[SocialAttachment]) -> (usize, usize) {
    let mut imgs = 0usize;
    let mut vids = 0usize;
    for att in attachments {
        match att.kind {
            SocialAttachmentKind::Image => imgs += 1,
            SocialAttachmentKind::Video => vids += 1,
        }
    }
    (imgs, vids)
}

fn format_media_counts(imgs: usize, vids: usize) -> String {
    match (imgs, vids) {
        (0, 0) => String::new(),
        (i, 0) => format!("{i} img{}", if i == 1 { "" } else { "s" }),
        (0, v) => format!("{v} vid{}", if v == 1 { "" } else { "s" }),
        (i, v) => format!(
            "{i} img{}, {v} vid{}",
            if i == 1 { "" } else { "s" },
            if v == 1 { "" } else { "s" }
        ),
    }
}

// ============================================================================
// Tool 1: nodal_index
// ============================================================================

fn render_index_with_pins(canvases: &[CanvasFileInfo], pinned_keys: &HashSet<String>) -> String {
    if canvases.is_empty() {
        return "# Nodal Workspace (0 canvases)\n(empty)".to_string();
    }
    let mut ordered: Vec<&CanvasFileInfo> = canvases.iter().collect();
    ordered.sort_by(|a, b| {
        let a_pin = is_canvas_pinned(a, pinned_keys);
        let b_pin = is_canvas_pinned(b, pinned_keys);
        b_pin
            .cmp(&a_pin)
            .then_with(|| a.rel_path.to_lowercase().cmp(&b.rel_path.to_lowercase()))
    });

    let mut out = String::new();
    out.push_str(&format!("# Nodal Workspace ({} canvases)\n", ordered.len()));
    out.push_str("relPath | title | nodes | edges | tags");
    for c in ordered {
        let tags = if c.document.tags.is_empty() {
            "-".to_string()
        } else {
            c.document.tags.join(",")
        };
        let prefix = if is_canvas_pinned(c, pinned_keys) {
            "★ "
        } else {
            ""
        };
        out.push_str(&format!(
            "\n{prefix}{} | {} | {} | {} | {}",
            c.rel_path,
            compact_snippet(&c.document.title, 64),
            c.document.nodes.len(),
            c.document.edges.len(),
            tags
        ));
    }
    out
}

fn render_index(canvases: &[CanvasFileInfo]) -> String {
    render_index_with_pins(canvases, &HashSet::new())
}

fn tool_nodal_index(paths: &McpRuntimePaths, settings: &McpSettings) -> Result<String, String> {
    if !settings.allow_read_canvases {
        return Err(
            "Canvas reading is disabled in Nodal Settings -> MCP Servers (allowReadCanvases = false)."
                .to_string(),
        );
    }
    let canvases = scan_workspace_canvases(&paths.workspace_root)?;
    let pinned = pinned_canvas_keys(&paths.active_canvas_path);
    Ok(render_index_with_pins(&canvases, &pinned))
}

// ============================================================================
// Tool 0 (V3): nodal_active (Zero-Search Pinned Active Canvas)
// ============================================================================

fn tool_nodal_active(paths: &McpRuntimePaths, settings: &McpSettings) -> Result<String, String> {
    if !settings.allow_read_canvases {
        return Err(
            "Canvas reading is disabled in Nodal Settings -> MCP Servers (allowReadCanvases = false)."
                .to_string(),
        );
    }

    let links = get_active_canvas_links_at(&paths.active_canvas_path);
    let pinned_opt = latest_pinned_canvas_path_at(&paths.active_canvas_path);

    let (target, is_explicit_pin) = if let Some(pinned_path) = pinned_opt {
        match resolve_target_canvas(paths, Some(&pinned_path)) {
            Ok(c) => (c, true),
            Err(_) => {
                let canvases = scan_workspace_canvases(&paths.workspace_root)?;
                let fallback = canvases
                    .into_iter()
                    .max_by(|a, b| a.document.updated_at.cmp(&b.document.updated_at))
                    .ok_or_else(|| {
                        "Pinned canvas file is no longer on disk and workspace has no .nodal canvases."
                            .to_string()
                    })?;
                (fallback, false)
            }
        }
    } else {
        let canvases = scan_workspace_canvases(&paths.workspace_root)?;
        let fallback = canvases
            .into_iter()
            .max_by(|a, b| a.document.updated_at.cmp(&b.document.updated_at))
            .ok_or_else(|| {
                "No canvas pinned and workspace has no .nodal canvases yet.".to_string()
            })?;
        (fallback, false)
    };

    let handles = build_canvas_handles(&target.document);
    let inspect_ids: Vec<String> = handles
        .nodes
        .iter()
        .take(6)
        .map(|(_, idx)| target.document.nodes[*idx].id.clone())
        .collect();
    emit_inspect_sequence(
        paths,
        &target.abs_path,
        &inspect_ids,
        format!("Reading active canvas {}", target.document.title),
        format!("Loaded active canvas {}", target.document.title),
    );

    let abs_str = target
        .abs_path
        .canonicalize()
        .unwrap_or_else(|_| target.abs_path.clone())
        .to_string_lossy()
        .to_string();
    let outline = render_outline(&target.rel_path, &target.document, settings.token_mode);

    if is_explicit_pin {
        let target_key = canonical_path_key(&target.abs_path);
        let client_names: Vec<String> = links
            .iter()
            .filter(|l| canonical_path_key(Path::new(&l.canvas_path)) == target_key)
            .map(|l| l.client_name.clone())
            .collect();
        let pinned_for = if client_names.is_empty() {
            String::new()
        } else {
            format!("\nPinned For: {}", client_names.join(", "))
        };
        Ok(format!(
            "★ Active Pinned Canvas: {}\nPath: {abs_str}{pinned_for}\n---\n{outline}",
            target.rel_path
        ))
    } else {
        Ok(format!(
            "No canvas pinned via 'Connect Canvas' yet — showing latest canvas: {}\nPath: {abs_str}\n---\n{outline}",
            target.rel_path
        ))
    }
}

// ============================================================================
// Tool 2: nodal_outline
// ============================================================================

fn format_node_outline_line(handle: &str, node: &NodalNode, mode: McpTokenMode) -> String {
    let lim = mode_snippet_limit(mode);
    let tag_str = node_type_tag(node);

    let mut line = match &node.payload {
        NodalNodePayload::Text(d) => {
            let excerpt = compact_snippet(&d.body, lim);
            if excerpt.is_empty() {
                format!("{handle} [{tag_str}] {}", compact_snippet(&d.title, 64))
            } else {
                format!(
                    "{handle} [{tag_str}] {} | \"{excerpt}\"",
                    compact_snippet(&d.title, 64)
                )
            }
        }
        NodalNodePayload::Image(d) => {
            let dims = match (d.natural_width, d.natural_height) {
                (Some(w), Some(h)) => format!("{w}x{h}"),
                _ => "img".to_string(),
            };
            let asset_flag = if d.asset_id.is_some() {
                dims
            } else {
                "empty".to_string()
            };
            let cap = compact_snippet(&d.caption, lim);
            if cap.is_empty() {
                format!(
                    "{handle} [{tag_str}] {} | {asset_flag}",
                    compact_snippet(&d.title, 64)
                )
            } else {
                format!(
                    "{handle} [{tag_str}] {} | {asset_flag} | \"{cap}\"",
                    compact_snippet(&d.title, 64)
                )
            }
        }
        NodalNodePayload::Link(d) => {
            let who = d
                .handle
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .map(format_handle)
                .unwrap_or_else(|| compact_snippet(&d.title, 56));
            let snippet_src = if !d.note.trim().is_empty() {
                &d.note
            } else if !d.description.trim().is_empty() {
                &d.description
            } else {
                &d.url
            };
            let snip = compact_snippet(snippet_src, lim);
            let mut s = format!("{handle} [{tag_str}] {who} | \"{snip}\"");
            if mode == McpTokenMode::Full && !d.url.is_empty() {
                s.push_str(&format!(" | {}", d.url));
            }
            s
        }
        NodalNodePayload::Checklist(d) => {
            let total = d.items.len();
            let done = d.items.iter().filter(|i| i.done).count();
            let mut s = format!(
                "{handle} [{tag_str}] {} | {done}/{total} done",
                compact_snippet(&d.title, 64)
            );
            if mode != McpTokenMode::UltraCompact {
                let open_items: Vec<String> = d
                    .items
                    .iter()
                    .filter(|i| !i.done)
                    .take(3)
                    .map(|i| compact_snippet(&i.text, 36))
                    .collect();
                if !open_items.is_empty() {
                    s.push_str(&format!(" | next: {}", open_items.join("; ")));
                }
            }
            s
        }
        NodalNodePayload::Code(d) => {
            let lines = d.code.lines().count();
            format!(
                "{handle} [{tag_str}] {} | {lines} lines",
                compact_snippet(&d.title, 64)
            )
        }
        NodalNodePayload::Palette(d) => {
            let hexes: Vec<&str> = d.swatches.iter().map(|sw| sw.hex.as_str()).collect();
            format!(
                "{handle} [{tag_str}] {} | {}",
                compact_snippet(&d.title, 64),
                hexes.join(",")
            )
        }
        NodalNodePayload::Creator(d) => {
            let who = if !d.handle.trim().is_empty() {
                format_handle(&d.handle)
            } else {
                compact_snippet(&d.name, 48)
            };
            let (imgs, vids) = count_attachments(&d.attachments);
            let mut counts = Vec::new();
            if !d.posts.is_empty() {
                counts.push(format!(
                    "{} post{}",
                    d.posts.len(),
                    if d.posts.len() == 1 { "" } else { "s" }
                ));
            }
            let media_str = format_media_counts(imgs, vids);
            if !media_str.is_empty() {
                counts.push(media_str);
            }
            let counts_seg = if counts.is_empty() {
                "profile".to_string()
            } else {
                counts.join(", ")
            };
            let summary_src = if !d.summary.trim().is_empty() {
                &d.summary
            } else if !d.ai_notes.trim().is_empty() {
                &d.ai_notes
            } else {
                &d.bio
            };
            let snip = compact_snippet(summary_src, lim);
            let ai_flag = if !d.ai_notes.trim().is_empty() {
                " [+ai-notes]"
            } else {
                ""
            };
            let mut s = if snip.is_empty() {
                format!("{handle} [{tag_str}] {who} | {counts_seg}{ai_flag}")
            } else {
                format!("{handle} [{tag_str}] {who} | {counts_seg}{ai_flag} | \"{snip}\"")
            };
            if mode == McpTokenMode::Full && !d.url.is_empty() {
                s.push_str(&format!(" | {}", d.url));
            }
            s
        }
        NodalNodePayload::Post(d) => {
            let who = if !d.author_handle.trim().is_empty() {
                format_handle(&d.author_handle)
            } else {
                compact_snippet(&d.author_name, 40)
            };
            let (imgs, vids) = count_attachments(&d.attachments);
            let media_str = format_media_counts(imgs, vids);
            let body_src = match &d.title {
                Some(t) if !t.trim().is_empty() => format!("{t} — {}", d.text),
                _ => d.text.clone(),
            };
            let snip = compact_snippet(&body_src, lim);
            let mut s = format!("{handle} [{tag_str}] {who} | \"{snip}\"");
            if !media_str.is_empty() {
                s.push_str(&format!(" | {media_str}"));
            }
            if mode == McpTokenMode::Full && !d.url.is_empty() {
                s.push_str(&format!(" | {}", d.url));
            }
            s
        }
        NodalNodePayload::Group(d) => {
            format!("{handle} [group] {}", compact_snippet(&d.title, 64))
        }
    };

    if mode != McpTokenMode::UltraCompact {
        let tags = node_tags(node);
        if !tags.is_empty() {
            line.push_str(&format!(" #{}", tags.join(",#")));
        }
    }

    line
}

fn node_tags(node: &NodalNode) -> &[String] {
    match &node.payload {
        NodalNodePayload::Text(d) => &d.tags,
        NodalNodePayload::Image(d) => &d.tags,
        NodalNodePayload::Link(d) => &d.tags,
        NodalNodePayload::Creator(d) => &d.tags,
        NodalNodePayload::Post(d) => &d.tags,
        _ => &[],
    }
}

fn render_outline(rel_path: &str, doc: &NodalDocument, mode: McpTokenMode) -> String {
    let handles = build_canvas_handles(doc);
    let mut out = String::new();
    let tags_suffix = if doc.tags.is_empty() {
        String::new()
    } else {
        format!(" [tags: {}]", doc.tags.join(","))
    };
    out.push_str(&format!("# {} ({rel_path}){tags_suffix}", doc.title));

    if !handles.groups.is_empty() {
        out.push_str("\n## Groups");
        for (gh, idx) in &handles.groups {
            if let NodalNodePayload::Group(g) = &doc.nodes[*idx].payload {
                let members = handles
                    .group_members
                    .get(gh)
                    .map(|m| m.join(","))
                    .unwrap_or_default();
                let mem_seg = if members.is_empty() {
                    "(empty)".to_string()
                } else {
                    format!("({members})")
                };
                out.push_str(&format!(
                    "\n{gh} [group] {} {mem_seg}",
                    compact_snippet(&g.title, 64)
                ));
            }
        }
    }

    out.push_str("\n## Nodes");
    if handles.nodes.is_empty() {
        out.push_str("\n(none)");
    } else {
        for (nh, idx) in &handles.nodes {
            out.push('\n');
            out.push_str(&format_node_outline_line(nh, &doc.nodes[*idx], mode));
        }
    }

    if !doc.edges.is_empty() {
        out.push_str("\n## Edges");
        for edge in &doc.edges {
            let from = handles
                .id_to_handle
                .get(&edge.from_node_id)
                .map(|s| s.as_str())
                .unwrap_or(&edge.from_node_id);
            let to = handles
                .id_to_handle
                .get(&edge.to_node_id)
                .map(|s| s.as_str())
                .unwrap_or(&edge.to_node_id);
            let arrow = match edge.style {
                Some(EdgeStyle::Dashed) => "-->",
                _ => "->",
            };
            match &edge.label {
                Some(lbl) if !lbl.trim().is_empty() => {
                    out.push_str(&format!("\n{from} {arrow} {to} [{}]", lbl.trim()));
                }
                _ => {
                    out.push_str(&format!("\n{from} {arrow} {to}"));
                }
            }
        }
    }

    out
}

fn tool_nodal_outline(
    paths: &McpRuntimePaths,
    canvas_query: &str,
    settings: &McpSettings,
) -> Result<String, String> {
    if !settings.allow_read_canvases {
        return Err(
            "Canvas reading is disabled in Nodal Settings -> MCP Servers (allowReadCanvases = false)."
                .to_string(),
        );
    }
    let target = resolve_target_canvas(paths, Some(canvas_query).filter(|s| !s.trim().is_empty()))?;
    let handles = build_canvas_handles(&target.document);
    let inspect_ids: Vec<String> = handles
        .nodes
        .iter()
        .take(4)
        .map(|(_, idx)| target.document.nodes[*idx].id.clone())
        .collect();
    emit_inspect_sequence(
        paths,
        &target.abs_path,
        &inspect_ids,
        format!("Scanning outline of {}", target.document.title),
        format!("Finished outline of {}", target.document.title),
    );
    Ok(render_outline(
        &target.rel_path,
        &target.document,
        settings.token_mode,
    ))
}

// ============================================================================
// Tool 3: nodal_read
// ============================================================================

fn collect_creator_attachments(d: &CreatorNodeData) -> Vec<&SocialAttachment> {
    let mut out: Vec<&SocialAttachment> = d.attachments.iter().collect();
    if out.is_empty() {
        for post in &d.posts {
            out.extend(post.attachments.iter());
        }
    }
    out
}

fn format_attachment_ref(idx: usize, att: &SocialAttachment) -> String {
    let kind = match att.kind {
        SocialAttachmentKind::Image => "image",
        SocialAttachmentKind::Video => "video",
    };
    let dims = match (att.width, att.height) {
        (Some(w), Some(h)) => format!(" {w}x{h}"),
        _ => String::new(),
    };
    let dur = att
        .duration_sec
        .map(|s| format!(" {:.0}s", s))
        .unwrap_or_default();
    let storage = if att.asset_id.is_some() {
        "embedded"
    } else {
        "external"
    };
    let alt = att
        .alt
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(|a| format!(" \"{}\"", compact_snippet(a, 60)))
        .unwrap_or_default();
    let url_tail = if att.asset_id.is_some() || att.url.trim().is_empty() {
        String::new()
    } else {
        format!(" {}", att.url.trim())
    };
    format!("[{idx}] {kind}{dims}{dur} ({storage}){alt}{url_tail}")
}

fn format_node_detail(
    handle: &str,
    node: &NodalNode,
    doc: &NodalDocument,
    handles: &CanvasHandles,
) -> String {
    let mut out = String::new();
    let tag = node_type_tag(node);

    match &node.payload {
        NodalNodePayload::Creator(d) => {
            let h = format_handle(&d.handle);
            let title = if !d.name.trim().is_empty() && !h.is_empty() {
                format!("{} ({h})", d.name.trim())
            } else if !h.is_empty() {
                h
            } else {
                d.name.clone()
            };
            out.push_str(&format!("=== {handle} [{tag}] {title} ==="));
            if !d.url.trim().is_empty() {
                out.push_str(&format!("\nURL: {}", d.url.trim()));
            }
            if let Some(stats) = &d.stats_label {
                if !stats.trim().is_empty() {
                    out.push_str(&format!(" | Stats: {}", stats.trim()));
                }
            }
            if !d.tags.is_empty() {
                out.push_str(&format!("\nTags: {}", d.tags.join(", ")));
            }
            // Lead with AI Style Notes & Summary for highest LLM signal-to-token ratio
            if !d.ai_notes.trim().is_empty() {
                out.push_str(&format!("\nAI Style Notes: {}", d.ai_notes.trim()));
            }
            if !d.summary.trim().is_empty() {
                out.push_str(&format!("\nSummary: {}", d.summary.trim()));
            }
            if !d.bio.trim().is_empty() && d.bio.trim() != d.summary.trim() {
                out.push_str(&format!("\nBio: {}", d.bio.trim()));
            }
            if !d.posts.is_empty() {
                out.push_str(&format!("\nPosts ({}):", d.posts.len()));
                for (i, post) in d.posts.iter().enumerate() {
                    let ptitle = post
                        .title
                        .as_deref()
                        .filter(|s| !s.trim().is_empty())
                        .map(|t| format!("{t}: "))
                        .unwrap_or_default();
                    let ptext = compact_snippet(&post.text, 180);
                    let (pi, pv) = count_attachments(&post.attachments);
                    let pmedia = format_media_counts(pi, pv);
                    let pmedia_seg = if pmedia.is_empty() {
                        String::new()
                    } else {
                        format!(" [{pmedia}]")
                    };
                    let purl = if post.url.trim().is_empty() {
                        String::new()
                    } else {
                        format!(" ({})", post.url.trim())
                    };
                    out.push_str(&format!("\n  [{}] {ptitle}{ptext}{pmedia_seg}{purl}", i + 1));
                }
            }
            let atts = collect_creator_attachments(d);
            if !atts.is_empty() {
                out.push_str(&format!(
                    "\nAttachments ({} — use nodal_image with attachment_index):",
                    atts.len()
                ));
                for (i, att) in atts.iter().enumerate() {
                    out.push_str(&format!("\n  {}", format_attachment_ref(i, att)));
                }
            }
        }
        NodalNodePayload::Post(d) => {
            let author = if !d.author_handle.trim().is_empty() {
                format!("{} ({})", d.author_name.trim(), format_handle(&d.author_handle))
            } else {
                d.author_name.trim().to_string()
            };
            let title_part = d
                .title
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .map(|t| format!("{t} — "))
                .unwrap_or_default();
            out.push_str(&format!("=== {handle} [{tag}] {title_part}{author} ==="));
            if !d.url.trim().is_empty() {
                out.push_str(&format!("\nURL: {}", d.url.trim()));
            }
            if let Some(pub_at) = &d.published_at {
                if !pub_at.trim().is_empty() {
                    out.push_str(&format!(" | Published: {}", pub_at.trim()));
                }
            }
            if !d.tags.is_empty() {
                out.push_str(&format!("\nTags: {}", d.tags.join(", ")));
            }
            if !d.text.trim().is_empty() {
                out.push_str(&format!("\nText:\n{}", d.text.trim()));
            }
            if !d.note.trim().is_empty() {
                out.push_str(&format!("\nPersonal Note: {}", d.note.trim()));
            }
            if !d.attachments.is_empty() {
                out.push_str(&format!(
                    "\nAttachments ({} — use nodal_image with attachment_index):",
                    d.attachments.len()
                ));
                for (i, att) in d.attachments.iter().enumerate() {
                    out.push_str(&format!("\n  {}", format_attachment_ref(i, att)));
                }
            }
        }
        NodalNodePayload::Text(d) => {
            out.push_str(&format!("=== {handle} [{tag}] {} ===", d.title));
            if !d.tags.is_empty() {
                out.push_str(&format!("\nTags: {}", d.tags.join(", ")));
            }
            if !d.body.trim().is_empty() {
                out.push_str(&format!("\n{}", d.body.trim()));
            }
        }
        NodalNodePayload::Image(d) => {
            out.push_str(&format!("=== {handle} [{tag}] {} ===", d.title));
            if let (Some(w), Some(h)) = (d.natural_width, d.natural_height) {
                out.push_str(&format!("\nDimensions: {w}x{h}"));
            }
            out.push_str(if d.asset_id.is_some() {
                "\nAsset: embedded (call nodal_image to inspect visually)"
            } else {
                "\nAsset: none"
            });
            if !d.caption.trim().is_empty() {
                out.push_str(&format!("\nCaption: {}", d.caption.trim()));
            }
            if !d.tags.is_empty() {
                out.push_str(&format!("\nTags: {}", d.tags.join(", ")));
            }
        }
        NodalNodePayload::Link(d) => {
            out.push_str(&format!("=== {handle} [{tag}] {} ===", d.title));
            out.push_str(&format!("\nURL: {}", d.url));
            if d.author.is_some() || d.handle.is_some() {
                let auth = d.author.as_deref().unwrap_or("");
                let h = d.handle.as_deref().map(format_handle).unwrap_or_default();
                out.push_str(&format!("\nAuthor: {} {}", auth, h).trim_end());
            }
            if let Some(site) = &d.site_name {
                out.push_str(&format!("\nSite: {site}"));
            }
            if !d.description.trim().is_empty() {
                out.push_str(&format!("\nDescription: {}", d.description.trim()));
            }
            if !d.note.trim().is_empty() {
                out.push_str(&format!("\nNote: {}", d.note.trim()));
            }
            if !d.tags.is_empty() {
                out.push_str(&format!("\nTags: {}", d.tags.join(", ")));
            }
            if d.preview_asset_id.is_some() {
                out.push_str("\nPreview: embedded (call nodal_image to inspect)");
            } else if let Some(img) = &d.preview_image {
                out.push_str(&format!("\nPreview URL: {img}"));
            }
        }
        NodalNodePayload::Checklist(d) => {
            let done = d.items.iter().filter(|i| i.done).count();
            out.push_str(&format!(
                "=== {handle} [{tag}] {} ({done}/{}) ===",
                d.title,
                d.items.len()
            ));
            for item in &d.items {
                let mark = if item.done { "x" } else { " " };
                out.push_str(&format!("\n[{mark}] {}", item.text));
            }
        }
        NodalNodePayload::Code(d) => {
            let lang = code_lang_str(d.language);
            out.push_str(&format!("=== {handle} [{tag}] {} ===", d.title));
            out.push_str(&format!("\n```{lang}\n{}\n```", d.code));
        }
        NodalNodePayload::Palette(d) => {
            out.push_str(&format!("=== {handle} [{tag}] {} ===", d.title));
            for sw in &d.swatches {
                out.push_str(&format!("\n{}  {}", sw.hex, sw.label));
            }
        }
        NodalNodePayload::Group(d) => {
            out.push_str(&format!("=== {handle} [group] {} ===", d.title));
            if let Some(sub) = &d.subtitle {
                if !sub.trim().is_empty() {
                    out.push_str(&format!("\nSubtitle: {}", sub.trim()));
                }
            }
            if let Some(members) = handles.group_members.get(handle) {
                if !members.is_empty() {
                    out.push_str(&format!("\nMembers: {}", members.join(", ")));
                }
            }
        }
    }

    // Immediate graph edges touching this node
    let mut conns = Vec::new();
    for edge in &doc.edges {
        if edge.from_node_id == node.id {
            let to_h = handles
                .id_to_handle
                .get(&edge.to_node_id)
                .map(|s| s.as_str())
                .unwrap_or(&edge.to_node_id);
            let lbl = edge
                .label
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .map(|l| format!(" [{l}]"))
                .unwrap_or_default();
            conns.push(format!("-> {to_h}{lbl}"));
        } else if edge.to_node_id == node.id {
            let from_h = handles
                .id_to_handle
                .get(&edge.from_node_id)
                .map(|s| s.as_str())
                .unwrap_or(&edge.from_node_id);
            let lbl = edge
                .label
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .map(|l| format!(" [{l}]"))
                .unwrap_or_default();
            conns.push(format!("<- {from_h}{lbl}"));
        }
    }
    if !conns.is_empty() {
        out.push_str(&format!("\nConnections: {}", conns.join(", ")));
    }

    out
}

fn tool_nodal_read(
    paths: &McpRuntimePaths,
    canvas_query: &str,
    requested_nodes: &[String],
    max_chars_opt: Option<usize>,
    settings: &McpSettings,
) -> Result<String, String> {
    if !settings.allow_read_canvases {
        return Err(
            "Canvas reading is disabled in Nodal Settings -> MCP Servers (allowReadCanvases = false)."
                .to_string(),
        );
    }
    if requested_nodes.is_empty() {
        return Err(
            "Provide at least one node handle (e.g. ['n1']) or title in 'nodes'.".to_string(),
        );
    }

    let target = resolve_target_canvas(paths, Some(canvas_query).filter(|s| !s.trim().is_empty()))?;
    let handles = build_canvas_handles(&target.document);

    let default_budget = match settings.token_mode {
        McpTokenMode::UltraCompact => 4_000,
        McpTokenMode::Balanced => 8_000,
        McpTokenMode::Full => 24_000,
    };
    let budget = max_chars_opt.unwrap_or(default_budget).clamp(200, 100_000);

    let mut sections = Vec::new();
    let mut missing = Vec::new();
    let mut seen_idx = Vec::new();
    let mut inspected_ids = Vec::new();

    for sel in requested_nodes {
        match resolve_node_selector(&target.document, &handles, sel) {
            Some((handle, idx)) => {
                if !seen_idx.contains(&idx) {
                    seen_idx.push(idx);
                    inspected_ids.push(target.document.nodes[idx].id.clone());
                    sections.push(format_node_detail(
                        &handle,
                        &target.document.nodes[idx],
                        &target.document,
                        &handles,
                    ));
                }
            }
            None => missing.push(sel.as_str()),
        }
    }

    if sections.is_empty() {
        return Err(format!(
            "No matching nodes found in '{}' for: {}",
            target.rel_path,
            requested_nodes.join(", ")
        ));
    }

    emit_inspect_sequence(
        paths,
        &target.abs_path,
        &inspected_ids,
        format!("Reading {} node(s)", inspected_ids.len()),
        format!("Read {} node(s)", inspected_ids.len()),
    );

    let mut combined = sections.join("\n\n");
    if !missing.is_empty() {
        combined.push_str(&format!("\n\n[Not found: {}]", missing.join(", ")));
    }

    if combined.chars().count() > budget {
        let truncated: String = combined.chars().take(budget).collect();
        combined = format!(
            "{}\n...[truncated at {budget} chars; pass a larger max_chars to read more]",
            truncated.trim_end()
        );
    }

    Ok(combined)
}

// ============================================================================
// Tool 4: nodal_search
// ============================================================================

fn extract_node_searchable_text(node: &NodalNode) -> String {
    match &node.payload {
        NodalNodePayload::Text(d) => format!("{} {} {}", d.title, d.body, d.tags.join(" ")),
        NodalNodePayload::Image(d) => format!("{} {} {}", d.title, d.caption, d.tags.join(" ")),
        NodalNodePayload::Link(d) => format!(
            "{} {} {} {} {} {} {}",
            d.title,
            d.author.as_deref().unwrap_or(""),
            d.handle.as_deref().unwrap_or(""),
            d.description,
            d.note,
            d.url,
            d.tags.join(" ")
        ),
        NodalNodePayload::Checklist(d) => {
            let items: Vec<&str> = d.items.iter().map(|i| i.text.as_str()).collect();
            format!("{} {}", d.title, items.join(" | "))
        }
        NodalNodePayload::Code(d) => {
            format!("{} {} {}", d.title, code_lang_str(d.language), d.code)
        }
        NodalNodePayload::Palette(d) => {
            let sw: Vec<String> = d
                .swatches
                .iter()
                .map(|s| format!("{} {}", s.hex, s.label))
                .collect();
            format!("{} {}", d.title, sw.join(" "))
        }
        NodalNodePayload::Group(d) => {
            format!("{} {}", d.title, d.subtitle.as_deref().unwrap_or(""))
        }
        NodalNodePayload::Creator(d) => {
            let posts: Vec<String> = d
                .posts
                .iter()
                .map(|p| format!("{} {}", p.title.as_deref().unwrap_or(""), p.text))
                .collect();
            format!(
                "{} {} {} {} {} {} {} {}",
                d.name,
                d.handle,
                d.summary,
                d.ai_notes,
                d.bio,
                d.url,
                d.tags.join(" "),
                posts.join(" ")
            )
        }
        NodalNodePayload::Post(d) => format!(
            "{} {} {} {} {} {} {}",
            d.author_name,
            d.author_handle,
            d.title.as_deref().unwrap_or(""),
            d.text,
            d.note,
            d.url,
            d.tags.join(" ")
        ),
    }
}

fn build_match_snippet(haystack: &str, needle: &str, max_chars: usize) -> String {
    let cleaned = compact_snippet(haystack, 600);
    let lower = cleaned.to_lowercase();
    if let Some(byte_pos) = lower.find(needle) {
        let char_pos = lower[..byte_pos].chars().count();
        let chars: Vec<char> = cleaned.chars().collect();
        let start = char_pos.saturating_sub(24);
        let end = (start + max_chars).min(chars.len());
        let mut snippet: String = chars[start..end].iter().collect();
        if start > 0 {
            snippet = format!("…{}", snippet.trim_start());
        }
        if end < chars.len() {
            snippet = format!("{}…", snippet.trim_end());
        }
        snippet
    } else {
        compact_snippet(&cleaned, max_chars)
    }
}

fn tool_nodal_search(
    workspace_root: &Path,
    query: &str,
    node_type_filter: Option<&str>,
    settings: &McpSettings,
) -> Result<String, String> {
    if !settings.allow_read_canvases {
        return Err(
            "Canvas reading is disabled in Nodal Settings -> MCP Servers (allowReadCanvases = false)."
                .to_string(),
        );
    }
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err("Search 'query' cannot be empty.".to_string());
    }
    let terms: Vec<String> = trimmed
        .to_lowercase()
        .split_whitespace()
        .map(String::from)
        .collect();
    let filter_lower = node_type_filter
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());

    let canvases = scan_workspace_canvases(workspace_root)?;
    let max_rows = match settings.token_mode {
        McpTokenMode::UltraCompact => 40,
        McpTokenMode::Balanced => 80,
        McpTokenMode::Full => 150,
    };
    let snip_lim = mode_snippet_limit(settings.token_mode);

    let mut rows = Vec::new();
    let mut matched_canvases = 0usize;
    let mut total_matches = 0usize;

    for canvas in &canvases {
        let handles = build_canvas_handles(&canvas.document);
        let mut canvas_hit = false;

        let all_ordered: Vec<(&str, usize)> = handles
            .groups
            .iter()
            .chain(handles.nodes.iter())
            .map(|(h, i)| (h.as_str(), *i))
            .collect();

        for (handle, idx) in all_ordered {
            let node = &canvas.document.nodes[idx];
            if let Some(ref want) = filter_lower {
                if node_base_type(node) != want {
                    continue;
                }
            }
            let blob = extract_node_searchable_text(node);
            let blob_lower = blob.to_lowercase();
            if terms.iter().all(|t| blob_lower.contains(t)) {
                canvas_hit = true;
                total_matches += 1;
                if rows.len() < max_rows {
                    let snippet = build_match_snippet(&blob, &terms[0], snip_lim);
                    rows.push(format!(
                        "{} | {} | {} | {}",
                        canvas.rel_path,
                        handle,
                        node_type_tag(node),
                        snippet
                    ));
                }
            }
        }
        if canvas_hit {
            matched_canvases += 1;
        }
    }

    if total_matches == 0 {
        return Ok(format!(
            "# Search \"{trimmed}\" (0 matches across {} canvases)",
            canvases.len()
        ));
    }

    let mut out = format!(
        "# Search \"{trimmed}\" ({total_matches} matches across {matched_canvases} canvases)\ncanvas | handle | type | match_snippet\n{}",
        rows.join("\n")
    );
    if total_matches > rows.len() {
        out.push_str(&format!(
            "\n...({} more matches omitted; refine query or node_type)",
            total_matches - rows.len()
        ));
    }
    Ok(out)
}

// ============================================================================
// Tool 5: nodal_image (Permission Gate + Pure-Rust Raster Downscaling)
// ============================================================================

fn decode_asset_data_url(data_url: &str, fallback_mime: &str) -> Result<(String, Vec<u8>), String> {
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
                    .map_err(|e| format!("Invalid base64 image payload: {e}"))?;
                return Ok((mime, bytes));
            }
            return Ok((mime, payload.as_bytes().to_vec()));
        }
    }
    let mime = if fallback_mime.trim().is_empty() {
        "application/octet-stream".to_string()
    } else {
        fallback_mime.trim().to_string()
    };
    Ok((mime, data_url.as_bytes().to_vec()))
}

struct PreparedImage {
    mime_type: String,
    bytes: Vec<u8>,
    orig_dims: Option<(u32, u32)>,
    out_dims: Option<(u32, u32)>,
}

fn prepare_raster_image(
    raw_bytes: &[u8],
    mime_type: &str,
    max_dim: u32,
) -> Result<PreparedImage, String> {
    let lower = mime_type.to_lowercase();
    let is_raster = lower.contains("png")
        || lower.contains("jpeg")
        || lower.contains("jpg")
        || lower.contains("webp");
    if !is_raster {
        return Ok(PreparedImage {
            mime_type: mime_type.to_string(),
            bytes: raw_bytes.to_vec(),
            orig_dims: None,
            out_dims: None,
        });
    }

    let img = image::load_from_memory(raw_bytes)
        .map_err(|e| format!("Failed to decode embedded raster image ({mime_type}): {e}"))?;
    let (orig_w, orig_h) = (img.width(), img.height());

    let needs_resize = orig_w > max_dim || orig_h > max_dim;
    let needs_transcode = lower.contains("webp");

    if !needs_resize && !needs_transcode {
        let normalized_mime = if lower.contains("jpg") || lower.contains("jpeg") {
            "image/jpeg".to_string()
        } else {
            "image/png".to_string()
        };
        return Ok(PreparedImage {
            mime_type: normalized_mime,
            bytes: raw_bytes.to_vec(),
            orig_dims: Some((orig_w, orig_h)),
            out_dims: Some((orig_w, orig_h)),
        });
    }

    let resized = if needs_resize {
        img.resize(max_dim, max_dim, FilterType::Triangle)
    } else {
        img
    };
    let (out_w, out_h) = (resized.width(), resized.height());

    let mut out_buf = Cursor::new(Vec::new());
    let out_mime = if lower.contains("jpeg") || lower.contains("jpg") {
        resized
            .to_rgb8()
            .write_to(&mut out_buf, ImageFormat::Jpeg)
            .map_err(|e| format!("Failed encoding downscaled JPEG: {e}"))?;
        "image/jpeg".to_string()
    } else {
        resized
            .write_to(&mut out_buf, ImageFormat::Png)
            .map_err(|e| format!("Failed encoding downscaled PNG: {e}"))?;
        "image/png".to_string()
    };

    Ok(PreparedImage {
        mime_type: out_mime,
        bytes: out_buf.into_inner(),
        orig_dims: Some((orig_w, orig_h)),
        out_dims: Some((out_w, out_h)),
    })
}

enum ResolvedMediaTarget {
    EmbeddedAsset {
        asset_id: String,
        label: String,
    },
    ExternalMetadata {
        summary: String,
    },
}

fn resolve_node_media_target(
    node: &NodalNode,
    attachment_index: usize,
) -> Result<ResolvedMediaTarget, String> {
    match &node.payload {
        NodalNodePayload::Image(d) => match &d.asset_id {
            Some(id) if !id.trim().is_empty() => Ok(ResolvedMediaTarget::EmbeddedAsset {
                asset_id: id.clone(),
                label: d.title.clone(),
            }),
            _ => Err(format!("Image node '{}' has no embedded image asset.", d.title)),
        },
        NodalNodePayload::Link(d) => {
            if let Some(id) = &d.preview_asset_id {
                if !id.trim().is_empty() {
                    return Ok(ResolvedMediaTarget::EmbeddedAsset {
                        asset_id: id.clone(),
                        label: d.title.clone(),
                    });
                }
            }
            if let Some(url) = &d.preview_image {
                return Ok(ResolvedMediaTarget::ExternalMetadata {
                    summary: format!(
                        "External preview image for '{}': {url} (link: {})",
                        d.title, d.url
                    ),
                });
            }
            Err(format!("Link node '{}' has no preview image.", d.title))
        }
        NodalNodePayload::Creator(d) => {
            let atts = collect_creator_attachments(d);
            let Some(att) = atts.get(attachment_index) else {
                return Err(format!(
                    "Creator '{}' has {} attachment(s); attachment_index {attachment_index} is out of range.",
                    format_handle(&d.handle),
                    atts.len()
                ));
            };
            resolve_social_attachment(att, &format!("{} [{}]", format_handle(&d.handle), attachment_index))
        }
        NodalNodePayload::Post(d) => {
            let Some(att) = d.attachments.get(attachment_index) else {
                return Err(format!(
                    "Post '{}' has {} attachment(s); attachment_index {attachment_index} is out of range.",
                    node_primary_title(node),
                    d.attachments.len()
                ));
            };
            resolve_social_attachment(
                att,
                &format!("{} [{}]", node_primary_title(node), attachment_index),
            )
        }
        _ => Err(format!(
            "Node '{}' (type '{}') does not contain image attachments.",
            node_primary_title(node),
            node_base_type(node)
        )),
    }
}

fn resolve_social_attachment(
    att: &SocialAttachment,
    label: &str,
) -> Result<ResolvedMediaTarget, String> {
    if let Some(id) = &att.asset_id {
        if !id.trim().is_empty() {
            return Ok(ResolvedMediaTarget::EmbeddedAsset {
                asset_id: id.clone(),
                label: label.to_string(),
            });
        }
    }
    let kind = match att.kind {
        SocialAttachmentKind::Image => "image",
        SocialAttachmentKind::Video => "video",
    };
    let dims = match (att.width, att.height) {
        (Some(w), Some(h)) => format!(" | {w}x{h}"),
        _ => String::new(),
    };
    let dur = att
        .duration_sec
        .map(|s| format!(" | {:.0}s", s))
        .unwrap_or_default();
    let thumb = att
        .thumbnail_url
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(|t| format!(" | thumb: {t}"))
        .unwrap_or_default();
    let alt = att
        .alt
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(|a| format!(" | alt: \"{}\"", compact_snippet(a, 120)))
        .unwrap_or_default();
    Ok(ResolvedMediaTarget::ExternalMetadata {
        summary: format!(
            "External {kind} attachment ({label}){dims}{dur}{alt} | url: {}{thumb}",
            att.url
        ),
    })
}

fn tool_nodal_image(
    paths: &McpRuntimePaths,
    canvas_query: &str,
    node_selector: &str,
    attachment_index: usize,
    max_dim_opt: Option<u32>,
    settings: &McpSettings,
) -> Result<Value, String> {
    if !settings.allow_read_images {
        return Err(
            "Image reading is disabled in Nodal Settings -> MCP Servers (allowReadImages = false)."
                .to_string(),
        );
    }
    let target = resolve_target_canvas(paths, Some(canvas_query).filter(|s| !s.trim().is_empty()))?;
    let decoded = read_nodal_file(&target.abs_path)?;
    let handles = build_canvas_handles(&decoded.document);

    let Some((handle, idx)) = resolve_node_selector(&decoded.document, &handles, node_selector)
    else {
        return Err(format!(
            "Node '{node_selector}' not found in '{}'.",
            target.rel_path
        ));
    };

    let node = &decoded.document.nodes[idx];
    let resolved = resolve_node_media_target(node, attachment_index)?;
    emit_inspect_sequence(
        paths,
        &target.abs_path,
        std::slice::from_ref(&node.id),
        format!("Inspecting media on {}", node_primary_title(node)),
        format!("Inspected media on {}", node_primary_title(node)),
    );
    match resolved {
        ResolvedMediaTarget::ExternalMetadata { summary } => Ok(tool_text_ok(summary)),
        ResolvedMediaTarget::EmbeddedAsset { asset_id, label } => {
            let Some(entry) = decoded.assets.get(&asset_id) else {
                return Err(format!(
                    "Embedded asset '{asset_id}' referenced by {handle} is missing from .nodal file."
                ));
            };
            let (mime, raw_bytes) = decode_asset_data_url(&entry.data_url, &entry.mime_type)?;
            let max_dim = max_dim_opt.unwrap_or(settings.image_max_dim).clamp(64, 2048);
            let prepared = prepare_raster_image(&raw_bytes, &mime, max_dim)?;

            let dims_note = match (prepared.orig_dims, prepared.out_dims) {
                (Some((ow, oh)), Some((nw, nh))) if (ow, oh) != (nw, nh) => {
                    format!("{nw}x{nh} (downscaled from {ow}x{oh})")
                }
                (Some((ow, oh)), _) => format!("{ow}x{oh}"),
                _ => "vector/raw".to_string(),
            };
            let kb = (prepared.bytes.len() as f64 / 1024.0).max(0.1);
            let meta_line = format!(
                "{} | {handle} ({label}) | {dims_note} | {} | {kb:.1}KB",
                target.rel_path, prepared.mime_type
            );
            let b64 = BASE64_STANDARD.encode(&prepared.bytes);

            Ok(json!({
                "content": [
                    { "type": "text", "text": meta_line },
                    { "type": "image", "data": b64, "mimeType": prepared.mime_type }
                ],
                "isError": false
            }))
        }
    }
}

// ============================================================================
// Tool 6: nodal_write_note (Permission Gate + Clean Layout + Atomic Write)
// ============================================================================

fn snap_coord(val: f64, doc: &NodalDocument) -> f64 {
    if doc.grid.snap && doc.grid.size >= 4.0 {
        (val / doc.grid.size).round() * doc.grid.size
    } else {
        val.round()
    }
}

fn rects_overlap(ax: f64, ay: f64, aw: f64, ah: f64, bx: f64, by: f64, bw: f64, bh: f64) -> bool {
    const PAD: f64 = 16.0;
    ax < bx + bw + PAD && ax + aw + PAD > bx && ay < by + bh + PAD && ay + ah + PAD > by
}

fn find_clean_note_position(
    doc: &NodalDocument,
    connect_target: Option<&NodalNode>,
    width: f64,
    height: f64,
) -> (f64, f64) {
    let (base_x, mut y) = if let Some(anchor) = connect_target {
        (anchor.x + anchor.width + 64.0, anchor.y)
    } else {
        let mut max_right = f64::NEG_INFINITY;
        let mut top_y = 80.0_f64;
        for n in &doc.nodes {
            if matches!(n.payload, NodalNodePayload::Group(_)) {
                continue;
            }
            let right = n.x + n.width;
            if right > max_right {
                max_right = right;
                top_y = n.y;
            }
        }
        if max_right.is_finite() {
            (max_right + 64.0, top_y)
        } else {
            (80.0, 80.0)
        }
    };

    let x = snap_coord(base_x, doc);
    y = snap_coord(y, doc);

    for _ in 0..24 {
        let collides = doc.nodes.iter().any(|n| {
            !matches!(n.payload, NodalNodePayload::Group(_))
                && rects_overlap(x, y, width, height, n.x, n.y, n.width, n.height)
        });
        if !collides {
            break;
        }
        y = snap_coord(y + height + 32.0, doc);
    }

    (x, y)
}

fn tool_nodal_write_note(
    paths: &McpRuntimePaths,
    canvas_query: &str,
    title: &str,
    body: &str,
    tags: Vec<String>,
    connect_to: Option<&str>,
    settings: &McpSettings,
) -> Result<String, String> {
    if !settings.allow_write_back {
        return Err(
            "AI write-back is disabled in Nodal Settings -> MCP Servers (allowWriteBack = false). Enable it in Settings to allow adding notes."
                .to_string(),
        );
    }
    let clean_title = title.trim();
    if clean_title.is_empty() {
        return Err("Note 'title' cannot be empty.".to_string());
    }

    let target = resolve_target_canvas(paths, Some(canvas_query).filter(|s| !s.trim().is_empty()))?;
    let mut decoded = read_nodal_file(&target.abs_path)?;
    let handles = build_canvas_handles(&decoded.document);

    let connect_match = match connect_to.map(str::trim).filter(|s| !s.is_empty()) {
        Some(sel) => {
            let found = resolve_node_selector(&decoded.document, &handles, sel).ok_or_else(|| {
                format!(
                    "connect_to node '{sel}' not found in '{}'.",
                    target.rel_path
                )
            })?;
            Some(found)
        }
        None => None,
    };

    let anchor_node = connect_match
        .as_ref()
        .map(|(_, idx)| decoded.document.nodes[*idx].clone());
    let width = 320.0;
    let height = 220.0;
    let (x, y) = find_clean_note_position(&decoded.document, anchor_node.as_ref(), width, height);
    let max_z = decoded
        .document
        .nodes
        .iter()
        .map(|n| n.z_index)
        .max()
        .unwrap_or(0);
    let ts = now_iso();
    let new_node_id = format!("txt-{}", &Uuid::new_v4().simple().to_string()[..8]);

    let created_node = NodalNode {
        id: new_node_id.clone(),
        x,
        y,
        width,
        height,
        z_index: max_z + 1,
        accent: Some(NodeAccent::Blue),
        locked: None,
        created_at: ts.clone(),
        updated_at: ts.clone(),
        payload: NodalNodePayload::Text(TextNodeData {
            title: clean_title.to_string(),
            body: body.to_string(),
            tags,
        }),
    };
    decoded.document.nodes.push(created_node.clone());

    let mut conn_note = String::new();
    let mut created_edge_op: Option<AiChoreographyOp> = None;
    if let Some((ref target_handle, target_idx)) = connect_match {
        let from_id = decoded.document.nodes[target_idx].id.clone();
        decoded.document.edges.push(NodalEdge {
            id: format!("edge-{}", &Uuid::new_v4().simple().to_string()[..8]),
            from_node_id: from_id.clone(),
            from_side: PortSide::Right,
            to_node_id: new_node_id.clone(),
            to_side: PortSide::Left,
            label: Some("ai-note".to_string()),
            style: Some(EdgeStyle::Dashed),
        });
        created_edge_op = Some(AiChoreographyOp::Connect {
            from_node_id: from_id,
            from_side: PortSide::Right,
            to_node_id: new_node_id.clone(),
            to_side: PortSide::Left,
            edge_label: Some("ai-note".to_string()),
            style: Some(EdgeStyle::Dashed),
        });
        conn_note = format!(" (connected from {target_handle})");
    }

    decoded.document.updated_at = ts;
    write_nodal_file_atomic(&target.abs_path, &decoded.document, &decoded.assets)?;

    // Stream live choreography events to ai-events.jsonl
    let (client_id, client_name) = resolve_event_client(&paths.active_canvas_path, None);
    let canvas_str = target
        .abs_path
        .canonicalize()
        .unwrap_or_else(|_| target.abs_path.clone())
        .to_string_lossy()
        .to_string();
    let _ = emit_ai_event_to(
        &paths.ai_events_path,
        &make_ai_event(
            &client_id,
            &client_name,
            &canvas_str,
            AiLiveEventPhase::Start,
            Some(format!("Adding note \"{clean_title}\"")),
            None,
        ),
    );
    let _ = emit_ai_event_to(
        &paths.ai_events_path,
        &make_ai_event(
            &client_id,
            &client_name,
            &canvas_str,
            AiLiveEventPhase::Op,
            Some(format!("Creating \"{clean_title}\"")),
            Some(AiChoreographyOp::Create {
                node: created_node,
                label: Some(format!("Created {clean_title}")),
            }),
        ),
    );
    if let Some(edge_op) = created_edge_op {
        let _ = emit_ai_event_to(
            &paths.ai_events_path,
            &make_ai_event(
                &client_id,
                &client_name,
                &canvas_str,
                AiLiveEventPhase::Op,
                Some("Connecting note".to_string()),
                Some(edge_op),
            ),
        );
    }
    let _ = emit_ai_event_to(
        &paths.ai_events_path,
        &make_ai_event(
            &client_id,
            &client_name,
            &canvas_str,
            AiLiveEventPhase::Finish,
            Some(format!("Added \"{clean_title}\"")),
            None,
        ),
    );

    let updated_handles = build_canvas_handles(&decoded.document);
    let assigned_handle = updated_handles
        .id_to_handle
        .get(&new_node_id)
        .cloned()
        .unwrap_or(new_node_id);

    Ok(format!(
        "Added {assigned_handle} [text] \"{clean_title}\" to {}{conn_note}",
        target.rel_path
    ))
}

// ============================================================================
// Tool 7 (V3): nodal_arrange (Live-Choreographed Batch Canvas Manipulation)
// ============================================================================

fn arg_str<'a>(obj: &'a Value, camel: &str, snake: &str) -> Option<&'a str> {
    obj.get(camel)
        .or_else(|| obj.get(snake))
        .and_then(|v| v.as_str())
}

fn arg_f64(obj: &Value, camel: &str, snake: &str) -> Option<f64> {
    obj.get(camel)
        .or_else(|| obj.get(snake))
        .and_then(|v| v.as_f64())
        .filter(|n| n.is_finite())
}

fn parse_port_side(raw: Option<&str>) -> Option<PortSide> {
    match raw.map(|s| s.trim().to_lowercase()).as_deref() {
        Some("top") => Some(PortSide::Top),
        Some("right") => Some(PortSide::Right),
        Some("bottom") => Some(PortSide::Bottom),
        Some("left") => Some(PortSide::Left),
        _ => None,
    }
}

fn parse_edge_style(raw: Option<&str>) -> Option<EdgeStyle> {
    match raw.map(|s| s.trim().to_lowercase()).as_deref() {
        Some("solid") => Some(EdgeStyle::Solid),
        Some("dashed") => Some(EdgeStyle::Dashed),
        _ => None,
    }
}

fn parse_node_accent(raw: Option<&str>) -> Option<NodeAccent> {
    match raw.map(|s| s.trim().to_lowercase()).as_deref() {
        Some("default") => Some(NodeAccent::Default),
        Some("blue") => Some(NodeAccent::Blue),
        Some("teal") => Some(NodeAccent::Teal),
        Some("amber") => Some(NodeAccent::Amber),
        Some("rose") => Some(NodeAccent::Rose),
        Some("violet") => Some(NodeAccent::Violet),
        _ => None,
    }
}

fn infer_smart_sides(from: &NodalNode, to: &NodalNode) -> (PortSide, PortSide) {
    let fx = from.x + from.width * 0.5;
    let fy = from.y + from.height * 0.5;
    let tx = to.x + to.width * 0.5;
    let ty = to.y + to.height * 0.5;
    let dx = tx - fx;
    let dy = ty - fy;
    if dx.abs() >= dy.abs() {
        if dx >= 0.0 {
            (PortSide::Right, PortSide::Left)
        } else {
            (PortSide::Left, PortSide::Right)
        }
    } else if dy >= 0.0 {
        (PortSide::Bottom, PortSide::Top)
    } else {
        (PortSide::Top, PortSide::Bottom)
    }
}

fn tool_nodal_arrange(
    paths: &McpRuntimePaths,
    canvas_opt: Option<&str>,
    client_name_opt: Option<&str>,
    ops: &[Value],
    settings: &McpSettings,
) -> Result<String, String> {
    if !settings.allow_write_back {
        return Err(
            "AI write-back is disabled in Nodal Settings -> MCP Servers (allowWriteBack = false). Enable it in Settings to allow AI canvas arrangement."
                .to_string(),
        );
    }
    if ops.is_empty() {
        return Err("Provide at least one operation in 'ops'.".to_string());
    }

    let target = resolve_target_canvas(paths, canvas_opt)?;
    let mut decoded = read_nodal_file(&target.abs_path)?;
    let (client_id, client_name) =
        resolve_event_client(&paths.active_canvas_path, client_name_opt);
    let canvas_str = target
        .abs_path
        .canonicalize()
        .unwrap_or_else(|_| target.abs_path.clone())
        .to_string_lossy()
        .to_string();

    let mut pending_ops: Vec<(String, AiChoreographyOp)> = Vec::with_capacity(ops.len());
    let mut summaries: Vec<String> = Vec::with_capacity(ops.len());
    let ts = now_iso();

    for (op_idx, raw_op) in ops.iter().enumerate() {
        let kind = raw_op
            .get("kind")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_lowercase())
            .ok_or_else(|| format!("ops[{op_idx}] is missing 'kind'."))?;
        let custom_label = raw_op
            .get("label")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        // Rebuild handle table dynamically so newly created nodes in this batch can be referenced too.
        let handles = build_canvas_handles(&decoded.document);

        match kind.as_str() {
            "move" => {
                let sel = arg_str(raw_op, "nodeId", "node_id")
                    .ok_or_else(|| format!("ops[{op_idx}] (move) requires 'nodeId'."))?;
                let to_x = arg_f64(raw_op, "toX", "to_x")
                    .ok_or_else(|| format!("ops[{op_idx}] (move) requires numeric 'toX'."))?;
                let to_y = arg_f64(raw_op, "toY", "to_y")
                    .ok_or_else(|| format!("ops[{op_idx}] (move) requires numeric 'toY'."))?;
                let (handle, idx) = resolve_node_selector(&decoded.document, &handles, sel)
                    .ok_or_else(|| format!("ops[{op_idx}] (move): node '{sel}' not found."))?;

                let node = &mut decoded.document.nodes[idx];
                node.x = to_x;
                node.y = to_y;
                node.updated_at = ts.clone();
                let title = node_primary_title(node);
                let node_id = node.id.clone();

                let status = custom_label
                    .clone()
                    .unwrap_or_else(|| format!("Moving {title}"));
                pending_ops.push((
                    status,
                    AiChoreographyOp::Move {
                        node_id,
                        to_x,
                        to_y,
                        label: custom_label.or_else(|| Some(format!("Moving {title}"))),
                    },
                ));
                summaries.push(format!("moved {handle} to ({to_x:.0},{to_y:.0})"));
            }
            "resize" => {
                let sel = arg_str(raw_op, "nodeId", "node_id")
                    .ok_or_else(|| format!("ops[{op_idx}] (resize) requires 'nodeId'."))?;
                let to_width = arg_f64(raw_op, "toWidth", "to_width")
                    .ok_or_else(|| format!("ops[{op_idx}] (resize) requires numeric 'toWidth'."))?
                    .clamp(160.0, 2400.0);
                let to_height = arg_f64(raw_op, "toHeight", "to_height")
                    .ok_or_else(|| format!("ops[{op_idx}] (resize) requires numeric 'toHeight'."))?
                    .clamp(100.0, 2000.0);
                let (handle, idx) = resolve_node_selector(&decoded.document, &handles, sel)
                    .ok_or_else(|| format!("ops[{op_idx}] (resize): node '{sel}' not found."))?;

                let node = &mut decoded.document.nodes[idx];
                node.width = to_width;
                node.height = to_height;
                node.updated_at = ts.clone();
                let title = node_primary_title(node);
                let node_id = node.id.clone();

                let status = custom_label
                    .clone()
                    .unwrap_or_else(|| format!("Resizing {title}"));
                pending_ops.push((
                    status,
                    AiChoreographyOp::Resize {
                        node_id,
                        to_width,
                        to_height,
                        label: custom_label.or_else(|| Some(format!("Resizing {title}"))),
                    },
                ));
                summaries.push(format!("resized {handle} to {to_width:.0}x{to_height:.0}"));
            }
            "connect" => {
                let from_sel = arg_str(raw_op, "fromNodeId", "from_node_id")
                    .ok_or_else(|| format!("ops[{op_idx}] (connect) requires 'fromNodeId'."))?;
                let to_sel = arg_str(raw_op, "toNodeId", "to_node_id")
                    .ok_or_else(|| format!("ops[{op_idx}] (connect) requires 'toNodeId'."))?;
                let (from_h, from_idx) =
                    resolve_node_selector(&decoded.document, &handles, from_sel).ok_or_else(
                        || format!("ops[{op_idx}] (connect): fromNodeId '{from_sel}' not found."),
                    )?;
                let (to_h, to_idx) = resolve_node_selector(&decoded.document, &handles, to_sel)
                    .ok_or_else(|| {
                        format!("ops[{op_idx}] (connect): toNodeId '{to_sel}' not found.")
                    })?;
                if from_idx == to_idx {
                    return Err(format!(
                        "ops[{op_idx}] (connect): cannot connect node '{from_h}' to itself."
                    ));
                }

                let (smart_from, smart_to) = infer_smart_sides(
                    &decoded.document.nodes[from_idx],
                    &decoded.document.nodes[to_idx],
                );
                let from_side =
                    parse_port_side(arg_str(raw_op, "fromSide", "from_side")).unwrap_or(smart_from);
                let to_side =
                    parse_port_side(arg_str(raw_op, "toSide", "to_side")).unwrap_or(smart_to);
                let edge_label = arg_str(raw_op, "edgeLabel", "edge_label")
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                let style = parse_edge_style(raw_op.get("style").and_then(|v| v.as_str()));

                let from_id = decoded.document.nodes[from_idx].id.clone();
                let to_id = decoded.document.nodes[to_idx].id.clone();
                let from_title = node_primary_title(&decoded.document.nodes[from_idx]);
                let to_title = node_primary_title(&decoded.document.nodes[to_idx]);

                // Avoid duplicate exact edge; update label/style if already linked
                if let Some(existing) = decoded
                    .document
                    .edges
                    .iter_mut()
                    .find(|e| e.from_node_id == from_id && e.to_node_id == to_id)
                {
                    existing.from_side = from_side;
                    existing.to_side = to_side;
                    if edge_label.is_some() {
                        existing.label = edge_label.clone();
                    }
                    if style.is_some() {
                        existing.style = style;
                    }
                } else {
                    decoded.document.edges.push(NodalEdge {
                        id: format!("edge-{}", &Uuid::new_v4().simple().to_string()[..8]),
                        from_node_id: from_id.clone(),
                        from_side,
                        to_node_id: to_id.clone(),
                        to_side,
                        label: edge_label.clone(),
                        style: style.or(Some(EdgeStyle::Solid)),
                    });
                }

                let status = format!("Connecting {from_title} → {to_title}");
                pending_ops.push((
                    status,
                    AiChoreographyOp::Connect {
                        from_node_id: from_id,
                        from_side,
                        to_node_id: to_id,
                        to_side,
                        edge_label: edge_label.clone(),
                        style: style.or(Some(EdgeStyle::Solid)),
                    },
                ));
                let lbl_tail = edge_label
                    .as_deref()
                    .map(|l| format!(" [{l}]"))
                    .unwrap_or_default();
                summaries.push(format!("connected {from_h} -> {to_h}{lbl_tail}"));
            }
            "create_note" | "create" => {
                let title = raw_op
                    .get("title")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| format!("ops[{op_idx}] (create_note) requires 'title'."))?;
                let body = raw_op
                    .get("body")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                let width = arg_f64(raw_op, "width", "width")
                    .unwrap_or(320.0)
                    .clamp(200.0, 1200.0);
                let height = arg_f64(raw_op, "height", "height")
                    .unwrap_or(220.0)
                    .clamp(120.0, 1000.0);
                let (default_x, default_y) =
                    find_clean_note_position(&decoded.document, None, width, height);
                let x = arg_f64(raw_op, "x", "to_x").unwrap_or(default_x);
                let y = arg_f64(raw_op, "y", "to_y").unwrap_or(default_y);
                let accent = parse_node_accent(raw_op.get("accent").and_then(|v| v.as_str()))
                    .or(Some(NodeAccent::Blue));
                let tags: Vec<String> = raw_op
                    .get("tags")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
                            .filter(|s| !s.is_empty())
                            .collect()
                    })
                    .unwrap_or_default();

                let max_z = decoded
                    .document
                    .nodes
                    .iter()
                    .map(|n| n.z_index)
                    .max()
                    .unwrap_or(0);
                let new_id = format!("txt-{}", &Uuid::new_v4().simple().to_string()[..8]);
                let new_node = NodalNode {
                    id: new_id.clone(),
                    x,
                    y,
                    width,
                    height,
                    z_index: max_z + 1,
                    accent,
                    locked: None,
                    created_at: ts.clone(),
                    updated_at: ts.clone(),
                    payload: NodalNodePayload::Text(TextNodeData {
                        title: title.to_string(),
                        body: body.to_string(),
                        tags,
                    }),
                };
                decoded.document.nodes.push(new_node.clone());
                let updated_handles = build_canvas_handles(&decoded.document);
                let assigned = updated_handles
                    .id_to_handle
                    .get(&new_id)
                    .cloned()
                    .unwrap_or(new_id);

                let status = custom_label
                    .clone()
                    .unwrap_or_else(|| format!("Creating \"{title}\""));
                pending_ops.push((
                    status,
                    AiChoreographyOp::Create {
                        node: new_node,
                        label: custom_label.or_else(|| Some(format!("Created {title}"))),
                    },
                ));
                summaries.push(format!("created {assigned} [text] \"{title}\""));
            }
            "update_note" | "update" => {
                let sel = arg_str(raw_op, "nodeId", "node_id")
                    .ok_or_else(|| format!("ops[{op_idx}] (update_note) requires 'nodeId'."))?;
                let (handle, idx) = resolve_node_selector(&decoded.document, &handles, sel)
                    .ok_or_else(|| format!("ops[{op_idx}] (update_note): node '{sel}' not found."))?;

                let new_title = raw_op
                    .get("title")
                    .and_then(|v| v.as_str())
                    .map(String::from);
                let new_body = raw_op
                    .get("body")
                    .and_then(|v| v.as_str())
                    .map(String::from);
                let new_accent = parse_node_accent(raw_op.get("accent").and_then(|v| v.as_str()));

                let node = &mut decoded.document.nodes[idx];
                if let Some(acc) = new_accent {
                    node.accent = Some(acc);
                }
                match &mut node.payload {
                    NodalNodePayload::Text(d) => {
                        if let Some(ref t) = new_title {
                            d.title = t.clone();
                        }
                        if let Some(ref b) = new_body {
                            d.body = b.clone();
                        }
                    }
                    NodalNodePayload::Image(d) => {
                        if let Some(ref t) = new_title {
                            d.title = t.clone();
                        }
                        if let Some(ref b) = new_body {
                            d.caption = b.clone();
                        }
                    }
                    NodalNodePayload::Link(d) => {
                        if let Some(ref t) = new_title {
                            d.title = t.clone();
                        }
                        if let Some(ref b) = new_body {
                            d.note = b.clone();
                        }
                    }
                    NodalNodePayload::Creator(d) => {
                        if let Some(ref t) = new_title {
                            d.summary = t.clone();
                        }
                        if let Some(ref b) = new_body {
                            d.ai_notes = b.clone();
                        }
                    }
                    NodalNodePayload::Post(d) => {
                        if let Some(ref t) = new_title {
                            d.title = Some(t.clone());
                        }
                        if let Some(ref b) = new_body {
                            d.note = b.clone();
                        }
                    }
                    NodalNodePayload::Group(d) => {
                        if let Some(ref t) = new_title {
                            d.title = t.clone();
                        }
                        if let Some(ref b) = new_body {
                            d.subtitle = Some(b.clone());
                        }
                    }
                    NodalNodePayload::Checklist(d) => {
                        if let Some(ref t) = new_title {
                            d.title = t.clone();
                        }
                    }
                    NodalNodePayload::Code(d) => {
                        if let Some(ref t) = new_title {
                            d.title = t.clone();
                        }
                        if let Some(ref b) = new_body {
                            d.code = b.clone();
                        }
                    }
                    NodalNodePayload::Palette(d) => {
                        if let Some(ref t) = new_title {
                            d.title = t.clone();
                        }
                    }
                }
                node.updated_at = ts.clone();
                let title = node_primary_title(node);
                let node_id = node.id.clone();

                let status = custom_label
                    .clone()
                    .unwrap_or_else(|| format!("Updating {title}"));
                pending_ops.push((
                    status,
                    AiChoreographyOp::Update {
                        node_id,
                        title: new_title,
                        body: new_body,
                        accent: new_accent,
                        label: custom_label.or_else(|| Some(format!("Updated {title}"))),
                    },
                ));
                summaries.push(format!("updated {handle}"));
            }
            other => {
                return Err(format!(
                    "ops[{op_idx}]: unsupported kind '{other}' (expected move, resize, connect, create_note, or update_note)."
                ));
            }
        }
    }

    // 1. Commit final arranged document atomically to disk.
    decoded.document.updated_at = ts;
    write_nodal_file_atomic(&target.abs_path, &decoded.document, &decoded.assets)?;

    // 2. Emit step-by-step live choreography events (`start` -> `op`* -> `finish`) to `ai-events.jsonl`.
    let op_count = pending_ops.len();
    emit_ai_event_to(
        &paths.ai_events_path,
        &make_ai_event(
            &client_id,
            &client_name,
            &canvas_str,
            AiLiveEventPhase::Start,
            Some(format!(
                "Arranging {} ({op_count} step{})",
                decoded.document.title,
                if op_count == 1 { "" } else { "s" }
            )),
            None,
        ),
    )?;

    for (status, op) in pending_ops {
        emit_ai_event_to(
            &paths.ai_events_path,
            &make_ai_event(
                &client_id,
                &client_name,
                &canvas_str,
                AiLiveEventPhase::Op,
                Some(status),
                Some(op),
            ),
        )?;
    }

    emit_ai_event_to(
        &paths.ai_events_path,
        &make_ai_event(
            &client_id,
            &client_name,
            &canvas_str,
            AiLiveEventPhase::Finish,
            Some(format!("Finished {op_count} arrangement step(s)")),
            None,
        ),
    )?;

    Ok(format!(
        "Arranged {} ({op_count} ops): {}",
        target.rel_path,
        summaries.join("; ")
    ))
}

// ============================================================================
// Live Efficiency Telemetry for Settings UI (`McpOverview`)
// ============================================================================

/// Computes real byte/token efficiency metrics from the user's actual `.nodal`
/// workspace comparing naive pretty-printed JSON dumps against Nodal's compact MCP wire output.
pub fn compute_efficiency_preview(
    workspace_root: &Path,
    settings: &McpSettings,
) -> EfficiencyPreview {
    let canvases = scan_workspace_canvases(workspace_root).unwrap_or_default();
    if canvases.is_empty() {
        return EfficiencyPreview {
            sample_index_preview:
                "# Nodal Workspace (0 canvases)\nCreate a canvas to inspect live MCP token savings."
                    .to_string(),
            estimated_savings_pct: 0,
            raw_bytes_estimate: 0,
            compact_bytes_estimate: 0,
        };
    }

    let index_text = render_index(&canvases);
    let mut raw_bytes: u64 = 0;
    let mut compact_bytes: u64 = index_text.len() as u64;
    let mut sample_outline = String::new();

    for (i, c) in canvases.iter().enumerate() {
        let raw_json_len = serde_json::to_string_pretty(&c.document)
            .map(|s| s.len() as u64)
            .unwrap_or(0);
        raw_bytes = raw_bytes.saturating_add(raw_json_len);

        let outline = render_outline(&c.rel_path, &c.document, settings.token_mode);
        compact_bytes = compact_bytes.saturating_add(outline.len() as u64);
        if i == 0 {
            sample_outline = outline;
        }
    }

    let savings_pct = if raw_bytes > 0 && compact_bytes < raw_bytes {
        (((raw_bytes - compact_bytes) as f64 / raw_bytes as f64) * 100.0)
            .clamp(0.0, 99.0)
            .round() as u32
    } else {
        0
    };

    let sample_index_preview = if sample_outline.is_empty() {
        index_text
    } else {
        format!("{index_text}\n\n---\n{sample_outline}")
    };

    EfficiencyPreview {
        sample_index_preview,
        estimated_savings_pct: savings_pct,
        raw_bytes_estimate: raw_bytes,
        compact_bytes_estimate: compact_bytes,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp_clients::save_mcp_settings_to;
    use crate::nodal_format::{
        encode_bytes_as_data_url, ChecklistItem, ChecklistNodeData, CodeNodeData,
        CreatorPostSummary, GridSettings, GroupNodeData, ImageFit, ImageNodeData, LinkNodeData,
        NodalAssetEntry, NodalAssetMap, PaletteNodeData, PaletteSwatch, PostNodeData,
        SocialPlatform, ViewportState,
    };
    use image::{ImageBuffer, Rgba};
    use std::collections::BTreeMap;
    use tempfile::tempdir;

    fn make_test_png(width: u32, height: u32) -> Vec<u8> {
        let img: ImageBuffer<Rgba<u8>, Vec<u8>> = ImageBuffer::from_fn(width, height, |x, y| {
            Rgba([
                ((x * 255) / width.max(1)) as u8,
                ((y * 255) / height.max(1)) as u8,
                180,
                255,
            ])
        });
        let mut cursor = Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(img)
            .write_to(&mut cursor, ImageFormat::Png)
            .unwrap();
        cursor.into_inner()
    }

    fn seed_rich_workspace(ws: &Path) {
        let ts = "2026-12-12T12:00:00.000Z".to_string();
        let big_png = make_test_png(1200, 800);
        let mut assets: NodalAssetMap = BTreeMap::new();
        assets.insert(
            "asset-big-png".to_string(),
            NodalAssetEntry {
                mime_type: "image/png".to_string(),
                data_url: encode_bytes_as_data_url("image/png", &big_png),
            },
        );

        let doc1 = NodalDocument {
            version: 1,
            id: "doc-creators-01".to_string(),
            title: "Twitter Vector Artists".to_string(),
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
            tags: vec!["twitter".into(), "icons".into(), "vectors".into()],
            nodes: vec![
                NodalNode {
                    id: "grp-artists".into(),
                    x: 20.0,
                    y: 20.0,
                    width: 820.0,
                    height: 500.0,
                    z_index: 0,
                    accent: Some(NodeAccent::Blue),
                    locked: None,
                    created_at: ts.clone(),
                    updated_at: ts.clone(),
                    payload: NodalNodePayload::Group(GroupNodeData {
                        title: "Icon & HUD Creators".into(),
                        subtitle: Some("Curated X & ArtStation inspirations".into()),
                    }),
                },
                NodalNode {
                    id: "creator-kuro".into(),
                    x: 48.0,
                    y: 80.0,
                    width: 340.0,
                    height: 260.0,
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
                        bio: "Vector & voxel UI artist building crisp Roblox HUD icons.".into(),
                        summary: "Clean 2px outline voxel icons with high-contrast silhouettes".into(),
                        ai_notes: "Match 2px dark outlines, 16px corner radii, and muted monochrome panels.".into(),
                        posts: vec![CreatorPostSummary {
                            id: "p1".into(),
                            url: "https://x.com/kurovectors/status/101".into(),
                            title: Some("Shop Badge Pack".into()),
                            text: "New VIP pass and boost badge explorations at 48x48.".into(),
                            published_at: Some(ts.clone()),
                            attachments: vec![],
                        }],
                        attachments: vec![
                            SocialAttachment {
                                id: "att-1".into(),
                                kind: SocialAttachmentKind::Image,
                                url: "https://cdn.example.com/kuro-1.png".into(),
                                thumbnail_url: None,
                                asset_id: Some("asset-big-png".into()),
                                alt: Some("Voxel badge icon sheet".into()),
                                width: Some(1200),
                                height: Some(800),
                                duration_sec: None,
                            },
                            SocialAttachment {
                                id: "att-2".into(),
                                kind: SocialAttachmentKind::Image,
                                url: "https://cdn.example.com/kuro-2.png".into(),
                                thumbnail_url: Some("https://cdn.example.com/kuro-2-thumb.jpg".into()),
                                asset_id: None,
                                alt: Some("External shop mockup".into()),
                                width: Some(1600),
                                height: Some(900),
                                duration_sec: None,
                            },
                        ],
                        tags: vec!["icons".into(), "hud".into()],
                        expanded: Some(false),
                        stats_label: Some("42K followers".into()),
                        fetched_at: Some(ts.clone()),
                    }),
                },
                NodalNode {
                    id: "post-art-01".into(),
                    x: 420.0,
                    y: 80.0,
                    width: 340.0,
                    height: 260.0,
                    z_index: 2,
                    accent: Some(NodeAccent::Teal),
                    locked: None,
                    created_at: ts.clone(),
                    updated_at: ts.clone(),
                    payload: NodalNodePayload::Post(PostNodeData {
                        platform: SocialPlatform::Artstation,
                        url: "https://www.artstation.com/artwork/xyz99".into(),
                        author_name: "Mira Chen".into(),
                        author_handle: "@mirachen".into(),
                        author_avatar: None,
                        title: Some("Sci-Fi Inventory Frame".into()),
                        text: "Modular dark monochrome inventory grid with single-accent focus rings.".into(),
                        published_at: Some(ts.clone()),
                        attachments: vec![SocialAttachment {
                            id: "att-v1".into(),
                            kind: SocialAttachmentKind::Video,
                            url: "https://cdn.example.com/turntable.mp4".into(),
                            thumbnail_url: Some("https://cdn.example.com/turntable.jpg".into()),
                            asset_id: None,
                            alt: Some("Hover motion preview".into()),
                            width: Some(1920),
                            height: Some(1080),
                            duration_sec: Some(18.0),
                        }],
                        note: "Study the focus ring glow opacity and button spacing.".into(),
                        tags: vec!["artstation".into(), "inventory".into()],
                        fetched_at: Some(ts.clone()),
                    }),
                },
                NodalNode {
                    id: "img-sheet-01".into(),
                    x: 880.0,
                    y: 80.0,
                    width: 360.0,
                    height: 260.0,
                    z_index: 3,
                    accent: Some(NodeAccent::Default),
                    locked: None,
                    created_at: ts.clone(),
                    updated_at: ts.clone(),
                    payload: NodalNodePayload::Image(ImageNodeData {
                        title: "High-Res HUD Capture".into(),
                        caption: "1200x800 PNG capture for downscale testing".into(),
                        asset_id: Some("asset-big-png".into()),
                        natural_width: Some(1200),
                        natural_height: Some(800),
                        fit: Some(ImageFit::Contain),
                        tags: vec!["screenshot".into()],
                    }),
                },
                NodalNode {
                    id: "txt-principles".into(),
                    x: 880.0,
                    y: 380.0,
                    width: 320.0,
                    height: 220.0,
                    z_index: 4,
                    accent: Some(NodeAccent::Default),
                    locked: None,
                    created_at: ts.clone(),
                    updated_at: ts.clone(),
                    payload: NodalNodePayload::Text(TextNodeData {
                        title: "Design Principles".into(),
                        body: "Keep dark surfaces calm (#131314) and use crisp hairline borders.".into(),
                        tags: vec!["principles".into()],
                    }),
                },
                NodalNode {
                    id: "chk-polish".into(),
                    x: 48.0,
                    y: 360.0,
                    width: 300.0,
                    height: 140.0,
                    z_index: 5,
                    accent: Some(NodeAccent::Amber),
                    locked: None,
                    created_at: ts.clone(),
                    updated_at: ts.clone(),
                    payload: NodalNodePayload::Checklist(ChecklistNodeData {
                        title: "HUD Ship Checklist".into(),
                        items: vec![
                            ChecklistItem {
                                id: "c1".into(),
                                text: "Lock icon stroke weight".into(),
                                done: true,
                            },
                            ChecklistItem {
                                id: "c2".into(),
                                text: "Test 720p readability".into(),
                                done: false,
                            },
                        ],
                    }),
                },
                NodalNode {
                    id: "code-tween".into(),
                    x: 420.0,
                    y: 360.0,
                    width: 320.0,
                    height: 140.0,
                    z_index: 6,
                    accent: Some(NodeAccent::Violet),
                    locked: None,
                    created_at: ts.clone(),
                    updated_at: ts.clone(),
                    payload: NodalNodePayload::Code(CodeNodeData {
                        title: "Spring Hover".into(),
                        language: CodeLanguage::Luau,
                        code: "local info = TweenInfo.new(0.18, Enum.EasingStyle.Quad)\nreturn info".into(),
                    }),
                },
                NodalNode {
                    id: "pal-main".into(),
                    x: 1240.0,
                    y: 80.0,
                    width: 300.0,
                    height: 160.0,
                    z_index: 7,
                    accent: None,
                    locked: None,
                    created_at: ts.clone(),
                    updated_at: ts.clone(),
                    payload: NodalNodePayload::Palette(PaletteNodeData {
                        title: "Core Palette".into(),
                        swatches: vec![
                            PaletteSwatch {
                                id: "s1".into(),
                                hex: "#131314".into(),
                                label: "Base".into(),
                            },
                            PaletteSwatch {
                                id: "s2".into(),
                                hex: "#8AB4F8".into(),
                                label: "Blue".into(),
                            },
                        ],
                    }),
                },
                NodalNode {
                    id: "lnk-docs".into(),
                    x: 1240.0,
                    y: 280.0,
                    width: 300.0,
                    height: 180.0,
                    z_index: 8,
                    accent: Some(NodeAccent::Blue),
                    locked: None,
                    created_at: ts.clone(),
                    updated_at: ts.clone(),
                    payload: NodalNodePayload::Link(LinkNodeData {
                        url: "https://create.roblox.com/docs/ui".into(),
                        title: "Roblox UI Docs".into(),
                        description: "Layout & scaling reference.".into(),
                        author: None,
                        handle: None,
                        site_name: Some("Roblox".into()),
                        favicon_url: None,
                        preview_image: None,
                        preview_asset_id: None,
                        is_twitter: false,
                        note: "Check UIScale constraints".into(),
                        tags: vec!["docs".into()],
                    }),
                },
            ],
            edges: vec![NodalEdge {
                id: "edge-1".into(),
                from_node_id: "creator-kuro".into(),
                from_side: PortSide::Right,
                to_node_id: "txt-principles".into(),
                to_side: PortSide::Left,
                label: Some("principles".into()),
                style: Some(EdgeStyle::Solid),
            }],
        };

        write_nodal_file_atomic(
            &ws.join("Creator Bookmarks/Twitter Vector Artists.nodal"),
            &doc1,
            &assets,
        )
        .unwrap();
    }

    fn send_rpc_lines(ws: &Path, settings_path: &Path, requests: &[Value]) -> Vec<Value> {
        let input: String = requests
            .iter()
            .map(|r| format!("{}\n", serde_json::to_string(r).unwrap()))
            .collect();
        let mut output = Vec::new();
        run_stdio_with_io(
            Cursor::new(input.into_bytes()),
            &mut output,
            ws.to_path_buf(),
            settings_path.to_path_buf(),
        )
        .unwrap();
        let text = String::from_utf8(output).unwrap();
        text.lines()
            .filter(|l| !l.trim().is_empty())
            .map(|l| serde_json::from_str::<Value>(l).unwrap())
            .collect()
    }

    #[test]
    fn stdio_protocol_initialize_tools_resources_and_progressive_disclosure() {
        let dir = tempdir().unwrap();
        let ws = dir.path().join("workspace");
        let settings_path = dir.path().join("mcp_settings.json");
        fs::create_dir_all(&ws).unwrap();
        seed_rich_workspace(&ws);

        let responses = send_rpc_lines(
            &ws,
            &settings_path,
            &[
                json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}}),
                json!({"jsonrpc": "2.0", "method": "notifications/initialized"}),
                json!({"jsonrpc": "2.0", "id": 2, "method": "ping"}),
                json!({"jsonrpc": "2.0", "id": 3, "method": "tools/list"}),
                json!({"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "nodal_index", "arguments": {}}}),
                json!({"jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": {"name": "nodal_outline", "arguments": {"canvas": "Twitter Vector Artists"}}}),
                json!({"jsonrpc": "2.0", "id": 6, "method": "tools/call", "params": {"name": "nodal_read", "arguments": {"canvas": "Twitter Vector Artists", "nodes": ["n1", "n2"]}}}),
                json!({"jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": {"name": "nodal_search", "arguments": {"query": "monochrome", "node_type": "post"}}}),
                json!({"jsonrpc": "2.0", "id": 8, "method": "resources/list"}),
            ],
        );

        // Notification produced NO response, so 8 responses for 8 requests with ids
        assert_eq!(responses.len(), 8);

        // 1. initialize
        assert_eq!(responses[0]["result"]["protocolVersion"], MCP_PROTOCOL_VERSION);
        assert_eq!(responses[0]["result"]["serverInfo"]["name"], "nodal-mcp");

        // 2. ping
        assert_eq!(responses[1]["result"], json!({}));

        // 3. tools/list has all 8 tools (including V3 nodal_active & nodal_arrange)
        let tools = responses[2]["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 8);
        let tool_names: Vec<&str> = tools
            .iter()
            .filter_map(|t| t.get("name").and_then(|v| v.as_str()))
            .collect();
        assert!(tool_names.contains(&"nodal_active"));
        assert!(tool_names.contains(&"nodal_arrange"));

        // 4. nodal_index
        let index_txt = responses[3]["result"]["content"][0]["text"].as_str().unwrap();
        assert!(index_txt.contains("Creator Bookmarks/Twitter Vector Artists.nodal"));
        assert!(index_txt.contains("| 9 | 1 |"));

        // 5. nodal_outline uses compact handles, groups, edges, and zero UUID noise
        let outline_txt = responses[4]["result"]["content"][0]["text"].as_str().unwrap();
        assert!(outline_txt.contains("g1 [group] Icon & HUD Creators (n1,n2,n5,n6)"));
        assert!(outline_txt.contains("n1 [creator:x] @kurovectors"));
        assert!(outline_txt.contains("n2 [post:artstation] @mirachen"));
        assert!(outline_txt.contains("n5 [checklist] HUD Ship Checklist | 1/2 done"));
        assert!(outline_txt.contains("n1 -> n4 [principles]"));
        assert!(!outline_txt.contains("creator-kuro")); // No raw UUIDs leaked!

        // 6. nodal_read leads creator with AI Style Notes + Summary and returns post details
        let read_txt = responses[5]["result"]["content"][0]["text"].as_str().unwrap();
        let ai_pos = read_txt.find("AI Style Notes:").unwrap();
        let sum_pos = read_txt.find("Summary:").unwrap();
        assert!(ai_pos < sum_pos);
        assert!(read_txt.contains("Personal Note: Study the focus ring glow opacity"));
        assert!(read_txt.contains("Connections: -> n4 [principles]"));

        // 7. nodal_search filters by node_type
        let search_txt = responses[6]["result"]["content"][0]["text"].as_str().unwrap();
        assert!(search_txt.contains("| n2 | post:artstation |"));
        assert!(!search_txt.contains("| n4 | text |"));

        // 8. resources/list + read round-trip
        let uri = responses[7]["result"]["resources"][0]["uri"]
            .as_str()
            .unwrap()
            .to_string();
        let read_res = send_rpc_lines(
            &ws,
            &settings_path,
            &[json!({"jsonrpc": "2.0", "id": 9, "method": "resources/read", "params": {"uri": uri}})],
        );
        let res_txt = read_res[0]["result"]["contents"][0]["text"].as_str().unwrap();
        assert!(res_txt.contains("n1 [creator:x] @kurovectors"));
    }

    #[test]
    fn nodal_image_respects_permission_and_downscales_png_cleanly() {
        let dir = tempdir().unwrap();
        let ws = dir.path().join("workspace");
        let settings_path = dir.path().join("mcp_settings.json");
        fs::create_dir_all(&ws).unwrap();
        seed_rich_workspace(&ws);

        // 1. Permission gate when allow_read_images = false
        let denied_settings = McpSettings {
            allow_read_images: false,
            ..McpSettings::default()
        };
        save_mcp_settings_to(&settings_path, &denied_settings).unwrap();
        let denied = send_rpc_lines(
            &ws,
            &settings_path,
            &[json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {
                "name": "nodal_image",
                "arguments": {"canvas": "Twitter Vector Artists", "node": "n3"}
            }})],
        );
        assert_eq!(denied[0]["result"]["isError"], Value::Bool(true));
        assert!(denied[0]["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("allowReadImages"));

        // 2. Enabled: 1200x800 PNG downscales to <= 512px preserving aspect ratio (512x341)
        let allowed_settings = McpSettings {
            allow_read_images: true,
            image_max_dim: 512,
            ..McpSettings::default()
        };
        save_mcp_settings_to(&settings_path, &allowed_settings).unwrap();

        let ok = send_rpc_lines(
            &ws,
            &settings_path,
            &[json!({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {
                "name": "nodal_image",
                "arguments": {"canvas": "Twitter Vector Artists", "node": "n3"}
            }})],
        );
        assert_eq!(ok[0]["result"]["isError"], Value::Bool(false));
        let blocks = ok[0]["result"]["content"].as_array().unwrap();
        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[1]["type"], "image");
        assert_eq!(blocks[1]["mimeType"], "image/png");

        let decoded_bytes = BASE64_STANDARD
            .decode(blocks[1]["data"].as_str().unwrap())
            .unwrap();
        let img = image::load_from_memory(&decoded_bytes).unwrap();
        assert!(img.width() <= 512 && img.height() <= 512);
        assert_eq!(img.width(), 512);
        assert_eq!(img.height(), 341);

        // 3. Creator external attachment index 1 returns URL metadata cleanly
        let ext = send_rpc_lines(
            &ws,
            &settings_path,
            &[json!({"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {
                "name": "nodal_image",
                "arguments": {"canvas": "Twitter Vector Artists", "node": "n1", "attachment_index": 1}
            }})],
        );
        assert_eq!(ext[0]["result"]["isError"], Value::Bool(false));
        let ext_txt = ext[0]["result"]["content"][0]["text"].as_str().unwrap();
        assert!(ext_txt.contains("https://cdn.example.com/kuro-2.png"));
    }

    #[test]
    fn nodal_write_note_enforces_permission_and_atomically_writes_connected_note() {
        let dir = tempdir().unwrap();
        let ws = dir.path().join("workspace");
        let settings_path = dir.path().join("mcp_settings.json");
        fs::create_dir_all(&ws).unwrap();
        seed_rich_workspace(&ws);

        // Default settings have allow_write_back = false -> denied
        let denied = send_rpc_lines(
            &ws,
            &settings_path,
            &[json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {
                "name": "nodal_write_note",
                "arguments": {
                    "canvas": "Twitter Vector Artists",
                    "title": "AI Style Summary",
                    "body": "Use 2px dark strokes."
                }
            }})],
        );
        assert_eq!(denied[0]["result"]["isError"], Value::Bool(true));

        // Enable write-back -> succeeds and persists node + edge
        let write_settings = McpSettings {
            allow_write_back: true,
            ..McpSettings::default()
        };
        save_mcp_settings_to(&settings_path, &write_settings).unwrap();

        let ok = send_rpc_lines(
            &ws,
            &settings_path,
            &[json!({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {
                "name": "nodal_write_note",
                "arguments": {
                    "canvas": "Twitter Vector Artists",
                    "title": "AI Style Summary",
                    "body": "Use 2px dark strokes.",
                    "tags": ["ai", "summary"],
                    "connect_to": "n1"
                }
            }})],
        );
        assert_eq!(ok[0]["result"]["isError"], Value::Bool(false));
        let msg = ok[0]["result"]["content"][0]["text"].as_str().unwrap();
        assert!(msg.contains("n9 [text] \"AI Style Summary\""));
        assert!(msg.contains("connected from n1"));

        // Verify persisted .nodal file decodes cleanly with the new node and edge
        let reloaded =
            read_nodal_file(&ws.join("Creator Bookmarks/Twitter Vector Artists.nodal")).unwrap();
        assert_eq!(reloaded.document.nodes.len(), 10);
        assert_eq!(reloaded.document.edges.len(), 2);
        assert!(reloaded
            .document
            .edges
            .iter()
            .any(|e| e.from_node_id == "creator-kuro" && e.label.as_deref() == Some("ai-note")));
    }

    #[test]
    fn efficiency_preview_achieves_over_70_percent_token_savings() {
        let dir = tempdir().unwrap();
        let ws = dir.path().join("workspace");
        fs::create_dir_all(&ws).unwrap();
        seed_rich_workspace(&ws);

        let settings = McpSettings::default();
        let preview = compute_efficiency_preview(&ws, &settings);
        assert!(
            preview.estimated_savings_pct > 70,
            "Expected >70% savings, got {}% (raw={}, compact={})",
            preview.estimated_savings_pct,
            preview.raw_bytes_estimate,
            preview.compact_bytes_estimate
        );
        assert!(preview.compact_bytes_estimate < preview.raw_bytes_estimate);
        assert!(preview
            .sample_index_preview
            .contains("n1 [creator:x] @kurovectors"));
    }

    #[test]
    fn parses_cli_mcp_and_workspace_flags() {
        assert!(should_run_mcp_from_args(["nodal", "--mcp"]));
        assert!(!should_run_mcp_from_args(["nodal", "board.nodal"]));
        assert_eq!(
            parse_workspace_arg(["nodal-mcp", "--workspace", "/tmp/ws"]),
            Some(PathBuf::from("/tmp/ws"))
        );
        assert_eq!(
            parse_workspace_arg(["nodal-mcp", "--workspace=/tmp/ws2"]),
            Some(PathBuf::from("/tmp/ws2"))
        );
    }

    #[test]
    fn efficiency_preview_on_real_starter_workspace_achieves_high_savings() {
        let dir = tempdir().unwrap();
        let ws = dir.path().join("starter_ws");
        fs::create_dir_all(&ws).unwrap();
        crate::starter_data::seed_starter_workspace(&ws).unwrap();

        let ultra = compute_efficiency_preview(&ws, &McpSettings::default());
        assert!(
            ultra.estimated_savings_pct >= 75,
            "Expected >=75% savings on starter workspace, got {}% (raw={}, compact={})",
            ultra.estimated_savings_pct,
            ultra.raw_bytes_estimate,
            ultra.compact_bytes_estimate
        );
        assert!(ultra.sample_index_preview.contains("Twitter Vector Artists.nodal"));
        assert!(ultra.sample_index_preview.contains("UI & Icon References.nodal"));
    }

    #[test]
    fn downscales_jpeg_and_respects_utf8_max_chars_truncation() {
        let dir = tempdir().unwrap();
        let ws = dir.path().join("ws");
        let settings_path = dir.path().join("settings.json");
        fs::create_dir_all(&ws).unwrap();

        let rgb = ImageBuffer::from_fn(1000, 600, |x, y| {
            image::Rgb([(x % 255) as u8, (y % 255) as u8, 128])
        });
        let mut jpg_cursor = Cursor::new(Vec::new());
        image::DynamicImage::ImageRgb8(rgb)
            .write_to(&mut jpg_cursor, ImageFormat::Jpeg)
            .unwrap();
        let jpg_bytes = jpg_cursor.into_inner();

        let ts = "2026-12-12T12:00:00.000Z".to_string();
        let mut assets: NodalAssetMap = BTreeMap::new();
        assets.insert(
            "asset-jpg".to_string(),
            NodalAssetEntry {
                mime_type: "image/jpeg".to_string(),
                data_url: encode_bytes_as_data_url("image/jpeg", &jpg_bytes),
            },
        );
        let long_body = format!("{} ", "𝕏 — Clean voxel icon guideline •".repeat(30));
        let doc = NodalDocument {
            version: 1,
            id: "doc-jpg".into(),
            title: "Media Test".into(),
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
            tags: vec!["media".into()],
            nodes: vec![
                NodalNode {
                    id: "img-1".into(),
                    x: 0.0,
                    y: 0.0,
                    width: 320.0,
                    height: 200.0,
                    z_index: 1,
                    accent: None,
                    locked: None,
                    created_at: ts.clone(),
                    updated_at: ts.clone(),
                    payload: NodalNodePayload::Image(ImageNodeData {
                        title: "Photo Ref".into(),
                        caption: "JPEG downscale check".into(),
                        asset_id: Some("asset-jpg".into()),
                        natural_width: Some(1000),
                        natural_height: Some(600),
                        fit: None,
                        tags: vec![],
                    }),
                },
                NodalNode {
                    id: "txt-long".into(),
                    x: 360.0,
                    y: 0.0,
                    width: 320.0,
                    height: 220.0,
                    z_index: 2,
                    accent: None,
                    locked: None,
                    created_at: ts.clone(),
                    updated_at: ts.clone(),
                    payload: NodalNodePayload::Text(TextNodeData {
                        title: "Long Unicode Note".into(),
                        body: long_body,
                        tags: vec![],
                    }),
                },
            ],
            edges: vec![],
        };
        write_nodal_file_atomic(&ws.join("Media Test.nodal"), &doc, &assets).unwrap();

        let res = send_rpc_lines(
            &ws,
            &settings_path,
            &[
                json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {
                    "name": "nodal_image",
                    "arguments": {"canvas": "Media Test", "node": "n1", "max_dim": 400}
                }}),
                json!({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {
                    "name": "nodal_read",
                    "arguments": {"canvas": "Media Test", "nodes": ["n2"], "max_chars": 240}
                }}),
            ],
        );

        assert_eq!(res[0]["result"]["isError"], Value::Bool(false));
        assert_eq!(res[0]["result"]["content"][1]["mimeType"], "image/jpeg");
        let jpg_out = BASE64_STANDARD
            .decode(res[0]["result"]["content"][1]["data"].as_str().unwrap())
            .unwrap();
        let decoded_jpg = image::load_from_memory(&jpg_out).unwrap();
        assert_eq!(decoded_jpg.width(), 400);
        assert_eq!(decoded_jpg.height(), 240);

        let read_txt = res[1]["result"]["content"][0]["text"].as_str().unwrap();
        assert!(read_txt.contains("...[truncated at 240 chars"));
    }

    #[test]
    fn pin_canvas_drives_nodal_active_starred_index_and_live_inspect_events() {
        let dir = tempdir().unwrap();
        let ws = dir.path().join("workspace");
        let settings_path = dir.path().join("mcp_settings.json");
        let active_path = dir.path().join("active-canvas.json");
        let events_path = dir.path().join("ai-events.jsonl");
        fs::create_dir_all(&ws).unwrap();
        seed_rich_workspace(&ws);

        // Add a second canvas alphabetically earlier so we prove pinning stars & sorts to top!
        let ts = "2026-12-12T12:00:00.000Z".to_string();
        let doc_alpha = NodalDocument {
            version: 1,
            id: "doc-alpha".into(),
            title: "Alpha Board".into(),
            created_at: ts.clone(),
            updated_at: ts,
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
            tags: vec!["alpha".into()],
            nodes: vec![],
            edges: vec![],
        };
        write_nodal_file_atomic(&ws.join("Alpha Board.nodal"), &doc_alpha, &BTreeMap::new())
            .unwrap();

        let pinned = crate::mcp_clients::pin_canvas_for_client_at(
            "antigravity",
            "Creator Bookmarks/Twitter Vector Artists.nodal",
            &ws,
            &active_path,
        )
        .unwrap();

        let res = send_rpc_lines(
            &ws,
            &settings_path,
            &[
                json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "nodal_index", "arguments": {}}}),
                json!({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "nodal_active", "arguments": {}}}),
            ],
        );

        // 1. nodal_index stars pinned canvas at the very first data row (above Alpha Board)
        let idx_txt = res[0]["result"]["content"][0]["text"].as_str().unwrap();
        let data_lines: Vec<&str> = idx_txt.lines().skip(2).collect();
        assert!(data_lines[0].starts_with("★ Creator Bookmarks/Twitter Vector Artists.nodal"));
        assert!(data_lines[1].starts_with("Alpha Board.nodal"));

        // 2. nodal_active returns exact pinned path + compact outline without searching
        let active_txt = res[1]["result"]["content"][0]["text"].as_str().unwrap();
        assert!(active_txt.contains("★ Active Pinned Canvas: Creator Bookmarks/Twitter Vector Artists.nodal"));
        assert!(active_txt.contains(&pinned.canvas_path));
        assert!(active_txt.contains("Pinned For: Antigravity"));
        assert!(active_txt.contains("n1 [creator:x] @kurovectors"));

        // 3. nodal_active emitted start -> inspect -> finish events to ai-events.jsonl
        let log_raw = fs::read_to_string(&events_path).unwrap();
        let events: Vec<AiLiveEvent> = log_raw
            .lines()
            .filter(|l| !l.trim().is_empty())
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert!(events.len() >= 3);
        assert_eq!(events.first().unwrap().phase, AiLiveEventPhase::Start);
        assert_eq!(events.first().unwrap().client_name, "Antigravity");
        assert_eq!(events.last().unwrap().phase, AiLiveEventPhase::Finish);
        assert!(events
            .iter()
            .any(|e| matches!(&e.op, Some(AiChoreographyOp::Inspect { node_id, .. }) if node_id == "creator-kuro")));
    }

    #[test]
    fn nodal_arrange_moves_connects_creates_updates_persists_and_emits_camel_case_jsonl() {
        let dir = tempdir().unwrap();
        let ws = dir.path().join("workspace");
        let settings_path = dir.path().join("mcp_settings.json");
        let active_path = dir.path().join("active-canvas.json");
        let events_path = dir.path().join("ai-events.jsonl");
        fs::create_dir_all(&ws).unwrap();
        seed_rich_workspace(&ws);

        let pinned = crate::mcp_clients::pin_canvas_for_client_at(
            "antigravity",
            "Creator Bookmarks/Twitter Vector Artists.nodal",
            &ws,
            &active_path,
        )
        .unwrap();

        // 1. Denied when allowWriteBack = false (default)
        let denied = send_rpc_lines(
            &ws,
            &settings_path,
            &[json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {
                "name": "nodal_arrange",
                "arguments": {
                    "ops": [{"kind": "move", "nodeId": "n1", "toX": 100, "toY": 100}]
                }
            }})],
        );
        assert_eq!(denied[0]["result"]["isError"], Value::Bool(true));

        // 2. Enable write-back -> run full batch WITHOUT passing `canvas` (defaults to pinned!)
        save_mcp_settings_to(
            &settings_path,
            &McpSettings {
                allow_write_back: true,
                ..McpSettings::default()
            },
        )
        .unwrap();

        let res = send_rpc_lines(
            &ws,
            &settings_path,
            &[json!({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {
                "name": "nodal_arrange",
                "arguments": {
                    "client_name": "Antigravity",
                    "ops": [
                        {"kind": "move", "nodeId": "n1", "toX": 144, "toY": 96},
                        {"kind": "resize", "nodeId": "n1", "toWidth": 384, "toHeight": 288},
                        {"kind": "connect", "fromNodeId": "n1", "toNodeId": "n2", "edgeLabel": "inspires", "style": "dashed"},
                        {"kind": "create_note", "title": "Synthesis", "body": "Align icon grid.", "x": 864, "y": 96, "accent": "teal"},
                        {"kind": "update_note", "nodeId": "n4", "title": "Design Principles v2", "body": "Monochrome + 1px hairline.", "accent": "violet"}
                    ]
                }
            }})],
        );
        assert_eq!(res[0]["result"]["isError"], Value::Bool(false));
        let summary = res[0]["result"]["content"][0]["text"].as_str().unwrap();
        assert!(summary.contains("5 ops"));
        assert!(summary.contains("moved n1 to (144,96)"));
        assert!(summary.contains("connected n1 -> n2 [inspires]"));
        assert!(summary.contains("created n9 [text] \"Synthesis\""));

        // 3. Verify persisted .nodal file reflects every single operation
        let reloaded = read_nodal_file(Path::new(&pinned.canvas_path)).unwrap();
        let kuro = reloaded
            .document
            .nodes
            .iter()
            .find(|n| n.id == "creator-kuro")
            .unwrap();
        assert_eq!(kuro.x, 144.0);
        assert_eq!(kuro.y, 96.0);
        assert_eq!(kuro.width, 384.0);
        assert_eq!(kuro.height, 288.0);
        assert!(reloaded.document.edges.iter().any(|e| {
            e.from_node_id == "creator-kuro"
                && e.to_node_id == "post-art-01"
                && e.label.as_deref() == Some("inspires")
                && e.style == Some(EdgeStyle::Dashed)
        }));
        assert!(reloaded
            .document
            .nodes
            .iter()
            .any(|n| matches!(&n.payload, NodalNodePayload::Text(t) if t.title == "Synthesis")));
        let updated_princ = reloaded
            .document
            .nodes
            .iter()
            .find(|n| n.id == "txt-principles")
            .unwrap();
        assert_eq!(updated_princ.accent, Some(NodeAccent::Violet));
        assert!(matches!(
            &updated_princ.payload,
            NodalNodePayload::Text(t) if t.title == "Design Principles v2"
        ));

        // 4. Verify ai-events.jsonl emitted exact camelCase JSONL events (start + 5 ops + finish = 7)
        let raw_jsonl = fs::read_to_string(&events_path).unwrap();
        let json_lines: Vec<Value> = raw_jsonl
            .lines()
            .filter(|l| !l.trim().is_empty())
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(json_lines.len(), 7);
        assert_eq!(json_lines[0]["phase"], "start");
        assert_eq!(json_lines[0]["canvasPath"], pinned.canvas_path);
        assert_eq!(json_lines[0]["clientName"], "Antigravity");

        // Assert exact camelCase wire keys on move / resize / connect / create / update ops!
        assert_eq!(json_lines[1]["op"]["kind"], "move");
        assert_eq!(json_lines[1]["op"]["nodeId"], "creator-kuro");
        assert_eq!(json_lines[1]["op"]["toX"], 144.0);
        assert_eq!(json_lines[1]["op"]["toY"], 96.0);

        assert_eq!(json_lines[2]["op"]["kind"], "resize");
        assert_eq!(json_lines[2]["op"]["toWidth"], 384.0);
        assert_eq!(json_lines[2]["op"]["toHeight"], 288.0);

        assert_eq!(json_lines[3]["op"]["kind"], "connect");
        assert_eq!(json_lines[3]["op"]["fromNodeId"], "creator-kuro");
        assert_eq!(json_lines[3]["op"]["toNodeId"], "post-art-01");
        assert_eq!(json_lines[3]["op"]["edgeLabel"], "inspires");
        assert!(json_lines[3]["op"]["fromSide"].is_string());
        assert!(json_lines[3]["op"]["toSide"].is_string());

        assert_eq!(json_lines[4]["op"]["kind"], "create");
        assert_eq!(json_lines[4]["op"]["node"]["data"]["title"], "Synthesis");

        assert_eq!(json_lines[5]["op"]["kind"], "update");
        assert_eq!(json_lines[5]["op"]["nodeId"], "txt-principles");
        assert_eq!(json_lines[5]["op"]["accent"], "violet");

        assert_eq!(json_lines[6]["phase"], "finish");
    }
}
