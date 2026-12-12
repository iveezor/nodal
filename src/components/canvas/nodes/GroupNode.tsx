import React, { useEffect, useRef, useState } from 'react';
import { Lock } from 'lucide-react';
import type { GroupNode as GroupNodeModel, ViewportState } from '../../../types/nodal';
import type { AiActiveNodeHighlight } from '../../../state/aiChoreographer';
import { isInteractiveTarget } from './NodeCard';

export interface GroupNodeProps {
  node: GroupNodeModel;
  viewport: ViewportState;
  memberCount: number;
  selected: boolean;
  aiHighlight?: AiActiveNodeHighlight | null;
  onSelect: (nodeId: string, shiftKey: boolean) => void;
  onStartDrag: (nodeId: string, e: React.PointerEvent) => void;
  onStartResize: (nodeId: string, e: React.PointerEvent) => void;
  onContextMenu: (nodeId: string, e: React.MouseEvent) => void;
  onUpdateData: (
    id: string,
    patch: Partial<GroupNodeModel['data']>,
    recordHistory?: boolean,
  ) => void;
}

export const GroupNode: React.FC<GroupNodeProps> = ({
  node,
  viewport,
  memberCount,
  selected,
  aiHighlight = null,
  onSelect,
  onStartDrag,
  onStartResize,
  onContextMenu,
  onUpdateData,
}) => {
  const [editingTitle, setEditingTitle] = useState(false);
  const [editingSubtitle, setEditingSubtitle] = useState(false);
  const [draftTitle, setDraftTitle] = useState(node.data.title);
  const [draftSubtitle, setDraftSubtitle] = useState(node.data.subtitle ?? '');
  const titleRef = useRef<HTMLInputElement>(null);
  const subRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDraftTitle(node.data.title);
  }, [node.data.title]);

  useEffect(() => {
    setDraftSubtitle(node.data.subtitle ?? '');
  }, [node.data.subtitle]);

  useEffect(() => {
    if (editingTitle && titleRef.current) {
      titleRef.current.focus();
      titleRef.current.select();
    }
  }, [editingTitle]);

  useEffect(() => {
    if (editingSubtitle && subRef.current) {
      subRef.current.focus();
      subRef.current.select();
    }
  }, [editingSubtitle]);

  const commitTitle = () => {
    setEditingTitle(false);
    const trimmed = draftTitle.trim();
    if (trimmed && trimmed !== node.data.title) {
      onUpdateData(node.id, { title: trimmed }, true);
    } else {
      setDraftTitle(node.data.title);
    }
  };

  const commitSubtitle = () => {
    setEditingSubtitle(false);
    if (draftSubtitle !== (node.data.subtitle ?? '')) {
      onUpdateData(node.id, { subtitle: draftSubtitle }, true);
    }
  };

  const accent = node.accent ?? 'blue';
  const screenX = node.x * viewport.zoom + viewport.x;
  const screenY = node.y * viewport.zoom + viewport.y;

  const handleHeaderPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (isInteractiveTarget(e.target)) {
      if (!selected) onSelect(node.id, e.shiftKey);
      return;
    }
    onStartDrag(node.id, e);
  };

  return (
    <div
      className="nodal-group-pos"
      style={{
        transform: `translate3d(${screenX}px, ${screenY}px, 0)`,
        zIndex: Math.max(0, node.zIndex),
      }}
    >
      <div
        className={[
          'nodal-group-card',
          selected ? 'is-selected' : '',
          node.locked ? 'is-locked' : '',
          aiHighlight ? 'is-ai-active' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        data-node-id={node.id}
        data-node-type="group"
        data-accent={accent}
        data-ai-active={aiHighlight ? 'true' : undefined}
        style={{
          zoom: viewport.zoom,
          width: `${node.width}px`,
          height: `${node.height}px`,
        }}
      >
        <div
          className="nodal-group-header"
          data-cursor={node.locked ? 'default' : 'grab'}
          onPointerDown={handleHeaderPointerDown}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onContextMenu(node.id, e);
          }}
        >
          <span className="nodal-node-dot" aria-hidden="true" />
          <div className="nodal-group-title-wrap">
            {editingTitle ? (
              <input
                ref={titleRef}
                className="nodal-node-title-input"
                style={{ maxWidth: 220 }}
                value={draftTitle}
                aria-label="Group title"
                onChange={(e) => setDraftTitle(e.target.value)}
                onBlur={commitTitle}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') commitTitle();
                  if (e.key === 'Escape') {
                    setDraftTitle(node.data.title);
                    setEditingTitle(false);
                  }
                }}
              />
            ) : (
              <span
                className="nodal-group-title"
                title="Drag to move group and enclosed cards • Double-click to rename"
                onDoubleClick={(e) => {
                  if (node.locked) return;
                  e.stopPropagation();
                  setEditingTitle(true);
                }}
              >
                {node.data.title || 'Section Group'}
              </span>
            )}

            {editingSubtitle ? (
              <input
                ref={subRef}
                className="nodal-group-subtitle-input"
                value={draftSubtitle}
                placeholder="Subtitle..."
                aria-label="Group subtitle"
                onChange={(e) => setDraftSubtitle(e.target.value)}
                onBlur={commitSubtitle}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') commitSubtitle();
                  if (e.key === 'Escape') {
                    setDraftSubtitle(node.data.subtitle ?? '');
                    setEditingSubtitle(false);
                  }
                }}
              />
            ) : (
              <span
                className="nodal-group-subtitle"
                onDoubleClick={(e) => {
                  if (node.locked) return;
                  e.stopPropagation();
                  setEditingSubtitle(true);
                }}
              >
                {node.data.subtitle || ''}
              </span>
            )}
          </div>

          {node.locked && (
            <span className="nodal-node-lock-badge" title="Locked">
              <Lock size={11} />
            </span>
          )}
          <span className="nodal-group-count-pill">
            {memberCount} {memberCount === 1 ? 'card' : 'cards'}
          </span>
        </div>

        {!node.locked && (
          <div
            className="nodal-resize-handle"
            data-cursor="resize"
            title="Drag to resize group"
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.stopPropagation();
              onStartResize(node.id, e);
            }}
          >
            <svg width="10" height="10" viewBox="0 0 9 9" fill="none" aria-hidden="true">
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
