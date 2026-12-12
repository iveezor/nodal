import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type { AiCanvasLink, WorkspaceNode } from '../../types/nodal';
import { canMoveInto } from '../../lib/workspacePaths';
import { WorkspaceMenu, type MenuTarget } from './WorkspaceMenu';
import { NodalFileIcon } from './NodalLogo';

export interface PendingTreeCreate {
  parentRelPath: string;
  kind: 'folder' | 'file';
}

export interface FolderTreeProps {
  entries: WorkspaceNode[];
  filterQuery: string;
  activeCanvasPath: string | null;
  activeAiCanvasPaths?: Record<string, { clientName: string; statusText?: string }>;
  pinnedCanvasLinks?: AiCanvasLink[];
  expandedFolders: Record<string, boolean>;
  pendingCreate: PendingTreeCreate | null;
  onClearPendingCreate: () => void;
  onStartCreate: (parentRelPath: string, kind: 'folder' | 'file') => void;
  onToggleFolder: (relPath: string) => void;
  onOpenCanvas: (absPath: string) => void;
  onCreateFolder: (parentRelPath: string, name: string) => Promise<void>;
  onCreateCanvas: (parentRelPath: string, name: string) => Promise<void>;
  onRenameEntry: (relPath: string, newName: string) => Promise<void>;
  onDeleteEntry: (relPath: string) => Promise<void>;
  onMoveEntry: (sourceRelPath: string, targetFolderRelPath: string) => Promise<void>;
}

const DRAG_MIME = 'application/x-nodal-relpath';

function splitNodalFilename(name: string): { stem: string; ext: string } {
  if (name.toLowerCase().endsWith('.nodal')) {
    return {
      stem: name.slice(0, -6),
      ext: name.slice(-6),
    };
  }
  return { stem: name, ext: '' };
}

function filterTreeNodes(nodes: WorkspaceNode[], query: string): WorkspaceNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return nodes;

  const result: WorkspaceNode[] = [];
  for (const node of nodes) {
    const nameMatch = node.name.toLowerCase().includes(q);
    const tagMatch = node.tags?.some((t) => t.toLowerCase().includes(q)) ?? false;

    if (node.kind === 'folder') {
      const filteredChildren = filterTreeNodes(node.children ?? [], q);
      if (nameMatch || filteredChildren.length > 0) {
        result.push({
          ...node,
          children: nameMatch ? node.children : filteredChildren,
        });
      }
    } else if (nameMatch || tagMatch) {
      result.push(node);
    }
  }
  return result;
}

interface InlineNameRowProps {
  depth: number;
  kind: 'folder' | 'file';
  initialValue?: string;
  placeholder: string;
  onSubmit: (value: string) => Promise<void>;
  onCancel: () => void;
}

function InlineNameRow({
  depth,
  kind,
  initialValue = '',
  placeholder,
  onSubmit,
  onCancel,
}: InlineNameRowProps) {
  const [value, setValue] = useState(initialValue);
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelledRef = useRef(false);

  useEffect(() => {
    const el = inputRef.current;
    if (el) {
      el.focus();
      el.select();
    }
  }, []);

  const commit = async () => {
    if (submitting || cancelledRef.current) return;
    const trimmed = value.trim();
    if (!trimmed) {
      onCancel();
      return;
    }
    setSubmitting(true);
    try {
      await onSubmit(trimmed);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="nodal-tree-inline-form"
      style={{ paddingLeft: `${10 + depth * 14}px` }}
      onClick={(e) => e.stopPropagation()}
    >
      <span className="nodal-tree-icon" style={{ color: 'var(--accent)' }}>
        {kind === 'folder' ? <Folder size={14} /> : <NodalFileIcon size={14} active />}
      </span>
      <input
        ref={inputRef}
        type="text"
        className="nodal-tree-inline-input"
        value={value}
        placeholder={placeholder}
        disabled={submitting}
        aria-label={placeholder}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void commit();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            cancelledRef.current = true;
            onCancel();
          }
        }}
        onBlur={() => {
          void commit();
        }}
      />
    </div>
  );
}

export function FolderTree({
  entries,
  filterQuery,
  activeCanvasPath,
  activeAiCanvasPaths = {},
  pinnedCanvasLinks = [],
  expandedFolders,
  pendingCreate,
  onClearPendingCreate,
  onStartCreate,
  onToggleFolder,
  onOpenCanvas,
  onCreateFolder,
  onCreateCanvas,
  onRenameEntry,
  onDeleteEntry,
  onMoveEntry,
}: FolderTreeProps) {
  const [renamingRelPath, setRenamingRelPath] = useState<string | null>(null);
  const [confirmDeleteRelPath, setConfirmDeleteRelPath] = useState<string | null>(null);
  const [draggedRelPath, setDraggedRelPath] = useState<string | null>(null);
  const [dropTargetRelPath, setDropTargetRelPath] = useState<string | null>(null);

  const visibleEntries = useMemo(
    () => filterTreeNodes(entries, filterQuery),
    [entries, filterQuery],
  );
  const isFiltering = filterQuery.trim().length > 0;

  useEffect(() => {
    if (!confirmDeleteRelPath) return;
    const timer = window.setTimeout(() => setConfirmDeleteRelPath(null), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmDeleteRelPath]);

  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);

  const openMenu = (event: React.MouseEvent | React.KeyboardEvent, node: WorkspaceNode) => {
    event.preventDefault();
    event.stopPropagation();
    const row = event.currentTarget as HTMLElement;
    const bounds = row.getBoundingClientRect();
    const pointer = 'clientX' in event && (event.clientX !== 0 || event.clientY !== 0);
    setConfirmDeleteRelPath(null);
    setMenu({
      node, row, keyboard: !pointer,
      x: pointer ? event.clientX : bounds.left + 30,
      y: pointer ? event.clientY : bounds.bottom,
    });
  };

  const rowMenuProps = (node: WorkspaceNode) => ({
    'aria-haspopup': 'menu' as const,
    'data-menu-open': menu?.node.relPath === node.relPath || undefined,
    onContextMenu: (e: React.MouseEvent) => openMenu(e, node),
    onKeyDownCapture: (e: React.KeyboardEvent) => {
      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) openMenu(e, node);
    },
  });

  const handleDragStart = (e: React.DragEvent, node: WorkspaceNode) => {
    e.dataTransfer.setData(DRAG_MIME, node.relPath);
    e.dataTransfer.effectAllowed = 'move';
    setDraggedRelPath(node.relPath);
  };

  const handleDragEnd = () => {
    setDraggedRelPath(null);
    setDropTargetRelPath(null);
  };

  const handleFolderDragOver = (e: React.DragEvent, targetRelPath: string) => {
    if (!e.dataTransfer.types.includes(DRAG_MIME)) return;
    const src = draggedRelPath;
    if (src && !canMoveInto(src, targetRelPath)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    setDropTargetRelPath(targetRelPath);
  };

  const handleFolderDrop = (e: React.DragEvent, targetRelPath: string) => {
    if (!e.dataTransfer.types.includes(DRAG_MIME)) return;
    e.preventDefault();
    e.stopPropagation();
    const sourceRel = e.dataTransfer.getData(DRAG_MIME) || draggedRelPath;
    setDraggedRelPath(null);
    setDropTargetRelPath(null);
    if (sourceRel && canMoveInto(sourceRel, targetRelPath)) {
      void onMoveEntry(sourceRel, targetRelPath);
    }
  };

  const renderNodes = (nodes: WorkspaceNode[], depth: number): React.ReactNode => {
    return nodes.map((node) => {
      const isRenaming = renamingRelPath === node.relPath;
      const isConfirmingDelete = confirmDeleteRelPath === node.relPath;

      if (isRenaming) {
        const initialVal =
          node.kind === 'file' ? splitNodalFilename(node.name).stem : node.name;
        return (
          <InlineNameRow
            key={`rename-${node.relPath}`}
            depth={depth}
            kind={node.kind}
            initialValue={initialVal}
            placeholder={node.kind === 'folder' ? 'Folder name' : 'Canvas name'}
            onSubmit={async (nextName) => {
              await onRenameEntry(node.relPath, nextName);
              setRenamingRelPath(null);
            }}
            onCancel={() => setRenamingRelPath(null)}
          />
        );
      }

      if (node.kind === 'folder') {
        const isOpen =
          isFiltering ||
          Boolean(expandedFolders[node.relPath]) ||
          pendingCreate?.parentRelPath === node.relPath;
        const isDropTarget = dropTargetRelPath === node.relPath;

        return (
          <div key={node.relPath}>
            <div
              role="treeitem"
              {...rowMenuProps(node)}
              aria-expanded={isOpen}
              tabIndex={0}
              draggable
              className={`nodal-tree-row${isDropTarget ? ' nodal-tree-row--drop-target' : ''}`}
              style={{ paddingLeft: `${6 + depth * 14}px` }}
              onClick={() => onToggleFolder(node.relPath)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onToggleFolder(node.relPath);
                } else if (e.key === 'F2') {
                  e.preventDefault();
                  setRenamingRelPath(node.relPath);
                }
              }}
              onDragStart={(e) => handleDragStart(e, node)}
              onDragEnd={handleDragEnd}
              onDragOver={(e) => handleFolderDragOver(e, node.relPath)}
              onDragLeave={(e) => {
                if (dropTargetRelPath === node.relPath && e.currentTarget === e.target) {
                  setDropTargetRelPath(null);
                }
              }}
              onDrop={(e) => handleFolderDrop(e, node.relPath)}
            >
              <span
                className={`nodal-tree-chevron${isOpen ? ' nodal-tree-chevron--open' : ''}`}
              >
                <ChevronRight size={13} />
              </span>
              <span className="nodal-tree-icon">
                {isOpen ? <FolderOpen size={14} /> : <Folder size={14} />}
              </span>
              <span className="nodal-tree-label">
                <span className="nodal-tree-stem">{node.name}</span>
              </span>

              {isConfirmingDelete ? (
                <span
                  className="nodal-tree-actions"
                  style={{ display: 'inline-flex' }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    className="nodal-tree-action-btn nodal-tree-action-btn--danger"
                    title="Confirm delete folder"
                    aria-label={`Confirm delete ${node.name}`}
                    onClick={() => {
                      setConfirmDeleteRelPath(null);
                      void onDeleteEntry(node.relPath);
                    }}
                  >
                    <Check size={12} />
                  </button>
                  <button
                    type="button"
                    className="nodal-tree-action-btn"
                    title="Cancel"
                    aria-label="Cancel delete"
                    onClick={() => setConfirmDeleteRelPath(null)}
                  >
                    <X size={12} />
                  </button>
                </span>
              ) : (
                <span className="nodal-tree-actions" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    className="nodal-tree-action-btn"
                    title="New canvas inside folder"
                    aria-label={`New canvas in ${node.name}`}
                    onClick={() => onStartCreate(node.relPath, 'file')}
                  >
                    <Plus size={12} />
                  </button>
                  <button
                    type="button"
                    className="nodal-tree-action-btn"
                    title="New subfolder"
                    aria-label={`New subfolder in ${node.name}`}
                    onClick={() => onStartCreate(node.relPath, 'folder')}
                  >
                    <FolderPlus size={12} />
                  </button>
                  <button
                    type="button"
                    className="nodal-tree-action-btn"
                    title="Rename folder"
                    aria-label={`Rename ${node.name}`}
                    onClick={() => setRenamingRelPath(node.relPath)}
                  >
                    <Pencil size={11} />
                  </button>
                  <button
                    type="button"
                    className="nodal-tree-action-btn nodal-tree-action-btn--danger"
                    title="Delete folder"
                    aria-label={`Delete ${node.name}`}
                    onClick={() => setConfirmDeleteRelPath(node.relPath)}
                  >
                    <Trash2 size={11} />
                  </button>
                </span>
              )}
            </div>

            <div className={`nodal-tree-children${isOpen ? ' nodal-tree-children--open' : ''}`}>
              <div className="nodal-tree-children-inner">
                {pendingCreate && pendingCreate.parentRelPath === node.relPath && (
                  <InlineNameRow
                    depth={depth + 1}
                    kind={pendingCreate.kind}
                    placeholder={
                      pendingCreate.kind === 'folder' ? 'New folder name…' : 'New canvas name…'
                    }
                    onSubmit={async (name) => {
                      if (pendingCreate.kind === 'folder') {
                        await onCreateFolder(node.relPath, name);
                      } else {
                        await onCreateCanvas(node.relPath, name);
                      }
                      onClearPendingCreate();
                    }}
                    onCancel={onClearPendingCreate}
                  />
                )}
                {renderNodes(node.children ?? [], depth + 1)}
              </div>
            </div>
          </div>
        );
      }

      // .nodal canvas file row
      const isActive = activeCanvasPath !== null && activeCanvasPath === node.absPath;
      const { stem, ext } = splitNodalFilename(node.name);
      const normAbs = node.absPath.replace(/\\/g, '/');
      const normRel = node.relPath.replace(/\\/g, '/');

      let aiActivity: { clientName: string; statusText?: string } | undefined =
        activeAiCanvasPaths[node.absPath] ?? activeAiCanvasPaths[node.relPath];
      if (!aiActivity) {
        for (const [k, info] of Object.entries(activeAiCanvasPaths)) {
          const normKey = k.replace(/\\/g, '/');
          if (normKey === normAbs || normKey === normRel || normKey.endsWith(`/${normRel}`)) {
            aiActivity = info;
            break;
          }
        }
      }
      const isAiActive = Boolean(aiActivity);
      const pinnedClients = pinnedCanvasLinks.filter((link) => {
        const lk = link.canvasPath.replace(/\\/g, '/');
        return lk === normAbs || link.canvasRelPath.replace(/\\/g, '/') === normRel;
      });

      return (
        <div
          key={node.relPath}
          role="treeitem"
          {...rowMenuProps(node)}
          aria-selected={isActive}
          data-ai-active={isAiActive ? 'true' : undefined}
          tabIndex={0}
          draggable
          className={`nodal-tree-row${isActive ? ' nodal-tree-row--active' : ''}${
            isAiActive ? ' nodal-tree-row--ai-active' : ''
          }`}
          style={{ paddingLeft: `${12 + depth * 14}px` }}
          onClick={() => onOpenCanvas(node.absPath)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onOpenCanvas(node.absPath);
            } else if (e.key === 'F2') {
              e.preventDefault();
              setRenamingRelPath(node.relPath);
            }
          }}
          onDragStart={(e) => handleDragStart(e, node)}
          onDragEnd={handleDragEnd}
          aria-description={
            aiActivity
              ? `${aiActivity.clientName}: ${aiActivity.statusText || 'Working on canvas'}`
              : pinnedClients.length > 0
                ? `${node.relPath} • Pinned to ${pinnedClients.map((p) => p.clientName).join(', ')}`
                : node.relPath
          }
        >
          <span className="nodal-tree-icon">
            <NodalFileIcon size={14} active={isActive || isAiActive} />
          </span>
          <span className="nodal-tree-label">
            <span className="nodal-tree-stem">{stem}</span>
            {ext && <span className="nodal-tree-ext">{ext}</span>}
          </span>

          {isAiActive && !isConfirmingDelete ? (
            <span
              className="nodal-tree-ai-pill"
              title={`${aiActivity?.clientName ?? 'AI'} working`}
            >
              ✦ AI
            </span>
          ) : (
            <>
              {pinnedClients.length > 0 && !isConfirmingDelete && (
                <span
                  className="nodal-tree-pin-dot"
                  title={`Pinned to ${pinnedClients.map((p) => p.clientName).join(', ')}`}
                />
              )}
              {typeof node.nodeCount === 'number' && !isConfirmingDelete && (
                <span className="nodal-tree-count" aria-label={`${node.nodeCount} nodes`}>
                  {node.nodeCount}
                </span>
              )}
            </>
          )}

          {isConfirmingDelete ? (
            <span
              className="nodal-tree-actions"
              style={{ display: 'inline-flex' }}
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className="nodal-tree-action-btn nodal-tree-action-btn--danger"
                title="Confirm delete canvas"
                aria-label={`Confirm delete ${node.name}`}
                onClick={() => {
                  setConfirmDeleteRelPath(null);
                  void onDeleteEntry(node.relPath);
                }}
              >
                <Check size={12} />
              </button>
              <button
                type="button"
                className="nodal-tree-action-btn"
                title="Cancel"
                aria-label="Cancel delete"
                onClick={() => setConfirmDeleteRelPath(null)}
              >
                <X size={12} />
              </button>
            </span>
          ) : (
            <span className="nodal-tree-actions" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                className="nodal-tree-action-btn"
                title="Rename canvas"
                aria-label={`Rename ${node.name}`}
                onClick={() => setRenamingRelPath(node.relPath)}
              >
                <Pencil size={11} />
              </button>
              <button
                type="button"
                className="nodal-tree-action-btn nodal-tree-action-btn--danger"
                title="Delete canvas"
                aria-label={`Delete ${node.name}`}
                onClick={() => setConfirmDeleteRelPath(node.relPath)}
              >
                <Trash2 size={11} />
              </button>
            </span>
          )}
        </div>
      );
    });
  };

  return (
    <div
      role="tree"
      aria-label="Workspace .nodal hierarchy"
      className={`nodal-tree-root-drop${dropTargetRelPath === '' ? ' nodal-tree-root-drop--over' : ''}`}
      onDragOver={(e) => handleFolderDragOver(e, '')}
      onDragLeave={(e) => {
        if (dropTargetRelPath === '' && e.currentTarget === e.target) {
          setDropTargetRelPath(null);
        }
      }}
      onDrop={(e) => handleFolderDrop(e, '')}
    >
      {menu && (
        <WorkspaceMenu
          key={menu.node.relPath}
          target={menu}
          entries={entries}
          onClose={closeMenu}
          onRename={() => setRenamingRelPath(menu.node.relPath)}
          onDelete={() => void onDeleteEntry(menu.node.relPath)}
          onMove={folder => void onMoveEntry(menu.node.relPath, folder)}
        />
      )}
      {pendingCreate && pendingCreate.parentRelPath === '' && (
        <InlineNameRow
          depth={0}
          kind={pendingCreate.kind}
          placeholder={
            pendingCreate.kind === 'folder' ? 'New folder name…' : 'New canvas name…'
          }
          onSubmit={async (name) => {
            if (pendingCreate.kind === 'folder') {
              await onCreateFolder('', name);
            } else {
              await onCreateCanvas('', name);
            }
            onClearPendingCreate();
          }}
          onCancel={onClearPendingCreate}
        />
      )}

      {visibleEntries.length > 0 ? (
        renderNodes(visibleEntries, 0)
      ) : (
        <div className="nodal-tree-empty">
          {isFiltering
            ? `No canvases matching "${filterQuery}"`
            : 'No .nodal canvases yet. Click + above to create one.'}
        </div>
      )}
    </div>
  );
}
