import React, { useEffect, useRef, useState } from 'react';
import { Lock } from 'lucide-react';
import type { NodalNode, PortSide, ViewportState } from '../../../types/nodal';
import type { AiActiveNodeHighlight } from '../../../state/aiChoreographer';

export interface NodeCardProps {
  node: NodalNode;
  viewport: ViewportState;
  title: string;
  onTitleChange?: (nextTitle: string) => void;
  headerRight?: React.ReactNode;
  selected: boolean;
  isDragging?: boolean;
  isConnectTarget?: boolean;
  aiHighlight?: AiActiveNodeHighlight | null;
  autoHeight?: boolean;
  zBoost?: number;
  onSelect: (nodeId: string, shiftKey: boolean) => void;
  onStartDrag: (nodeId: string, e: React.PointerEvent) => void;
  onStartResize: (nodeId: string, e: React.PointerEvent) => void;
  onStartConnect: (nodeId: string, side: PortSide, e: React.PointerEvent) => void;
  onContextMenu: (nodeId: string, e: React.MouseEvent) => void;
  children: React.ReactNode;
}

const PORTS: PortSide[] = ['top', 'right', 'bottom', 'left'];

export function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest(
      'input, textarea, select, button, a, label, video, [contenteditable="true"], [data-nodal-interactive="true"]',
    ),
  );
}

export const NodeCard: React.FC<NodeCardProps> = ({
  node,
  viewport,
  title,
  onTitleChange,
  headerRight,
  selected,
  isDragging = false,
  isConnectTarget = false,
  aiHighlight = null,
  autoHeight = false,
  zBoost = 0,
  onSelect,
  onStartDrag,
  onStartResize,
  onStartConnect,
  onContextMenu,
  children,
}) => {
  const [editingTitle, setEditingTitle] = useState(false);
  const [draftTitle, setDraftTitle] = useState(title);
  const titleInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDraftTitle(title);
  }, [title]);

  useEffect(() => {
    if (editingTitle && titleInputRef.current) {
      titleInputRef.current.focus();
      titleInputRef.current.select();
    }
  }, [editingTitle]);

  const commitTitle = () => {
    setEditingTitle(false);
    const trimmed = draftTitle.trim();
    if (onTitleChange && trimmed !== title) {
      onTitleChange(trimmed || title);
    } else {
      setDraftTitle(title);
    }
  };

  const accent = node.accent ?? 'default';
  const isAccented = accent !== 'default';
  const zIndex =
    (selected ? 10000 : aiHighlight ? 8000 : 1000) + zBoost + node.zIndex;

  // Screen-space pure translation on outer wrapper + native CSS `zoom` on inner card
  // so Blink/WebKit rasterizes text, SVGs, borders, and images at true native DPI!
  const screenX = node.x * viewport.zoom + viewport.x;
  const screenY = node.y * viewport.zoom + viewport.y;

  const handleCardPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();

    if (isInteractiveTarget(e.target)) {
      if (!selected) {
        onSelect(node.id, e.shiftKey);
      }
      return;
    }

    onStartDrag(node.id, e);
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    onContextMenu(node.id, e);
  };

  return (
    <div
      className="nodal-node-pos"
      style={{
        transform: `translate3d(${screenX}px, ${screenY}px, 0)`,
        zIndex,
      }}
    >
      <div
        className={[
          'nodal-node-card',
          isAccented ? 'is-accented' : '',
          selected ? 'is-selected' : '',
          isDragging ? 'is-dragging' : '',
          node.locked ? 'is-locked' : '',
          isConnectTarget ? 'is-connect-target' : '',
          aiHighlight ? 'is-ai-active' : '',
          autoHeight ? 'is-auto-height' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        data-node-id={node.id}
        data-node-type={node.type}
        data-accent={accent}
        data-ai-active={aiHighlight ? 'true' : undefined}
        data-cursor={isDragging ? 'grabbing' : node.locked ? 'default' : 'grab'}
        style={{
          zoom: viewport.zoom,
          width: `${node.width}px`,
          height: autoHeight ? 'auto' : `${node.height}px`,
          minHeight: autoHeight ? `${node.height}px` : undefined,
        }}
        onPointerDown={handleCardPointerDown}
        onContextMenu={handleContextMenu}
      >
        {aiHighlight && (
          <div className="nodal-node-ai-badge" aria-live="polite">
            <span className="nodal-node-ai-spark" aria-hidden="true">
              ✦
            </span>
            <span>{aiHighlight.badge}</span>
          </div>
        )}

        <div
          className="nodal-node-header"
          data-cursor={isDragging ? 'grabbing' : node.locked ? 'default' : 'grab'}
        >
          <span className="nodal-node-dot" aria-hidden="true" />
          {editingTitle && onTitleChange ? (
            <input
              ref={titleInputRef}
              className="nodal-node-title-input"
              value={draftTitle}
              aria-label="Node title"
              onChange={(e) => setDraftTitle(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') commitTitle();
                if (e.key === 'Escape') {
                  setDraftTitle(title);
                  setEditingTitle(false);
                }
              }}
            />
          ) : (
            <span
              className="nodal-node-title"
              title={onTitleChange ? `${title} (double-click to rename)` : title}
              onDoubleClick={(e) => {
                if (!onTitleChange || node.locked) return;
                e.stopPropagation();
                setEditingTitle(true);
              }}
            >
              {title}
            </span>
          )}
          <div className="nodal-node-header-right">
            {node.locked && (
              <span className="nodal-node-lock-badge" title="Locked">
                <Lock size={11} />
              </span>
            )}
            {headerRight}
          </div>
        </div>

        <div className="nodal-node-body">{children}</div>

        {/* 4 Connection Ports */}
        {PORTS.map((side) => (
          <div
            key={side}
            className={`nodal-port nodal-port-${side}`}
            data-port-node-id={node.id}
            data-port-side={side}
            data-cursor="pointer"
            title="Drag to connect"
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.stopPropagation();
              onStartConnect(node.id, side, e);
            }}
          />
        ))}

        {/* Bottom-Right Resize Grip */}
        {!node.locked && (
          <div
            className="nodal-resize-handle"
            data-cursor="resize"
            title="Drag to resize"
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.stopPropagation();
              onStartResize(node.id, e);
            }}
          >
            <svg width="9" height="9" viewBox="0 0 9 9" fill="none" aria-hidden="true">
              <path
                d="M8 1L1 8M8 4.5L4.5 8"
                stroke="currentColor"
                strokeWidth="1.25"
                strokeLinecap="round"
              />
            </svg>
          </div>
        )}
      </div>
    </div>
  );
};
