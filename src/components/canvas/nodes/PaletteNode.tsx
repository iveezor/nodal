import React, { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type {
  PaletteNode as PaletteNodeModel,
  PaletteSwatch,
  PortSide,
  ViewportState,
} from '../../../types/nodal';
import { generateCanvasId } from '../../../state/canvasStore';
import type { CanvasToastPayload } from '../CanvasWorkspace';
import type { AiActiveNodeHighlight } from '../../../state/aiChoreographer';
import { NodeCard } from './NodeCard';

export interface PaletteNodeProps {
  node: PaletteNodeModel;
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
    patch: Partial<PaletteNodeModel['data']>,
    recordHistory?: boolean,
  ) => void;
  onNotify?: (toast: CanvasToastPayload) => void;
}

const DEFAULT_NEW_COLORS = ['#8AB4F8', '#81C995', '#FDD663', '#F28B82', '#C58AF9', '#78D9EC'];

function normalizeHex(input: string): string {
  const clean = input.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(clean)) return `#${clean.toUpperCase()}`;
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    const expanded = clean
      .split('')
      .map((c) => c + c)
      .join('');
    return `#${expanded.toUpperCase()}`;
  }
  return input.startsWith('#') ? input.toUpperCase() : `#${input.toUpperCase()}`;
}

export const PaletteNode: React.FC<PaletteNodeProps> = ({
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
  onNotify,
}) => {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [editingSwatchId, setEditingSwatchId] = useState<string | null>(null);

  const swatches = node.data.swatches;
  const activeSwatch = swatches.find((s) => s.id === editingSwatchId) ?? null;

  const copyHex = async (swatch: PaletteSwatch) => {
    const hex = swatch.hex.toUpperCase();
    try {
      await navigator.clipboard.writeText(hex);
      setCopiedId(swatch.id);
      onNotify?.({
        title: `Copied ${hex}`,
        description: swatch.label || undefined,
        variant: 'info',
      });
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === swatch.id ? null : cur));
      }, 1200);
    } catch {
      onNotify?.({ title: 'Could not copy hex color', variant: 'warning' });
    }
  };

  const addSwatch = () => {
    if (node.locked) return;
    const nextColor =
      DEFAULT_NEW_COLORS[swatches.length % DEFAULT_NEW_COLORS.length];
    const next: PaletteSwatch = {
      id: generateCanvasId('sw'),
      hex: nextColor,
      label: `Color ${swatches.length + 1}`,
    };
    onUpdateData(node.id, { swatches: [...swatches, next] }, true);
    setEditingSwatchId(next.id);
  };

  const updateSwatch = (
    swatchId: string,
    patch: Partial<PaletteSwatch>,
    recordHistory = false,
  ) => {
    onUpdateData(
      node.id,
      {
        swatches: swatches.map((s) =>
          s.id === swatchId ? { ...s, ...patch } : s,
        ),
      },
      recordHistory,
    );
  };

  const removeSwatch = (swatchId: string) => {
    if (node.locked) return;
    onUpdateData(
      node.id,
      { swatches: swatches.filter((s) => s.id !== swatchId) },
      true,
    );
    if (editingSwatchId === swatchId) setEditingSwatchId(null);
  };

  return (
    <NodeCard
      node={node}
      viewport={viewport}
      title={node.data.title || 'Color Palette'}
      onTitleChange={(nextTitle) => onUpdateData(node.id, { title: nextTitle }, true)}
      headerRight={
        <>
          <span className="nodal-node-pill">
            {swatches.length} {swatches.length === 1 ? 'color' : 'colors'}
          </span>
          {!node.locked && (
            <button
              type="button"
              className="nodal-node-icon-btn"
              title="Add color swatch"
              aria-label="Add color swatch"
              onClick={addSwatch}
            >
              <Plus size={12} />
            </button>
          )}
        </>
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
      {swatches.length === 0 ? (
        <span className="nodal-text-placeholder" style={{ fontSize: 11.5 }}>
          No swatches yet — click + in the header to add a color.
        </span>
      ) : (
        <div className="nodal-palette-grid">
          {swatches.map((swatch) => (
            <div key={swatch.id} className="nodal-swatch-item">
              <button
                type="button"
                className="nodal-swatch-block"
                style={{ backgroundColor: swatch.hex }}
                title={`Click to copy ${swatch.hex}`}
                onClick={() => void copyHex(swatch)}
              >
                {copiedId === swatch.id && (
                  <span className="nodal-swatch-copied">Copied</span>
                )}
              </button>
              <span
                className="nodal-swatch-hex"
                data-nodal-interactive="true"
                title="Click to edit swatch"
                onClick={() => {
                  if (node.locked) return;
                  setEditingSwatchId((cur) => (cur === swatch.id ? null : swatch.id));
                }}
              >
                {swatch.hex}
              </span>
              <span className="nodal-swatch-label" title={swatch.label}>
                {swatch.label || '—'}
              </span>
            </div>
          ))}
        </div>
      )}

      {activeSwatch && !node.locked && (
        <div className="nodal-swatch-editor-bar">
          <input
            type="color"
            className="nodal-swatch-color-input"
            value={
              /^#[0-9a-fA-F]{6}$/.test(activeSwatch.hex)
                ? activeSwatch.hex
                : '#8AB4F8'
            }
            aria-label="Pick swatch color"
            onChange={(e) =>
              updateSwatch(activeSwatch.id, { hex: e.target.value.toUpperCase() }, false)
            }
          />
          <input
            className="nodal-swatch-text-input is-hex"
            value={activeSwatch.hex}
            aria-label="Hex value"
            onChange={(e) =>
              updateSwatch(activeSwatch.id, { hex: e.target.value }, false)
            }
            onBlur={(e) =>
              updateSwatch(
                activeSwatch.id,
                { hex: normalizeHex(e.target.value) },
                true,
              )
            }
            onKeyDown={(e) => e.stopPropagation()}
          />
          <input
            className="nodal-swatch-text-input is-label"
            value={activeSwatch.label}
            placeholder="Label"
            aria-label="Swatch label"
            onChange={(e) =>
              updateSwatch(activeSwatch.id, { label: e.target.value }, false)
            }
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') setEditingSwatchId(null);
            }}
          />
          <button
            type="button"
            className="nodal-node-icon-btn"
            title="Delete swatch"
            aria-label="Delete color swatch"
            onClick={() => removeSwatch(activeSwatch.id)}
          >
            <Trash2 size={12} />
          </button>
        </div>
      )}
    </NodeCard>
  );
};
