import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createAiChoreographer,
  evaluatePartialBezier,
  interpolatePoint,
  interpolateSize,
  planSmartCanvasArrangement,
  type AiChoreographerVisualState,
  type AiSessionNotification,
} from '../aiChoreographer';
import {
  canvasReducer,
  createInitialCanvasState,
  createNodeByType,
  type CanvasAction,
  type CanvasState,
} from '../canvasStore';
import { rectsIntersect } from '../../lib/canvasMath';
import type { LoadedCanvas, NodalNode } from '../../types/nodal';

function makeTestCanvas(nodes: NodalNode[] = []): LoadedCanvas {
  return {
    path: '/workspace/Demo.nodal',
    relPath: 'Demo.nodal',
    document: {
      version: 1,
      id: 'doc-ai-test',
      title: 'Demo',
      createdAt: '2026-12-12T00:00:00Z',
      updatedAt: '2026-12-12T00:00:00Z',
      viewport: { x: 0, y: 0, zoom: 1 },
      grid: { visible: true, snap: true, size: 24 },
      nodes,
      edges: [],
      tags: [],
    },
    assets: {},
  };
}

describe('aiChoreographer — pure layout planner & curve math', () => {
  it('evaluates exact de Casteljau partial bezier paths at t=0, t=0.5, t=1', () => {
    const p0 = { x: 0, y: 100 };
    const p1 = { x: 100, y: 100 };
    const p2 = { x: 200, y: 200 };
    const p3 = { x: 300, y: 200 };

    const start = evaluatePartialBezier(p0, p1, p2, p3, 0);
    expect(start.tip).toEqual(p0);

    const mid = evaluatePartialBezier(p0, p1, p2, p3, 0.5);
    expect(mid.tip.x).toBeCloseTo(150, 4);
    expect(mid.tip.y).toBeCloseTo(150, 4);

    const end = evaluatePartialBezier(p0, p1, p2, p3, 1);
    expect(end.tip.x).toBeCloseTo(p3.x, 4);
    expect(end.tip.y).toBeCloseTo(p3.y, 4);
    expect(end.path).toContain('M 0.0 100.0 C');
  });

  it('interpolates points and sizes with easeOutCubic progression', () => {
    const midPt = interpolatePoint({ x: 0, y: 0 }, { x: 100, y: 200 }, 0.5);
    expect(midPt.x).toBeGreaterThan(50);
    expect(midPt.y).toBeGreaterThan(100);
    expect(interpolatePoint({ x: 10, y: 20 }, { x: 100, y: 200 }, 1)).toEqual({
      x: 100,
      y: 200,
    });

    const midSz = interpolateSize(
      { width: 200, height: 100 },
      { width: 400, height: 300 },
      0.5,
    );
    expect(midSz.width).toBeGreaterThan(300);
    expect(midSz.height).toBeGreaterThan(200);
  });

  it('plans non-overlapping smart canvas arrangement, respects locked nodes, and adds semantic edge', () => {
    const n1 = createNodeByType('creator', { x: 310, y: 290 }, []);
    const n2 = createNodeByType('post', { x: 325, y: 305 }, [n1]);
    const n3 = createNodeByType('text', { x: 340, y: 315 }, [n1, n2]);
    const locked = {
      ...createNodeByType('palette', { x: 900, y: 900 }, [n1, n2, n3]),
      locked: true,
    };

    const loaded = makeTestCanvas([n1, n2, n3, locked]);
    const ops = planSmartCanvasArrangement(loaded.document);

    expect(ops.length).toBeGreaterThan(2);
    expect(ops[0].kind).toBe('inspect');

    const moveOps = ops.filter((o) => o.kind === 'move');
    expect(moveOps.some((o) => o.nodeId === locked.id)).toBe(false);
    expect(moveOps.length).toBeGreaterThanOrEqual(2);

    // Verify planned unlocked card rects do not overlap each other
    const finalPos = new Map<string, { x: number; y: number }>();
    for (const n of [n1, n2, n3]) finalPos.set(n.id, { x: n.x, y: n.y });
    for (const op of moveOps) {
      if (op.kind === 'move') finalPos.set(op.nodeId, { x: op.toX, y: op.toY });
    }
    const unlockedRects = [n1, n2, n3].map((n) => ({
      x: finalPos.get(n.id)!.x,
      y: finalPos.get(n.id)!.y,
      width: n.width,
      height: n.height,
    }));
    for (let i = 0; i < unlockedRects.length; i++) {
      for (let j = i + 1; j < unlockedRects.length; j++) {
        expect(rectsIntersect(unlockedRects[i], unlockedRects[j])).toBe(false);
      }
    }

    const connectOp = ops.find((o) => o.kind === 'connect');
    expect(connectOp).toBeDefined();
  });

  it('returns empty plan for empty canvas', () => {
    const loaded = makeTestCanvas([]);
    expect(planSmartCanvasArrangement(loaded.document)).toEqual([]);
  });
});

describe('aiChoreographer — live playback, session sync & single-step Undo', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('plays move + connect choreography smoothly, notifies session/visuals, and undoes in one Ctrl+Z step', async () => {
    // Fast deterministic RAF + timer stubs for unit testing
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => {
      now += 600;
      return now;
    });
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
      return window.setTimeout(() => cb(performance.now()), 0);
    });
    vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation((id) => {
      window.clearTimeout(id);
    });

    const n1 = createNodeByType('creator', { x: 48, y: 48 }, []);
    const n2 = createNodeByType('text', { x: 96, y: 96 }, [n1]);
    let state: CanvasState = createInitialCanvasState(makeTestCanvas([n1, n2]));

    const visuals: AiChoreographerVisualState[] = [];
    const sessions: Array<AiSessionNotification | null> = [];

    const dispatch = (action: CanvasAction) => {
      state = canvasReducer(state, action);
    };

    const ctrl = createAiChoreographer({
      getState: () => state,
      dispatch,
      onVisualChange: (v) => visuals.push(v),
      onSessionChange: (s) => sessions.push(s),
    });

    ctrl.runPlan('antigravity', 'Antigravity', '/workspace/Demo.nodal', [
      { kind: 'move', nodeId: n1.id, toX: 120, toY: 144, label: 'Moving creator' },
      {
        kind: 'connect',
        fromNodeId: n1.id,
        fromSide: 'right',
        toNodeId: n2.id,
        toSide: 'left',
        edgeLabel: 'style notes',
        style: 'solid',
      },
    ]);

    // Wait for async queue completion
    await new Promise((r) => setTimeout(r, 320));

    // Final positions & edge applied
    expect(state.document.nodes.find((n) => n.id === n1.id)?.x).toBe(120);
    expect(state.document.nodes.find((n) => n.id === n1.id)?.y).toBe(144);
    expect(state.document.edges).toHaveLength(1);
    expect(state.document.edges[0].label).toBe('style notes');

    // Visual & session notifications fired active mid-flight and cleared on finish
    expect(sessions.some((s) => s?.active === true && s.clientName === 'Antigravity')).toBe(true);
    expect(sessions[sessions.length - 1]).toBeNull();
    expect(visuals.some((v) => Boolean(v.activeNodes[n1.id]))).toBe(true);
    expect(visuals.some((v) => Boolean(v.animatedEdge))).toBe(true);

    // ONE Undo restores pre-AI position AND removes the AI-added edge!
    expect(state.past).toHaveLength(1);
    state = canvasReducer(state, { type: 'UNDO' });
    expect(state.document.nodes.find((n) => n.id === n1.id)?.x).toBe(48);
    expect(state.document.nodes.find((n) => n.id === n1.id)?.y).toBe(48);
    expect(state.document.edges).toHaveLength(0);

    ctrl.dispose();
  });
});
