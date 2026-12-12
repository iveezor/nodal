use crate::mcp_server::compute_efficiency_preview;
use crate::starter_data::now_iso;
use crate::workspace::compute_rel_path;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::ffi::OsString;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use uuid::Uuid;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum McpClientCategory {
    Ide,
    Desktop,
    Cli,
    LocalLlm,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct McpClientInfo {
    pub id: String,
    pub name: String,
    pub category: McpClientCategory,
    pub detected: bool,
    pub connected: bool,
    pub config_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status_note: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum McpTokenMode {
    UltraCompact,
    Balanced,
    Full,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct McpSettings {
    pub enabled: bool,
    pub token_mode: McpTokenMode,
    pub image_max_dim: u32,
    pub allow_read_canvases: bool,
    pub allow_read_images: bool,
    pub allow_write_back: bool,
}

impl Default for McpSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            token_mode: McpTokenMode::UltraCompact,
            image_max_dim: 768,
            allow_read_canvases: true,
            allow_read_images: true,
            allow_write_back: false,
        }
    }
}

impl McpSettings {
    pub fn sanitized(mut self) -> Self {
        self.image_max_dim = match self.image_max_dim {
            d if d <= 512 => 512,
            d if d <= 768 => 768,
            _ => 1024,
        };
        self
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct McpOverview {
    pub binary_path: String,
    pub workspace_root: String,
    pub settings: McpSettings,
    pub clients: Vec<McpClientInfo>,
    pub sample_index_preview: String,
    pub estimated_savings_pct: u32,
    pub raw_bytes_estimate: u64,
    pub compact_bytes_estimate: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct McpManualConfig {
    pub json_snippet: String,
    pub toml_snippet: String,
    pub cli_command: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiCanvasLink {
    pub client_id: String,
    pub client_name: String,
    pub canvas_path: String,
    pub canvas_rel_path: String,
    pub pinned_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PinCanvasResult {
    pub client_id: String,
    pub client_name: String,
    pub canvas_path: String,
    pub canvas_rel_path: String,
    pub handoff_prompt: String,
    pub pinned_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ActiveCanvasState {
    #[serde(default)]
    pinned_links: Vec<AiCanvasLink>,
    #[serde(default)]
    latest_canvas_path: Option<String>,
    #[serde(default)]
    latest_client_id: Option<String>,
    #[serde(default)]
    latest_client_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedMcpCommand {
    pub command: String,
    pub args: Vec<String>,
    pub uses_dedicated_binary: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ClientConfigFormat {
    /// Standard `{ "mcpServers": { "nodal": { "command": ..., "args": [...] } } }`
    JsonMcpServers,
    /// VS Code `{ "servers": { "nodal": { "type": "stdio", "command": ..., "args": [...] } } }`
    JsonVsCodeServers,
    /// Codex TOML `[mcp_servers.nodal]`
    TomlCodex,
}

#[derive(Debug, Clone)]
struct ClientSpec {
    id: &'static str,
    name: &'static str,
    category: McpClientCategory,
    format: ClientConfigFormat,
    config_path: PathBuf,
    detect_dirs: Vec<PathBuf>,
    detect_bins: &'static [&'static str],
    connected_note: Option<&'static str>,
    detected_note: Option<&'static str>,
    absent_note: Option<&'static str>,
}

#[derive(Debug, Clone)]
struct HostEnv {
    home_dir: PathBuf,
    config_dir: PathBuf,
    path_entries: Vec<PathBuf>,
}

impl HostEnv {
    fn system() -> Self {
        let home_dir = dirs::home_dir()
            .or_else(dirs::data_local_dir)
            .unwrap_or_else(std::env::temp_dir);
        let config_dir = dirs::config_dir()
            .or_else(dirs::data_local_dir)
            .unwrap_or_else(|| home_dir.join(".config"));
        let path_entries = std::env::var_os("PATH")
            .map(|p| std::env::split_paths(&p).collect())
            .unwrap_or_default();
        Self {
            home_dir,
            config_dir,
            path_entries,
        }
    }
}

/// Canonical Nodal application config directory (matches `workspace.rs`).
pub fn nodal_config_dir() -> PathBuf {
    dirs::config_dir()
        .or_else(dirs::data_local_dir)
        .or_else(dirs::home_dir)
        .unwrap_or_else(std::env::temp_dir)
        .join("app.nodal.desktop")
}

/// Canonical persisted MCP settings file path shared by the desktop app & `nodal-mcp`.
pub fn mcp_settings_path() -> PathBuf {
    nodal_config_dir().join("mcp_settings.json")
}

pub fn load_mcp_settings() -> McpSettings {
    load_mcp_settings_from(&mcp_settings_path())
}

pub fn load_mcp_settings_from(path: &Path) -> McpSettings {
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<McpSettings>(&raw).ok())
        .map(McpSettings::sanitized)
        .unwrap_or_default()
}

pub fn save_mcp_settings_to(path: &Path, settings: &McpSettings) -> Result<(), String> {
    let clean = settings.clone().sanitized();
    let json = serde_json::to_string_pretty(&clean)
        .map_err(|e| format!("Failed to serialize MCP settings: {e}"))?;
    write_string_atomic(path, &(json + "\n"))
}

/// Resolves the active Nodal workspace root when `nodal-mcp` runs standalone without `--workspace`.
pub fn resolve_default_workspace_root() -> PathBuf {
    let config_file = nodal_config_dir().join("config.json");
    if let Ok(raw) = fs::read_to_string(&config_file) {
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            if let Some(root) = val.get("workspaceRoot").and_then(|v| v.as_str()) {
                let trimmed = root.trim();
                if !trimmed.is_empty() {
                    return PathBuf::from(trimmed);
                }
            }
        }
    }
    dirs::document_dir()
        .or_else(dirs::data_local_dir)
        .or_else(dirs::home_dir)
        .unwrap_or_else(std::env::temp_dir)
        .join("Nodal Workspace")
}

/// Resolves the MCP executable command & arguments, preferring sibling `nodal-mcp`
/// and cleanly falling back to the current `nodal` binary with `--mcp`.
pub fn resolve_mcp_command(workspace_root: &Path) -> ResolvedMcpCommand {
    let env = HostEnv::system();
    let current_exe = std::env::current_exe().ok();
    resolve_mcp_command_with(workspace_root, current_exe.as_deref(), &env.path_entries)
}

fn resolve_mcp_command_with(
    workspace_root: &Path,
    current_exe: Option<&Path>,
    path_entries: &[PathBuf],
) -> ResolvedMcpCommand {
    let workspace_str = workspace_root
        .canonicalize()
        .unwrap_or_else(|_| workspace_root.to_path_buf())
        .to_string_lossy()
        .to_string();

    let dedicated_bin_name = if cfg!(target_os = "windows") {
        "nodal-mcp.exe"
    } else {
        "nodal-mcp"
    };

    if let Some(exe) = current_exe {
        let stem = exe
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or_default();
        if stem.eq_ignore_ascii_case("nodal-mcp") {
            return ResolvedMcpCommand {
                command: exe.to_string_lossy().to_string(),
                args: vec!["--workspace".to_string(), workspace_str],
                uses_dedicated_binary: true,
            };
        }

        if let Some(parent) = exe.parent() {
            let sibling = parent.join(dedicated_bin_name);
            if sibling.is_file() {
                return ResolvedMcpCommand {
                    command: sibling.to_string_lossy().to_string(),
                    args: vec!["--workspace".to_string(), workspace_str],
                    uses_dedicated_binary: true,
                };
            }
        }
    }

    if let Some(in_path) = find_executable_in_paths("nodal-mcp", path_entries) {
        return ResolvedMcpCommand {
            command: in_path.to_string_lossy().to_string(),
            args: vec!["--workspace".to_string(), workspace_str],
            uses_dedicated_binary: true,
        };
    }

    if let Some(exe) = current_exe {
        return ResolvedMcpCommand {
            command: exe.to_string_lossy().to_string(),
            args: vec![
                "--mcp".to_string(),
                "--workspace".to_string(),
                workspace_str,
            ],
            uses_dedicated_binary: false,
        };
    }

    ResolvedMcpCommand {
        command: dedicated_bin_name.to_string(),
        args: vec!["--workspace".to_string(), workspace_str],
        uses_dedicated_binary: true,
    }
}

fn build_client_specs(env: &HostEnv) -> Vec<ClientSpec> {
    let home = &env.home_dir;
    let cfg = &env.config_dir;

    vec![
        ClientSpec {
            id: "antigravity",
            name: "Antigravity",
            category: McpClientCategory::Ide,
            format: ClientConfigFormat::JsonMcpServers,
            config_path: home
                .join(".gemini")
                .join("antigravity")
                .join("mcp_config.json"),
            detect_dirs: vec![home.join(".gemini").join("antigravity")],
            detect_bins: &["agy", "antigravity"],
            connected_note: Some("Connected via ~/.gemini/antigravity/mcp_config.json"),
            detected_note: Some("Ready for 1-click connect"),
            absent_note: None,
        },
        ClientSpec {
            id: "claude-desktop",
            name: "Claude Desktop",
            category: McpClientCategory::Desktop,
            format: ClientConfigFormat::JsonMcpServers,
            config_path: cfg.join("Claude").join("claude_desktop_config.json"),
            detect_dirs: vec![cfg.join("Claude")],
            detect_bins: &[],
            connected_note: Some("Restart Claude Desktop to reload MCP tools"),
            detected_note: Some("Ready for 1-click connect"),
            absent_note: None,
        },
        ClientSpec {
            id: "claude-code",
            name: "Claude Code",
            category: McpClientCategory::Cli,
            format: ClientConfigFormat::JsonMcpServers,
            config_path: home.join(".claude.json"),
            detect_dirs: vec![home.join(".claude")],
            detect_bins: &["claude"],
            connected_note: Some("Connected in ~/.claude.json"),
            detected_note: Some("CLI detected — ready to connect"),
            absent_note: None,
        },
        ClientSpec {
            id: "cursor",
            name: "Cursor",
            category: McpClientCategory::Ide,
            format: ClientConfigFormat::JsonMcpServers,
            config_path: home.join(".cursor").join("mcp.json"),
            detect_dirs: vec![home.join(".cursor")],
            detect_bins: &["cursor"],
            connected_note: Some("Connected in ~/.cursor/mcp.json"),
            detected_note: Some("Ready for 1-click connect"),
            absent_note: None,
        },
        ClientSpec {
            id: "windsurf",
            name: "Windsurf",
            category: McpClientCategory::Ide,
            format: ClientConfigFormat::JsonMcpServers,
            config_path: home
                .join(".codeium")
                .join("windsurf")
                .join("mcp_config.json"),
            detect_dirs: vec![home.join(".codeium").join("windsurf")],
            detect_bins: &["windsurf"],
            connected_note: Some("Connected in Windsurf MCP config"),
            detected_note: Some("Ready for 1-click connect"),
            absent_note: None,
        },
        ClientSpec {
            id: "codex-chatgpt",
            name: "OpenAI Codex / ChatGPT",
            category: McpClientCategory::Cli,
            format: ClientConfigFormat::TomlCodex,
            config_path: home.join(".codex").join("config.toml"),
            detect_dirs: vec![home.join(".codex")],
            detect_bins: &["codex"],
            connected_note: Some("Registered under [mcp_servers.nodal]"),
            detected_note: Some("Ready for 1-click TOML connect"),
            absent_note: None,
        },
        ClientSpec {
            id: "vscode-copilot",
            name: "VS Code / Copilot",
            category: McpClientCategory::Ide,
            format: ClientConfigFormat::JsonVsCodeServers,
            config_path: cfg.join("Code").join("User").join("mcp.json"),
            detect_dirs: vec![cfg.join("Code"), home.join(".vscode")],
            detect_bins: &["code"],
            connected_note: Some("Connected in VS Code User mcp.json"),
            detected_note: Some("Ready for 1-click connect"),
            absent_note: None,
        },
        ClientSpec {
            id: "lm-studio",
            name: "LM Studio",
            category: McpClientCategory::LocalLlm,
            format: ClientConfigFormat::JsonMcpServers,
            config_path: home.join(".lmstudio").join("mcp.json"),
            detect_dirs: vec![home.join(".lmstudio")],
            detect_bins: &["lms"],
            connected_note: Some("Connected for local LLM MCP sessions"),
            detected_note: Some("Ready for 1-click local LLM connect"),
            absent_note: None,
        },
        ClientSpec {
            id: "ollama-local",
            name: "Ollama / Local LLM",
            category: McpClientCategory::LocalLlm,
            format: ClientConfigFormat::JsonMcpServers,
            config_path: home.join(".ollama").join("mcp.json"),
            detect_dirs: vec![home.join(".ollama")],
            detect_bins: &["ollama"],
            connected_note: Some("Stdio bridge config ready at ~/.ollama/mcp.json"),
            detected_note: Some("Writes ~/.ollama/mcp.json stdio bridge"),
            absent_note: Some("Install Ollama or copy manual stdio config"),
        },
    ]
}

fn find_executable_in_paths(name: &str, path_entries: &[PathBuf]) -> Option<PathBuf> {
    let candidates: Vec<String> = if cfg!(target_os = "windows") {
        vec![
            name.to_string(),
            format!("{name}.exe"),
            format!("{name}.cmd"),
            format!("{name}.bat"),
        ]
    } else {
        vec![name.to_string()]
    };

    for dir in path_entries {
        for cand in &candidates {
            let full = dir.join(cand);
            if full.is_file() {
                return Some(full);
            }
        }
    }
    None
}

fn detect_client(spec: &ClientSpec, env: &HostEnv) -> bool {
    if spec.config_path.is_file() {
        return true;
    }
    if spec.detect_dirs.iter().any(|d| d.exists()) {
        return true;
    }
    spec.detect_bins
        .iter()
        .any(|bin| find_executable_in_paths(bin, &env.path_entries).is_some())
}

fn is_client_connected(spec: &ClientSpec) -> bool {
    let Ok(raw) = fs::read_to_string(&spec.config_path) else {
        return false;
    };
    match spec.format {
        ClientConfigFormat::JsonMcpServers => is_json_nodal_connected(&raw, "mcpServers"),
        ClientConfigFormat::JsonVsCodeServers => is_json_nodal_connected(&raw, "servers"),
        ClientConfigFormat::TomlCodex => is_toml_nodal_connected(&raw),
    }
}

fn is_json_nodal_connected(raw: &str, servers_key: &str) -> bool {
    let Ok(value) = serde_json::from_str::<Value>(raw) else {
        return false;
    };
    value
        .get(servers_key)
        .and_then(|v| v.as_object())
        .map(|map| map.contains_key("nodal"))
        .unwrap_or(false)
}

fn build_json_nodal_entry(format: ClientConfigFormat, cmd: &ResolvedMcpCommand) -> Value {
    let mut entry = Map::new();
    if format == ClientConfigFormat::JsonVsCodeServers {
        entry.insert("type".to_string(), Value::String("stdio".to_string()));
    }
    entry.insert("command".to_string(), Value::String(cmd.command.clone()));
    entry.insert(
        "args".to_string(),
        Value::Array(cmd.args.iter().cloned().map(Value::String).collect()),
    );
    Value::Object(entry)
}

fn merge_json_connect(
    raw: Option<&str>,
    servers_key: &str,
    format: ClientConfigFormat,
    cmd: &ResolvedMcpCommand,
) -> Result<String, String> {
    let mut root: Value = match raw {
        Some(text) if !text.trim().is_empty() => serde_json::from_str(text)
            .map_err(|e| format!("Existing config is not valid JSON (left untouched): {e}"))?,
        _ => Value::Object(Map::new()),
    };

    let root_obj = root
        .as_object_mut()
        .ok_or_else(|| "Existing JSON config root is not an object (left untouched).".to_string())?;

    let servers_val = root_obj
        .entry(servers_key.to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    if !servers_val.is_object() {
        return Err(format!(
            "Existing '{servers_key}' field in config is not a JSON object (left untouched)."
        ));
    }
    let servers_obj = servers_val.as_object_mut().unwrap();
    servers_obj.insert("nodal".to_string(), build_json_nodal_entry(format, cmd));

    let formatted = serde_json::to_string_pretty(&root)
        .map_err(|e| format!("Failed to format updated MCP JSON: {e}"))?;
    Ok(formatted + "\n")
}

fn merge_json_disconnect(raw: &str, servers_key: &str) -> Result<Option<String>, String> {
    if raw.trim().is_empty() {
        return Ok(None);
    }
    let mut root: Value = serde_json::from_str(raw)
        .map_err(|e| format!("Existing config is not valid JSON (left untouched): {e}"))?;
    let Some(root_obj) = root.as_object_mut() else {
        return Ok(None);
    };
    let removed = root_obj
        .get_mut(servers_key)
        .and_then(|v| v.as_object_mut())
        .and_then(|map| map.remove("nodal"))
        .is_some();
    if !removed {
        return Ok(None);
    }
    let formatted = serde_json::to_string_pretty(&root)
        .map_err(|e| format!("Failed to format updated MCP JSON: {e}"))?;
    Ok(Some(formatted + "\n"))
}

// ============================================================================
// Comment-Preserving TOML Editor for Codex (`[mcp_servers.nodal]`)
// ============================================================================

fn escape_toml_string(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c.is_control() => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

fn format_toml_nodal_block(cmd: &ResolvedMcpCommand) -> String {
    let args_toml: Vec<String> = cmd
        .args
        .iter()
        .map(|a| format!("\"{}\"", escape_toml_string(a)))
        .collect();
    format!(
        "[mcp_servers.nodal]\ncommand = \"{}\"\nargs = [{}]\n",
        escape_toml_string(&cmd.command),
        args_toml.join(", ")
    )
}

/// Parses a TOML `[table.header]` or `[[array.table]]` line into dotted path segments.
fn parse_toml_table_header(line: &str) -> Option<Vec<String>> {
    let trimmed = line.trim();
    if !trimmed.starts_with('[') {
        return None;
    }

    // Strip any inline `# comment` outside quotes
    let mut in_single = false;
    let mut in_double = false;
    let mut escaped = false;
    let mut header_end = trimmed.len();
    for (idx, ch) in trimmed.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if in_double && ch == '\\' {
            escaped = true;
            continue;
        }
        if !in_single && ch == '"' {
            in_double = !in_double;
        } else if !in_double && ch == '\'' {
            in_single = !in_single;
        } else if !in_single && !in_double && ch == '#' {
            header_end = idx;
            break;
        }
    }

    let clean = trimmed[..header_end].trim();
    let inner = if clean.starts_with("[[") && clean.ends_with("]]") && clean.len() >= 4 {
        &clean[2..clean.len() - 2]
    } else if clean.starts_with('[') && clean.ends_with(']') && clean.len() >= 2 {
        &clean[1..clean.len() - 1]
    } else {
        return None;
    };

    let mut segments = Vec::new();
    let mut current = String::new();
    let mut in_s = false;
    let mut in_d = false;
    let mut esc = false;
    for ch in inner.chars() {
        if esc {
            current.push(ch);
            esc = false;
            continue;
        }
        if in_d && ch == '\\' {
            esc = true;
            continue;
        }
        if !in_s && ch == '"' {
            in_d = !in_d;
            continue;
        }
        if !in_d && ch == '\'' {
            in_s = !in_s;
            continue;
        }
        if !in_s && !in_d && ch == '.' {
            let seg = current.trim().to_string();
            if !seg.is_empty() {
                segments.push(seg);
            }
            current.clear();
            continue;
        }
        current.push(ch);
    }
    let last = current.trim().to_string();
    if !last.is_empty() {
        segments.push(last);
    }
    if segments.is_empty() {
        None
    } else {
        Some(segments)
    }
}

fn is_nodal_toml_table(segments: &[String]) -> bool {
    segments.len() >= 2 && segments[0] == "mcp_servers" && segments[1] == "nodal"
}

fn is_inline_nodal_key_in_mcp_servers(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return false;
    }
    if let Some((lhs, _)) = trimmed.split_once('=') {
        let key = lhs.trim().trim_matches('"').trim_matches('\'');
        return key == "nodal" || key.starts_with("nodal.");
    }
    false
}

fn is_inline_dotted_nodal_key_at_root(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return false;
    }
    if let Some((lhs, _)) = trimmed.split_once('=') {
        let k = lhs.trim();
        return k == "mcp_servers.nodal"
            || k.starts_with("mcp_servers.nodal.")
            || k.starts_with("mcp_servers.\"nodal\"");
    }
    false
}

pub fn is_toml_nodal_connected(content: &str) -> bool {
    let mut current_table: Option<Vec<String>> = None;
    for line in content.lines() {
        if let Some(header) = parse_toml_table_header(line) {
            if is_nodal_toml_table(&header) {
                return true;
            }
            current_table = Some(header);
            continue;
        }
        if current_table.as_deref() == Some(&["mcp_servers".to_string()])
            && is_inline_nodal_key_in_mcp_servers(line)
        {
            return true;
        }
        if current_table.is_none() && is_inline_dotted_nodal_key_at_root(line) {
            return true;
        }
    }
    false
}

pub fn remove_toml_nodal_server(content: &str) -> String {
    let mut out_lines: Vec<&str> = Vec::new();
    let mut skip_section = false;
    let mut current_table: Option<Vec<String>> = None;

    for line in content.lines() {
        if let Some(header) = parse_toml_table_header(line) {
            if is_nodal_toml_table(&header) {
                skip_section = true;
                current_table = Some(header);
                continue;
            } else {
                skip_section = false;
                current_table = Some(header);
                out_lines.push(line);
                continue;
            }
        }

        if skip_section {
            continue;
        }

        if current_table.as_deref() == Some(&["mcp_servers".to_string()])
            && is_inline_nodal_key_in_mcp_servers(line)
        {
            continue;
        }

        if current_table.is_none() && is_inline_dotted_nodal_key_at_root(line) {
            continue;
        }

        out_lines.push(line);
    }

    // Trim excess trailing blank lines while keeping clean file formatting
    while out_lines.last().map(|l| l.trim().is_empty()).unwrap_or(false) {
        out_lines.pop();
    }

    if out_lines.is_empty() {
        String::new()
    } else {
        let mut res = out_lines.join("\n");
        res.push('\n');
        res
    }
}

pub fn upsert_toml_nodal_server(content: &str, cmd: &ResolvedMcpCommand) -> String {
    let cleaned = remove_toml_nodal_server(content);
    let block = format_toml_nodal_block(cmd);
    if cleaned.trim().is_empty() {
        block
    } else {
        format!("{cleaned}\n{block}")
    }
}

// ============================================================================
// Safe File Backup & Atomic Writes
// ============================================================================

fn backup_existing_config(path: &Path) -> Result<(), String> {
    if !path.is_file() {
        return Ok(());
    }
    let mut bak_os: OsString = path.as_os_str().to_os_string();
    bak_os.push(".nodal.bak");
    let bak_path = PathBuf::from(bak_os);
    fs::copy(path, &bak_path).map_err(|e| {
        format!(
            "Failed to create backup {} before modifying config: {e}",
            bak_path.display()
        )
    })?;
    Ok(())
}

fn write_string_atomic(path: &Path, content: &str) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| format!("Invalid config path without parent: {}", path.display()))?;
    fs::create_dir_all(parent)
        .map_err(|e| format!("Failed to create config directory {}: {e}", parent.display()))?;

    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("mcp.json");
    let tmp_path = parent.join(format!(".{file_name}.{}.tmp", Uuid::new_v4().simple()));

    let write_res = (|| -> Result<(), String> {
        let mut file = File::create(&tmp_path)
            .map_err(|e| format!("Failed to create temp file {}: {e}", tmp_path.display()))?;
        file.write_all(content.as_bytes())
            .map_err(|e| format!("Failed to write temp config: {e}"))?;
        file.sync_all()
            .map_err(|e| format!("Failed to flush temp config: {e}"))?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&tmp_path, path) {
        #[cfg(target_os = "windows")]
        {
            if path.exists() {
                let _ = fs::remove_file(path);
                if fs::rename(&tmp_path, path).is_ok() {
                    return Ok(());
                }
            }
        }
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Failed to write {}: {err}", path.display()));
    }

    Ok(())
}

fn apply_connect(spec: &ClientSpec, cmd: &ResolvedMcpCommand) -> Result<(), String> {
    let existing = if spec.config_path.is_file() {
        Some(fs::read_to_string(&spec.config_path).map_err(|e| {
            format!(
                "Failed to read {} config at {}: {e}",
                spec.name,
                spec.config_path.display()
            )
        })?)
    } else {
        None
    };

    let updated = match spec.format {
        ClientConfigFormat::JsonMcpServers => {
            merge_json_connect(existing.as_deref(), "mcpServers", spec.format, cmd)?
        }
        ClientConfigFormat::JsonVsCodeServers => {
            merge_json_connect(existing.as_deref(), "servers", spec.format, cmd)?
        }
        ClientConfigFormat::TomlCodex => {
            upsert_toml_nodal_server(existing.as_deref().unwrap_or(""), cmd)
        }
    };

    backup_existing_config(&spec.config_path)?;
    write_string_atomic(&spec.config_path, &updated)
}

fn apply_disconnect(spec: &ClientSpec) -> Result<(), String> {
    if !spec.config_path.is_file() {
        return Ok(());
    }
    let existing = fs::read_to_string(&spec.config_path).map_err(|e| {
        format!(
            "Failed to read {} config at {}: {e}",
            spec.name,
            spec.config_path.display()
        )
    })?;

    let updated_opt = match spec.format {
        ClientConfigFormat::JsonMcpServers => merge_json_disconnect(&existing, "mcpServers")?,
        ClientConfigFormat::JsonVsCodeServers => merge_json_disconnect(&existing, "servers")?,
        ClientConfigFormat::TomlCodex => {
            if !is_toml_nodal_connected(&existing) {
                None
            } else {
                Some(remove_toml_nodal_server(&existing))
            }
        }
    };

    if let Some(updated) = updated_opt {
        backup_existing_config(&spec.config_path)?;
        write_string_atomic(&spec.config_path, &updated)?;
    }

    Ok(())
}

// ============================================================================
// Core Overview Builder & Public API (Wired by Tauri IPC in `lib.rs`)
// ============================================================================

fn build_overview_in(
    env: &HostEnv,
    workspace_root: &Path,
    settings_path: &Path,
    cmd: &ResolvedMcpCommand,
) -> Result<McpOverview, String> {
    let settings = load_mcp_settings_from(settings_path);
    let specs = build_client_specs(env);
    let clients = specs
        .iter()
        .map(|spec| {
            let detected = detect_client(spec, env);
            let connected = is_client_connected(spec);
            let status_note = if connected {
                spec.connected_note.map(String::from)
            } else if detected {
                spec.detected_note.map(String::from)
            } else {
                spec.absent_note.map(String::from)
            };
            McpClientInfo {
                id: spec.id.to_string(),
                name: spec.name.to_string(),
                category: spec.category,
                detected,
                connected,
                config_path: spec.config_path.to_string_lossy().to_string(),
                status_note,
            }
        })
        .collect();

    let preview = compute_efficiency_preview(workspace_root, &settings);
    let canonical_ws = workspace_root
        .canonicalize()
        .unwrap_or_else(|_| workspace_root.to_path_buf())
        .to_string_lossy()
        .to_string();

    Ok(McpOverview {
        binary_path: cmd.command.clone(),
        workspace_root: canonical_ws,
        settings,
        clients,
        sample_index_preview: preview.sample_index_preview,
        estimated_savings_pct: preview.estimated_savings_pct,
        raw_bytes_estimate: preview.raw_bytes_estimate,
        compact_bytes_estimate: preview.compact_bytes_estimate,
    })
}

fn connect_client_in(
    client_id: &str,
    env: &HostEnv,
    workspace_root: &Path,
    settings_path: &Path,
    cmd: &ResolvedMcpCommand,
) -> Result<McpOverview, String> {
    let specs = build_client_specs(env);
    let spec = specs
        .iter()
        .find(|s| s.id == client_id)
        .ok_or_else(|| format!("Unknown MCP client id: '{client_id}'"))?;
    apply_connect(spec, cmd)?;
    build_overview_in(env, workspace_root, settings_path, cmd)
}

fn disconnect_client_in(
    client_id: &str,
    env: &HostEnv,
    workspace_root: &Path,
    settings_path: &Path,
    cmd: &ResolvedMcpCommand,
) -> Result<McpOverview, String> {
    let specs = build_client_specs(env);
    let spec = specs
        .iter()
        .find(|s| s.id == client_id)
        .ok_or_else(|| format!("Unknown MCP client id: '{client_id}'"))?;
    apply_disconnect(spec)?;
    build_overview_in(env, workspace_root, settings_path, cmd)
}

fn connect_all_detected_in(
    env: &HostEnv,
    workspace_root: &Path,
    settings_path: &Path,
    cmd: &ResolvedMcpCommand,
) -> Result<McpOverview, String> {
    let specs = build_client_specs(env);
    let mut errors = Vec::new();
    let mut attempted = 0usize;
    let mut succeeded = 0usize;

    for spec in &specs {
        if detect_client(spec, env) {
            attempted += 1;
            match apply_connect(spec, cmd) {
                Ok(()) => succeeded += 1,
                Err(e) => errors.push(format!("{}: {e}", spec.name)),
            }
        }
    }

    if attempted > 0 && succeeded == 0 {
        return Err(format!(
            "Failed to connect detected AI clients: {}",
            errors.join("; ")
        ));
    }

    build_overview_in(env, workspace_root, settings_path, cmd)
}

fn build_manual_config(cmd: &ResolvedMcpCommand) -> McpManualConfig {
    let mut servers = Map::new();
    servers.insert(
        "nodal".to_string(),
        build_json_nodal_entry(ClientConfigFormat::JsonMcpServers, cmd),
    );
    let mut root = Map::new();
    root.insert("mcpServers".to_string(), Value::Object(servers));
    let json_snippet = serde_json::to_string_pretty(&Value::Object(root)).unwrap_or_default();

    let toml_snippet = format_toml_nodal_block(cmd).trim_end().to_string();

    let quote_arg = |s: &str| {
        if s.contains(' ') || s.contains('"') || s.contains('\\') {
            format!("\"{}\"", s.replace('"', "\\\""))
        } else {
            s.to_string()
        }
    };
    let mut parts = vec![quote_arg(&cmd.command)];
    for arg in &cmd.args {
        parts.push(quote_arg(arg));
    }
    let cli_command = parts.join(" ");

    McpManualConfig {
        json_snippet,
        toml_snippet,
        cli_command,
    }
}

pub fn scan_clients_overview(workspace_root: &Path) -> Result<McpOverview, String> {
    let env = HostEnv::system();
    let cmd = resolve_mcp_command(workspace_root);
    build_overview_in(&env, workspace_root, &mcp_settings_path(), &cmd)
}

pub fn connect_client(client_id: &str, workspace_root: &Path) -> Result<McpOverview, String> {
    let env = HostEnv::system();
    let cmd = resolve_mcp_command(workspace_root);
    connect_client_in(client_id, &env, workspace_root, &mcp_settings_path(), &cmd)
}

pub fn disconnect_client(client_id: &str, workspace_root: &Path) -> Result<McpOverview, String> {
    let env = HostEnv::system();
    let cmd = resolve_mcp_command(workspace_root);
    disconnect_client_in(client_id, &env, workspace_root, &mcp_settings_path(), &cmd)
}

pub fn connect_all_detected(workspace_root: &Path) -> Result<McpOverview, String> {
    let env = HostEnv::system();
    let cmd = resolve_mcp_command(workspace_root);
    connect_all_detected_in(&env, workspace_root, &mcp_settings_path(), &cmd)
}

pub fn update_settings(
    settings: McpSettings,
    workspace_root: &Path,
) -> Result<McpOverview, String> {
    let settings_path = mcp_settings_path();
    save_mcp_settings_to(&settings_path, &settings)?;
    let env = HostEnv::system();
    let cmd = resolve_mcp_command(workspace_root);
    build_overview_in(&env, workspace_root, &settings_path, &cmd)
}

pub fn get_manual_config(workspace_root: &Path) -> McpManualConfig {
    let cmd = resolve_mcp_command(workspace_root);
    build_manual_config(&cmd)
}

// ============================================================================
// V3: Per-Canvas Active Pinning (`active-canvas.json`)
// ============================================================================

/// Canonical persisted active/pinned canvas registry shared by Nodal GUI & `nodal-mcp`.
pub fn active_canvas_path() -> PathBuf {
    nodal_config_dir().join("active-canvas.json")
}

pub fn client_display_name(client_id: &str) -> String {
    match client_id.trim() {
        "antigravity" => "Antigravity".to_string(),
        "claude-desktop" => "Claude Desktop".to_string(),
        "claude-code" => "Claude Code".to_string(),
        "cursor" => "Cursor".to_string(),
        "windsurf" => "Windsurf".to_string(),
        "codex-chatgpt" => "OpenAI Codex / ChatGPT".to_string(),
        "vscode-copilot" => "VS Code / Copilot".to_string(),
        "lm-studio" => "LM Studio".to_string(),
        "ollama-local" => "Ollama / Local LLM".to_string(),
        other if !other.is_empty() => other.to_string(),
        _ => "AI Co-Pilot".to_string(),
    }
}

fn load_active_canvas_state(path: &Path) -> ActiveCanvasState {
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<ActiveCanvasState>(&raw).ok())
        .unwrap_or_default()
}

fn save_active_canvas_state(path: &Path, state: &ActiveCanvasState) -> Result<(), String> {
    let json = serde_json::to_string_pretty(state)
        .map_err(|e| format!("Failed to serialize active canvas state: {e}"))?;
    write_string_atomic(path, &(json + "\n"))
}

pub fn pin_canvas_for_client_at(
    client_id: &str,
    canvas_path: &str,
    workspace_root: &Path,
    active_path: &Path,
) -> Result<PinCanvasResult, String> {
    let clean_client_id = client_id.trim();
    if clean_client_id.is_empty() {
        return Err("Client id cannot be empty.".to_string());
    }
    let trimmed_canvas = canvas_path.trim();
    if trimmed_canvas.is_empty() {
        return Err("Canvas path cannot be empty.".to_string());
    }

    let canon_ws = workspace_root
        .canonicalize()
        .unwrap_or_else(|_| workspace_root.to_path_buf());
    let raw_pb = PathBuf::from(trimmed_canvas);
    let abs_pb = if raw_pb.is_absolute() {
        raw_pb.canonicalize().unwrap_or(raw_pb)
    } else {
        let joined = canon_ws.join(trimmed_canvas.replace('\\', "/"));
        joined.canonicalize().unwrap_or(joined)
    };

    let resolved_abs = abs_pb.to_string_lossy().to_string();
    let resolved_rel = compute_rel_path(&canon_ws, &abs_pb).unwrap_or_else(|| {
        abs_pb
            .file_name()
            .and_then(|n| n.to_str())
            .map(String::from)
            .unwrap_or_else(|| trimmed_canvas.replace('\\', "/"))
    });

    let client_name = client_display_name(clean_client_id);
    let pinned_at = now_iso();
    let link = AiCanvasLink {
        client_id: clean_client_id.to_string(),
        client_name: client_name.clone(),
        canvas_path: resolved_abs.clone(),
        canvas_rel_path: resolved_rel.clone(),
        pinned_at: pinned_at.clone(),
    };

    let mut state = load_active_canvas_state(active_path);
    state
        .pinned_links
        .retain(|existing| existing.client_id != clean_client_id);
    state.pinned_links.insert(0, link);
    state.latest_canvas_path = Some(resolved_abs.clone());
    state.latest_client_id = Some(clean_client_id.to_string());
    state.latest_client_name = Some(client_name.clone());
    save_active_canvas_state(active_path, &state)?;

    let handoff_prompt = format!(
        "Use Nodal MCP (`nodal_active`) on my pinned canvas \"{resolved_rel}\" ({resolved_abs})."
    );

    Ok(PinCanvasResult {
        client_id: clean_client_id.to_string(),
        client_name,
        canvas_path: resolved_abs,
        canvas_rel_path: resolved_rel,
        handoff_prompt,
        pinned_at,
    })
}

pub fn get_active_canvas_links_at(active_path: &Path) -> Vec<AiCanvasLink> {
    load_active_canvas_state(active_path).pinned_links
}

pub fn latest_pinned_canvas_path_at(active_path: &Path) -> Option<String> {
    let state = load_active_canvas_state(active_path);
    state
        .latest_canvas_path
        .filter(|s| !s.trim().is_empty())
        .or_else(|| state.pinned_links.first().map(|l| l.canvas_path.clone()))
}

pub fn latest_pinned_client_at(active_path: &Path) -> Option<(String, String)> {
    let state = load_active_canvas_state(active_path);
    if let (Some(id), Some(name)) = (state.latest_client_id, state.latest_client_name) {
        if !id.trim().is_empty() && !name.trim().is_empty() {
            return Some((id, name));
        }
    }
    state
        .pinned_links
        .first()
        .map(|l| (l.client_id.clone(), l.client_name.clone()))
}

pub fn pin_canvas_for_client(
    client_id: &str,
    canvas_path: &str,
    workspace_root: &Path,
) -> Result<PinCanvasResult, String> {
    pin_canvas_for_client_at(client_id, canvas_path, workspace_root, &active_canvas_path())
}

pub fn get_active_canvas_links() -> Vec<AiCanvasLink> {
    get_active_canvas_links_at(&active_canvas_path())
}

pub fn latest_pinned_canvas_path() -> Option<String> {
    latest_pinned_canvas_path_at(&active_canvas_path())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn test_env(root: &Path) -> (HostEnv, PathBuf, PathBuf, ResolvedMcpCommand) {
        let home_dir = root.join("home");
        let config_dir = root.join("config");
        let ws = root.join("workspace");
        let settings_path = root.join("mcp_settings.json");
        fs::create_dir_all(&home_dir).unwrap();
        fs::create_dir_all(&config_dir).unwrap();
        fs::create_dir_all(&ws).unwrap();

        let env = HostEnv {
            home_dir,
            config_dir,
            path_entries: Vec::new(),
        };
        let cmd = ResolvedMcpCommand {
            command: "/opt/nodal/nodal-mcp".to_string(),
            args: vec!["--workspace".to_string(), ws.to_string_lossy().to_string()],
            uses_dedicated_binary: true,
        };
        (env, ws, settings_path, cmd)
    }

    #[test]
    fn json_connect_preserves_existing_servers_creates_backup_and_disconnect_removes_only_nodal() {
        let dir = tempdir().unwrap();
        let (env, ws, settings_path, cmd) = test_env(dir.path());

        // Seed existing Antigravity config with another MCP server + custom top-level key
        let agy_cfg = env
            .home_dir
            .join(".gemini")
            .join("antigravity")
            .join("mcp_config.json");
        fs::create_dir_all(agy_cfg.parent().unwrap()).unwrap();
        let original = r#"{
  "customFlag": true,
  "mcpServers": {
    "roblox-studio": {
      "command": "/usr/local/bin/rbx-mcp",
      "args": ["--port", "3002"]
    }
  }
}
"#;
        fs::write(&agy_cfg, original).unwrap();

        // Connect Nodal
        let overview =
            connect_client_in("antigravity", &env, &ws, &settings_path, &cmd).unwrap();
        let agy = overview
            .clients
            .iter()
            .find(|c| c.id == "antigravity")
            .unwrap();
        assert!(agy.detected);
        assert!(agy.connected);

        // Verify .nodal.bak holds exact original bytes
        let bak_path = PathBuf::from(format!("{}.nodal.bak", agy_cfg.display()));
        assert!(bak_path.is_file());
        assert_eq!(fs::read_to_string(&bak_path).unwrap(), original);

        // Verify existing server & custom top-level key were preserved 100%
        let merged: Value = serde_json::from_str(&fs::read_to_string(&agy_cfg).unwrap()).unwrap();
        assert_eq!(merged["customFlag"], Value::Bool(true));
        assert_eq!(
            merged["mcpServers"]["roblox-studio"]["command"],
            Value::String("/usr/local/bin/rbx-mcp".to_string())
        );
        assert_eq!(
            merged["mcpServers"]["nodal"]["command"],
            Value::String("/opt/nodal/nodal-mcp".to_string())
        );

        // Disconnect removes ONLY nodal
        let after_disc =
            disconnect_client_in("antigravity", &env, &ws, &settings_path, &cmd).unwrap();
        let agy_after = after_disc
            .clients
            .iter()
            .find(|c| c.id == "antigravity")
            .unwrap();
        assert!(!agy_after.connected);

        let cleaned: Value = serde_json::from_str(&fs::read_to_string(&agy_cfg).unwrap()).unwrap();
        assert_eq!(cleaned["customFlag"], Value::Bool(true));
        assert!(cleaned["mcpServers"].get("roblox-studio").is_some());
        assert!(cleaned["mcpServers"].get("nodal").is_none());
    }

    #[test]
    fn vscode_uses_servers_key_and_stdio_type() {
        let dir = tempdir().unwrap();
        let (env, ws, settings_path, cmd) = test_env(dir.path());

        let overview =
            connect_client_in("vscode-copilot", &env, &ws, &settings_path, &cmd).unwrap();
        let vsc = overview
            .clients
            .iter()
            .find(|c| c.id == "vscode-copilot")
            .unwrap();
        assert!(vsc.connected);

        let raw = fs::read_to_string(&vsc.config_path).unwrap();
        let parsed: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(parsed["servers"]["nodal"]["type"], "stdio");
        assert_eq!(parsed["servers"]["nodal"]["command"], "/opt/nodal/nodal-mcp");

        let after =
            disconnect_client_in("vscode-copilot", &env, &ws, &settings_path, &cmd).unwrap();
        assert!(!after
            .clients
            .iter()
            .find(|c| c.id == "vscode-copilot")
            .unwrap()
            .connected);
    }

    #[test]
    fn toml_codex_merge_and_remove_preserves_comments_and_other_servers() {
        let dir = tempdir().unwrap();
        let (env, ws, settings_path, _cmd) = test_env(dir.path());

        let win_like_cmd = ResolvedMcpCommand {
            command: r"C:\Program Files\Nodal\nodal-mcp.exe".to_string(),
            args: vec![
                "--workspace".to_string(),
                r"C:\Users\Dev\Documents\Nodal Workspace".to_string(),
            ],
            uses_dedicated_binary: true,
        };

        let codex_cfg = env.home_dir.join(".codex").join("config.toml");
        fs::create_dir_all(codex_cfg.parent().unwrap()).unwrap();
        let original = r#"# User Codex settings
model = "gpt-5-codex"
approval_policy = "on-request"

[mcp_servers.context7]
command = "npx"
args = ["-y", "@upstash/context7-mcp"]
"#;
        fs::write(&codex_cfg, original).unwrap();

        // Connect
        let connected = connect_client_in(
            "codex-chatgpt",
            &env,
            &ws,
            &settings_path,
            &win_like_cmd,
        )
        .unwrap();
        let codex = connected
            .clients
            .iter()
            .find(|c| c.id == "codex-chatgpt")
            .unwrap();
        assert!(codex.detected);
        assert!(codex.connected);

        let written = fs::read_to_string(&codex_cfg).unwrap();
        assert!(written.contains("# User Codex settings"));
        assert!(written.contains("model = \"gpt-5-codex\""));
        assert!(written.contains("[mcp_servers.context7]"));
        assert!(written.contains("[mcp_servers.nodal]"));
        assert!(written.contains(r#"command = "C:\\Program Files\\Nodal\\nodal-mcp.exe""#));

        // Re-connecting updates in-place without duplicating sections
        let _ = connect_client_in(
            "codex-chatgpt",
            &env,
            &ws,
            &settings_path,
            &win_like_cmd,
        )
        .unwrap();
        let written_twice = fs::read_to_string(&codex_cfg).unwrap();
        assert_eq!(written_twice.matches("[mcp_servers.nodal]").count(), 1);

        // Disconnect removes ONLY [mcp_servers.nodal]
        let disconnected = disconnect_client_in(
            "codex-chatgpt",
            &env,
            &ws,
            &settings_path,
            &win_like_cmd,
        )
        .unwrap();
        assert!(!disconnected
            .clients
            .iter()
            .find(|c| c.id == "codex-chatgpt")
            .unwrap()
            .connected);

        let after_remove = fs::read_to_string(&codex_cfg).unwrap();
        assert!(!after_remove.contains("[mcp_servers.nodal]"));
        assert!(after_remove.contains("# User Codex settings"));
        assert!(after_remove.contains("[mcp_servers.context7]"));
        assert!(after_remove.contains("args = [\"-y\", \"@upstash/context7-mcp\"]"));
    }

    #[test]
    fn connect_all_detected_only_connects_present_clients() {
        let dir = tempdir().unwrap();
        let (env, ws, settings_path, cmd) = test_env(dir.path());

        // Simulate Cursor + Claude Desktop installed on machine
        fs::create_dir_all(env.home_dir.join(".cursor")).unwrap();
        fs::create_dir_all(env.config_dir.join("Claude")).unwrap();

        let overview = connect_all_detected_in(&env, &ws, &settings_path, &cmd).unwrap();
        let cursor = overview.clients.iter().find(|c| c.id == "cursor").unwrap();
        let claude = overview
            .clients
            .iter()
            .find(|c| c.id == "claude-desktop")
            .unwrap();
        let windsurf = overview
            .clients
            .iter()
            .find(|c| c.id == "windsurf")
            .unwrap();

        assert!(cursor.detected && cursor.connected);
        assert!(claude.detected && claude.connected);
        assert!(!windsurf.detected && !windsurf.connected);
    }

    #[test]
    fn resolves_sibling_nodal_mcp_or_falls_back_to_mcp_flag() {
        let dir = tempdir().unwrap();
        let bin_dir = dir.path().join("bin");
        fs::create_dir_all(&bin_dir).unwrap();
        let ws = dir.path().join("ws");
        fs::create_dir_all(&ws).unwrap();

        let main_exe = bin_dir.join(if cfg!(target_os = "windows") {
            "nodal.exe"
        } else {
            "nodal"
        });
        fs::write(&main_exe, b"bin").unwrap();

        // Without sibling nodal-mcp -> falls back to `--mcp`
        let fallback = resolve_mcp_command_with(&ws, Some(&main_exe), &[]);
        assert!(!fallback.uses_dedicated_binary);
        assert_eq!(fallback.args[0], "--mcp");
        assert_eq!(fallback.args[1], "--workspace");

        // With sibling nodal-mcp -> uses dedicated binary directly
        let mcp_exe = bin_dir.join(if cfg!(target_os = "windows") {
            "nodal-mcp.exe"
        } else {
            "nodal-mcp"
        });
        fs::write(&mcp_exe, b"bin").unwrap();

        let dedicated = resolve_mcp_command_with(&ws, Some(&main_exe), &[]);
        assert!(dedicated.uses_dedicated_binary);
        assert_eq!(dedicated.args[0], "--workspace");
        assert!(dedicated.command.ends_with("nodal-mcp") || dedicated.command.ends_with("nodal-mcp.exe"));
    }

    #[test]
    fn corrupted_json_is_never_overwritten_and_manual_config_is_valid() {
        let dir = tempdir().unwrap();
        let (env, ws, settings_path, cmd) = test_env(dir.path());

        let cursor_cfg = env.home_dir.join(".cursor").join("mcp.json");
        fs::create_dir_all(cursor_cfg.parent().unwrap()).unwrap();
        let broken = "{ invalid json, ]";
        fs::write(&cursor_cfg, broken).unwrap();

        let err = connect_client_in("cursor", &env, &ws, &settings_path, &cmd).unwrap_err();
        assert!(err.contains("not valid JSON"));
        assert_eq!(fs::read_to_string(&cursor_cfg).unwrap(), broken);

        let manual = build_manual_config(&cmd);
        let parsed: Value = serde_json::from_str(&manual.json_snippet).unwrap();
        assert_eq!(parsed["mcpServers"]["nodal"]["command"], "/opt/nodal/nodal-mcp");
        assert!(manual.toml_snippet.contains("[mcp_servers.nodal]"));
        assert!(manual.cli_command.contains("--workspace"));
    }

    #[test]
    fn pins_active_canvas_per_client_and_persists_latest() {
        let dir = tempdir().unwrap();
        let ws = dir.path().join("workspace");
        let sub = ws.join("Creator Bookmarks");
        fs::create_dir_all(&sub).unwrap();
        let canvas_a = sub.join("Twitter Vector Artists.nodal");
        let canvas_b = ws.join("Game Loop.nodal");
        fs::write(&canvas_a, b"stub").unwrap();
        fs::write(&canvas_b, b"stub").unwrap();

        let active_path = dir.path().join("active-canvas.json");

        let res1 = pin_canvas_for_client_at(
            "antigravity",
            &canvas_a.to_string_lossy(),
            &ws,
            &active_path,
        )
        .unwrap();
        assert_eq!(res1.client_id, "antigravity");
        assert_eq!(res1.client_name, "Antigravity");
        assert_eq!(
            res1.canvas_rel_path,
            "Creator Bookmarks/Twitter Vector Artists.nodal"
        );
        assert!(res1.handoff_prompt.contains("nodal_active"));
        assert!(res1.handoff_prompt.contains(&res1.canvas_path));

        // Pin second client via relative path
        let res2 = pin_canvas_for_client_at("cursor", "Game Loop.nodal", &ws, &active_path).unwrap();
        assert_eq!(res2.client_name, "Cursor");
        assert_eq!(res2.canvas_rel_path, "Game Loop.nodal");

        // Re-pin antigravity to canvas_b -> deduplicates antigravity link cleanly
        let res3 =
            pin_canvas_for_client_at("antigravity", "Game Loop.nodal", &ws, &active_path).unwrap();
        let links = get_active_canvas_links_at(&active_path);
        assert_eq!(links.len(), 2);
        assert_eq!(links[0].client_id, "antigravity");
        assert_eq!(links[0].canvas_rel_path, "Game Loop.nodal");
        assert_eq!(
            latest_pinned_canvas_path_at(&active_path).as_deref(),
            Some(res3.canvas_path.as_str())
        );
    }
}
