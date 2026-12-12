import type { NodalNode, PortSide, ViewportState } from '../types/nodal';

export const MIN_ZOOM = 0.15;
export const MAX_ZOOM = 3.0;
export const DEFAULT_GRID_SIZE = 24;
export const SNAP_ALIGNMENT_THRESHOLD = 6;
export const MIN_NODE_WIDTH = 200;
export const MIN_NODE_HEIGHT = 120;
export const MIN_GROUP_WIDTH = 280;
export const MIN_GROUP_HEIGHT = 180;

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AlignmentGuide {
  orientation: 'vertical' | 'horizontal';
  position: number;
  start: number;
  end: number;
}

export interface AlignmentSnapResult {
  dx: number;
  dy: number;
  guides: AlignmentGuide[];
}

export interface EdgeBezierGeometry {
  path: string;
  midPoint: Point;
  c1: Point;
  c2: Point;
}

export interface AdaptiveGridMetrics {
  stepWorld: number;
  stepScreen: number;
  majorStepScreen: number;
  dotOpacity: number;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function clampZoom(
  zoom: number,
  min: number = MIN_ZOOM,
  max: number = MAX_ZOOM,
): number {
  if (!Number.isFinite(zoom)) return 1;
  return clamp(zoom, min, max);
}

/**
 * Converts a point in canvas-container local screen pixels into infinite world coordinates.
 * Viewport transform is `translate3d(viewport.x, viewport.y, 0) scale(viewport.zoom)` at origin 0,0.
 */
export function screenToWorld(screen: Point, viewport: ViewportState): Point {
  const safeZoom = viewport.zoom || 1;
  return {
    x: (screen.x - viewport.x) / safeZoom,
    y: (screen.y - viewport.y) / safeZoom,
  };
}

/**
 * Converts a world-space point into canvas-container local screen pixels.
 */
export function worldToScreen(world: Point, viewport: ViewportState): Point {
  return {
    x: world.x * viewport.zoom + viewport.x,
    y: world.y * viewport.zoom + viewport.y,
  };
}

/**
 * Zooms smoothly around a fixed screen-space anchor (e.g. cursor position),
 * preserving the world point underneath the cursor.
 */
export function zoomAtPoint(
  viewport: ViewportState,
  screenAnchor: Point,
  nextZoom: number,
): ViewportState {
  const clamped = clampZoom(nextZoom);
  const worldAnchor = screenToWorld(screenAnchor, viewport);
  return {
    x: screenAnchor.x - worldAnchor.x * clamped,
    y: screenAnchor.y - worldAnchor.y * clamped,
    zoom: clamped,
  };
}

export function snapValue(value: number, gridSize: number): number {
  if (!Number.isFinite(gridSize) || gridSize <= 0) return value;
  return Math.round(value / gridSize) * gridSize;
}

export function snapPoint(point: Point, gridSize: number): Point {
  return {
    x: snapValue(point.x, gridSize),
    y: snapValue(point.y, gridSize),
  };
}

export function normalizeRect(start: Point, end: Point): Rect {
  const x = Math.min(start.x, end.x);
  const y = Math.min(start.y, end.y);
  return {
    x,
    y,
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
  };
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return (
    a.x <= b.x + b.width &&
    a.x + a.width >= b.x &&
    a.y <= b.y + b.height &&
    a.y + a.height >= b.y
  );
}

export function rectContainsRect(outer: Rect, inner: Rect): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

export function pointInRect(point: Point, rect: Rect): boolean {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  );
}

export function getNodeRect(node: NodalNode): Rect {
  return {
    x: node.x,
    y: node.y,
    width: node.width,
    height: node.height,
  };
}

export function getNodeCenter(node: NodalNode): Point {
  return {
    x: node.x + node.width / 2,
    y: node.y + node.height / 2,
  };
}

/**
 * Returns IDs of all nodes whose centers lie inside the given GroupNode's bounds.
 * Nested groups are only included if strictly smaller in area to avoid mutual capture.
 */
export function getGroupMemberIds(
  group: NodalNode,
  allNodes: NodalNode[],
): string[] {
  const groupRect = getNodeRect(group);
  const groupArea = group.width * group.height;
  const members: string[] = [];

  for (const candidate of allNodes) {
    if (candidate.id === group.id) continue;
    if (candidate.type === 'group' && candidate.width * candidate.height >= groupArea) {
      continue;
    }
    const center = getNodeCenter(candidate);
    if (pointInRect(center, groupRect)) {
      members.push(candidate.id);
    }
  }

  return members;
}

/**
 * Selects nodes inside a world-space marquee rectangle.
 * Normal nodes select on intersection; background GroupFrames select only when
 * fully enclosed OR when the marquee hits their top header bar so dragging a
 * marquee inside a group does not accidentally capture the group itself.
 */
export function getNodesInMarquee(
  marqueeWorld: Rect,
  nodes: NodalNode[],
  measuredHeights?: WeakMap<NodalNode, number>,
): string[] {
  const result: string[] = [];
  for (const node of nodes) {
    const rect = getNodeRect(node);
    if (node.type === 'creator' && node.data.expanded) {
      rect.height = Math.max(rect.height, measuredHeights?.get(node) ?? 0);
    }
    if (node.type === 'group') {
      const headerRect: Rect = {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: Math.min(48, rect.height),
      };
      if (rectContainsRect(marqueeWorld, rect) || rectsIntersect(marqueeWorld, headerRect)) {
        result.push(node.id);
      }
    } else if (rectsIntersect(marqueeWorld, rect)) {
      result.push(node.id);
    }
  }
  return result;
}

/**
 * Computes subtle magnetic alignment deltas and visual guide segments between a
 * dragged rect and stationary sibling rects.
 */
export function computeAlignmentSnap(
  movingRect: Rect,
  otherRects: Rect[],
  thresholdWorld: number = SNAP_ALIGNMENT_THRESHOLD,
): AlignmentSnapResult {
  let bestDx: number | null = null;
  let bestAbsDx = thresholdWorld + 0.001;
  let bestVerticalPos: number | null = null;

  let bestDy: number | null = null;
  let bestAbsDy = thresholdWorld + 0.001;
  let bestHorizontalPos: number | null = null;

  const movingX = [
    movingRect.x,
    movingRect.x + movingRect.width / 2,
    movingRect.x + movingRect.width,
  ];
  const movingY = [
    movingRect.y,
    movingRect.y + movingRect.height / 2,
    movingRect.y + movingRect.height,
  ];

  for (const other of otherRects) {
    const otherX = [other.x, other.x + other.width / 2, other.x + other.width];
    const otherY = [other.y, other.y + other.height / 2, other.y + other.height];

    for (const mx of movingX) {
      for (const ox of otherX) {
        const diff = ox - mx;
        const absDiff = Math.abs(diff);
        if (absDiff <= thresholdWorld && absDiff < bestAbsDx) {
          bestAbsDx = absDiff;
          bestDx = diff;
          bestVerticalPos = ox;
        }
      }
    }

    for (const my of movingY) {
      for (const oy of otherY) {
        const diff = oy - my;
        const absDiff = Math.abs(diff);
        if (absDiff <= thresholdWorld && absDiff < bestAbsDy) {
          bestAbsDy = absDiff;
          bestDy = diff;
          bestHorizontalPos = oy;
        }
      }
    }
  }

  const dx = bestDx ?? 0;
  const dy = bestDy ?? 0;
  const snappedRect: Rect = {
    x: movingRect.x + dx,
    y: movingRect.y + dy,
    width: movingRect.width,
    height: movingRect.height,
  };

  const guides: AlignmentGuide[] = [];
  const EPS = 0.75;

  if (bestVerticalPos !== null) {
    let minY = snappedRect.y;
    let maxY = snappedRect.y + snappedRect.height;
    for (const other of otherRects) {
      const otherX = [other.x, other.x + other.width / 2, other.x + other.width];
      if (otherX.some((ox) => Math.abs(ox - bestVerticalPos!) <= EPS)) {
        minY = Math.min(minY, other.y);
        maxY = Math.max(maxY, other.y + other.height);
      }
    }
    guides.push({
      orientation: 'vertical',
      position: bestVerticalPos,
      start: minY - 16,
      end: maxY + 16,
    });
  }

  if (bestHorizontalPos !== null) {
    let minX = snappedRect.x;
    let maxX = snappedRect.x + snappedRect.width;
    for (const other of otherRects) {
      const otherY = [other.y, other.y + other.height / 2, other.y + other.height];
      if (otherY.some((oy) => Math.abs(oy - bestHorizontalPos!) <= EPS)) {
        minX = Math.min(minX, other.x);
        maxX = Math.max(maxX, other.x + other.width);
      }
    }
    guides.push({
      orientation: 'horizontal',
      position: bestHorizontalPos,
      start: minX - 16,
      end: maxX + 16,
    });
  }

  return { dx, dy, guides };
}

export function getNodesBounds(nodes: Rect[]): Rect | null {
  if (nodes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const node of nodes) {
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x + node.width);
    maxY = Math.max(maxY, node.y + node.height);
  }

  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

export function computeFitViewport(
  nodes: NodalNode[],
  containerSize: Size,
  padding: number = 72,
  maxFitZoom: number = 1.2,
): ViewportState {
  const safeW = Math.max(200, containerSize.width);
  const safeH = Math.max(200, containerSize.height);
  const bounds = getNodesBounds(nodes);

  if (!bounds) {
    return { x: 48, y: 48, zoom: 1 };
  }

  const availW = Math.max(80, safeW - padding * 2);
  const availH = Math.max(80, safeH - padding * 2);
  const scaleX = availW / bounds.width;
  const scaleY = availH / bounds.height;
  const zoom = clampZoom(Math.min(scaleX, scaleY, maxFitZoom));

  const centerX = bounds.x + bounds.width / 2;
  const centerY = bounds.y + bounds.height / 2;

  return {
    x: safeW / 2 - centerX * zoom,
    y: safeH / 2 - centerY * zoom,
    zoom,
  };
}

export function computeFocusNodeViewport(
  node: NodalNode,
  containerSize: Size,
  targetZoom: number = 1,
): ViewportState {
  const safeW = Math.max(200, containerSize.width);
  const safeH = Math.max(200, containerSize.height);
  const zoom = clampZoom(targetZoom);
  const center = getNodeCenter(node);
  return {
    x: safeW / 2 - center.x * zoom,
    y: safeH / 2 - center.y * zoom,
    zoom,
  };
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function easeOutCubic(t: number): number {
  const c = clamp(t, 0, 1);
  return 1 - Math.pow(1 - c, 3);
}

export function interpolateViewport(
  from: ViewportState,
  to: ViewportState,
  t: number,
): ViewportState {
  const eased = easeOutCubic(t);
  return {
    x: lerp(from.x, to.x, eased),
    y: lerp(from.y, to.y, eased),
    zoom: clampZoom(lerp(from.zoom, to.zoom, eased)),
  };
}

export function getPortPosition(node: Rect, side: PortSide): Point {
  switch (side) {
    case 'top':
      return { x: node.x + node.width / 2, y: node.y };
    case 'right':
      return { x: node.x + node.width, y: node.y + node.height / 2 };
    case 'bottom':
      return { x: node.x + node.width / 2, y: node.y + node.height };
    case 'left':
      return { x: node.x, y: node.y + node.height / 2 };
  }
}

export function getNearestPortSide(node: NodalNode, worldPoint: Point): PortSide {
  const sides: PortSide[] = ['top', 'right', 'bottom', 'left'];
  let bestSide: PortSide = 'left';
  let bestDistSq = Infinity;

  for (const side of sides) {
    const p = getPortPosition(node, side);
    const dx = p.x - worldPoint.x;
    const dy = p.y - worldPoint.y;
    const distSq = dx * dx + dy * dy;
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestSide = side;
    }
  }
  return bestSide;
}

export function getOppositePortSide(side: PortSide): PortSide {
  switch (side) {
    case 'top':
      return 'bottom';
    case 'right':
      return 'left';
    case 'bottom':
      return 'top';
    case 'left':
      return 'right';
  }
}

function getPortDirection(side: PortSide): Point {
  switch (side) {
    case 'top':
      return { x: 0, y: -1 };
    case 'right':
      return { x: 1, y: 0 };
    case 'bottom':
      return { x: 0, y: 1 };
    case 'left':
      return { x: -1, y: 0 };
  }
}

export function computeEdgeBezier(
  from: Point,
  fromSide: PortSide,
  to: Point,
  toSide: PortSide,
): EdgeBezierGeometry {
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  const handle = clamp(dist * 0.4, 48, 220);

  const d1 = getPortDirection(fromSide);
  const d2 = getPortDirection(toSide);

  const c1: Point = {
    x: from.x + d1.x * handle,
    y: from.y + d1.y * handle,
  };
  const c2: Point = {
    x: to.x + d2.x * handle,
    y: to.y + d2.y * handle,
  };

  // Exact cubic bezier evaluation at t = 0.5
  const midPoint: Point = {
    x: 0.125 * from.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * to.x,
    y: 0.125 * from.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * to.y,
  };

  const path = `M ${from.x.toFixed(1)} ${from.y.toFixed(1)} C ${c1.x.toFixed(1)} ${c1.y.toFixed(1)}, ${c2.x.toFixed(1)} ${c2.y.toFixed(1)}, ${to.x.toFixed(1)} ${to.y.toFixed(1)}`;

  return { path, midPoint, c1, c2 };
}

/**
 * Computes a zoom-invariant cubic bezier in world space, then projects every
 * point directly into screen pixels so SVG strokes stay razor-sharp at any zoom.
 */
export function computeScreenEdgeBezier(
  fromWorld: Point,
  fromSide: PortSide,
  toWorld: Point,
  toSide: PortSide,
  viewport: ViewportState,
): EdgeBezierGeometry {
  const worldGeom = computeEdgeBezier(fromWorld, fromSide, toWorld, toSide);
  const from = worldToScreen(fromWorld, viewport);
  const to = worldToScreen(toWorld, viewport);
  const c1 = worldToScreen(worldGeom.c1, viewport);
  const c2 = worldToScreen(worldGeom.c2, viewport);
  const midPoint = worldToScreen(worldGeom.midPoint, viewport);

  const path = `M ${from.x.toFixed(1)} ${from.y.toFixed(1)} C ${c1.x.toFixed(1)} ${c1.y.toFixed(1)}, ${c2.x.toFixed(1)} ${c2.y.toFixed(1)}, ${to.x.toFixed(1)} ${to.y.toFixed(1)}`;

  return { path, midPoint, c1, c2 };
}

export function getEdgeStrokeWidth(zoom: number, base: number = 1.6): number {
  return clamp(base * zoom, 1.0, 3.6);
}

/**
 * Returns the visible world-space bounding rectangle expanded by `bufferScreenPx`
 * on every side so nodes pop in smoothly before crossing the viewport edge.
 */
export function getVisibleWorldRect(
  containerSize: Size,
  viewport: ViewportState,
  bufferScreenPx: number = 320,
): Rect {
  const safeW = Math.max(200, containerSize.width);
  const safeH = Math.max(200, containerSize.height);
  const topLeft = screenToWorld(
    { x: -bufferScreenPx, y: -bufferScreenPx },
    viewport,
  );
  const bottomRight = screenToWorld(
    { x: safeW + bufferScreenPx, y: safeH + bufferScreenPx },
    viewport,
  );
  return {
    x: topLeft.x,
    y: topLeft.y,
    width: Math.max(1, bottomRight.x - topLeft.x),
    height: Math.max(1, bottomRight.y - topLeft.y),
  };
}

/**
 * Culls off-screen nodes outside the buffered viewport rectangle while keeping
 * explicitly pinned IDs (such as actively dragged/selected nodes) mounted.
 */
export function cullVisibleNodes<T extends NodalNode>(
  nodes: T[],
  containerSize: Size,
  viewport: ViewportState,
  bufferScreenPx: number = 320,
  alwaysIncludeIds?: ReadonlySet<string>,
  measuredHeights?: WeakMap<NodalNode, number>,
): T[] {
  const visibleRect = getVisibleWorldRect(containerSize, viewport, bufferScreenPx);
  return nodes.filter(node => {
    if (alwaysIncludeIds?.has(node.id)) return true;
    const rect = getNodeRect(node);
    if (node.type === 'creator' && node.data.expanded) {
      // Until first layout the bottom is unknown. Keep a horizontally visible
      // profile mounted if its expanded content could extend into the view.
      rect.height = Math.max(rect.height, measuredHeights?.get(node) ?? Infinity);
    }
    return rectsIntersect(rect, visibleRect);
  });
}

/**
 * Prevents back-to-back pasted or center-created cards from stacking directly on
 * top of each other by nudging diagonally whenever another non-group node sits
 * within `threshold` world pixels of the target top-left position.
 */
export function findNonOverlappingPosition(
  origin: Point,
  existingNodes: NodalNode[],
  step: number = 48,
  threshold: number = 28,
): Point {
  const peers = existingNodes.filter((n) => n.type !== 'group');
  let x = origin.x;
  let y = origin.y;

  for (let attempt = 0; attempt < 24; attempt++) {
    const collides = peers.some(
      (n) => Math.abs(n.x - x) < threshold && Math.abs(n.y - y) < threshold,
    );
    if (!collides) break;
    x += step;
    y += step;
  }

  return { x, y };
}

export function clampPopoverPosition(
  anchor: Point,
  popoverSize: Size,
  bounds: Size,
  margin: number = 12,
): Point {
  const maxX = Math.max(margin, bounds.width - popoverSize.width - margin);
  const maxY = Math.max(margin, bounds.height - popoverSize.height - margin);
  return {
    x: clamp(anchor.x, margin, maxX),
    y: clamp(anchor.y, margin, maxY),
  };
}

/**
 * Scales the dot grid spacing in clean powers of 2 so zoomed-out canvases stay
 * airy and crisp instead of creating moiré noise.
 */
export function getAdaptiveGridMetrics(
  baseGridSize: number,
  zoom: number,
): AdaptiveGridMetrics {
  const base = Math.max(8, baseGridSize || DEFAULT_GRID_SIZE);
  let stepWorld = base;
  while (stepWorld * zoom < 14 && stepWorld < base * 16) {
    stepWorld *= 2;
  }
  const stepScreen = stepWorld * zoom;
  const majorStepScreen = stepScreen * 5;
  const dotOpacity = clamp((stepScreen - 10) / 18, 0.28, 1);
  return { stepWorld, stepScreen, majorStepScreen, dotOpacity };
}
