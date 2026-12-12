import React, { useState } from 'react';
import { Check, Plus, X } from 'lucide-react';
import type {
  ChecklistNode as ChecklistNodeModel,
  PortSide,
  ViewportState,
} from '../../../types/nodal';
import { generateCanvasId } from '../../../state/canvasStore';
import type { AiActiveNodeHighlight } from '../../../state/aiChoreographer';
import { NodeCard } from './NodeCard';

export interface ChecklistNodeProps {
  node: ChecklistNodeModel;
  viewport: ViewportState;
  selected: boolean;
  isDragging?: boolean;
  isConnectTarget?: boolean;
  aiHighlight?: AiActiveNodeHighlight | null;
  onSelect: (nodeId: string, shiftKey: boolean) => void;
  onStartDrag: (nodeId: string, e: React.PointerEvent) => void;
  onStartResize: (nodeId: string, e: React.PointerEvent) => void;
  onStartConnect: (nodeId: string, side: PortSide, e: React.PointerEvent) => void;
  onContextMenu: (nodeId: string, e: React.MouseEvent) => void;
  onUpdateData: (
    id: string,
    patch: Partial<ChecklistNodeModel['data']>,
    recordHistory?: boolean,
  ) => void;
}

export const ChecklistNode: React.FC<ChecklistNodeProps> = ({
  node,
  viewport,
  selected,
  isDragging,
  isConnectTarget,
  aiHighlight,
  onSelect,
  onStartDrag,
  onStartResize,
  onStartConnect,
  onContextMenu,
  onUpdateData,
}) => {
  const [newItemText, setNewItemText] = useState('');
  const editingHistoryPushedRef = React.useRef(false);

  const items = node.data.items;
  const doneCount = items.filter((item) => item.done).length;
  const totalCount = items.length;
  const pct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;

  const toggleItem = (itemId: string) => {
    if (node.locked) return;
    onUpdateData(
      node.id,
      {
        items: items.map((it) =>
          it.id === itemId ? { ...it, done: !it.done } : it,
        ),
      },
      true,
    );
  };

  const updateItemText = (itemId: string, text: string) => {
    const shouldRecord = !editingHistoryPushedRef.current;
    editingHistoryPushedRef.current = true;
    onUpdateData(
      node.id,
      {
        items: items.map((it) => (it.id === itemId ? { ...it, text } : it)),
      },
      shouldRecord,
    );
  };

  const deleteItem = (itemId: string) => {
    if (node.locked) return;
    onUpdateData(
      node.id,
      { items: items.filter((it) => it.id !== itemId) },
      true,
    );
  };

  const addItem = () => {
    if (node.locked) return;
    const trimmed = newItemText.trim();
    if (!trimmed) return;
    setNewItemText('');
    onUpdateData(
      node.id,
      {
        items: [
          ...items,
          { id: generateCanvasId('item'), text: trimmed, done: false },
        ],
      },
      true,
    );
  };

  return (
    <NodeCard
      node={node}
      viewport={viewport}
      title={node.data.title || 'Checklist'}
      onTitleChange={(nextTitle) => onUpdateData(node.id, { title: nextTitle }, true)}
      headerRight={
        <span className="nodal-node-pill" aria-label={`${doneCount} of ${totalCount} done`}>
          {doneCount} / {totalCount}
        </span>
      }
      selected={selected}
      isDragging={isDragging}
      isConnectTarget={isConnectTarget}
      aiHighlight={aiHighlight}
      onSelect={onSelect}
      onStartDrag={onStartDrag}
      onStartResize={onStartResize}
      onStartConnect={onStartConnect}
      onContextMenu={onContextMenu}
    >
      <div
        className="nodal-checklist-progress-track"
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className="nodal-checklist-progress-fill"
          style={{ width: `${pct}%` }}
        />
      </div>

      <div className="nodal-checklist-list">
        {items.map((item) => (
          <div key={item.id} className="nodal-checklist-row">
            <button
              type="button"
              role="checkbox"
              aria-checked={item.done}
              aria-label={`Mark "${item.text || 'item'}" ${item.done ? 'incomplete' : 'complete'}`}
              className={`nodal-checkbox-btn ${item.done ? 'is-checked' : ''}`}
              onClick={() => toggleItem(item.id)}
            >
              {item.done && <Check size={10} strokeWidth={3} />}
            </button>
            <input
              className={`nodal-checklist-item-input ${item.done ? 'is-done' : ''}`}
              value={item.text}
              placeholder="Task description..."
              disabled={node.locked}
              onFocus={() => {
                editingHistoryPushedRef.current = false;
              }}
              onBlur={() => {
                editingHistoryPushedRef.current = false;
              }}
              onChange={(e) => updateItemText(item.id, e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                  e.currentTarget.blur();
                }
              }}
            />
            {!node.locked && (
              <button
                type="button"
                className="nodal-checklist-del-btn"
                title="Remove item"
                aria-label="Remove checklist item"
                onClick={() => deleteItem(item.id)}
              >
                <X size={12} />
              </button>
            )}
          </div>
        ))}
      </div>

      {!node.locked && (
        <div className="nodal-checklist-add-row">
          <Plus size={13} color="var(--text-tertiary)" />
          <input
            className="nodal-checklist-add-input"
            value={newItemText}
            placeholder="Add item and press Enter..."
            aria-label="Add checklist item"
            onChange={(e) => setNewItemText(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') {
                e.preventDefault();
                addItem();
              }
            }}
          />
        </div>
      )}
    </NodeCard>
  );
};
