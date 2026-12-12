import { describe, expect, it } from 'vitest';
import {
  canvasReducer,
  captureHistoryEntry,
  createInitialCanvasState,
  createNodeByType,
} from '../canvasStore';
import { getGroupMemberIds } from '../../lib/canvasMath';
import type { LoadedCanvas, NodeType } from '../../types/nodal';

function makeEmptyLoadedCanvas(): LoadedCanvas {
  return {
    path: '/workspace/test.nodal',
    relPath: 'test.nodal',
    document: {
      version: 1,
      id: 'doc-test',
      title: 'Test Canvas',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      viewport: { x: 0, y: 0, zoom: 1 },
      grid: { visible: true, snap: true, size: 24 },
      nodes: [],
      edges: [],
      tags: [],
    },
    assets: {},
  };
}

describe('canvasStore reducer — nodes, groups, edges & undo/redo', () => {
  it('creates all 9 node types with sensible defaults and layered z-index', () => {
    const types: NodeType[] = [
      'group',
      'text',
      'image',
      'link',
      'checklist',
      'code',
      'palette',
      'creator',
      'post',
    ];
    let state = createInitialCanvasState(makeEmptyLoadedCanvas());

    for (const type of types) {
      const node = createNodeByType(type, { x: 100, y: 100 }, state.document.nodes);
      state = canvasReducer(state, { type: 'ADD_NODE', node });
    }

    expect(state.document.nodes).toHaveLength(9);
    expect(state.document.nodes.map((n) => n.type)).toEqual(types);
    expect(state.isDirty).toBe(true);
    const groupNode = state.document.nodes.find((n) => n.type === 'group')!;
    const textNode = state.document.nodes.find((n) => n.type === 'text')!;
    expect(groupNode.zIndex).toBe(0);
    expect(textNode.zIndex).toBeGreaterThan(groupNode.zIndex);
  });

  it('supports selection modes (replace, toggle, add) and bring-to-front', () => {
    let state = createInitialCanvasState(makeEmptyLoadedCanvas());
    const n1 = createNodeByType('text', { x: 0, y: 0 }, state.document.nodes);
    state = canvasReducer(state, { type: 'ADD_NODE', node: n1 });
    const n2 = createNodeByType('checklist', { x: 300, y: 0 }, state.document.nodes);
    state = canvasReducer(state, { type: 'ADD_NODE', node: n2 });

    expect(state.selectedNodeIds).toEqual([n2.id]);

    state = canvasReducer(state, {
      type: 'SELECT_NODES',
      ids: [n1.id],
      mode: 'toggle',
    });
    expect(state.selectedNodeIds).toEqual([n2.id, n1.id]);

    state = canvasReducer(state, {
      type: 'SELECT_NODES',
      ids: [n1.id],
      mode: 'replace',
      bringToFront: true,
    });
    const updatedN1 = state.document.nodes.find((n) => n.id === n1.id)!;
    const updatedN2 = state.document.nodes.find((n) => n.id === n2.id)!;
    expect(updatedN1.zIndex).toBeGreaterThan(updatedN2.zIndex);
  });

  it('moves nodes, respects locked status, and supports dragging a GroupNode with its children', () => {
    let state = createInitialCanvasState(makeEmptyLoadedCanvas());
    const grp = createNodeByType('group', { x: 0, y: 0 }, state.document.nodes);
    state = canvasReducer(state, { type: 'ADD_NODE', node: grp });
    const child = createNodeByType('text', { x: 60, y: 80 }, state.document.nodes);
    state = canvasReducer(state, { type: 'ADD_NODE', node: child });
    const outside = createNodeByType('text', { x: 900, y: 80 }, state.document.nodes);
    state = canvasReducer(state, { type: 'ADD_NODE', node: outside });

    // Drag group by (+100, +50) along with enclosed children
    const members = getGroupMemberIds(grp, state.document.nodes);
    expect(members).toEqual([child.id]);

    const snapshot = captureHistoryEntry(state);
    state = canvasReducer(state, { type: 'PUSH_HISTORY_ENTRY', entry: snapshot });
    state = canvasReducer(state, {
      type: 'MOVE_NODES',
      recordHistory: false,
      positions: {
        [grp.id]: { x: grp.x + 100, y: grp.y + 50 },
        [child.id]: { x: child.x + 100, y: child.y + 50 },
      },
    });

    expect(state.document.nodes.find((n) => n.id === grp.id)?.x).toBe(100);
    expect(state.document.nodes.find((n) => n.id === child.id)?.x).toBe(160);
    expect(state.document.nodes.find((n) => n.id === outside.id)?.x).toBe(900);

    // Lock child and verify it refuses to move
    state = canvasReducer(state, { type: 'TOGGLE_NODES_LOCK', ids: [child.id] });
    state = canvasReducer(state, {
      type: 'MOVE_NODES',
      positions: { [child.id]: { x: 999, y: 999 } },
    });
    expect(state.document.nodes.find((n) => n.id === child.id)?.x).toBe(160);
  });

  it('clamps resized nodes to minimum dimensions', () => {
    let state = createInitialCanvasState(makeEmptyLoadedCanvas());
    const n1 = createNodeByType('text', { x: 100, y: 100 }, state.document.nodes);
    state = canvasReducer(state, { type: 'ADD_NODE', node: n1 });

    state = canvasReducer(state, {
      type: 'RESIZE_NODE',
      id: n1.id,
      x: 100,
      y: 100,
      width: 40,
      height: 30,
    });
    const resized = state.document.nodes.find((n) => n.id === n1.id)!;
    expect(resized.width).toBeGreaterThanOrEqual(200);
    expect(resized.height).toBeGreaterThanOrEqual(120);
  });

  it('adds, updates, prevents duplicate/self edges, and cascades edge deletion when deleting nodes', () => {
    let state = createInitialCanvasState(makeEmptyLoadedCanvas());
    const n1 = createNodeByType('text', { x: 0, y: 0 }, state.document.nodes);
    state = canvasReducer(state, { type: 'ADD_NODE', node: n1 });
    const n2 = createNodeByType('code', { x: 400, y: 0 }, state.document.nodes);
    state = canvasReducer(state, { type: 'ADD_NODE', node: n2 });

    // Self-loop ignored
    state = canvasReducer(state, {
      type: 'ADD_EDGE',
      fromNodeId: n1.id,
      fromSide: 'right',
      toNodeId: n1.id,
      toSide: 'left',
    });
    expect(state.document.edges).toHaveLength(0);

    // Valid edge added
    state = canvasReducer(state, {
      type: 'ADD_EDGE',
      fromNodeId: n1.id,
      fromSide: 'right',
      toNodeId: n2.id,
      toSide: 'left',
      label: 'references',
    });
    expect(state.document.edges).toHaveLength(1);
    const edgeId = state.document.edges[0].id;

    // Duplicate reverse edge ignored
    state = canvasReducer(state, {
      type: 'ADD_EDGE',
      fromNodeId: n2.id,
      fromSide: 'left',
      toNodeId: n1.id,
      toSide: 'right',
    });
    expect(state.document.edges).toHaveLength(1);

    // Update edge style & label
    state = canvasReducer(state, {
      type: 'UPDATE_EDGE',
      id: edgeId,
      patch: { style: 'dashed', label: 'uses' },
    });
    expect(state.document.edges[0].style).toBe('dashed');
    expect(state.document.edges[0].label).toBe('uses');

    // Duplicate both nodes preserves internal edge
    state = canvasReducer(state, {
      type: 'DUPLICATE_NODES',
      ids: [n1.id, n2.id],
      offset: { x: 40, y: 40 },
    });
    expect(state.document.nodes).toHaveLength(4);
    expect(state.document.edges).toHaveLength(2);

    // Deleting n1 removes its edge cleanly
    state = canvasReducer(state, { type: 'DELETE_NODES', ids: [n1.id] });
    expect(state.document.nodes).toHaveLength(3);
    expect(state.document.edges).toHaveLength(1);
  });

  it('supports full Undo / Redo including embedded image assets', () => {
    let state = createInitialCanvasState(makeEmptyLoadedCanvas());
    const img = createNodeByType('image', { x: 50, y: 50 }, state.document.nodes, {
      initialData: { assetId: 'asset-1', title: 'HUD Sheet' },
    });
    state = canvasReducer(state, {
      type: 'ADD_NODE',
      node: img,
      assets: {
        'asset-1': { mimeType: 'image/png', dataUrl: 'data:image/png;base64,AAAA' },
      },
    });
    expect(state.document.nodes).toHaveLength(1);
    expect(state.assets['asset-1']).toBeDefined();

    // Delete node
    state = canvasReducer(state, { type: 'DELETE_NODES', ids: [img.id] });
    expect(state.document.nodes).toHaveLength(0);

    // Undo restores node and asset
    state = canvasReducer(state, { type: 'UNDO' });
    expect(state.document.nodes).toHaveLength(1);
    expect(state.assets['asset-1']?.dataUrl).toBe('data:image/png;base64,AAAA');

    // Undo again returns to empty canvas
    state = canvasReducer(state, { type: 'UNDO' });
    expect(state.document.nodes).toHaveLength(0);
    expect(state.assets['asset-1']).toBeUndefined();

    // Redo restores the added node
    state = canvasReducer(state, { type: 'REDO' });
    expect(state.document.nodes).toHaveLength(1);
    expect(state.assets['asset-1']).toBeDefined();

    // New mutation clears redo stack
    const txt = createNodeByType('text', { x: 200, y: 200 }, state.document.nodes);
    state = canvasReducer(state, { type: 'ADD_NODE', node: txt });
    expect(state.future).toHaveLength(0);
  });

  it('supports CreatorNode expand toggle, AI notes, and PostNode media assets with undo/redo', () => {
    let state = createInitialCanvasState(makeEmptyLoadedCanvas());

    const creator = createNodeByType('creator', { x: 80, y: 80 }, state.document.nodes, {
      initialData: {
        platform: 'twitter',
        url: 'https://x.com/kurovectors',
        name: 'Kuro Vectors',
        handle: '@kurovectors',
        summary: 'Clean 2px outline voxel icons',
      },
    });
    state = canvasReducer(state, { type: 'ADD_NODE', node: creator });

    // Toggle expanded dropdown & edit AI notes
    state = canvasReducer(state, {
      type: 'UPDATE_NODE_DATA',
      id: creator.id,
      patch: { expanded: true },
      recordHistory: false,
    });
    state = canvasReducer(state, {
      type: 'UPDATE_NODE_DATA',
      id: creator.id,
      patch: { aiNotes: 'Match bevel thickness and muted palette' },
      recordHistory: true,
    });
    const updatedCreator = state.document.nodes.find((n) => n.id === creator.id);
    expect(updatedCreator?.type).toBe('creator');
    if (updatedCreator?.type === 'creator') {
      expect(updatedCreator.data.expanded).toBe(true);
      expect(updatedCreator.data.aiNotes).toBe('Match bevel thickness and muted palette');
    }

    // Add PostNode with embedded local image asset
    const post = createNodeByType('post', { x: 520, y: 80 }, state.document.nodes, {
      initialData: {
        platform: 'artstation',
        url: 'https://www.artstation.com/artwork/xYz123',
        authorName: 'Sora Takahashi',
        authorHandle: '@soratakahashi',
        title: 'Stylized Voxel Weapons',
        text: 'Breakdown of silhouettes and trim sheets',
        attachments: [
          {
            id: 'att-1',
            kind: 'image',
            url: '',
            assetId: 'asset-post-1',
          },
        ],
      },
    });
    state = canvasReducer(state, {
      type: 'ADD_NODE',
      node: post,
      assets: {
        'asset-post-1': {
          mimeType: 'image/png',
          dataUrl: 'data:image/png;base64,BBBB',
        },
      },
    });

    expect(state.document.nodes).toHaveLength(2);
    expect(state.assets['asset-post-1']).toBeDefined();

    // Delete + Undo restores PostNode and its embedded asset
    state = canvasReducer(state, { type: 'DELETE_NODES', ids: [post.id] });
    expect(state.document.nodes).toHaveLength(1);
    state = canvasReducer(state, { type: 'UNDO' });
    expect(state.document.nodes).toHaveLength(2);
    expect(state.assets['asset-post-1']?.dataUrl).toBe('data:image/png;base64,BBBB');
  });
});
