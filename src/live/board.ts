import * as Y from 'yjs';
import type { NodalAssetMap, NodalNode, NodalEdge } from '../types/nodal';
import { asset, assetId, edge, validateNode } from './schema';

export interface Scene {
  nodes: NodalNode[];
  edges: NodalEdge[];
  assets: NodalAssetMap;
}
type Row = Y.Map<unknown>;
const LOCAL = Symbol('editor');
const REMOTE = Symbol('peer');
const MEDIA = Symbol('media');
const textFields = new Set(['body', 'code', 'note', 'aiNotes', 'caption', 'subtitle', 'text']);

// Patch just the span that changed. Preserve concurrent inserts at other positions.
function editText(text: Y.Text, next: string) {
  const prev = text.toString();
  if (prev === next) return;
  let start = 0;
  let end = 0;
  while (start < Math.min(prev.length, next.length) && prev[start] === next[start]) start++;
  if (start && /[\uD800-\uDBFF]/.test(prev[start - 1])) start--;
  while (
    end < Math.min(prev.length, next.length) - start &&
    prev[prev.length - 1 - end] === next[next.length - 1 - end]
  )
    end++;
  if (end && /[\uDC00-\uDFFF]/.test(prev[prev.length - end])) end--;
  const removed = prev.length - start - end;
  if (removed) text.delete(start, removed);
  const insert = next.slice(start, next.length - end);
  if (insert) text.insert(start, insert);
}

function patchRow(row: Row, prev: object, next: object) {
  const before = prev as Record<string, unknown>;
  const after = next as Record<string, unknown>;
  for (const key of new Set([...Object.keys(prev), ...Object.keys(next)])) {
    const val = after[key];
    const prevValue = before[key];
    if (val === prevValue) continue;
    if (
      Array.isArray(val) &&
      Array.isArray(prevValue) &&
      val.length === prevValue.length &&
      val.every((entry, i) => entry === prevValue[i])
    )
      continue;
    const old = row.get(key);
    if (val === undefined) {
      row.delete(key);
      continue;
    }
    if (key === 'data' && val && typeof val === 'object') {
      const fields = old instanceof Y.Map ? old : new Y.Map<unknown>();
      if (fields !== old) row.set(key, fields);
      patchRow(fields, (before.data ?? {}) as object, val);
    } else if ((key === 'items' || key === 'swatches') && Array.isArray(val)) {
      const items = old instanceof Y.Map ? old : new Y.Map<Row>();
      if (items !== old) row.set(key, items);
      patchRows(items, (before[key] ?? []) as { id: string }[], val);
    } else if (textFields.has(key) && typeof val === 'string') {
      if (old instanceof Y.Text) editText(old, val);
      else row.set(key, new Y.Text(val));
    } else {
      row.set(key, val);
    }
  }
}

function patchRows<T extends { id: string }>(map: Y.Map<Row>, prev: T[], next: T[]) {
  if (prev === next) return;
  const before = new Map(prev.map((item) => [item.id, item]));
  for (const [index, item] of next.entries()) {
    const old = before.get(item.id);
    before.delete(item.id);
    if (item === old && prev[index] === item) continue;
    let current = map.get(item.id);
    if (!current) {
      if (old) continue; // A concurrent deletion wins over a stale move.
      current = new Y.Map();
      map.set(item.id, current);
    }
    if (prev[index]?.id !== item.id) current.set('_order', index);
    if (item !== old) patchRow(current, old ?? {}, item);
  }
  for (const id of before.keys()) map.delete(id);
}

function ordered<T extends object>(
  map: Y.Map<Row>,
  parse: (value: unknown) => T,
  cache?: WeakMap<object, object>,
): T[] {
  const entries = Array.from(map.entries());
  entries.sort(
    ([a, rowA], [b, rowB]) =>
      Number(rowA.get('_order')) - Number(rowB.get('_order')) || (a < b ? -1 : 1),
  );
  return entries.map(([id, row]) => {
    if (row.get('id') !== id) throw new Error('Invalid shared row');
    const cached = cache?.get(row);
    if (cached) return cached as T;
    const value = row.toJSON();
    const fields = row.get('data');
    if (fields instanceof Y.Map) {
      for (const key of ['items', 'swatches']) {
        const items = fields.get(key);
        if (items instanceof Y.Map) value.data[key] = ordered(items, (item) => item as object);
      }
    }
    const parsed = parse(value);
    cache?.set(row, parsed);
    return parsed;
  });
}

function usedAssets(scene: Scene) {
  const ids = new Set<string>();
  function visit(obj: unknown) {
    if (!obj || typeof obj !== 'object') return;
    for (const [key, value] of Object.entries(obj)) {
      if ((key === 'assetId' || key === 'previewAssetId') && typeof value === 'string')
        ids.add(value);
      else if (typeof value === 'object') visit(value);
    }
  }
  for (const node of scene.nodes) visit(node.data);
  return ids;
}

export const EMPTY: Scene = { nodes: [], edges: [], assets: {} };
export class SharedBoard {
  readonly doc = new Y.Doc();
  private nodes = this.doc.getMap<Row>('nodes');
  private edges = this.doc.getMap<Row>('edges');
  private assets = this.doc.getMap<NodalAssetMap[string]>('assets');
  private history = new Y.UndoManager([this.nodes, this.edges, this.assets], {
    trackedOrigins: new Set([LOCAL, MEDIA]),
    captureTimeout: 450,
  });
  private previous: Scene = EMPTY;
  private rejected = false;
  private parsed = new WeakSet<object>();
  private rows = new WeakMap<object, object>();
  onChange?: (scene: Scene) => void;
  onUpdate?: (update: Uint8Array, media: boolean) => void;

  constructor(seed?: Scene) {
    // Retain object identity for untouched cards while a peer drags or types.
    this.doc.on('afterTransaction', (tx) => {
      for (const row of tx.changedParentTypes.keys()) this.rows.delete(row);
    });
    if (seed) {
      this.write(seed);
      this.history.clear();
    }
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== LOCAL && origin !== MEDIA) {
        this.previous = this.read();
        this.onChange?.(this.previous);
      }
      if (origin !== REMOTE) this.onUpdate?.(update, origin === MEDIA);
    });
  }
  write(next: Scene) {
    if (this.rejected) return;
    const before = this.previous;
    if (before.nodes === next.nodes && before.edges === next.edges && before.assets === next.assets)
      return;
    if (next.nodes.length !== before.nodes.length || next.edges.length !== before.edges.length)
      this.history.stopCapturing();
    const uploads: [string, NodalAssetMap[string]][] = [];
    this.doc.transact(() => {
      patchRows(this.nodes, before.nodes, next.nodes);
      patchRows(this.edges, before.edges, next.edges);
      if (
        next.assets !== before.assets ||
        before.nodes.length !== next.nodes.length ||
        next.nodes.some((node, index) => node.data !== before.nodes[index]?.data)
      ) {
        const used = usedAssets(next);
        for (const id of this.assets.keys()) if (!used.has(id)) this.assets.delete(id);
        for (const id of used) {
          const entry = next.assets[id];
          // Reopening a project rehydrates equivalent objects. Reuse the
          // existing CRDT entry so a restart does not upload images again.
          const stored = this.assets.get(id);
          if (!stored && entry && this.onUpdate && entry.dataUrl.length > 16384)
            uploads.push([id, entry]);
          else if (
            entry &&
            (stored?.dataUrl !== entry.dataUrl || stored?.mimeType !== entry.mimeType)
          )
            this.assets.set(id, entry);
        }
      }
    }, LOCAL);
    if (uploads.length) {
      // Yjs buffers later edits from a writer until its earlier clocks arrive.
      // Give fresh immutable blobs their own clock so edits can overtake them.
      // Overwrites stay on the original document to preserve key causality.
      const writer = new Y.Doc();
      try {
        const assets = writer.getMap('assets');
        writer.transact(() => {
          for (const [id, entry] of uploads) assets.set(id, entry);
        });
        Y.applyUpdate(this.doc, Y.encodeStateAsUpdate(writer), MEDIA);
      } finally {
        writer.destroy();
      }
    }
    this.previous = next;
  }
  read(): Scene {
    if (this.nodes.size > 10000 || this.edges.size > 40000 || this.assets.size > 10000)
      throw new Error('Canvas too large');
    const nodes = ordered(this.nodes, validateNode, this.rows);
    const ids = new Set(nodes.map((n) => n.id));
    const edges = ordered(this.edges, (v) => edge.parse(v), this.rows).filter(
      (e) => ids.has(e.fromNodeId) && ids.has(e.toNodeId),
    );
    const assets: NodalAssetMap = {};
    for (const [id, item] of this.assets) {
      assetId.parse(id);
      if (!this.parsed.has(item)) {
        asset.parse(item);
        this.parsed.add(item);
      }
      assets[id] = item;
    }
    return { nodes, edges, assets };
  }
  vector() {
    return Y.encodeStateVector(this.doc);
  }
  diff(vector?: Uint8Array) {
    return Y.encodeStateAsUpdate(this.doc, vector);
  }
  receive(update: Uint8Array) {
    if (this.rejected) throw new Error('Invalid session');
    try {
      Y.applyUpdate(this.doc, update, REMOTE);
    } catch (error) {
      this.rejected = true;
      throw error;
    }
  }
  clearHistory() {
    this.history.clear();
  }
  canUndo() {
    return !this.rejected && this.history.canUndo();
  }
  canRedo() {
    return !this.rejected && this.history.canRedo();
  }
  undo() {
    if (this.canUndo()) this.history.undo();
  }
  redo() {
    if (this.canRedo()) this.history.redo();
  }
  destroy() {
    this.history.destroy();
    this.doc.destroy();
  }
}
