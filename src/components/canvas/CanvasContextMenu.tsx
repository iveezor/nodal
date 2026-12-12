import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowUpToLine,
  CheckSquare,
  Code2,
  Copy,
  FileText,
  Image as ImageIcon,
  LayoutGrid,
  Link2,
  Lock,
  MessageSquareQuote,
  Palette,
  Search,
  Trash2,
  Unlock,
  UserRound,
} from 'lucide-react';
import type { NodalNode, NodeAccent, NodeType } from '../../types/nodal';
import { clampPopoverPosition, type Point, type Size } from '../../lib/canvasMath';

export type ContextMenuState =
  | {
      kind: 'add';
      screenPos: Point;
      worldPos: Point;
    }
  | {
      kind: 'node';
      screenPos: Point;
      nodeId: string;
    };

export interface CanvasContextMenuProps {
  menu: ContextMenuState;
  containerSize: Size;
  targetNode?: NodalNode | null;
  onAddNode: (type: NodeType, worldPos: Point) => void;
  onDuplicateNode: (nodeId: string) => void;
  onSetAccent: (nodeId: string, accent: NodeAccent) => void;
  onToggleLock: (nodeId: string) => void;
  onBringToFront: (nodeId: string) => void;
  onSendToBack: (nodeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onClose: () => void;
}

interface AddMenuItem {
  type: NodeType;
  label: string;
  shortcut: string;
  section: 'SOCIAL & REFS' | 'CONTENT' | 'STRUCTURE';
  keywords: string;
  icon: React.ReactNode;
}

const ADD_MENU_ITEMS: AddMenuItem[] = [
  {
    type: 'creator',
    label: 'Creator Account',
    shortcut: 'A',
    section: 'SOCIAL & REFS',
    keywords: 'creator account artist profile twitter x artstation dribbble github',
    icon: <UserRound size={14} />,
  },
  {
    type: 'post',
    label: 'Social / Art Post',
    shortcut: 'S',
    section: 'SOCIAL & REFS',
    keywords: 'post tweet artwork x twitter artstation video media gallery',
    icon: <MessageSquareQuote size={14} />,
  },
  {
    type: 'image',
    label: 'Image Reference',
    shortcut: 'I',
    section: 'SOCIAL & REFS',
    keywords: 'image photo screenshot icon png svg art',
    icon: <ImageIcon size={14} />,
  },
  {
    type: 'link',
    label: 'Link / Bookmark',
    shortcut: 'L',
    section: 'SOCIAL & REFS',
    keywords: 'link url bookmark devforum docs web',
    icon: <Link2 size={14} />,
  },
  {
    type: 'text',
    label: 'Text Note',
    shortcut: 'T',
    section: 'CONTENT',
    keywords: 'markdown note text brief idea',
    icon: <FileText size={14} />,
  },
  {
    type: 'checklist',
    label: 'Checklist',
    shortcut: 'C',
    section: 'CONTENT',
    keywords: 'checklist todo tasks progress milestones',
    icon: <CheckSquare size={14} />,
  },
  {
    type: 'code',
    label: 'Code Snippet',
    shortcut: 'K',
    section: 'CONTENT',
    keywords: 'code luau typescript rust json css script snippet',
    icon: <Code2 size={14} />,
  },
  {
    type: 'palette',
    label: 'Color Palette',
    shortcut: 'P',
    section: 'CONTENT',
    keywords: 'color palette hex swatches theme tokens',
    icon: <Palette size={14} />,
  },
  {
    type: 'group',
    label: 'Group Frame',
    shortcut: 'G',
    section: 'STRUCTURE',
    keywords: 'group section frame container area layout',
    icon: <LayoutGrid size={14} />,
  },
];

const SECTIONS: Array<'SOCIAL & REFS' | 'CONTENT' | 'STRUCTURE'> = [
  'SOCIAL & REFS',
  'CONTENT',
  'STRUCTURE',
];

const ACCENTS: Array<{ value: NodeAccent; label: string }> = [
  { value: 'default', label: 'Neutral' },
  { value: 'blue', label: 'Google Blue' },
  { value: 'teal', label: 'Teal' },
  { value: 'amber', label: 'Amber' },
  { value: 'rose', label: 'Rose' },
  { value: 'violet', label: 'Violet' },
];

export const CanvasContextMenu: React.FC<CanvasContextMenuProps> = ({
  menu,
  containerSize,
  targetNode,
  onAddNode,
  onDuplicateNode,
  onSetAccent,
  onToggleLock,
  onBringToFront,
  onSendToBack,
  onDeleteNode,
  onClose,
}) => {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setQuery('');
    setActiveIndex(0);
    if (menu.kind === 'add') {
      requestAnimationFrame(() => searchRef.current?.focus());
    }
  }, [menu]);

  useEffect(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    const closeOutside = (e: Event) => {
      if (!menuRef.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener('keydown', onGlobalKey);
    document.addEventListener('pointerdown', closeOutside, true);
    document.addEventListener('contextmenu', closeOutside, true);
    return () => {
      window.removeEventListener('keydown', onGlobalKey);
      document.removeEventListener('pointerdown', closeOutside, true);
      document.removeEventListener('contextmenu', closeOutside, true);
    };
  }, [onClose]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return ADD_MENU_ITEMS;
    return ADD_MENU_ITEMS.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.keywords.includes(q) ||
        item.shortcut.toLowerCase() === q,
    );
  }, [query]);

  useEffect(() => {
    if (activeIndex >= filteredItems.length) {
      setActiveIndex(0);
    }
  }, [activeIndex, filteredItems.length]);

  const estimatedSize: Size =
    menu.kind === 'add'
      ? { width: 248, height: 396 }
      : { width: 244, height: 244 };

  const clampedPos = clampPopoverPosition(
    menu.screenPos,
    estimatedSize,
    containerSize,
    12,
  );

  if (menu.kind === 'node' && targetNode) {
    const currentAccent = targetNode.accent ?? 'default';
    return (
      <div
        ref={menuRef}
        className="nodal-context-menu"
        role="menu"
        aria-label="Node actions"
        style={{ left: clampedPos.x, top: clampedPos.y }}
        onPointerDown={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.preventDefault()}
      >
        <button
          type="button"
          className="nodal-context-item"
          role="menuitem"
          onClick={() => {
            onDuplicateNode(targetNode.id);
            onClose();
          }}
        >
          <Copy size={14} />
          <span className="nodal-context-item-label">Duplicate</span>
          <span className="nodal-kbd">Ctrl D</span>
        </button>

        <div className="nodal-accent-picker-row" role="group" aria-label="Accent tint">
          <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Accent</span>
          <div className="nodal-accent-picker-dots">
            {ACCENTS.map((item) => (
              <button
                key={item.value}
                type="button"
                className={`nodal-accent-swatch-btn ${
                  currentAccent === item.value ? 'is-current' : ''
                }`}
                data-accent={item.value}
                title={item.label}
                aria-label={`Set accent ${item.label}`}
                onClick={() => {
                  onSetAccent(targetNode.id, item.value);
                  onClose();
                }}
              />
            ))}
          </div>
        </div>

        <button
          type="button"
          className="nodal-context-item"
          role="menuitem"
          onClick={() => {
            onToggleLock(targetNode.id);
            onClose();
          }}
        >
          {targetNode.locked ? <Unlock size={14} /> : <Lock size={14} />}
          <span className="nodal-context-item-label">
            {targetNode.locked ? 'Unlock Node' : 'Lock Node'}
          </span>
        </button>

        <div className="nodal-context-divider" />

        <button
          type="button"
          className="nodal-context-item"
          role="menuitem"
          onClick={() => {
            onBringToFront(targetNode.id);
            onClose();
          }}
        >
          <ArrowUpToLine size={14} />
          <span className="nodal-context-item-label">Bring to Front</span>
        </button>

        <button
          type="button"
          className="nodal-context-item"
          role="menuitem"
          onClick={() => {
            onSendToBack(targetNode.id);
            onClose();
          }}
        >
          <ArrowDownToLine size={14} />
          <span className="nodal-context-item-label">Send to Back</span>
        </button>

        <div className="nodal-context-divider" />

        <button
          type="button"
          className="nodal-context-item is-danger"
          role="menuitem"
          onClick={() => {
            onDeleteNode(targetNode.id);
            onClose();
          }}
        >
          <Trash2 size={14} />
          <span className="nodal-context-item-label">Delete</span>
          <span className="nodal-kbd">Del</span>
        </button>
      </div>
    );
  }

  if (menu.kind !== 'add') return null;

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((idx) =>
        filteredItems.length > 0 ? (idx + 1) % filteredItems.length : 0,
      );
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((idx) =>
        filteredItems.length > 0
          ? (idx - 1 + filteredItems.length) % filteredItems.length
          : 0,
      );
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const picked = filteredItems[activeIndex];
      if (picked) {
        onAddNode(picked.type, menu.worldPos);
        onClose();
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }

    if (!query && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1) {
      const upper = e.key.toUpperCase();
      const direct = ADD_MENU_ITEMS.find((it) => it.shortcut === upper);
      if (direct) {
        e.preventDefault();
        onAddNode(direct.type, menu.worldPos);
        onClose();
      }
    }
  };

  return (
    <div
      ref={menuRef}
      className="nodal-context-menu"
      role="menu"
      aria-label="Add node"
      style={{ left: clampedPos.x, top: clampedPos.y }}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="nodal-context-search-wrap">
        <Search size={13} color="var(--text-tertiary)" />
        <input
          ref={searchRef}
          className="nodal-context-search-input"
          value={query}
          placeholder="Add node..."
          aria-label="Search node types"
          onChange={(e) => {
            setQuery(e.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={handleSearchKeyDown}
        />
        <span className="nodal-kbd">⇧A</span>
      </div>

      {filteredItems.length === 0 ? (
        <div
          style={{
            padding: '12px 8px',
            textAlign: 'center',
            fontSize: 11.5,
            color: 'var(--text-tertiary)',
          }}
        >
          No matching node type
        </div>
      ) : (
        SECTIONS.map((section) => {
          const sectionItems = filteredItems.filter((i) => i.section === section);
          if (sectionItems.length === 0) return null;
          return (
            <React.Fragment key={section}>
              <div className="nodal-context-section-label">{section}</div>
              {sectionItems.map((item) => {
                const flatIndex = filteredItems.indexOf(item);
                const isActive = flatIndex === activeIndex;
                return (
                  <button
                    key={item.type}
                    type="button"
                    role="menuitem"
                    className={`nodal-context-item ${isActive ? 'is-active' : ''}`}
                    onMouseEnter={() => setActiveIndex(flatIndex)}
                    onClick={() => {
                      onAddNode(item.type, menu.worldPos);
                      onClose();
                    }}
                  >
                    {item.icon}
                    <span className="nodal-context-item-label">{item.label}</span>
                    <span className="nodal-kbd">{item.shortcut}</span>
                  </button>
                );
              })}
            </React.Fragment>
          );
        })
      )}
    </div>
  );
};
