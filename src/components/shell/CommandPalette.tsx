import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckSquare,
  Code2,
  Compass,
  Cpu,
  Download,
  FilePlus2,
  FolderOpen,
  FolderPlus,
  Frame,
  Grid3X3,
  HelpCircle,
  Home,
  Image as ImageIcon,
  Link2,
  Magnet,
  Maximize,
  Maximize2,
  MessageSquareQuote,
  Moon,
  Palette,
  PanelLeft,
  Redo2,
  RotateCcw,
  Save,
  Search,
  Settings,
  StickyNote,
  Sun,
  Undo2,
  Upload,
  UserRound,
} from 'lucide-react';
import { windowToggleFullscreen } from '../../lib/ipc';
import { useWorkspace } from '../../state/workspaceStore';
import {
  NODE_TYPE_META,
  type NodalNode,
  type NodeType,
  type WorkspaceNode,
} from '../../types/nodal';
import { NodalFileIcon } from './NodalLogo';

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onAddNode: (type: NodeType) => void;
  onFocusNode: (nodeId: string) => void;
  onFitToView: () => void;
  onResetZoom: () => void;
  onToggleGrid: () => void;
  onToggleSnap: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onSaveCanvas: () => void;
  onExportCanvas: () => void;
}

interface PaletteCommand {
  id: string;
  group: 'Canvases' | 'Jump to Node' | 'Add Node' | 'Canvas Actions' | 'Workspace' | 'App Actions';
  label: string;
  keywords: string;
  meta?: string;
  icon: React.ReactNode;
  run: () => void;
}

function flattenCanvasFiles(
  nodes: WorkspaceNode[],
  acc: Array<{ name: string; relPath: string; absPath: string; folderLabel: string; tags: string[] }> = [],
) {
  for (const node of nodes) {
    if (node.kind === 'file') {
      const parts = node.relPath.split('/');
      const folderLabel = parts.length > 1 ? parts.slice(0, -1).join(' / ') : 'Workspace';
      acc.push({
        name: node.name,
        relPath: node.relPath,
        absPath: node.absPath,
        folderLabel,
        tags: node.tags ?? [],
      });
    } else if (node.children) {
      flattenCanvasFiles(node.children, acc);
    }
  }
  return acc;
}

function getNodeTitle(node: NodalNode): string {
  if (node.type === 'creator') {
    const name = node.data.name?.trim();
    const handle = node.data.handle?.trim();
    if (name && handle) return `${name} (${handle})`;
    return name || handle || 'Creator Account';
  }
  if (node.type === 'post') {
    const title = node.data.title?.trim();
    if (title) return title;
    const author = node.data.authorHandle?.trim() || node.data.authorName?.trim();
    const snippet = node.data.text?.trim().slice(0, 42);
    if (author && snippet) return `${author}: ${snippet}`;
    return author || snippet || 'Social / Art Post';
  }
  const title = node.data.title?.trim();
  if (title) return title;
  if (node.type === 'link' && node.data.url) return node.data.url;
  return `Untitled ${NODE_TYPE_META[node.type].shortLabel}`;
}

function getNodeIcon(type: NodeType): React.ReactNode {
  switch (type) {
    case 'text':
      return <StickyNote size={14} />;
    case 'image':
      return <ImageIcon size={14} />;
    case 'creator':
      return <UserRound size={14} />;
    case 'post':
      return <MessageSquareQuote size={14} />;
    case 'link':
      return <Link2 size={14} />;
    case 'checklist':
      return <CheckSquare size={14} />;
    case 'code':
      return <Code2 size={14} />;
    case 'palette':
      return <Palette size={14} />;
    case 'group':
      return <Frame size={14} />;
  }
}

function scoreSingleToken(
  text: string,
  token: string,
  allowTightSubsequence: boolean,
): number {
  const hay = text.toLowerCase();
  if (!hay || !token) return -1;

  if (hay === token) return 240;
  if (hay.startsWith(token)) return 190 - Math.min(20, (hay.length - token.length) * 0.2);

  const exactIdx = hay.indexOf(token);
  if (exactIdx > 0) {
    const boundary = /[\s/_.\-@#]/.test(hay[exactIdx - 1]);
    return boundary
      ? 155 - Math.min(25, exactIdx * 0.25)
      : 115 - Math.min(25, exactIdx * 0.25);
  }

  if (!allowTightSubsequence || token.length < 2) {
    return -1;
  }

  // Tight subsequence matching (label only): requires characters to appear in
  // order within a compact span so acronyms/abbreviations match ("chk" -> "Checklist")
  // while scattered accidental letters across unrelated words are rejected.
  let qi = 0;
  let firstMatch = -1;
  let lastMatch = -1;
  let consecutive = 0;
  let boundaryHits = 0;
  let maxConsecutive = 0;
  let score = 0;

  for (let i = 0; i < hay.length && qi < token.length; i++) {
    if (hay[i] === token[qi]) {
      if (firstMatch === -1) firstMatch = i;
      lastMatch = i;
      qi++;
      consecutive++;
      if (consecutive > maxConsecutive) maxConsecutive = consecutive;
      const boundary = i === 0 || /[\s/_.\-@#]/.test(hay[i - 1]);
      if (boundary) boundaryHits++;
      score += 8 + consecutive * 3 + (boundary ? 10 : 0);
    } else {
      consecutive = 0;
    }
  }

  if (qi !== token.length) return -1;

  const span = lastMatch - firstMatch + 1;
  const maxAllowedSpan = Math.max(token.length + 3, Math.ceil(token.length * 2.2));
  const isAcronymMatch = boundaryHits >= Math.min(token.length, 3);
  if (span > maxAllowedSpan && !isAcronymMatch) {
    return -1;
  }
  if (maxConsecutive < 2 && boundaryHits < Math.ceil(token.length * 0.6)) {
    return -1;
  }

  return Math.min(85, score - (span - token.length) * 2);
}

function scoreCommand(cmd: PaletteCommand, query: string): number {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return 1;

  let total = 0;
  for (const token of tokens) {
    const labelScore = scoreSingleToken(cmd.label, token, true);
    const metaScore = cmd.meta ? scoreSingleToken(cmd.meta, token, false) : -1;
    const kwScore = scoreSingleToken(cmd.keywords, token, false);

    const best = Math.max(
      labelScore > 0 ? labelScore * 2.0 : -1,
      metaScore > 0 ? metaScore * 1.15 : -1,
      kwScore > 0 ? kwScore * 0.9 : -1,
    );
    if (best <= 0) return -1;
    total += best;
  }

  return total / tokens.length;
}

const GROUP_ORDER: PaletteCommand['group'][] = [
  'Canvases',
  'Jump to Node',
  'Add Node',
  'Canvas Actions',
  'Workspace',
  'App Actions',
];

export function CommandPalette({
  open,
  onClose,
  onAddNode,
  onFocusNode,
  onFitToView,
  onResetZoom,
  onToggleGrid,
  onToggleSnap,
  onUndo,
  onRedo,
  onSaveCanvas,
  onExportCanvas,
}: CommandPaletteProps) {
  const {
    tree,
    view,
    activeCanvas,
    liveDocument,
    theme,
    openCanvasByPath,
    createNewCanvas,
    createNewFolder,
    openNodalFileFromDisk,
    importNodalFileToWorkspace,
    goHome,
    toggleTheme,
    toggleSidebar,
    openSettings,
    setShortcutsOpen,
  } = useWorkspace();

  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [promptMode, setPromptMode] = useState<null | 'new-folder' | 'new-canvas'>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelectedIndex(0);
      setPromptMode(null);
      window.requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    }
  }, [open]);

  const isCanvasActive = view === 'canvas' && activeCanvas !== null;

  const commands = useMemo<PaletteCommand[]>(() => {
    const list: PaletteCommand[] = [];

    // 1. All .nodal canvases in workspace
    const files = flattenCanvasFiles(tree?.entries ?? []);
    for (const file of files) {
      list.push({
        id: `open:${file.absPath}`,
        group: 'Canvases',
        label: file.name,
        keywords: `${file.name} ${file.folderLabel} ${file.tags.join(' ')} canvas open switch`,
        meta: file.folderLabel,
        icon: <NodalFileIcon size={14} active={activeCanvas?.path === file.absPath} />,
        run: () => {
          onClose();
          void openCanvasByPath(file.absPath);
        },
      });
    }

    // 2. Jump/focus to any node on active canvas
    if (isCanvasActive && liveDocument) {
      for (const node of liveDocument.nodes) {
        const title = getNodeTitle(node);
        const typeMeta = NODE_TYPE_META[node.type];
        list.push({
          id: `node:${node.id}`,
          group: 'Jump to Node',
          label: title,
          keywords: `${title} ${typeMeta.label} ${node.type} jump focus goto`,
          meta: typeMeta.shortLabel,
          icon: <Compass size={14} />,
          run: () => {
            onClose();
            onFocusNode(node.id);
          },
        });
      }
    }

    // 3. Add any of the 9 node types onto active canvas
    if (isCanvasActive) {
      const types: NodeType[] = [
        'creator',
        'post',
        'link',
        'text',
        'image',
        'checklist',
        'code',
        'palette',
        'group',
      ];
      for (const type of types) {
        const meta = NODE_TYPE_META[type];
        const customLabel =
          type === 'creator'
            ? 'Add Creator Account (X / ArtStation)'
            : `Add ${meta.label}`;
        list.push({
          id: `add:${type}`,
          group: 'Add Node',
          label: customLabel,
          keywords: `add create new node ${meta.label} ${meta.description} ${type} ${meta.shortcut} twitter x artstation`,
          meta: `Shortcut ${meta.shortcut}`,
          icon: getNodeIcon(type),
          run: () => {
            onClose();
            onAddNode(type);
          },
        });
      }
    }

    // 4. Canvas Actions
    if (isCanvasActive) {
      list.push(
        {
          id: 'canvas:fit',
          group: 'Canvas Actions',
          label: 'Fit Canvas to View',
          keywords: 'fit view zoom center frame all nodes f',
          meta: 'F',
          icon: <Maximize2 size={14} />,
          run: () => {
            onClose();
            onFitToView();
          },
        },
        {
          id: 'canvas:reset-zoom',
          group: 'Canvas Actions',
          label: 'Reset Zoom to 100%',
          keywords: 'reset zoom 100% scale ctrl+0',
          meta: 'Ctrl+0',
          icon: <RotateCcw size={14} />,
          run: () => {
            onClose();
            onResetZoom();
          },
        },
        {
          id: 'canvas:toggle-grid',
          group: 'Canvas Actions',
          label: 'Toggle Dot Grid',
          keywords: 'grid dots background toggle show hide',
          icon: <Grid3X3 size={14} />,
          run: () => {
            onClose();
            onToggleGrid();
          },
        },
        {
          id: 'canvas:toggle-snap',
          group: 'Canvas Actions',
          label: 'Toggle Snap to Grid',
          keywords: 'snap magnet align grid toggle',
          icon: <Magnet size={14} />,
          run: () => {
            onClose();
            onToggleSnap();
          },
        },
        {
          id: 'canvas:undo',
          group: 'Canvas Actions',
          label: 'Undo',
          keywords: 'undo revert history ctrl+z',
          meta: 'Ctrl+Z',
          icon: <Undo2 size={14} />,
          run: () => {
            onClose();
            onUndo();
          },
        },
        {
          id: 'canvas:redo',
          group: 'Canvas Actions',
          label: 'Redo',
          keywords: 'redo history ctrl+shift+z',
          meta: 'Ctrl+Shift+Z',
          icon: <Redo2 size={14} />,
          run: () => {
            onClose();
            onRedo();
          },
        },
        {
          id: 'canvas:save',
          group: 'Canvas Actions',
          label: 'Save .nodal Canvas',
          keywords: 'save write disk .nodal ctrl+s',
          meta: 'Ctrl+S',
          icon: <Save size={14} />,
          run: () => {
            onClose();
            onSaveCanvas();
          },
        },
        {
          id: 'canvas:export',
          group: 'Canvas Actions',
          label: 'Export Portable .nodal Copy',
          keywords: 'export download share binary .nodal',
          icon: <Download size={14} />,
          run: () => {
            onClose();
            onExportCanvas();
          },
        },
      );
    }

    // 5. Workspace Creation & File Commands
    list.push(
      {
        id: 'ws:new-canvas',
        group: 'Workspace',
        label: 'New .nodal Canvas...',
        keywords: 'create new blank canvas file .nodal',
        meta: 'Prompt name',
        icon: <FilePlus2 size={14} />,
        run: () => {
          setPromptMode('new-canvas');
          setQuery('');
          window.requestAnimationFrame(() => inputRef.current?.focus());
        },
      },
      {
        id: 'ws:new-folder',
        group: 'Workspace',
        label: 'New Folder in Workspace...',
        keywords: 'create new folder directory organize',
        meta: 'Prompt name',
        icon: <FolderPlus size={14} />,
        run: () => {
          setPromptMode('new-folder');
          setQuery('');
          window.requestAnimationFrame(() => inputRef.current?.focus());
        },
      },
      {
        id: 'ws:open-disk',
        group: 'Workspace',
        label: 'Open .nodal File from Disk...',
        keywords: 'open file disk external .nodal browse',
        icon: <FolderOpen size={14} />,
        run: () => {
          onClose();
          void openNodalFileFromDisk();
        },
      },
      {
        id: 'ws:import-disk',
        group: 'Workspace',
        label: 'Import .nodal into Workspace...',
        keywords: 'import copy .nodal workspace',
        icon: <Upload size={14} />,
        run: () => {
          onClose();
          void importNodalFileToWorkspace('');
        },
      },
    );

    if (isCanvasActive) {
      list.push({
        id: 'ws:home',
        group: 'Workspace',
        label: 'Go to Home Overview',
        keywords: 'home overview recent canvases templates',
        meta: 'Recent canvases & templates',
        icon: <Home size={14} />,
        run: () => {
          onClose();
          goHome('overview');
        },
      });
    }

    // 6. App Actions
    list.push(
      {
        id: 'app:mcp',
        group: 'App Actions',
        label: 'MCP Servers Settings',
        keywords: 'mcp ai connect antigravity claude cursor windsurf codex ollama local llm tokens',
        meta: 'Connect AI tools',
        icon: <Cpu size={14} />,
        run: () => {
          onClose();
          openSettings('mcp');
        },
      },
      {
        id: 'app:theme',
        group: 'App Actions',
        label: theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode',
        keywords: 'toggle theme light dark appearance mode color',
        meta: 'Google AI Studio palette',
        icon: theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />,
        run: () => {
          onClose();
          toggleTheme();
        },
      },
      {
        id: 'app:fullscreen',
        group: 'App Actions',
        label: 'Toggle Fullscreen',
        keywords: 'fullscreen window maximize f11',
        meta: 'F11',
        icon: <Maximize size={14} />,
        run: () => {
          onClose();
          void windowToggleFullscreen();
        },
      },
      {
        id: 'app:sidebar',
        group: 'App Actions',
        label: 'Toggle Sidebar',
        keywords: 'sidebar panel collapse expand toggle ctrl+b',
        meta: 'Ctrl+B',
        icon: <PanelLeft size={14} />,
        run: () => {
          onClose();
          toggleSidebar();
        },
      },
      {
        id: 'app:shortcuts',
        group: 'App Actions',
        label: 'Keyboard Shortcuts',
        keywords: 'shortcuts hotkeys help keybinds ?',
        meta: '?',
        icon: <HelpCircle size={14} />,
        run: () => {
          onClose();
          setShortcutsOpen(true);
        },
      },
      {
        id: 'app:settings',
        group: 'App Actions',
        label: 'Open Settings',
        keywords: 'settings preferences workspace folder config appearance',
        icon: <Settings size={14} />,
        run: () => {
          onClose();
          openSettings('appearance');
        },
      },
    );

    return list;
  }, [
    activeCanvas?.path,
    goHome,
    importNodalFileToWorkspace,
    isCanvasActive,
    liveDocument,
    onAddNode,
    onClose,
    onExportCanvas,
    onFitToView,
    onFocusNode,
    onRedo,
    onResetZoom,
    onSaveCanvas,
    onToggleGrid,
    onToggleSnap,
    onUndo,
    openCanvasByPath,
    openNodalFileFromDisk,
    openSettings,
    setShortcutsOpen,
    theme,
    toggleSidebar,
    toggleTheme,
    tree?.entries,
  ]);

  const scoredMatches = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      return commands.map((cmd) => ({ cmd, score: 1 }));
    }
    return commands
      .map((cmd) => ({
        cmd,
        score: scoreCommand(cmd, trimmed),
      }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score);
  }, [commands, query]);

  // Group items: static GROUP_ORDER when browsing, or best-score-first when searching
  // so index 0 (Enter) is always the top match.
  const groupedSections = useMemo(() => {
    const byGroup = new Map<
      PaletteCommand['group'],
      { items: PaletteCommand[]; maxScore: number }
    >();
    for (const { cmd, score } of scoredMatches) {
      const existing = byGroup.get(cmd.group);
      if (existing) {
        existing.items.push(cmd);
        if (score > existing.maxScore) existing.maxScore = score;
      } else {
        byGroup.set(cmd.group, { items: [cmd], maxScore: score });
      }
    }

    const ordered: Array<{
      group: PaletteCommand['group'];
      items: PaletteCommand[];
      maxScore: number;
    }> = [];
    for (const group of GROUP_ORDER) {
      const entry = byGroup.get(group);
      if (entry && entry.items.length > 0) {
        ordered.push({ group, items: entry.items, maxScore: entry.maxScore });
      }
    }

    if (query.trim().length > 0) {
      ordered.sort((a, b) => {
        if (b.maxScore !== a.maxScore) return b.maxScore - a.maxScore;
        return GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group);
      });
    }

    return ordered;
  }, [query, scoredMatches]);

  const orderedFlat = useMemo(
    () => groupedSections.flatMap((sec) => sec.items),
    [groupedSections],
  );

  useEffect(() => {
    setSelectedIndex(0);
  }, [query, promptMode]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const activeEl = listRef.current.querySelector<HTMLElement>(
      `[data-cmdk-index="${selectedIndex}"]`,
    );
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [open, selectedIndex]);

  if (!open) return null;

  const handlePromptSubmit = async () => {
    const name = query.trim();
    if (!name) return;
    if (promptMode === 'new-folder') {
      onClose();
      await createNewFolder('', name);
    } else if (promptMode === 'new-canvas') {
      onClose();
      await createNewCanvas('', name, 'blank');
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (promptMode) {
        setPromptMode(null);
        setQuery('');
      } else {
        onClose();
      }
      return;
    }

    if (promptMode) {
      if (e.key === 'Enter') {
        e.preventDefault();
        void handlePromptSubmit();
      }
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (orderedFlat.length > 0) {
        setSelectedIndex((prev) => (prev + 1) % orderedFlat.length);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (orderedFlat.length > 0) {
        setSelectedIndex((prev) => (prev - 1 + orderedFlat.length) % orderedFlat.length);
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = orderedFlat[selectedIndex];
      if (target) target.run();
    }
  };

  let runningIndex = -1;

  return (
    <div
      className="nodal-modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="nodal-cmdk-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Command Palette"
        onKeyDown={handleKeyDown}
      >
        {/* Search Input */}
        <div className="nodal-cmdk-search-bar">
          {promptMode === 'new-folder' ? (
            <FolderPlus size={16} style={{ color: 'var(--accent)', flexShrink: 0 }} />
          ) : promptMode === 'new-canvas' ? (
            <FilePlus2 size={16} style={{ color: 'var(--accent)', flexShrink: 0 }} />
          ) : (
            <Search size={16} style={{ color: 'var(--text-tertiary)', flexShrink: 0 }} />
          )}

          <input
            ref={inputRef}
            type="text"
            className="nodal-cmdk-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              promptMode === 'new-folder'
                ? 'Type new folder name and press Enter…'
                : promptMode === 'new-canvas'
                  ? 'Type new .nodal canvas name and press Enter…'
                  : 'Search .nodal canvases, add nodes, or run actions...'
            }
            aria-label="Command Palette search"
          />

          <kbd>ESC</kbd>
        </div>

        {/* Body */}
        {promptMode ? (
          <div className="nodal-cmdk-list">
            <div className="nodal-cmdk-empty">
              {query.trim() ? (
                <>
                  Press <kbd>Enter</kbd> to create{' '}
                  <strong style={{ color: 'var(--text-primary)' }}>
                    {promptMode === 'new-canvas'
                      ? `${query.trim().replace(/\.nodal$/i, '')}.nodal`
                      : query.trim()}
                  </strong>
                </>
              ) : (
                <>
                  Enter a name for your new{' '}
                  {promptMode === 'new-folder' ? 'workspace folder' : '.nodal canvas'}.
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="nodal-cmdk-list" ref={listRef} role="listbox">
            {groupedSections.length === 0 ? (
              <div className="nodal-cmdk-empty">No commands matching "{query}"</div>
            ) : (
              groupedSections.map((section) => (
                <div key={section.group} className="nodal-cmdk-group">
                  <div className="nodal-cmdk-group-title">{section.group}</div>
                  {section.items.map((item) => {
                    runningIndex += 1;
                    const idx = runningIndex;
                    const isActive = idx === selectedIndex;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        data-cmdk-index={idx}
                        className={`nodal-cmdk-item${
                          isActive ? ' nodal-cmdk-item--active' : ''
                        }`}
                        onMouseEnter={() => setSelectedIndex(idx)}
                        onClick={() => item.run()}
                      >
                        <span className="nodal-cmdk-item-left">
                          <span className="nodal-cmdk-item-icon">{item.icon}</span>
                          <span className="nodal-cmdk-item-label">{item.label}</span>
                        </span>
                        {item.meta && (
                          <span className="nodal-cmdk-item-meta">{item.meta}</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        )}

        {/* Footer */}
        <div className="nodal-cmdk-footer">
          <span>↑↓ Navigate • ↵ Run • Esc Close</span>
          <span>Nodal Command Palette</span>
        </div>
      </div>
    </div>
  );
}
