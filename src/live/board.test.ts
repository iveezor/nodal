import { describe, expect, it } from 'vitest';
import { createNodeByType, canvasReducer, createInitialCanvasState } from '../state/canvasStore';
import type { NodeType, TextNode, ChecklistNode } from '../types/nodal';
import { EMPTY, SharedBoard, type Scene } from './board';
import { validateNode, profileSchema } from './schema';

const card = (type: NodeType) => createNodeByType(type, { x: 3, y: 4 }, []);
const text = (): TextNode => {
  const note = card('text') as TextNode;
  note.data.body = 'Hello 🌍';
  return note;
};
function editors(scene: Scene) {
  const a = new SharedBoard(scene);
  const b = new SharedBoard();
  b.receive(a.diff());
  const merge = () => {
    const x = a.diff(b.vector()),
      y = b.diff(a.vector());
    a.receive(y);
    b.receive(x);
    expect(a.read()).toEqual(b.read());
  };
  return { a, b, merge };
}
describe('Collaborative cards', () => {
  it('round trips all nine card types and only their referenced images', () => {
    const types: NodeType[] = [
      'text',
      'code',
      'image',
      'group',
      'checklist',
      'palette',
      'creator',
      'link',
      'post',
    ];
    const nodes = types.map(card);
    const image = nodes.find((n) => n.type === 'image')!;
    image.data.assetId = 'gem';
    const gem = { mimeType: 'image/png', dataUrl: 'data:image/png;base64,AABB' };
    const { a, b } = editors({
      nodes,
      edges: [],
      assets: { gem, private: { ...gem, dataUrl: gem.dataUrl + 'private' } },
    });
    expect(b.read()).toEqual({ nodes, edges: [], assets: { gem } });
    expect(new TextDecoder().decode(a.diff())).not.toContain('private');
    expect(b.canUndo()).toBe(false);
  });
  it('merges concurrent Unicode typing on a card and undoes only local edits', () => {
    const note = text();
    const { a, b, merge } = editors({ ...EMPTY, nodes: [note] });
    const change = (doc: SharedBoard, body: string) =>
      doc.write({ ...EMPTY, nodes: [{ ...note, data: { ...note.data, body } }] });
    change(a, 'A: Hello 🌍');
    change(b, 'Hello 🌎!');
    merge();
    const body = () => (a.read().nodes[0] as TextNode).data.body;
    expect(body()).toBe('A: Hello 🌎!');
    a.undo();
    merge();
    expect(body()).toBe('Hello 🌎!');
    a.redo();
    merge();
    expect(body()).toBe('A: Hello 🌎!');
  });
  it('keeps simultaneous checklist changes and does not repaint untouched cards', () => {
    const list = card('checklist') as ChecklistNode;
    list.data.items.push({ id: 'second', text: 'Try it', done: false });
    const other = text();
    const { a, b, merge } = editors({ ...EMPTY, nodes: [list, other] });
    const cached = b.read().nodes[1];
    const toggle = (doc: SharedBoard, index: number) =>
      doc.write({
        ...EMPTY,
        nodes: [
          {
            ...list,
            data: {
              ...list.data,
              items: list.data.items.map((item, i) => ({ ...item, done: i === index })),
            },
          },
          doc.read().nodes[1],
        ],
      });
    toggle(a, 0);
    toggle(b, 1);
    merge();
    expect((b.read().nodes[0] as ChecklistNode).data.items.map((i) => i.done)).toEqual([
      true,
      true,
    ]);
    expect(b.read().nodes[1]).toBe(cached);
  });
  it('deletes a card during a move and hides dangling connections', () => {
    const left = text(),
      right = card('palette');
    const { a, b, merge } = editors({ ...EMPTY, nodes: [left, right] });
    a.write({ ...EMPTY, nodes: [right] });
    b.write({
      ...EMPTY,
      nodes: [{ ...left, x: 75 }, right],
      edges: [
        { id: 'edge', fromNodeId: left.id, toNodeId: right.id, fromSide: 'right', toSide: 'left' },
      ],
    });
    merge();
    expect(a.read()).toEqual({ ...EMPTY, nodes: [right] });
  });
  it('keeps local camera and private selection independent', () => {
    const keep = text(),
      gone = text();
    const viewport = { x: 99, y: -55, zoom: 1.4 };
    const state = createInitialCanvasState({
      path: 'own',
      document: {
        version: 1,
        id: 'board',
        title: 'Board',
        tags: [],
        createdAt: '',
        updatedAt: '',
        grid: { visible: false, snap: false, size: 25 },
        viewport,
        nodes: [keep, gone],
        edges: [],
      },
      assets: {},
    });
    state.selectedNodeIds = [keep.id, gone.id];
    const next = canvasReducer(state, { type: 'SYNC_SCENE', scene: { ...EMPTY, nodes: [keep] } });
    expect(next.selectedNodeIds).toEqual([keep.id]);
    expect(next.document.viewport).toEqual(viewport);
    expect(next.isDirty).toBe(true);
  });
  it('rejects invalid geometry, local file references, and invalid display names', () => {
    expect(() => validateNode({ ...text(), width: -2 })).toThrow();
    const link = card('link');
    expect(() =>
      validateNode({ ...link, data: { ...link.data, url: 'file:///private' } }),
    ).toThrow();
    expect(profileSchema.safeParse({ name: ' \n', color: 'rose' }).success).toBe(false);
    expect(profileSchema.safeParse({ name: 'A'.repeat(33), color: 'blue' }).success).toBe(false);
    expect(profileSchema.parse({ name: '  אורי  ', color: 'violet', id: 'private' })).toEqual({
      name: 'אורי',
      color: 'violet',
    });
  });
});
