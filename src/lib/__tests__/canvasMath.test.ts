import { describe, expect, it } from 'vitest';
import {
  MAX_ZOOM,
  MIN_ZOOM,
  clampPopoverPosition,
  clampZoom,
  computeAlignmentSnap,
  computeEdgeBezier,
  computeFitViewport,
  computeFocusNodeViewport,
  computeScreenEdgeBezier,
  cullVisibleNodes,
  findNonOverlappingPosition,
  getAdaptiveGridMetrics,
  getEdgeStrokeWidth,
  getGroupMemberIds,
  getNearestPortSide,
  getNodesBounds,
  getNodesInMarquee,
  getPortPosition,
  getVisibleWorldRect,
  interpolateViewport,
  normalizeRect,
  screenToWorld,
  snapPoint,
  snapValue,
  worldToScreen,
  zoomAtPoint,
} from '../canvasMath';
import {
  classifySocialUrl,
  type GroupNode,
  type TextNode,
  type ViewportState,
} from '../../types/nodal';

function makeTextNode(
  id: string,
  x: number,
  y: number,
  width = 240,
  height = 160,
): TextNode {
  return {
    id,
    type: 'text',
    x,
    y,
    width,
    height,
    zIndex: 1,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    data: { title: id, body: '', tags: [] },
  };
}

function makeGroupNode(
  id: string,
  x: number,
  y: number,
  width = 500,
  height = 400,
): GroupNode {
  return {
    id,
    type: 'group',
    x,
    y,
    width,
    height,
    zIndex: 0,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    data: { title: id },
  };
}

describe('canvasMath coordinate transforms & zoom', () => {
  it('round-trips screen <-> world coordinates cleanly', () => {
    const viewport: ViewportState = { x: 145, y: -62, zoom: 1.35 };
    const world = { x: 312, y: 184 };
    const screen = worldToScreen(world, viewport);
    const recovered = screenToWorld(screen, viewport);

    expect(recovered.x).toBeCloseTo(world.x, 6);
    expect(recovered.y).toBeCloseTo(world.y, 6);
  });

  it('clamps zoom strictly to [MIN_ZOOM, MAX_ZOOM]', () => {
    expect(clampZoom(0.01)).toBe(MIN_ZOOM);
    expect(clampZoom(12)).toBe(MAX_ZOOM);
    expect(clampZoom(1.25)).toBe(1.25);
    expect(clampZoom(Number.NaN)).toBe(1);
  });

  it('zoomAtPoint keeps the world point under the cursor stationary', () => {
    const viewport: ViewportState = { x: 80, y: 40, zoom: 1 };
    const cursor = { x: 420, y: 260 };
    const beforeWorld = screenToWorld(cursor, viewport);

    const zoomedIn = zoomAtPoint(viewport, cursor, 1.8);
    const afterWorld = screenToWorld(cursor, zoomedIn);

    expect(zoomedIn.zoom).toBe(1.8);
    expect(afterWorld.x).toBeCloseTo(beforeWorld.x, 6);
    expect(afterWorld.y).toBeCloseTo(beforeWorld.y, 6);

    const clampedOut = zoomAtPoint(zoomedIn, cursor, 0.02);
    expect(clampedOut.zoom).toBe(MIN_ZOOM);
    const afterClampWorld = screenToWorld(cursor, clampedOut);
    expect(afterClampWorld.x).toBeCloseTo(beforeWorld.x, 5);
    expect(afterClampWorld.y).toBeCloseTo(beforeWorld.y, 5);
  });
});

describe('canvasMath snapping & alignment guides', () => {
  it('snaps scalars and points to grid spacing', () => {
    expect(snapValue(37, 24)).toBe(48);
    expect(snapValue(35, 24)).toBe(24);
    expect(snapValue(-13, 24)).toBe(-24);
    expect(snapPoint({ x: 52, y: 118 }, 24)).toEqual({ x: 48, y: 120 });
  });

  it('computes magnetic alignment deltas and vertical/horizontal guide segments', () => {
    const moving = { x: 103, y: 204, width: 200, height: 120 };
    const sibling = { x: 100, y: 400, width: 200, height: 100 };
    const otherRow = { x: 450, y: 200, width: 180, height: 120 };

    const result = computeAlignmentSnap(moving, [sibling, otherRow], 6);
    expect(result.dx).toBe(-3);
    expect(result.dy).toBe(-4);
    expect(result.guides).toHaveLength(2);
    expect(result.guides.find((g) => g.orientation === 'vertical')?.position).toBe(100);
    expect(result.guides.find((g) => g.orientation === 'horizontal')?.position).toBe(200);
  });

  it('does not snap when distance exceeds threshold', () => {
    const moving = { x: 120, y: 220, width: 200, height: 120 };
    const sibling = { x: 100, y: 400, width: 200, height: 100 };
    const result = computeAlignmentSnap(moving, [sibling], 6);
    expect(result.dx).toBe(0);
    expect(result.dy).toBe(0);
    expect(result.guides).toHaveLength(0);
  });
});

describe('canvasMath groups, marquee, fit-to-view & bezier edges', () => {
  it('identifies nodes whose centers lie inside a GroupNode bounds', () => {
    const group = makeGroupNode('g1', 0, 0, 500, 400);
    const inside = makeTextNode('n1', 100, 100, 200, 120); // center (200, 160)
    const straddlingIn = makeTextNode('n2', 420, 100, 120, 100); // center (480, 150) inside
    const straddlingOut = makeTextNode('n3', 460, 100, 120, 100); // center (520, 150) outside

    const members = getGroupMemberIds(group, [group, inside, straddlingIn, straddlingOut]);
    expect(members).toEqual(['n1', 'n2']);
  });

  it('selects nodes cleanly in a marquee without falsely grabbing enclosing background groups', () => {
    const group = makeGroupNode('g1', 0, 0, 800, 600);
    const n1 = makeTextNode('n1', 100, 120, 200, 140);
    const n2 = makeTextNode('n2', 400, 120, 200, 140);

    // Dragging inside the group below the header bar should capture only n1
    const innerMarquee = normalizeRect({ x: 80, y: 100 }, { x: 250, y: 240 });
    expect(getNodesInMarquee(innerMarquee, [group, n1, n2])).toEqual(['n1']);

    // Marquee touching group header captures the group too
    const headerMarquee = normalizeRect({ x: 10, y: 10 }, { x: 200, y: 150 });
    expect(getNodesInMarquee(headerMarquee, [group, n1, n2])).toEqual(['g1', 'n1']);
  });

  it('computes bounds, fit viewport, focus viewport, and smooth interpolation', () => {
    const n1 = makeTextNode('n1', 100, 100, 300, 200);
    const n2 = makeTextNode('n2', 600, 300, 300, 200);
    const bounds = getNodesBounds([n1, n2]);
    expect(bounds).toEqual({ x: 100, y: 100, width: 800, height: 400 });

    const fit = computeFitViewport([n1, n2], { width: 1000, height: 700 }, 60, 1.2);
    expect(fit.zoom).toBeGreaterThan(MIN_ZOOM);
    expect(fit.zoom).toBeLessThanOrEqual(1.2);

    // Center of bounds (500, 300) should map to center of container (500, 350)
    const mappedCenter = worldToScreen({ x: 500, y: 300 }, fit);
    expect(mappedCenter.x).toBeCloseTo(500, 4);
    expect(mappedCenter.y).toBeCloseTo(350, 4);

    const focused = computeFocusNodeViewport(n1, { width: 1200, height: 800 }, 1.1);
    const mappedN1Center = worldToScreen({ x: 250, y: 200 }, focused);
    expect(mappedN1Center.x).toBeCloseTo(600, 4);
    expect(mappedN1Center.y).toBeCloseTo(400, 4);

    const mid = interpolateViewport({ x: 0, y: 0, zoom: 1 }, { x: 100, y: 200, zoom: 2 }, 0.5);
    expect(mid.x).toBeGreaterThan(50); // easeOutCubic progresses faster early
    expect(mid.zoom).toBeGreaterThan(1.5);
  });

  it('computes port positions, nearest port side, and cubic bezier geometry', () => {
    const a = makeTextNode('a', 0, 0, 200, 100);
    const b = makeTextNode('b', 400, 0, 200, 100);

    expect(getPortPosition(a, 'right')).toEqual({ x: 200, y: 50 });
    expect(getNearestPortSide(b, { x: 390, y: 50 })).toBe('left');
    expect(getNearestPortSide(b, { x: 500, y: -10 })).toBe('top');

    const bezier = computeEdgeBezier(
      getPortPosition(a, 'right'),
      'right',
      getPortPosition(b, 'left'),
      'left',
    );
    expect(bezier.path).toContain('M 200.0 50.0 C');
    expect(bezier.midPoint.x).toBeCloseTo(300, 3);
    expect(bezier.midPoint.y).toBeCloseTo(50, 3);
  });

  it('clamps context menu popover within viewport bounds and adapts grid spacing at low zoom', () => {
    const pos = clampPopoverPosition(
      { x: 1200, y: 780 },
      { width: 260, height: 340 },
      { width: 1280, height: 800 },
      12,
    );
    expect(pos.x).toBe(1280 - 260 - 12);
    expect(pos.y).toBe(800 - 340 - 12);

    const zoomedOut = getAdaptiveGridMetrics(24, 0.25);
    expect(zoomedOut.stepWorld).toBeGreaterThan(24);
    expect(zoomedOut.stepScreen).toBeGreaterThanOrEqual(14);
  });
});

describe('V2 zero-blur zoom culling, screen-space edges & social URL classifier', () => {
  it('culls off-screen nodes while preserving visible and pinned IDs at high zoom', () => {
    const viewport: ViewportState = { x: -200, y: -150, zoom: 2.5 };
    const container = { width: 1000, height: 700 };
    const visibleRect = getVisibleWorldRect(container, viewport, 200);
    expect(visibleRect.x).toBeCloseTo(0, 4);
    expect(visibleRect.y).toBeCloseTo(-20, 4);

    const onScreen = makeTextNode('in', 120, 100, 240, 160);
    const farOff = makeTextNode('far', 4200, 3800, 240, 160);
    const pinnedOff = makeTextNode('pinned', -3000, -3000, 240, 160);

    const kept = cullVisibleNodes(
      [onScreen, farOff, pinnedOff],
      container,
      viewport,
      200,
      new Set(['pinned']),
    );
    expect(kept.map((n) => n.id)).toEqual(['in', 'pinned']);
  });

  it('projects cubic bezier edges directly into crisp screen space at 2.5x zoom', () => {
    const a = makeTextNode('a', 100, 100, 200, 100);
    const b = makeTextNode('b', 500, 100, 200, 100);
    const vp: ViewportState = { x: 40, y: 20, zoom: 2.5 };

    const screenGeom = computeScreenEdgeBezier(
      getPortPosition(a, 'right'),
      'right',
      getPortPosition(b, 'left'),
      'left',
      vp,
    );
    const expectedFrom = worldToScreen(getPortPosition(a, 'right'), vp);
    const expectedMid = worldToScreen({ x: 400, y: 150 }, vp);

    expect(screenGeom.path).toContain(
      `M ${expectedFrom.x.toFixed(1)} ${expectedFrom.y.toFixed(1)} C`,
    );
    expect(screenGeom.midPoint.x).toBeCloseTo(expectedMid.x, 3);
    expect(screenGeom.midPoint.y).toBeCloseTo(expectedMid.y, 3);
    expect(getEdgeStrokeWidth(2.5)).toBeCloseTo(3.6, 3);
    expect(getEdgeStrokeWidth(0.25)).toBe(1.0);
  });

  it('classifies X/Twitter accounts & posts, ArtStation artists & artworks, and general links', () => {
    expect(classifySocialUrl('https://x.com/kurovectors')).toMatchObject({
      kind: 'creator',
      platform: 'twitter',
      handle: '@kurovectors',
    });
    expect(
      classifySocialUrl('https://x.com/kurovectors/status/184210948271001'),
    ).toMatchObject({
      kind: 'post',
      platform: 'twitter',
      handle: '@kurovectors',
      postId: '184210948271001',
    });
    expect(classifySocialUrl('https://x.com/explore')).toMatchObject({
      kind: 'link',
      platform: 'twitter',
    });

    expect(classifySocialUrl('https://www.artstation.com/soratakahashi')).toMatchObject({
      kind: 'creator',
      platform: 'artstation',
      handle: 'soratakahashi',
    });
    expect(classifySocialUrl('https://soratakahashi.artstation.com')).toMatchObject({
      kind: 'creator',
      platform: 'artstation',
      handle: 'soratakahashi',
    });
    expect(
      classifySocialUrl('https://www.artstation.com/artwork/xYz123'),
    ).toMatchObject({
      kind: 'post',
      platform: 'artstation',
      postId: 'xYz123',
    });

    expect(classifySocialUrl('https://create.roblox.com/docs/ui')).toMatchObject({
      kind: 'link',
      platform: 'web',
    });
  });

  it('cascades back-to-back pasted nodes away from colliding origins', () => {
    const first = makeTextNode('n1', 200, 200);
    const second = makeTextNode('n2', 248, 248);

    // No collision at clear coordinate
    expect(findNonOverlappingPosition({ x: 500, y: 500 }, [first, second])).toEqual({
      x: 500,
      y: 500,
    });

    // Collides with first and second -> cascades cleanly past both
    expect(findNonOverlappingPosition({ x: 204, y: 202 }, [first, second], 48, 28)).toEqual({
      x: 300,
      y: 298,
    });
  });
});
