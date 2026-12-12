import React, { useEffect, useMemo, useState } from 'react';
import { Minus, MoreHorizontal, Trash2 } from 'lucide-react';
import type {
  NodalEdge,
  NodalNode,
  PortSide,
  ViewportState,
} from '../../types/nodal';
import {
  computeScreenEdgeBezier,
  getEdgeStrokeWidth,
  getOppositePortSide,
  getPortPosition,
  worldToScreen,
  type AlignmentGuide,
  type Point,
} from '../../lib/canvasMath';
import {
  evaluatePartialBezier,
  type AiAnimatedEdgeState,
} from '../../state/aiChoreographer';

export interface DraftEdgeState {
  fromNodeId: string;
  fromSide: PortSide;
  cursorWorld: Point;
  targetNodeId?: string;
  targetSide?: PortSide;
}

export interface EdgeLayerProps {
  nodes: NodalNode[];
  edges: NodalEdge[];
  viewport: ViewportState;
  selectedEdgeId: string | null;
  draftEdge: DraftEdgeState | null;
  aiAnimatedEdge?: AiAnimatedEdgeState | null;
  alignmentGuides: AlignmentGuide[];
  onSelectEdge: (edgeId: string) => void;
  onUpdateEdge: (
    edgeId: string,
    patch: Partial<Pick<NodalEdge, 'label' | 'style'>>,
  ) => void;
  onDeleteEdge: (edgeId: string) => void;
}

export const EdgeLayer: React.FC<EdgeLayerProps> = ({
  nodes,
  edges,
  viewport,
  selectedEdgeId,
  draftEdge,
  aiAnimatedEdge = null,
  alignmentGuides,
  onSelectEdge,
  onUpdateEdge,
  onDeleteEdge,
}) => {
  const nodeMap = useMemo(() => {
    const map = new Map<string, NodalNode>();
    for (const node of nodes) map.set(node.id, node);
    return map;
  }, [nodes]);

  const strokeWidth = getEdgeStrokeWidth(viewport.zoom, 1.6);
  const selectedStrokeWidth = getEdgeStrokeWidth(viewport.zoom, 2.2);
  const dotRadius = Math.max(2.2, Math.min(4.8, 3.0 * viewport.zoom));
  const dashPattern = `${(6 * Math.max(0.75, Math.min(1.6, viewport.zoom))).toFixed(1)} ${(4 * Math.max(0.75, Math.min(1.6, viewport.zoom))).toFixed(1)}`;

  const renderedEdges = useMemo(() => {
    return edges
      .map((edge) => {
        const fromNode = nodeMap.get(edge.fromNodeId);
        const toNode = nodeMap.get(edge.toNodeId);
        if (!fromNode || !toNode) return null;
        const fromWorld = getPortPosition(fromNode, edge.fromSide);
        const toWorld = getPortPosition(toNode, edge.toSide);
        const geom = computeScreenEdgeBezier(
          fromWorld,
          edge.fromSide,
          toWorld,
          edge.toSide,
          viewport,
        );
        const fromScreen = worldToScreen(fromWorld, viewport);
        const toScreen = worldToScreen(toWorld, viewport);
        return { edge, fromScreen, toScreen, geom };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
  }, [edges, nodeMap, viewport]);

  const draftGeometry = useMemo(() => {
    if (!draftEdge) return null;
    const fromNode = nodeMap.get(draftEdge.fromNodeId);
    if (!fromNode) return null;
    const fromWorld = getPortPosition(fromNode, draftEdge.fromSide);
    let toWorld = draftEdge.cursorWorld;
    let toSide = getOppositePortSide(draftEdge.fromSide);

    if (draftEdge.targetNodeId && draftEdge.targetSide) {
      const targetNode = nodeMap.get(draftEdge.targetNodeId);
      if (targetNode) {
        toWorld = getPortPosition(targetNode, draftEdge.targetSide);
        toSide = draftEdge.targetSide;
      }
    }

    return computeScreenEdgeBezier(
      fromWorld,
      draftEdge.fromSide,
      toWorld,
      toSide,
      viewport,
    );
  }, [draftEdge, nodeMap, viewport]);

  const aiEdgeGeometry = useMemo(() => {
    if (!aiAnimatedEdge) return null;
    const fromNode = nodeMap.get(aiAnimatedEdge.fromNodeId);
    const toNode = nodeMap.get(aiAnimatedEdge.toNodeId);
    if (!fromNode || !toNode) return null;

    const fromWorld = getPortPosition(fromNode, aiAnimatedEdge.fromSide);
    const toWorld = getPortPosition(toNode, aiAnimatedEdge.toSide);
    const full = computeScreenEdgeBezier(
      fromWorld,
      aiAnimatedEdge.fromSide,
      toWorld,
      aiAnimatedEdge.toSide,
      viewport,
    );
    const fromScreen = worldToScreen(fromWorld, viewport);
    const toScreen = worldToScreen(toWorld, viewport);
    const partial = evaluatePartialBezier(
      fromScreen,
      full.c1,
      full.c2,
      toScreen,
      aiAnimatedEdge.progress,
    );
    return { ...partial, fromScreen, style: aiAnimatedEdge.style };
  }, [aiAnimatedEdge, nodeMap, viewport]);

  const screenGuides = useMemo(() => {
    return alignmentGuides.map((guide) => {
      if (guide.orientation === 'vertical') {
        const p1 = worldToScreen({ x: guide.position, y: guide.start }, viewport);
        const p2 = worldToScreen({ x: guide.position, y: guide.end }, viewport);
        return { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y };
      }
      const p1 = worldToScreen({ x: guide.start, y: guide.position }, viewport);
      const p2 = worldToScreen({ x: guide.end, y: guide.position }, viewport);
      return { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y };
    });
  }, [alignmentGuides, viewport]);

  const selectedRendered = renderedEdges.find(
    (item) => item.edge.id === selectedEdgeId,
  );

  const [labelDraft, setLabelDraft] = useState(
    selectedRendered?.edge.label ?? '',
  );

  useEffect(() => {
    setLabelDraft(selectedRendered?.edge.label ?? '');
  }, [selectedRendered?.edge.id, selectedRendered?.edge.label]);

  const commitEdgeLabel = () => {
    if (!selectedRendered) return;
    if (labelDraft !== (selectedRendered.edge.label ?? '')) {
      onUpdateEdge(selectedRendered.edge.id, { label: labelDraft });
    }
  };

  return (
    <>
      <svg
        className="nodal-edges-layer"
        aria-label="Node connectors"
      >
        {/* Crisp Screen-Space Alignment Guides */}
        {screenGuides.map((g, index) => (
          <line
            key={`guide-${index}`}
            className="nodal-alignment-guide"
            x1={g.x1}
            y1={g.y1}
            x2={g.x2}
            y2={g.y2}
          />
        ))}

        {/* Saved Edges in Native Screen Vector Coordinates */}
        {renderedEdges.map(({ edge, fromScreen, toScreen, geom }) => {
          const isSelected = edge.id === selectedEdgeId;
          return (
            <g
              key={edge.id}
              className={`nodal-edge-group ${isSelected ? 'is-selected' : ''}`}
            >
              <path
                className="nodal-edge-hit"
                d={geom.path}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onSelectEdge(edge.id);
                }}
              />
              <path
                className="nodal-edge-path"
                d={geom.path}
                style={{
                  strokeWidth: isSelected ? selectedStrokeWidth : strokeWidth,
                }}
                strokeDasharray={edge.style === 'dashed' ? dashPattern : undefined}
              />
              <circle
                cx={fromScreen.x}
                cy={fromScreen.y}
                r={dotRadius * 0.9}
                fill={
                  isSelected
                    ? 'var(--edge-stroke-active)'
                    : 'var(--edge-stroke)'
                }
              />
              <circle
                cx={toScreen.x}
                cy={toScreen.y}
                r={dotRadius}
                fill={
                  isSelected
                    ? 'var(--edge-stroke-active)'
                    : 'var(--edge-stroke)'
                }
              />
            </g>
          );
        })}

        {/* Live Draft Edge Preview */}
        {draftGeometry && (
          <path
            className="nodal-edge-preview"
            d={draftGeometry.path}
            style={{ strokeWidth: selectedStrokeWidth }}
          />
        )}

        {/* Live Choreographed AI Growing Bezier Edge */}
        {aiEdgeGeometry && (
          <g className="nodal-ai-edge-group">
            <path
              className="nodal-ai-edge-glow"
              d={aiEdgeGeometry.path}
              style={{ strokeWidth: selectedStrokeWidth * 3.2 }}
            />
            <path
              className="nodal-ai-edge-path"
              d={aiEdgeGeometry.path}
              style={{ strokeWidth: selectedStrokeWidth * 1.15 }}
              strokeDasharray={
                aiEdgeGeometry.style === 'dashed' ? dashPattern : undefined
              }
            />
            <circle
              cx={aiEdgeGeometry.fromScreen.x}
              cy={aiEdgeGeometry.fromScreen.y}
              r={dotRadius * 1.1}
              fill="var(--accent)"
            />
            <circle
              cx={aiEdgeGeometry.tip.x}
              cy={aiEdgeGeometry.tip.y}
              r={dotRadius * 1.45}
              fill="var(--accent)"
              className="nodal-ai-edge-tip"
            />
          </g>
        )}
      </svg>

      {/* Screen-Space Crisp Edge Label Pills & Toolbar */}
      <div className="nodal-edge-labels-layer">
        {renderedEdges.map(({ edge, geom }) => {
          if (!edge.label) return null;
          const isSelected = edge.id === selectedEdgeId;
          return (
            <button
              key={`lbl-${edge.id}`}
              type="button"
              className={`nodal-edge-label-pill ${isSelected ? 'is-selected' : ''}`}
              style={{ left: geom.midPoint.x, top: geom.midPoint.y }}
              onPointerDown={(e) => {
                e.stopPropagation();
                onSelectEdge(edge.id);
              }}
            >
              {edge.label}
            </button>
          );
        })}

        {selectedRendered && (
          <div
            className="nodal-edge-toolbar"
            style={{
              left: selectedRendered.geom.midPoint.x,
              top: selectedRendered.geom.midPoint.y,
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <input
              className="nodal-edge-label-input"
              value={labelDraft}
              placeholder="Edge label..."
              aria-label="Connector label"
              onChange={(e) => setLabelDraft(e.target.value)}
              onBlur={commitEdgeLabel}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                  commitEdgeLabel();
                  e.currentTarget.blur();
                }
              }}
            />
            <button
              type="button"
              className={`nodal-node-icon-btn ${
                selectedRendered.edge.style === 'dashed' ? 'is-active' : ''
              }`}
              title={
                selectedRendered.edge.style === 'dashed'
                  ? 'Switch to solid line'
                  : 'Switch to dashed line'
              }
              onClick={() =>
                onUpdateEdge(selectedRendered.edge.id, {
                  style:
                    selectedRendered.edge.style === 'dashed'
                      ? 'solid'
                      : 'dashed',
                })
              }
            >
              {selectedRendered.edge.style === 'dashed' ? (
                <MoreHorizontal size={13} />
              ) : (
                <Minus size={13} />
              )}
            </button>
            <button
              type="button"
              className="nodal-node-icon-btn"
              title="Delete connector"
              aria-label="Delete connector"
              onClick={() => onDeleteEdge(selectedRendered.edge.id)}
            >
              <Trash2 size={12} color="var(--status-danger)" />
            </button>
          </div>
        )}
      </div>
    </>
  );
};
