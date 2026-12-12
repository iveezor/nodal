import type {
  AiChoreographyOp,
  AiLiveEvent,
  EdgeStyle,
  NodalDocument,
  NodalNode,
  NodeType,
  PortSide,
} from '../types/nodal';
import {
  clamp,
  easeOutCubic,
  getNodeCenter,
  getPortPosition,
  lerp,
  snapValue,
  type Point,
  type Size,
} from '../lib/canvasMath';
import {
  captureHistoryEntry,
  getNodeDisplayTitle,
  type CanvasAction,
  type CanvasState,
} from './canvasStore';

export interface AiActiveNodeHighlight {
  nodeId: string;
  badge: string;
  clientName: string;
}

export interface AiGhostCursorState {
  visible: boolean;
  worldX: number;
  worldY: number;
  clientName: string;
  actionLabel: string;
  isDragging: boolean;
}

export interface AiAnimatedEdgeState {
  fromNodeId: string;
  fromSide: PortSide;
  toNodeId: string;
  toSide: PortSide;
  progress: number;
  label?: string;
  style?: EdgeStyle;
}

export interface AiChoreographerVisualState {
  active: boolean;
  clientId: string;
  clientName: string;
  canvasPath: string;
  statusText: string;
  activeNodes: Record<string, AiActiveNodeHighlight>;
  cursor: AiGhostCursorState | null;
  animatedEdge: AiAnimatedEdgeState | null;
}

export interface AiSessionNotification {
  active: boolean;
  clientId: string;
  clientName: string;
  canvasPath: string;
  statusText: string;
  activeNodeIds: string[];
}

export const IDLE_AI_VISUAL_STATE: AiChoreographerVisualState = {
  active: false,
  clientId: '',
  clientName: '',
  canvasPath: '',
  statusText: '',
  activeNodes: {},
  cursor: null,
  animatedEdge: null,
};

export function interpolatePoint(from: Point, to: Point, t: number): Point {
  const e = easeOutCubic(t);
  return {
    x: lerp(from.x, to.x, e),
    y: lerp(from.y, to.y, e),
  };
}

export function interpolateSize(from: Size, to: Size, t: number): Size {
  const e = easeOutCubic(t);
  return {
    width: lerp(from.width, to.width, e),
    height: lerp(from.height, to.height, e),
  };
}

/**
 * Exact de Casteljau cubic bezier subdivision at parameter `progress` in [0, 1].
 * Returns both the partial SVG path `M ... C ...` and the exact curve tip `Point`.
 */
export function evaluatePartialBezier(
  p0: Point,
  p1: Point,
  p2: Point,
  p3: Point,
  progress: number,
): { path: string; tip: Point } {
  const t = clamp(progress, 0, 1);
  const q0: Point = { x: lerp(p0.x, p1.x, t), y: lerp(p0.y, p1.y, t) };
  const q1: Point = { x: lerp(p1.x, p2.x, t), y: lerp(p1.y, p2.y, t) };
  const q2: Point = { x: lerp(p2.x, p3.x, t), y: lerp(p2.y, p3.y, t) };

  const r0: Point = { x: lerp(q0.x, q1.x, t), y: lerp(q0.y, q1.y, t) };
  const r1: Point = { x: lerp(q1.x, q2.x, t), y: lerp(q1.y, q2.y, t) };

  const tip: Point = { x: lerp(r0.x, r1.x, t), y: lerp(r0.y, r1.y, t) };

  const path = `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} C ${q0.x.toFixed(1)} ${q0.y.toFixed(1)}, ${r0.x.toFixed(1)} ${r0.y.toFixed(1)}, ${tip.x.toFixed(1)} ${tip.y.toFixed(1)}`;
  return { path, tip };
}

const NODE_LAYOUT_PRIORITY: Record<NodeType, number> = {
  creator: 0,
  image: 1,
  post: 2,
  link: 3,
  palette: 4,
  text: 5,
  checklist: 6,
  code: 7,
  group: 99,
};

function inferSemanticEdgeLabel(from: NodalNode, to: NodalNode): string {
  if (from.type === 'creator' && to.type === 'post') return 'featured work';
  if (from.type === 'creator' && to.type === 'text') return 'style notes';
  if (from.type === 'image' && to.type === 'palette') return 'color tokens';
  if (from.type === 'image' && to.type === 'code') return 'ui motion';
  if (from.type === 'post' && to.type === 'text') return 'breakdown';
  if (from.type === 'text' && to.type === 'checklist') return 'action plan';
  if (from.type === 'link' && to.type === 'text') return 'key takeaways';
  return 'relates to';
}

/**
 * Computes a clean, non-overlapping, grid-aligned spatial choreography plan for
 * existing canvas cards + a semantic connector between an unlinked related pair.
 */
export function planSmartCanvasArrangement(
  doc: NodalDocument,
): AiChoreographyOp[] {
  const unlockedCards = doc.nodes.filter((n) => n.type !== 'group' && !n.locked);
  if (unlockedCards.length === 0) return [];

  const gridSize = Math.max(12, doc.grid.size || 24);
  const snap = (v: number) => snapValue(v, gridSize);

  const sorted = [...unlockedCards].sort((a, b) => {
    const pa = NODE_LAYOUT_PRIORITY[a.type] ?? 50;
    const pb = NODE_LAYOUT_PRIORITY[b.type] ?? 50;
    if (pa !== pb) return pa - pb;
    if (Math.abs(a.y - b.y) > 40) return a.y - b.y;
    return a.x - b.x;
  });

  const cols = sorted.length <= 2 ? sorted.length : sorted.length <= 6 ? 2 : 3;
  const colWidths = new Array<number>(cols).fill(0);
  const rowsCount = Math.ceil(sorted.length / cols);
  const rowHeights = new Array<number>(rowsCount).fill(0);

  sorted.forEach((node, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    colWidths[col] = Math.max(colWidths[col], node.width);
    rowHeights[row] = Math.max(rowHeights[row], node.height);
  });

  const gapX = 72;
  const gapY = 56;
  const startX = snap(72);
  const startY = snap(112);

  const colOffsets: number[] = [];
  let cx = startX;
  for (let c = 0; c < cols; c++) {
    colOffsets.push(snap(cx));
    cx += colWidths[c] + gapX;
  }

  const rowOffsets: number[] = [];
  let cy = startY;
  for (let r = 0; r < rowsCount; r++) {
    rowOffsets.push(snap(cy));
    cy += rowHeights[r] + gapY;
  }

  const ops: AiChoreographyOp[] = [];
  const plannedPositions = new Map<string, Point>();

  ops.push({
    kind: 'inspect',
    nodeId: sorted[0].id,
    label: `Reviewing ${getNodeDisplayTitle(sorted[0])}`,
  });

  let moveCount = 0;
  sorted.forEach((node, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const toX = colOffsets[col];
    const toY = rowOffsets[row];
    plannedPositions.set(node.id, { x: toX, y: toY });

    if (Math.abs(node.x - toX) >= 8 || Math.abs(node.y - toY) >= 8) {
      moveCount += 1;
      ops.push({
        kind: 'move',
        nodeId: node.id,
        toX,
        toY,
        label: `Arranging ${getNodeDisplayTitle(node)}`,
      });
    }
  });

  // If the board already matched that exact grid, reflow into a clean horizontal editorial strip
  if (moveCount === 0 && sorted.length >= 2) {
    let stripX = snap(72);
    const stripY = snap(120);
    for (const node of sorted) {
      const toX = snap(stripX);
      const toY = stripY;
      plannedPositions.set(node.id, { x: toX, y: toY });
      if (Math.abs(node.x - toX) >= 8 || Math.abs(node.y - toY) >= 8) {
        ops.push({
          kind: 'move',
          nodeId: node.id,
          toX,
          toY,
          label: `Aligning ${getNodeDisplayTitle(node)}`,
        });
      }
      stripX += node.width + gapX;
    }
  }

  // If an unlocked group exists, smoothly frame the arranged cards
  const primaryGroup = doc.nodes.find((n) => n.type === 'group' && !n.locked);
  if (primaryGroup && sorted.length > 0) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const framedCards = sorted.slice(0, Math.min(sorted.length, cols * 2));
    for (const card of framedCards) {
      const pos = plannedPositions.get(card.id) ?? { x: card.x, y: card.y };
      minX = Math.min(minX, pos.x);
      minY = Math.min(minY, pos.y);
      maxX = Math.max(maxX, pos.x + card.width);
      maxY = Math.max(maxY, pos.y + card.height);
    }
    const grpX = snap(minX - 24);
    const grpY = snap(minY - 64);
    const grpW = snap(maxX - minX + 48);
    const grpH = snap(maxY - minY + 92);

    if (
      Math.abs(primaryGroup.x - grpX) >= 8 ||
      Math.abs(primaryGroup.y - grpY) >= 8
    ) {
      ops.push({
        kind: 'move',
        nodeId: primaryGroup.id,
        toX: grpX,
        toY: grpY,
        label: `Framing ${getNodeDisplayTitle(primaryGroup)}`,
      });
    }
    if (
      Math.abs(primaryGroup.width - grpW) >= 12 ||
      Math.abs(primaryGroup.height - grpH) >= 12
    ) {
      ops.push({
        kind: 'resize',
        nodeId: primaryGroup.id,
        toWidth: grpW,
        toHeight: grpH,
        label: `Sizing ${getNodeDisplayTitle(primaryGroup)}`,
      });
    }
  }

  // Connect one insightful unlinked pair if available
  const hasEdgeBetween = (aId: string, bId: string) =>
    doc.edges.some(
      (e) =>
        (e.fromNodeId === aId && e.toNodeId === bId) ||
        (e.fromNodeId === bId && e.toNodeId === aId),
    );

  let connectedPair: [NodalNode, NodalNode] | null = null;
  for (let i = 0; i < sorted.length && !connectedPair; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      if (!hasEdgeBetween(sorted[i].id, sorted[j].id)) {
        connectedPair = [sorted[i], sorted[j]];
        break;
      }
    }
  }

  if (connectedPair) {
    const [from, to] = connectedPair;
    const fp = plannedPositions.get(from.id) ?? { x: from.x, y: from.y };
    const tp = plannedPositions.get(to.id) ?? { x: to.x, y: to.y };
    const dx = tp.x + to.width / 2 - (fp.x + from.width / 2);
    const dy = tp.y + to.height / 2 - (fp.y + from.height / 2);

    let fromSide: PortSide = 'right';
    let toSide: PortSide = 'left';
    if (Math.abs(dy) > Math.abs(dx)) {
      fromSide = dy >= 0 ? 'bottom' : 'top';
      toSide = dy >= 0 ? 'top' : 'bottom';
    } else if (dx < 0) {
      fromSide = 'left';
      toSide = 'right';
    }

    ops.push({
      kind: 'connect',
      fromNodeId: from.id,
      fromSide,
      toNodeId: to.id,
      toSide,
      edgeLabel: inferSemanticEdgeLabel(from, to),
      style: 'solid',
    });
  }

  return ops;
}

export interface AiChoreographerCallbacks {
  getState: () => CanvasState;
  dispatch: (action: CanvasAction) => void;
  onVisualChange: (visual: AiChoreographerVisualState) => void;
  onSessionChange?: (session: AiSessionNotification | null) => void;
}

interface QueuedBatchItem {
  clientId: string;
  clientName: string;
  canvasPath: string;
  op: AiChoreographyOp;
}

export interface AiChoreographerController {
  runPlan: (
    clientId: string,
    clientName: string,
    canvasPath: string,
    ops: AiChoreographyOp[],
  ) => void;
  handleLiveEvent: (event: AiLiveEvent) => void;
  stop: () => void;
  dispose: () => void;
}

export function createAiChoreographer(
  callbacks: AiChoreographerCallbacks,
): AiChoreographerController {
  let queue: QueuedBatchItem[] = [];
  let running = false;
  let cancelled = false;
  let disposed = false;
  let historyPushedForBatch = false;
  let activeRaf: number | null = null;
  let activeTimer: number | null = null;
  let activeResolve: (() => void) | null = null;
  let currentCursorWorld: Point = { x: 260, y: 180 };

  let currentVisual: AiChoreographerVisualState = { ...IDLE_AI_VISUAL_STATE };

  const emitVisual = (next: AiChoreographerVisualState) => {
    if (disposed) return;
    currentVisual = next;
    callbacks.onVisualChange(next);
    if (next.active) {
      callbacks.onSessionChange?.({
        active: true,
        clientId: next.clientId,
        clientName: next.clientName,
        canvasPath: next.canvasPath,
        statusText: next.statusText,
        activeNodeIds: Object.keys(next.activeNodes),
      });
    } else {
      callbacks.onSessionChange?.(null);
    }
  };

  const cancelPendingWait = () => {
    if (activeRaf !== null) {
      cancelAnimationFrame(activeRaf);
      activeRaf = null;
    }
    if (activeTimer !== null) {
      window.clearTimeout(activeTimer);
      activeTimer = null;
    }
    if (activeResolve) {
      const resolve = activeResolve;
      activeResolve = null;
      resolve();
    }
  };

  const animateDuration = (
    durationMs: number,
    onFrame: (t: number) => void,
  ): Promise<boolean> => {
    if (cancelled || disposed) return Promise.resolve(false);
    return new Promise((resolve) => {
      const start = performance.now();
      activeResolve = () => resolve(false);

      const tick = (now: number) => {
        if (cancelled || disposed) {
          activeRaf = null;
          activeResolve = null;
          resolve(false);
          return;
        }
        const rawT = durationMs <= 0 ? 1 : Math.min(1, (now - start) / durationMs);
        onFrame(rawT);
        if (rawT < 1) {
          activeRaf = requestAnimationFrame(tick);
        } else {
          activeRaf = null;
          activeResolve = null;
          resolve(true);
        }
      };

      activeRaf = requestAnimationFrame(tick);
    });
  };

  const pauseMs = (ms: number): Promise<boolean> => {
    if (cancelled || disposed) return Promise.resolve(false);
    return new Promise((resolve) => {
      activeResolve = () => resolve(false);
      activeTimer = window.setTimeout(() => {
        activeTimer = null;
        activeResolve = null;
        resolve(!cancelled && !disposed);
      }, ms);
    });
  };

  const ensureBatchHistoryCheckpoint = () => {
    if (historyPushedForBatch) return;
    historyPushedForBatch = true;
    const snap = captureHistoryEntry(callbacks.getState());
    callbacks.dispatch({ type: 'PUSH_HISTORY_ENTRY', entry: snap });
  };

  const glideCursorTo = async (
    target: Point,
    meta: {
      clientId: string;
      clientName: string;
      canvasPath: string;
      statusText: string;
      activeNodes: Record<string, AiActiveNodeHighlight>;
      actionLabel: string;
    },
    durationMs = 290,
  ): Promise<boolean> => {
    const start = { ...currentCursorWorld };
    return animateDuration(durationMs, (t) => {
      const pos = interpolatePoint(start, target, t);
      currentCursorWorld = pos;
      emitVisual({
        active: true,
        clientId: meta.clientId,
        clientName: meta.clientName,
        canvasPath: meta.canvasPath,
        statusText: meta.statusText,
        activeNodes: meta.activeNodes,
        cursor: {
          visible: true,
          worldX: pos.x,
          worldY: pos.y,
          clientName: meta.clientName,
          actionLabel: meta.actionLabel,
          isDragging: false,
        },
        animatedEdge: null,
      });
    });
  };

  const executeOp = async (item: QueuedBatchItem): Promise<void> => {
    const { clientId, clientName, canvasPath, op } = item;
    const curNodes = callbacks.getState().document.nodes;

    if (op.kind === 'inspect') {
      const node = curNodes.find((n) => n.id === op.nodeId);
      if (!node) return;
      const statusText = op.label || `Reading ${getNodeDisplayTitle(node)}…`;
      const activeNodes: Record<string, AiActiveNodeHighlight> = {
        [node.id]: { nodeId: node.id, badge: 'AI reading', clientName },
      };
      const ok = await glideCursorTo(
        getNodeCenter(node),
        {
          clientId,
          clientName,
          canvasPath,
          statusText,
          activeNodes,
          actionLabel: 'Inspecting',
        },
        300,
      );
      if (!ok) return;
      await pauseMs(360);
      return;
    }

    if (op.kind === 'move') {
      const node = curNodes.find((n) => n.id === op.nodeId);
      if (!node || node.locked) return;
      const fromPos: Point = { x: node.x, y: node.y };
      const toPos: Point = { x: Math.round(op.toX), y: Math.round(op.toY) };
      const statusText = op.label || `Arranging ${getNodeDisplayTitle(node)}…`;
      const activeNodes: Record<string, AiActiveNodeHighlight> = {
        [node.id]: { nodeId: node.id, badge: 'AI moving', clientName },
      };

      const headerGripFrom: Point = { x: fromPos.x + node.width * 0.5, y: fromPos.y + 18 };
      const arrived = await glideCursorTo(
        headerGripFrom,
        {
          clientId,
          clientName,
          canvasPath,
          statusText,
          activeNodes,
          actionLabel: 'Moving',
        },
        260,
      );
      if (!arrived) return;

      ensureBatchHistoryCheckpoint();
      await animateDuration(520, (t) => {
        const pos = interpolatePoint(fromPos, toPos, t);
        const rx = Math.round(pos.x);
        const ry = Math.round(pos.y);
        currentCursorWorld = { x: rx + node.width * 0.5, y: ry + 18 };
        callbacks.dispatch({
          type: 'MOVE_NODES',
          positions: { [node.id]: { x: rx, y: ry } },
          recordHistory: false,
        });
        emitVisual({
          active: true,
          clientId,
          clientName,
          canvasPath,
          statusText,
          activeNodes,
          cursor: {
            visible: true,
            worldX: currentCursorWorld.x,
            worldY: currentCursorWorld.y,
            clientName,
            actionLabel: 'Moving',
            isDragging: true,
          },
          animatedEdge: null,
        });
      });
      return;
    }

    if (op.kind === 'resize') {
      const node = curNodes.find((n) => n.id === op.nodeId);
      if (!node || node.locked) return;
      const fromSize: Size = { width: node.width, height: node.height };
      const toSize: Size = {
        width: Math.round(op.toWidth),
        height: Math.round(op.toHeight),
      };
      const statusText = op.label || `Resizing ${getNodeDisplayTitle(node)}…`;
      const activeNodes: Record<string, AiActiveNodeHighlight> = {
        [node.id]: { nodeId: node.id, badge: 'AI resizing', clientName },
      };

      const arrived = await glideCursorTo(
        { x: node.x + node.width, y: node.y + node.height },
        {
          clientId,
          clientName,
          canvasPath,
          statusText,
          activeNodes,
          actionLabel: 'Resizing',
        },
        240,
      );
      if (!arrived) return;

      ensureBatchHistoryCheckpoint();
      await animateDuration(440, (t) => {
        const sz = interpolateSize(fromSize, toSize, t);
        const rw = Math.round(sz.width);
        const rh = Math.round(sz.height);
        currentCursorWorld = { x: node.x + rw, y: node.y + rh };
        callbacks.dispatch({
          type: 'RESIZE_NODE',
          id: node.id,
          x: node.x,
          y: node.y,
          width: rw,
          height: rh,
          recordHistory: false,
        });
        emitVisual({
          active: true,
          clientId,
          clientName,
          canvasPath,
          statusText,
          activeNodes,
          cursor: {
            visible: true,
            worldX: currentCursorWorld.x,
            worldY: currentCursorWorld.y,
            clientName,
            actionLabel: 'Resizing',
            isDragging: true,
          },
          animatedEdge: null,
        });
      });
      return;
    }

    if (op.kind === 'connect') {
      const fromNode = curNodes.find((n) => n.id === op.fromNodeId);
      const toNode = curNodes.find((n) => n.id === op.toNodeId);
      if (!fromNode || !toNode) return;

      const fromPt = getPortPosition(fromNode, op.fromSide);
      const toPt = getPortPosition(toNode, op.toSide);
      const statusText = op.edgeLabel
        ? `Connecting “${op.edgeLabel}”…`
        : `Connecting ${getNodeDisplayTitle(fromNode)} → ${getNodeDisplayTitle(toNode)}…`;

      const activeNodes: Record<string, AiActiveNodeHighlight> = {
        [fromNode.id]: { nodeId: fromNode.id, badge: 'AI connecting', clientName },
        [toNode.id]: { nodeId: toNode.id, badge: 'AI connecting', clientName },
      };

      const arrived = await glideCursorTo(
        fromPt,
        {
          clientId,
          clientName,
          canvasPath,
          statusText,
          activeNodes,
          actionLabel: 'Connecting',
        },
        260,
      );
      if (!arrived) return;

      ensureBatchHistoryCheckpoint();
      const finished = await animateDuration(540, (t) => {
        const eased = easeOutCubic(t);
        currentCursorWorld = {
          x: lerp(fromPt.x, toPt.x, eased),
          y: lerp(fromPt.y, toPt.y, eased),
        };
        emitVisual({
          active: true,
          clientId,
          clientName,
          canvasPath,
          statusText,
          activeNodes,
          cursor: {
            visible: true,
            worldX: currentCursorWorld.x,
            worldY: currentCursorWorld.y,
            clientName,
            actionLabel: 'Connecting',
            isDragging: true,
          },
          animatedEdge: {
            fromNodeId: fromNode.id,
            fromSide: op.fromSide,
            toNodeId: toNode.id,
            toSide: op.toSide,
            progress: eased,
            label: op.edgeLabel,
            style: op.style,
          },
        });
      });

      if (finished) {
        callbacks.dispatch({
          type: 'ADD_EDGE',
          fromNodeId: fromNode.id,
          fromSide: op.fromSide,
          toNodeId: toNode.id,
          toSide: op.toSide,
          label: op.edgeLabel,
          style: op.style ?? 'solid',
          recordHistory: false,
        });
        await pauseMs(220);
      }
      return;
    }

    if (op.kind === 'create') {
      const targetCenter = getNodeCenter(op.node);
      const statusText = op.label || `Creating ${getNodeDisplayTitle(op.node)}…`;
      const arrived = await glideCursorTo(
        targetCenter,
        {
          clientId,
          clientName,
          canvasPath,
          statusText,
          activeNodes: {},
          actionLabel: 'Creating',
        },
        260,
      );
      if (!arrived) return;

      ensureBatchHistoryCheckpoint();
      callbacks.dispatch({
        type: 'ADD_NODE',
        node: op.node,
        select: false,
        recordHistory: false,
      });
      emitVisual({
        active: true,
        clientId,
        clientName,
        canvasPath,
        statusText,
        activeNodes: {
          [op.node.id]: { nodeId: op.node.id, badge: 'AI created', clientName },
        },
        cursor: {
          visible: true,
          worldX: targetCenter.x,
          worldY: targetCenter.y,
          clientName,
          actionLabel: 'Created',
          isDragging: false,
        },
        animatedEdge: null,
      });
      await pauseMs(380);
      return;
    }

    if (op.kind === 'update') {
      const node = curNodes.find((n) => n.id === op.nodeId);
      if (!node || node.locked) return;
      const center = getNodeCenter(node);
      const statusText = op.label || `Updating ${getNodeDisplayTitle(node)}…`;
      const activeNodes: Record<string, AiActiveNodeHighlight> = {
        [node.id]: { nodeId: node.id, badge: 'AI updating', clientName },
      };

      const arrived = await glideCursorTo(
        center,
        {
          clientId,
          clientName,
          canvasPath,
          statusText,
          activeNodes,
          actionLabel: 'Updating',
        },
        240,
      );
      if (!arrived) return;

      ensureBatchHistoryCheckpoint();
      if (op.accent) {
        callbacks.dispatch({
          type: 'UPDATE_NODE_PROPS',
          id: node.id,
          patch: { accent: op.accent },
          recordHistory: false,
        });
      }
      const dataPatch: Record<string, unknown> = {};
      if (op.title !== undefined) {
        if (node.type === 'creator') dataPatch.name = op.title;
        else dataPatch.title = op.title;
      }
      if (op.body !== undefined) {
        if (node.type === 'text') dataPatch.body = op.body;
        else if (node.type === 'creator') dataPatch.aiNotes = op.body;
        else if (node.type === 'post') dataPatch.note = op.body;
        else if (node.type === 'link') dataPatch.note = op.body;
      }
      if (Object.keys(dataPatch).length > 0) {
        callbacks.dispatch({
          type: 'UPDATE_NODE_DATA',
          id: node.id,
          patch: dataPatch,
          recordHistory: false,
        });
      }
      await pauseMs(340);
    }
  };

  const drainQueue = async () => {
    if (running) return;
    running = true;
    cancelled = false;
    historyPushedForBatch = false;

    while (queue.length > 0 && !cancelled && !disposed) {
      const next = queue.shift()!;
      await executeOp(next);
    }

    running = false;
    historyPushedForBatch = false;
    if (!disposed) {
      emitVisual({ ...IDLE_AI_VISUAL_STATE });
    }
  };

  const stop = () => {
    cancelled = true;
    queue = [];
    cancelPendingWait();
    running = false;
    historyPushedForBatch = false;
    emitVisual({ ...IDLE_AI_VISUAL_STATE });
  };

  return {
    runPlan(clientId, clientName, canvasPath, ops) {
      if (disposed || ops.length === 0) return;
      stop();
      cancelled = false;
      const firstNode = callbacks.getState().document.nodes[0];
      if (firstNode) {
        currentCursorWorld = {
          x: firstNode.x - 40,
          y: firstNode.y - 24,
        };
      }
      queue = ops.map((op) => ({ clientId, clientName, canvasPath, op }));
      void drainQueue();
    },

    handleLiveEvent(event: AiLiveEvent) {
      if (disposed) return;
      if (event.phase === 'start') {
        cancelled = false;
        emitVisual({
          active: true,
          clientId: event.clientId,
          clientName: event.clientName,
          canvasPath: event.canvasPath,
          statusText: event.statusText || `${event.clientName} connected…`,
          activeNodes: currentVisual.activeNodes,
          cursor: currentVisual.cursor,
          animatedEdge: null,
        });
        return;
      }

      if (event.phase === 'op' && event.op) {
        queue.push({
          clientId: event.clientId,
          clientName: event.clientName,
          canvasPath: event.canvasPath,
          op: event.op,
        });
        void drainQueue();
        return;
      }

      if (event.phase === 'finish') {
        if (!running && queue.length === 0) {
          emitVisual({ ...IDLE_AI_VISUAL_STATE });
        }
      }
    },

    stop,

    dispose() {
      disposed = true;
      cancelled = true;
      queue = [];
      cancelPendingWait();
    },
  };
}
