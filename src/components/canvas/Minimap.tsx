import React, { useMemo, useRef, useState } from 'react';
import { Map as MapIcon, Minimize2 } from 'lucide-react';
import type { NodalNode, ViewportState } from '../../types/nodal';
import { getNodesBounds, screenToWorld, type Size } from '../../lib/canvasMath';

export interface MinimapProps {
  nodes: NodalNode[];
  selectedNodeIds: string[];
  viewport: ViewportState;
  containerSize: Size;
  onPanToWorldPoint: (worldX: number, worldY: number) => void;
}

const MAP_W = 172;
const MAP_H = 110;
const PAD_X = 10;
const PAD_TOP = 10;
const PAD_BOTTOM = 22;

const ACCENT_FILL: Record<string, string> = {
  default: 'var(--border-strong)',
  blue: 'var(--tint-blue-dot)',
  teal: 'var(--tint-teal-dot)',
  amber: 'var(--tint-amber-dot)',
  rose: 'var(--tint-rose-dot)',
  violet: 'var(--tint-violet-dot)',
};

export const Minimap: React.FC<MinimapProps> = ({
  nodes,
  selectedNodeIds,
  viewport,
  containerSize,
  onPanToWorldPoint,
}) => {
  const [collapsed, setCollapsed] = useState(false);
  const draggingRef = useRef(false);
  const svgRef = useRef<SVGSVGElement>(null);

  const selectedSet = useMemo(() => new Set(selectedNodeIds), [selectedNodeIds]);

  const nodesBounds = useMemo(() => getNodesBounds(nodes), [nodes]);
  const layout = useMemo(() => {
    const viewTopLeft = screenToWorld({ x: 0, y: 0 }, viewport);
    const viewBottomRight = screenToWorld(
      { x: Math.max(200, containerSize.width), y: Math.max(200, containerSize.height) },
      viewport,
    );
    const viewRect = {
      x: viewTopLeft.x,
      y: viewTopLeft.y,
      width: viewBottomRight.x - viewTopLeft.x,
      height: viewBottomRight.y - viewTopLeft.y,
    };

    const minX = Math.min(
      viewRect.x,
      nodesBounds ? nodesBounds.x - 160 : viewRect.x - 100,
    );
    const minY = Math.min(
      viewRect.y,
      nodesBounds ? nodesBounds.y - 160 : viewRect.y - 100,
    );
    const maxX = Math.max(
      viewRect.x + viewRect.width,
      nodesBounds ? nodesBounds.x + nodesBounds.width + 160 : viewRect.x + viewRect.width + 100,
    );
    const maxY = Math.max(
      viewRect.y + viewRect.height,
      nodesBounds ? nodesBounds.y + nodesBounds.height + 160 : viewRect.y + viewRect.height + 100,
    );

    const spanW = Math.max(1, maxX - minX);
    const spanH = Math.max(1, maxY - minY);
    const usableW = MAP_W - PAD_X * 2;
    const usableH = MAP_H - PAD_TOP - PAD_BOTTOM;
    const scale = Math.min(usableW / spanW, usableH / spanH);
    const offsetX = PAD_X + (usableW - spanW * scale) / 2;
    const offsetY = PAD_TOP + (usableH - spanH * scale) / 2;

    const toMapX = (wx: number) => offsetX + (wx - minX) * scale;
    const toMapY = (wy: number) => offsetY + (wy - minY) * scale;
    const toWorld = (mx: number, my: number) => ({
      x: (mx - offsetX) / scale + minX,
      y: (my - offsetY) / scale + minY,
    });

    return { viewRect, scale, toMapX, toMapY, toWorld };
  }, [nodesBounds, viewport, containerSize]);

  const panFromPointer = (e: React.PointerEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const world = layout.toWorld(mx, my);
    onPanToWorldPoint(world.x, world.y);
  };

  if (collapsed) {
    return (
      <div
        className="nodal-minimap-shell nodal-minimap-collapsed"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="nodal-minimap-toggle"
          title="Expand minimap"
          onClick={() => setCollapsed(false)}
        >
          <MapIcon size={13} />
          <span>
            {nodes.length} {nodes.length === 1 ? 'node' : 'nodes'}
          </span>
        </button>
      </div>
    );
  }

  return (
    <div
      className="nodal-minimap-shell nodal-minimap-expanded"
      aria-label="Canvas spatial minimap"
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className="nodal-minimap-collapse-icon"
        title="Collapse minimap"
        aria-label="Collapse minimap"
        onClick={() => setCollapsed(true)}
      >
        <Minimize2 size={11} />
      </button>

      <svg
        ref={svgRef}
        className="nodal-minimap-svg"
        width={MAP_W}
        height={MAP_H}
        onPointerDown={(e) => {
          e.stopPropagation();
          draggingRef.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          panFromPointer(e);
        }}
        onPointerMove={(e) => {
          if (!draggingRef.current) return;
          panFromPointer(e);
        }}
        onPointerUp={(e) => {
          draggingRef.current = false;
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        }}
      >
        {/* Group frames first */}
        {nodes
          .filter((n) => n.type === 'group')
          .map((n) => (
            <rect
              key={n.id}
              x={layout.toMapX(n.x)}
              y={layout.toMapY(n.y)}
              width={Math.max(4, n.width * layout.scale)}
              height={Math.max(4, n.height * layout.scale)}
              rx={3}
              fill="var(--accent-softer)"
              stroke="var(--border-default)"
              strokeWidth={1}
              strokeDasharray="2 2"
            />
          ))}

        {/* Regular nodes */}
        {nodes
          .filter((n) => n.type !== 'group')
          .map((n) => {
            const isSel = selectedSet.has(n.id);
            const fill = isSel
              ? 'var(--accent)'
              : ACCENT_FILL[n.accent ?? 'default'] ?? 'var(--border-strong)';
            return (
              <rect
                key={n.id}
                x={layout.toMapX(n.x)}
                y={layout.toMapY(n.y)}
                width={Math.max(5, n.width * layout.scale)}
                height={Math.max(4, n.height * layout.scale)}
                rx={2}
                fill={fill}
                fillOpacity={isSel ? 0.92 : 0.65}
              />
            );
          })}

        {/* Active Viewport Camera Rect */}
        <rect
          x={layout.toMapX(layout.viewRect.x)}
          y={layout.toMapY(layout.viewRect.y)}
          width={Math.max(10, layout.viewRect.width * layout.scale)}
          height={Math.max(8, layout.viewRect.height * layout.scale)}
          rx={2.5}
          fill="var(--accent-softer)"
          stroke="var(--accent)"
          strokeWidth={1.2}
        />
      </svg>

      <span className="nodal-minimap-count">
        {nodes.length} {nodes.length === 1 ? 'node' : 'nodes'}
      </span>
    </div>
  );
};
