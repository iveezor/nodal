use crate::nodal_format::{
    read_nodal_file, read_nodal_summary, write_nodal_file_atomic, CanvasTemplateId, NodalAssetMap,
    NodalDocument,
};
use crate::starter_data::{create_template_document, now_iso, seed_starter_workspace};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use uuid::Uuid;

pub const NODAL_EXTENSION: &str = "nodal";
const MAX_RECENT_FILES: usize = 16;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedCanvas {
    pub path: String,
    pub rel_path: Option<String>,
    pub document: NodalDocument,
    pub assets: NodalAssetMap,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum WorkspaceNodeKind {
    Folder,
    File,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceNode {
    pub kind: WorkspaceNodeKind,
    pub name: String,
    pub rel_path: String,
    pub abs_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub node_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub children: Option<Vec<WorkspaceNode>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentFileEntry {
    pub name: String,
    pub rel_path: Option<String>,
    pub abs_path: String,
    pub folder_label: String,
    pub updated_at: String,
    pub node_count: usize,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceTree {
    pub root_path: String,
    pub entries: Vec<WorkspaceNode>,
    pub recent_files: Vec<RecentFileEntry>,
    pub pending_open_file: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveCanvasResult {
    pub path: String,
    pub updated_at: String,
    pub byte_size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameEntryResult {
    pub old_path: String,
    pub new_path: String,
    pub new_rel_path: String,
    pub tree: WorkspaceTree,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveEntryResult {
    pub old_path: String,
    pub new_path: String,
    pub new_rel_path: String,
    pub tree: WorkspaceTree,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCanvasResult {
    pub canvas: LoadedCanvas,
    pub tree: WorkspaceTree,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportCanvasResult {
    pub exported_path: String,
    pub byte_size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppConfig {
    workspace_root: PathBuf,
    #[serde(default)]
    recent_files: Vec<String>,
    #[serde(default)]
    seeded_roots: Vec<String>,
}

pub struct WorkspaceManager {
    config_path: PathBuf,
    default_workspace_override: Option<PathBuf>,
}

impl WorkspaceManager {
    pub fn default_desktop() -> Self {
        let config_base = dirs::config_dir()
            .or_else(dirs::data_local_dir)
            .or_else(dirs::home_dir)
            .unwrap_or_else(std::env::temp_dir);
        Self {
            config_path: config_base.join("app.nodal.desktop").join("config.json"),
            default_workspace_override: None,
        }
    }

    #[cfg(test)]
    pub fn with_paths(config_path: PathBuf, default_workspace: PathBuf) -> Self {
        Self {
            config_path,
            default_workspace_override: Some(default_workspace),
        }
    }

    fn default_workspace_root(&self) -> PathBuf {
        if let Some(override_root) = &self.default_workspace_override {
            return override_root.clone();
        }
        dirs::document_dir()
            .or_else(dirs::data_local_dir)
            .or_else(dirs::home_dir)
            .unwrap_or_else(std::env::temp_dir)
            .join("Nodal Workspace")
    }

    fn load_config(&self) -> AppConfig {
        if let Ok(raw) = fs::read_to_string(&self.config_path) {
            if let Ok(mut cfg) = serde_json::from_str::<AppConfig>(&raw) {
                if cfg.workspace_root.as_os_str().is_empty() {
                    cfg.workspace_root = self.default_workspace_root();
                }
                return cfg;
            }
        }
        AppConfig {
            workspace_root: self.default_workspace_root(),
            recent_files: Vec::new(),
            seeded_roots: Vec::new(),
        }
    }

    fn save_config(&self, config: &AppConfig) -> Result<(), String> {
        if let Some(parent) = self.config_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create config directory: {e}"))?;
        }
        let json = serde_json::to_vec_pretty(config)
            .map_err(|e| format!("Failed to serialize Nodal config: {e}"))?;
        let tmp_path = self
            .config_path
            .with_extension(format!("json.{}.tmp", Uuid::new_v4().simple()));
        let write_res = (|| -> Result<(), String> {
            let mut f = File::create(&tmp_path)
                .map_err(|e| format!("Failed to write temp config: {e}"))?;
            f.write_all(&json)
                .map_err(|e| format!("Failed to write config JSON: {e}"))?;
            f.sync_all()
                .map_err(|e| format!("Failed to flush config JSON: {e}"))?;
            Ok(())
        })();
        if let Err(err) = write_res {
            let _ = fs::remove_file(&tmp_path);
            return Err(err);
        }
        if let Err(err) = fs::rename(&tmp_path, &self.config_path) {
            // An unsuccessful replacement must leave the original intact.
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("Failed to persist Nodal config: {err}"));
        }
        Ok(())
    }

    fn ensure_workspace_ready(&self, config: &mut AppConfig) -> Result<PathBuf, String> {
        let root = config.workspace_root.clone();
        fs::create_dir_all(&root).map_err(|e| {
            format!(
                "Failed to initialize workspace directory {}: {e}",
                root.display()
            )
        })?;
        let canon_root = root.canonicalize().unwrap_or(root);
        let root_key = path_to_string(&canon_root);

        // Auto-seed starter canvases on first launch when workspace is empty.
        let already_seeded = config.seeded_roots.iter().any(|r| r == &root_key);
        if !already_seeded && is_directory_effectively_empty(&canon_root)? {
            let seeded = seed_starter_workspace(&canon_root)?;
            config.seeded_roots.push(root_key);
            for path in seeded.into_iter().rev() {
                touch_recent(&mut config.recent_files, &path);
            }
            let _ = self.save_config(config);
        } else if !already_seeded {
            config.seeded_roots.push(root_key);
            let _ = self.save_config(config);
        }

        Ok(canon_root)
    }

    pub fn active_workspace_root(&self) -> Result<PathBuf, String> {
        let mut config = self.load_config();
        self.ensure_workspace_ready(&mut config)
    }

    pub fn get_workspace_tree(
        &self,
        pending_open_file: Option<String>,
    ) -> Result<WorkspaceTree, String> {
        let mut config = self.load_config();
        let root = self.ensure_workspace_ready(&mut config)?;
        build_workspace_tree(&root, &config, pending_open_file)
    }

    pub fn set_workspace_root(
        &self,
        root_path: String,
        pending_open_file: Option<String>,
    ) -> Result<WorkspaceTree, String> {
        let trimmed = root_path.trim();
        if trimmed.is_empty() {
            return Err("Workspace folder path cannot be empty.".to_string());
        }
        let target = PathBuf::from(trimmed);
        fs::create_dir_all(&target).map_err(|e| {
            format!(
                "Cannot create or open workspace folder {}: {e}",
                target.display()
            )
        })?;
        if !target.is_dir() {
            return Err(format!(
                "Selected workspace path is not a folder: {}",
                target.display()
            ));
        }
        let canon = target.canonicalize().unwrap_or(target);

        let mut config = self.load_config();
        config.workspace_root = canon;
        self.save_config(&config)?;

        let root = self.ensure_workspace_ready(&mut config)?;
        build_workspace_tree(&root, &config, pending_open_file)
    }

    pub fn create_folder(
        &self,
        parent_rel_path: String,
        name: String,
        pending_open_file: Option<String>,
    ) -> Result<WorkspaceTree, String> {
        let mut config = self.load_config();
        let root = self.ensure_workspace_ready(&mut config)?;
        let safe_name = validate_single_name(&name)?;
        let (parent_abs, _) = resolve_within_workspace(&root, &parent_rel_path, false)?;
        let new_folder = parent_abs.join(&safe_name);
        verify_ancestor_within_root(&root, &new_folder)?;
        fs::create_dir_all(&new_folder)
            .map_err(|e| format!("Failed to create folder '{safe_name}': {e}"))?;
        build_workspace_tree(&root, &config, pending_open_file)
    }

    pub fn rename_entry(
        &self,
        rel_path: String,
        new_name: String,
        pending_open_file: Option<String>,
    ) -> Result<RenameEntryResult, String> {
        let mut config = self.load_config();
        let root = self.ensure_workspace_ready(&mut config)?;

        let (old_abs, clean_old_rel) = resolve_within_workspace(&root, &rel_path, true)?;
        if clean_old_rel.is_empty() {
            return Err("Cannot rename the workspace root folder.".to_string());
        }

        let is_file = old_abs.is_file();
        let raw_safe = validate_single_name(&new_name)?;
        let final_name = if is_file {
            ensure_nodal_extension(&raw_safe)
        } else {
            raw_safe
        };

        let parent_dir = old_abs
            .parent()
            .ok_or_else(|| "Entry has no parent folder.".to_string())?;
        let new_abs = parent_dir.join(&final_name);
        verify_ancestor_within_root(&root, &new_abs)?;

        let new_rel = compute_rel_path(&root, &new_abs)
            .ok_or_else(|| "Renamed target escapes workspace root.".to_string())?;

        if new_abs != old_abs && new_abs.exists() {
            return Err(format!("An entry named '{final_name}' already exists here."));
        }

        if new_abs != old_abs {
            fs::rename(&old_abs, &new_abs)
                .map_err(|e| format!("Failed to rename '{}': {e}", clean_old_rel))?;
        }

        // Sync embedded document title if renaming a .nodal canvas
        if is_file && is_nodal_path(&new_abs) {
            if let Ok(mut decoded) = read_nodal_file(&new_abs) {
                decoded.document.title = strip_nodal_extension(&final_name).to_string();
                decoded.document.updated_at = now_iso();
                let _ = write_nodal_file_atomic(&new_abs, &decoded.document, &decoded.assets);
            }
        }

        rewrite_recent_paths(&mut config.recent_files, &old_abs, &new_abs);
        let _ = self.save_config(&config);

        let tree = build_workspace_tree(&root, &config, pending_open_file)?;
        Ok(RenameEntryResult {
            old_path: path_to_string(&old_abs),
            new_path: path_to_string(&new_abs),
            new_rel_path: new_rel,
            tree,
        })
    }

    pub fn delete_entry(
        &self,
        rel_path: String,
        pending_open_file: Option<String>,
    ) -> Result<WorkspaceTree, String> {
        let mut config = self.load_config();
        let root = self.ensure_workspace_ready(&mut config)?;

        let (target_abs, clean_rel) = resolve_within_workspace(&root, &rel_path, true)?;
        if clean_rel.is_empty() {
            return Err("Cannot delete the workspace root folder.".to_string());
        }

        if target_abs.is_dir() {
            check_deletable_folder(&target_abs)?;
            fs::remove_dir_all(&target_abs)
                .map_err(|e| format!("Failed to delete folder '{}': {e}", clean_rel))?;
        } else if !is_nodal_path(&target_abs) {
            return Err("Only .nodal canvases can be deleted.".into());
        } else {
            fs::remove_file(&target_abs)
                .map_err(|e| format!("Failed to delete file '{}': {e}", clean_rel))?;
        }

        prune_recent_paths(&mut config.recent_files, &target_abs);
        let _ = self.save_config(&config);

        build_workspace_tree(&root, &config, pending_open_file)
    }

    pub fn move_entry(
        &self,
        source_rel_path: String,
        target_folder_rel_path: String,
        pending_open_file: Option<String>,
    ) -> Result<MoveEntryResult, String> {
        let mut config = self.load_config();
        let root = self.ensure_workspace_ready(&mut config)?;

        let (source_abs, clean_source_rel) =
            resolve_within_workspace(&root, &source_rel_path, true)?;
        if clean_source_rel.is_empty() {
            return Err("Cannot move the workspace root folder.".to_string());
        }

        let (target_dir_abs, clean_target_rel) =
            resolve_within_workspace(&root, &target_folder_rel_path, false)?;

        // Prevent moving a folder into itself or a descendant folder
        if source_abs.is_dir()
            && (clean_target_rel == clean_source_rel
                || clean_target_rel.starts_with(&format!("{clean_source_rel}/")))
        {
            return Err("Cannot move a folder into itself or one of its subfolders.".to_string());
        }

        fs::create_dir_all(&target_dir_abs)
            .map_err(|e| format!("Failed to prepare destination folder: {e}"))?;
        if !target_dir_abs.is_dir() {
            return Err("Destination path is not a folder.".to_string());
        }

        let file_name = source_abs
            .file_name()
            .ok_or_else(|| "Invalid source entry name.".to_string())?;
        let dest_abs = target_dir_abs.join(file_name);
        verify_ancestor_within_root(&root, &dest_abs)?;

        let new_rel = compute_rel_path(&root, &dest_abs)
            .ok_or_else(|| "Moved target escapes workspace root.".to_string())?;

        if dest_abs == source_abs {
            let tree = build_workspace_tree(&root, &config, pending_open_file)?;
            let same = path_to_string(&source_abs);
            return Ok(MoveEntryResult {
                old_path: same.clone(),
                new_path: same,
                new_rel_path: clean_source_rel,
                tree,
            });
        }

        if dest_abs.exists() {
            return Err(format!(
                "An entry named '{}' already exists in the destination folder.",
                file_name.to_string_lossy()
            ));
        }

        fs::rename(&source_abs, &dest_abs)
            .map_err(|e| format!("Failed to move '{}': {e}", clean_source_rel))?;

        rewrite_recent_paths(&mut config.recent_files, &source_abs, &dest_abs);
        let _ = self.save_config(&config);

        let tree = build_workspace_tree(&root, &config, pending_open_file)?;
        Ok(MoveEntryResult {
            old_path: path_to_string(&source_abs),
            new_path: path_to_string(&dest_abs),
            new_rel_path: new_rel,
            tree,
        })
    }

    pub fn create_canvas(
        &self,
        parent_rel_path: String,
        name: String,
        template: Option<CanvasTemplateId>,
        pending_open_file: Option<String>,
    ) -> Result<CreateCanvasResult, String> {
        let mut config = self.load_config();
        let root = self.ensure_workspace_ready(&mut config)?;

        let (parent_abs, _) = resolve_within_workspace(&root, &parent_rel_path, false)?;
        fs::create_dir_all(&parent_abs)
            .map_err(|e| format!("Failed to prepare parent folder: {e}"))?;

        let raw_name = if name.trim().is_empty() {
            "Untitled".to_string()
        } else {
            validate_single_name(&name)?
        };
        let base_file_name = ensure_nodal_extension(&raw_name);
        let (target_abs, final_file_name) = unique_canvas_path(&parent_abs, &base_file_name);
        verify_ancestor_within_root(&root, &target_abs)?;

        let title = strip_nodal_extension(&final_file_name);
        let (document, assets) =
            create_template_document(title, template.unwrap_or(CanvasTemplateId::Blank));

        write_nodal_file_atomic(&target_abs, &document, &assets)?;
        touch_recent(&mut config.recent_files, &target_abs);
        let _ = self.save_config(&config);

        let rel_path = compute_rel_path(&root, &target_abs);
        let tree = build_workspace_tree(&root, &config, pending_open_file)?;

        Ok(CreateCanvasResult {
            canvas: LoadedCanvas {
                path: path_to_string(&target_abs),
                rel_path,
                document,
                assets,
            },
            tree,
        })
    }

    /// Home may preview workspace files and explicitly opened external recents.
    /// Do not seed the workspace or change the recent file order during a read.
    pub(crate) fn preview_path(&self, path: &str) -> Result<PathBuf, String> {
        let config = self.load_config();
        let resolved = resolve_canvas_path(&config.workspace_root, path, true)?;
        if !is_nodal_path(&resolved)
            || (compute_rel_path(&config.workspace_root, &resolved).is_none()
                && !config.recent_files.contains(&path_to_string(&resolved)))
        {
            return Err("Preview unavailable for this file.".into());
        }
        Ok(resolved)
    }

    pub fn open_canvas(&self, path: String) -> Result<LoadedCanvas, String> {
        let mut config = self.load_config();
        let root = self.ensure_workspace_ready(&mut config)?;
        let resolved = resolve_canvas_path(&root, &path, true)?;

        if !is_nodal_path(&resolved) {
            return Err(format!(
                "Unsupported file extension: expected a .nodal canvas file ({}).",
                resolved.display()
            ));
        }

        let decoded = read_nodal_file(&resolved)?;
        let rel_path = compute_rel_path(&root, &resolved);

        touch_recent(&mut config.recent_files, &resolved);
        let _ = self.save_config(&config);

        Ok(LoadedCanvas {
            path: path_to_string(&resolved),
            rel_path,
            document: decoded.document,
            assets: decoded.assets,
        })
    }

    pub fn save_canvas(
        &self,
        path: String,
        mut document: NodalDocument,
        assets: NodalAssetMap,
    ) -> Result<SaveCanvasResult, String> {
        let mut config = self.load_config();
        let root = self.ensure_workspace_ready(&mut config)?;
        let resolved = resolve_canvas_path(&root, &path, false)?;

        if !is_nodal_path(&resolved) {
            return Err(format!(
                "Canvas files must use the .nodal extension ({}).",
                resolved.display()
            ));
        }

        document.updated_at = now_iso();
        let byte_size = write_nodal_file_atomic(&resolved, &document, &assets)?;
        touch_recent(&mut config.recent_files, &resolved);
        let _ = self.save_config(&config);

        Ok(SaveCanvasResult {
            path: path_to_string(&resolved),
            updated_at: document.updated_at,
            byte_size,
        })
    }

    pub fn export_canvas_copy(
        &self,
        source_path: String,
        dest_path: String,
        document: Option<NodalDocument>,
        assets: Option<NodalAssetMap>,
    ) -> Result<ExportCanvasResult, String> {
        let mut config = self.load_config();
        let root = self.ensure_workspace_ready(&mut config)?;

        let trimmed_dest = dest_path.trim();
        if trimmed_dest.is_empty() {
            return Err("Export destination path cannot be empty.".to_string());
        }
        let mut dest = PathBuf::from(trimmed_dest);
        if !is_nodal_path(&dest) {
            let name = dest
                .file_name()
                .and_then(|n| n.to_str())
                .map(ensure_nodal_extension)
                .unwrap_or_else(|| "canvas.nodal".to_string());
            dest.set_file_name(name);
        }

        let (doc_to_write, assets_to_write) = match document {
            Some(doc) => (doc, assets.unwrap_or_default()),
            None => {
                let source = resolve_canvas_path(&root, &source_path, true)?;
                let decoded = read_nodal_file(&source)?;
                (decoded.document, decoded.assets)
            }
        };

        let byte_size = write_nodal_file_atomic(&dest, &doc_to_write, &assets_to_write)?;
        Ok(ExportCanvasResult {
            exported_path: path_to_string(&dest),
            byte_size,
        })
    }

    pub fn import_canvas_file(
        &self,
        source_path: String,
        target_folder_rel_path: Option<String>,
        pending_open_file: Option<String>,
    ) -> Result<CreateCanvasResult, String> {
        let source = PathBuf::from(source_path.trim());
        if !source.is_file() {
            return Err(format!(
                "Cannot import .nodal file: not found at {}",
                source.display()
            ));
        }
        let decoded = read_nodal_file(&source)?;
        self.import_decoded(&source, decoded, target_folder_rel_path, pending_open_file)
    }

    pub(crate) fn import_decoded(
        &self,
        source: &Path,
        mut decoded: crate::nodal_format::DecodedNodalFile,
        target_folder_rel_path: Option<String>,
        pending_open_file: Option<String>,
    ) -> Result<CreateCanvasResult, String> {
        let mut config = self.load_config();
        let root = self.ensure_workspace_ready(&mut config)?;
        let target_rel = target_folder_rel_path.unwrap_or_default();
        let (target_dir_abs, _) = resolve_within_workspace(&root, &target_rel, false)?;
        fs::create_dir_all(&target_dir_abs)
            .map_err(|e| format!("Failed to prepare import target folder: {e}"))?;

        let raw_stem = source
            .file_name()
            .and_then(|n| n.to_str())
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| decoded.document.title.clone());
        let safe_base = sanitize_filename_fallback(&raw_stem);
        let base_file_name = ensure_nodal_extension(&safe_base);

        let (dest_abs, final_file_name) = unique_canvas_path(&target_dir_abs, &base_file_name);
        verify_ancestor_within_root(&root, &dest_abs)?;

        decoded.document.title = strip_nodal_extension(&final_file_name).to_string();
        decoded.document.updated_at = now_iso();

        write_nodal_file_atomic(&dest_abs, &decoded.document, &decoded.assets)?;
        touch_recent(&mut config.recent_files, &dest_abs);
        let _ = self.save_config(&config);

        let rel_path = compute_rel_path(&root, &dest_abs);
        let tree = build_workspace_tree(&root, &config, pending_open_file)?;

        Ok(CreateCanvasResult {
            canvas: LoadedCanvas {
                path: path_to_string(&dest_abs),
                rel_path,
                document: decoded.document,
                assets: decoded.assets,
            },
            tree,
        })
    }
}

fn build_workspace_tree(
    root: &Path,
    config: &AppConfig,
    pending_open_file: Option<String>,
) -> Result<WorkspaceTree, String> {
    let mut flat_files: Vec<RecentFileEntry> = Vec::new();
    let entries = scan_directory(root, root, &mut flat_files)?;

    let mut recent_files: Vec<RecentFileEntry> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    for stored_path in &config.recent_files {
        let pb = PathBuf::from(stored_path);
        if !pb.is_file() || !is_nodal_path(&pb) {
            continue;
        }
        let canon = pb.canonicalize().unwrap_or(pb);
        let abs_str = path_to_string(&canon);
        if !seen.insert(abs_str.clone()) {
            continue;
        }
        if let Some(entry) = build_recent_entry(root, &canon) {
            recent_files.push(entry);
        }
        if recent_files.len() >= 12 {
            break;
        }
    }

    // Supplement with workspace canvases sorted by updatedAt descending
    flat_files.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    for item in flat_files {
        if recent_files.len() >= 12 {
            break;
        }
        if seen.insert(item.abs_path.clone()) {
            recent_files.push(item);
        }
    }

    Ok(WorkspaceTree {
        root_path: path_to_string(root),
        entries,
        recent_files,
        pending_open_file,
    })
}

// The sidebar hides dotfiles, links and non-canvas files. Never erase those
// as a side effect of deleting a visible folder.
fn check_deletable_folder(dir: &Path) -> Result<(), String> {
    for item in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let item = item.map_err(|e| e.to_string())?;
        let kind = item.file_type().map_err(|e| e.to_string())?;
        if item.file_name().to_string_lossy().starts_with('.')
            || !(kind.is_dir() || (kind.is_file() && is_nodal_path(&item.path())))
        {
            return Err("This folder contains files hidden from Nodal. Move them in your file manager before deleting it.".into());
        }
        if kind.is_dir() {
            check_deletable_folder(&item.path())?;
        }
    }
    Ok(())
}

fn scan_directory(
    root: &Path,
    dir: &Path,
    flat_files: &mut Vec<RecentFileEntry>,
) -> Result<Vec<WorkspaceNode>, String> {
    let read_dir = fs::read_dir(dir)
        .map_err(|e| format!("Failed to read workspace folder {}: {e}", dir.display()))?;

    let mut folders = Vec::new();
    let mut files = Vec::new();

    for entry in read_dir.flatten() {
        let file_name = entry.file_name();
        let name = file_name.to_string_lossy().to_string();
        // Skip hidden dotfiles and atomic write temp files
        if name.starts_with('.') {
            continue;
        }
        let path = entry.path();
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        // A workspace link can point back to an ancestor or alias another item.
        if file_type.is_symlink() {
            continue;
        }

        let Some(rel_path) = compute_rel_path(root, &path) else {
            continue;
        };
        let abs_path = path_to_string(&path);

        if path.is_dir() {
            let children = scan_directory(root, &path, flat_files)?;
            folders.push(WorkspaceNode {
                kind: WorkspaceNodeKind::Folder,
                name,
                rel_path,
                abs_path,
                updated_at: None,
                node_count: None,
                tags: None,
                children: Some(children),
            });
        } else if path.is_file() && is_nodal_path(&path) {
            let (updated_at, node_count, tags) = match read_nodal_summary(&path) {
                Ok(summary) => (summary.updated_at, summary.node_count, summary.tags),
                Err(_) => (file_modified_iso(&path), 0, Vec::new()),
            };
            let folder_label = folder_label_for_rel(&rel_path);
            flat_files.push(RecentFileEntry {
                name: name.clone(),
                rel_path: Some(rel_path.clone()),
                abs_path: abs_path.clone(),
                folder_label,
                updated_at: updated_at.clone(),
                node_count,
                tags: tags.clone(),
            });
            files.push(WorkspaceNode {
                kind: WorkspaceNodeKind::File,
                name,
                rel_path,
                abs_path,
                updated_at: Some(updated_at),
                node_count: Some(node_count),
                tags: Some(tags),
                children: None,
            });
        }
    }

    folders.sort_by_key(|a| a.name.to_lowercase());
    files.sort_by_key(|a| a.name.to_lowercase());
    folders.extend(files);
    Ok(folders)
}

fn build_recent_entry(root: &Path, abs_path: &Path) -> Option<RecentFileEntry> {
    let name = abs_path.file_name()?.to_string_lossy().to_string();
    let rel_path = compute_rel_path(root, abs_path);
    let folder_label = match &rel_path {
        Some(rel) => folder_label_for_rel(rel),
        None => abs_path
            .parent()
            .and_then(|p| p.file_name())
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "External".to_string()),
    };
    let (updated_at, node_count, tags) = match read_nodal_summary(abs_path) {
        Ok(summary) => (summary.updated_at, summary.node_count, summary.tags),
        Err(_) => (file_modified_iso(abs_path), 0, Vec::new()),
    };
    Some(RecentFileEntry {
        name,
        rel_path,
        abs_path: path_to_string(abs_path),
        folder_label,
        updated_at,
        node_count,
        tags,
    })
}

fn folder_label_for_rel(rel_path: &str) -> String {
    match rel_path.rsplit_once('/') {
        Some((parent, _)) if !parent.is_empty() => parent.to_string(),
        _ => "Workspace Root".to_string(),
    }
}

fn file_modified_iso(path: &Path) -> String {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .map(crate::starter_data::timestamp_iso)
        .unwrap_or_else(|_| now_iso())
}

fn is_directory_effectively_empty(dir: &Path) -> Result<bool, String> {
    let entries = fs::read_dir(dir)
        .map_err(|e| format!("Failed to inspect directory {}: {e}", dir.display()))?;
    for entry in entries.flatten() {
        let name = entry.file_name();
        if !name.to_string_lossy().starts_with('.') {
            return Ok(false);
        }
    }
    Ok(true)
}

pub fn validate_single_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Name cannot be empty.".to_string());
    }
    if trimmed == "." || trimmed == ".." {
        return Err("Name cannot be '.' or '..'.".to_string());
    }
    if trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains('\0') {
        return Err("Name cannot contain path separators.".to_string());
    }
    const FORBIDDEN: &[char] = &['<', '>', ':', '"', '|', '?', '*'];
    if trimmed.chars().any(|c| c.is_control() || FORBIDDEN.contains(&c)) {
        return Err("Name contains invalid filename characters.".to_string());
    }
    Ok(trimmed.to_string())
}

fn sanitize_filename_fallback(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| match c {
            '/' | '\\' | '<' | '>' | ':' | '"' | '|' | '?' | '*' | '\0' => '-',
            c if c.is_control() => '-',
            c => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        "Imported Canvas".to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn ensure_nodal_extension(name: &str) -> String {
    let trimmed = name.trim();
    if trimmed.to_ascii_lowercase().ends_with(".nodal") {
        trimmed.to_string()
    } else {
        format!("{trimmed}.nodal")
    }
}

pub fn strip_nodal_extension(name: &str) -> &str {
    if name.len() >= 6 && name[name.len() - 6..].eq_ignore_ascii_case(".nodal") {
        &name[..name.len() - 6]
    } else {
        name
    }
}

pub fn is_nodal_path(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case(NODAL_EXTENSION))
        .unwrap_or(false)
}

fn unique_canvas_path(dir: &Path, base_file_name: &str) -> (PathBuf, String) {
    let candidate = dir.join(base_file_name);
    if !candidate.exists() {
        return (candidate, base_file_name.to_string());
    }
    let stem = strip_nodal_extension(base_file_name);
    for idx in 2..10_000 {
        let next_name = format!("{stem} {idx}.nodal");
        let next_path = dir.join(&next_name);
        if !next_path.exists() {
            return (next_path, next_name);
        }
    }
    let fallback = format!("{stem}-{}.nodal", &Uuid::new_v4().simple().to_string()[..6]);
    (dir.join(&fallback), fallback)
}

/// Strictly resolves a workspace-relative path and guarantees it stays inside `root`
/// (rejecting `..`, absolute paths, Windows drive prefixes, NUL bytes, and symlink escapes).
pub fn resolve_within_workspace(
    root: &Path,
    rel_path: &str,
    must_exist: bool,
) -> Result<(PathBuf, String), String> {
    let canon_root = root
        .canonicalize()
        .map_err(|e| format!("Workspace root is inaccessible: {e}"))?;

    let trimmed = rel_path.trim();
    if trimmed.is_empty() {
        return Ok((canon_root, String::new()));
    }

    if trimmed.contains('\0') {
        return Err("Invalid path: NUL byte is not allowed.".to_string());
    }
    if trimmed.starts_with('/') || trimmed.starts_with('\\') || Path::new(trimmed).is_absolute() {
        return Err("Path traversal rejected: absolute paths are not allowed here.".to_string());
    }

    let normalized_slashes = trimmed.replace('\\', "/");
    let mut segments: Vec<String> = Vec::new();
    for component in Path::new(&normalized_slashes).components() {
        match component {
            Component::Normal(seg) => {
                let s = seg.to_string_lossy().to_string();
                if s.is_empty() {
                    continue;
                }
                // Guard against Windows drive prefixes passed on POSIX like "C:"
                if segments.is_empty() && s.len() >= 2 && s.as_bytes()[1] == b':' {
                    return Err("Path traversal rejected: drive prefixes are not allowed.".to_string());
                }
                segments.push(s);
            }
            Component::CurDir => {}
            Component::ParentDir => {
                return Err("Path traversal ('..') is not allowed.".to_string());
            }
            Component::RootDir | Component::Prefix(_) => {
                return Err("Path traversal rejected: rooted paths are not allowed.".to_string());
            }
        }
    }

    let mut target = canon_root.clone();
    for seg in &segments {
        target.push(seg);
        if target.is_symlink() {
            return Err("Workspace operations do not follow symbolic links.".into());
        }
    }

    if must_exist {
        if !target.exists() {
            return Err(format!("Entry not found: {}", segments.join("/")));
        }
        let canon_target = target
            .canonicalize()
            .map_err(|e| format!("Failed to resolve entry path: {e}"))?;
        if !canon_target.starts_with(&canon_root) {
            return Err("Path traversal rejected: symlink escapes workspace root.".to_string());
        }
        return Ok((canon_target, segments.join("/")));
    }

    verify_ancestor_within_root(&canon_root, &target)?;
    Ok((target, segments.join("/")))
}

fn verify_ancestor_within_root(canon_root: &Path, candidate: &Path) -> Result<(), String> {
    let mut probe = candidate.to_path_buf();
    loop {
        if probe.exists() {
            let canon_probe = probe
                .canonicalize()
                .map_err(|e| format!("Failed to validate destination path: {e}"))?;
            if !canon_probe.starts_with(canon_root) {
                return Err("Path traversal rejected: target escapes workspace root.".to_string());
            }
            return Ok(());
        }
        if !probe.pop() {
            return Err("Invalid path outside workspace root.".to_string());
        }
    }
}

fn resolve_canvas_path(root: &Path, raw_path: &str, must_exist: bool) -> Result<PathBuf, String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err("Canvas path cannot be empty.".to_string());
    }
    let pb = PathBuf::from(trimmed);
    if pb.is_absolute() {
        if must_exist {
            if !pb.is_file() {
                return Err(format!("Canvas file not found: {}", pb.display()));
            }
            return Ok(pb.canonicalize().unwrap_or(pb));
        }
        return Ok(pb);
    }

    let (resolved, _) = resolve_within_workspace(root, trimmed, must_exist)?;
    Ok(resolved)
}

pub fn compute_rel_path(root: &Path, path: &Path) -> Option<String> {
    let canon_root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let candidate = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    let stripped = candidate.strip_prefix(&canon_root).ok()?;
    let parts: Vec<String> = stripped
        .components()
        .filter_map(|c| match c {
            Component::Normal(s) => Some(s.to_string_lossy().to_string()),
            _ => None,
        })
        .collect();
    Some(parts.join("/"))
}

fn path_to_string(path: &Path) -> String {
    path.to_string_lossy().to_string()
}

fn touch_recent(recents: &mut Vec<String>, path: &Path) {
    let canonical = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    let key = path_to_string(&canonical);
    recents.retain(|p| p != &key);
    recents.insert(0, key);
    recents.truncate(MAX_RECENT_FILES);
}

fn rewrite_recent_paths(recents: &mut [String], old_abs: &Path, new_abs: &Path) {
    let old_str = path_to_string(old_abs);
    let new_str = path_to_string(new_abs);
    for entry in recents.iter_mut() {
        if entry == &old_str {
            *entry = new_str.clone();
        } else if let Ok(suffix) = Path::new(entry).strip_prefix(old_abs) {
            *entry = path_to_string(&new_abs.join(suffix));
        }
    }
}

fn prune_recent_paths(recents: &mut Vec<String>, removed_abs: &Path) {
    let removed_str = path_to_string(removed_abs);
    recents.retain(|entry| {
        entry != &removed_str && Path::new(entry).strip_prefix(removed_abs).is_err()
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn test_manager() -> (tempfile::TempDir, WorkspaceManager) {
        let dir = tempdir().unwrap();
        let cfg = dir.path().join("config.json");
        let ws = dir.path().join("workspace");
        let mgr = WorkspaceManager::with_paths(cfg, ws);
        (dir, mgr)
    }

    #[test]
    fn seeds_starter_workspace_on_first_launch() {
        let (_dir, mgr) = test_manager();
        let tree = mgr.get_workspace_tree(None).unwrap();
        assert_eq!(tree.entries.len(), 2); // Creator Bookmarks & Roblox Development
        assert!(tree.recent_files.len() >= 3);

        // Open one of the seeded .nodal files and verify full binary integrity
        let ui_ref = tree
            .recent_files
            .iter()
            .find(|f| f.name == "UI & Icon References.nodal")
            .expect("starter UI ref canvas should exist");
        let loaded = mgr.open_canvas(ui_ref.abs_path.clone()).unwrap();
        assert_eq!(loaded.document.title, "UI & Icon References");
        assert_eq!(loaded.document.nodes.len(), 7);
        assert!(loaded.assets.contains_key("asset-ui-ref-sheet"));
    }

    #[test]
    fn rejects_path_traversal_attempts() {
        let (_dir, mgr) = test_manager();
        let _ = mgr.get_workspace_tree(None).unwrap();

        assert!(mgr.create_folder("../escape".into(), "bad".into(), None).is_err());
        assert!(mgr.create_folder("".into(), "../escape".into(), None).is_err());
        assert!(mgr.delete_entry("..".into(), None).is_err());
        assert!(mgr.delete_entry("".into(), None).is_err());
        assert!(mgr.delete_entry("/etc/passwd".into(), None).is_err());
        assert!(mgr
            .rename_entry("Roblox Development/../../etc".into(), "x".into(), None)
            .is_err());
        assert!(mgr
            .move_entry("Roblox Development".into(), "Roblox Development/Sub".into(), None)
            .is_err());
    }

    #[test]
    fn deletion_leaves_unlisted_files_and_their_folder_intact() {
        let (dir, mgr) = test_manager();
        mgr.get_workspace_tree(None).unwrap();
        let nested = dir.path().join("workspace/Notes/Subfolder");
        fs::create_dir_all(&nested).unwrap();
        for name in ["reference.png", ".hidden"] {
            let file = nested.join(name);
            fs::write(&file, b"retain").unwrap();
            assert!(mgr.delete_entry("Notes".into(), None).is_err());
            assert_eq!(fs::read(&file).unwrap(), b"retain");
            fs::remove_file(file).unwrap();
        }
        mgr.delete_entry("Notes".into(), None).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn sidebar_ignores_directory_aliases_and_refuses_to_delete_through_them() {
        let (dir, mgr) = test_manager();
        mgr.get_workspace_tree(None).unwrap();
        let root = dir.path().join("workspace");
        std::os::unix::fs::symlink(&root, root.join("Alias")).unwrap();
        assert!(mgr.get_workspace_tree(None).unwrap().entries.iter().all(|e| e.name != "Alias"));
        assert!(mgr.delete_entry("Alias".into(), None).is_err());
        assert!(root.exists());
    }

    #[test]
    fn supports_full_workspace_crud_export_and_import() {
        let (dir, mgr) = test_manager();
        let _ = mgr.get_workspace_tree(None).unwrap();

        // Create folder
        let tree = mgr
            .create_folder("Roblox Development".into(), "Animal Fighters".into(), None)
            .unwrap();
        assert!(tree
            .entries
            .iter()
            .any(|e| e.name == "Roblox Development" && e.children.as_ref().unwrap().iter().any(|c| c.name == "Animal Fighters")));

        // Create canvas with template
        let created = mgr
            .create_canvas(
                "Roblox Development/Animal Fighters".into(),
                "Combat VFX".into(),
                Some(CanvasTemplateId::RobloxResearch),
                None,
            )
            .unwrap();
        assert_eq!(
            created.canvas.rel_path.as_deref(),
            Some("Roblox Development/Animal Fighters/Combat VFX.nodal")
        );
        assert_eq!(created.canvas.document.nodes.len(), 5);

        // Save updated canvas
        let mut updated_doc = created.canvas.document.clone();
        updated_doc.tags.push("vfx".into());
        let saved = mgr
            .save_canvas(created.canvas.path.clone(), updated_doc, created.canvas.assets.clone())
            .unwrap();
        assert!(saved.byte_size > 100);

        // Rename canvas
        let renamed = mgr
            .rename_entry(
                "Roblox Development/Animal Fighters/Combat VFX.nodal".into(),
                "Combat & VFX".into(),
                None,
            )
            .unwrap();
        assert_eq!(
            renamed.new_rel_path,
            "Roblox Development/Animal Fighters/Combat & VFX.nodal"
        );
        let reopened = mgr.open_canvas(renamed.new_path.clone()).unwrap();
        assert_eq!(reopened.document.title, "Combat & VFX");

        // Move canvas to root
        let moved = mgr
            .move_entry(renamed.new_rel_path.clone(), "".into(), None)
            .unwrap();
        assert_eq!(moved.new_rel_path, "Combat & VFX.nodal");

        // Export copy to external path and import it back into Creator Bookmarks
        let exported_file = dir.path().join("shared_export.nodal");
        let export_res = mgr
            .export_canvas_copy(
                moved.new_path.clone(),
                exported_file.to_string_lossy().to_string(),
                None,
                None,
            )
            .unwrap();
        assert!(Path::new(&export_res.exported_path).is_file());

        let imported = mgr
            .import_canvas_file(
                export_res.exported_path,
                Some("Creator Bookmarks".into()),
                None,
            )
            .unwrap();
        assert_eq!(
            imported.canvas.rel_path.as_deref(),
            Some("Creator Bookmarks/shared_export.nodal")
        );

        // Delete moved canvas
        let after_del = mgr.delete_entry(moved.new_rel_path, None).unwrap();
        assert!(!after_del
            .entries
            .iter()
            .any(|e| e.name == "Combat & VFX.nodal"));
    }
}
