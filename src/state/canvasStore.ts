import type {
  ChecklistNode,
  CodeNode,
  CreatorNode,
  EdgeStyle,
  GridSettings,
  GroupNode,
  ImageNode,
  LinkNode,
  LoadedCanvas,
  NodalAssetMap,
  NodalDocument,
  NodalEdge,
  NodalNode,
  NodalNodeDataMap,
  NodeAccent,
  NodeType,
  PaletteNode,
  PortSide,
  PostNode,
  TextNode,
  ViewportState,
} from '../types/nodal';
import { NODE_TYPE_META } from '../types/nodal';
import {
  MIN_GROUP_HEIGHT,
  MIN_GROUP_WIDTH,
  MIN_NODE_HEIGHT,
  MIN_NODE_WIDTH,
  type Point,
} from '../lib/canvasMath';

export const MAX_HISTORY = 100;

export interface HistoryEntry {
  nodes: NodalNode[];
  edges: NodalEdge[];
  assets: NodalAssetMap;
  title: string;
  tags: string[];
}

export interface CanvasState {
  path: string;
  document: NodalDocument;
  assets: NodalAssetMap;
  selectedNodeIds: string[];
  selectedEdgeId: string | null;
  past: HistoryEntry[];
  future: HistoryEntry[];
  isDirty: boolean;
  revision: number;
}

export type CanvasAction =
  | { type: 'SYNC_SCENE'; scene: Pick<HistoryEntry, 'nodes'|'edges'|'assets'> }
  | { type: 'LOAD_CANVAS'; canvas: LoadedCanvas }
  | { type: 'MARK_SAVED'; updatedAt?: string }
  | { type: 'SET_VIEWPORT'; viewport: ViewportState }
  | { type: 'SET_GRID'; patch: Partial<GridSettings> }
  | {
      type: 'SELECT_NODES';
      ids: string[];
      mode?: 'replace' | 'toggle' | 'add';
      bringToFront?: boolean;
    }
  | { type: 'SELECT_EDGE'; id: string | null }
  | { type: 'CLEAR_SELECTION' }
  | { type: 'PUSH_HISTORY_ENTRY'; entry: HistoryEntry }
  | {
      type: 'ADD_NODE';
      node: NodalNode;
      assets?: NodalAssetMap;
      select?: boolean;
      recordHistory?: boolean;
    }
  | {
      type: 'UPDATE_NODE_DATA';
      id: string;
      patch: Partial<NodalNodeDataMap[NodeType]>;
      assets?: NodalAssetMap;
      recordHistory?: boolean;
    }
  | {
      type: 'UPDATE_NODE_PROPS';
      id: string;
      patch: Partial<
        Pick<
          NodalNode,
          'accent' | 'locked' | 'x' | 'y' | 'width' | 'height' | 'zIndex'
        >
      >;
      recordHistory?: boolean;
    }
  | { type: 'SET_NODES_ACCENT'; ids: string[]; accent: NodeAccent }
  | { type: 'TOGGLE_NODES_LOCK'; ids: string[] }
  | { type: 'BRING_TO_FRONT'; ids: string[] }
  | { type: 'SEND_TO_BACK'; ids: string[] }
  | {
      type: 'MOVE_NODES';
      positions: Record<string, Point>;
      recordHistory?: boolean;
    }
  | {
      type: 'RESIZE_NODE';
      id: string;
      x: number;
      y: number;
      width: number;
      height: number;
      recordHistory?: boolean;
    }
  | { type: 'DELETE_NODES'; ids: string[]; force?: boolean }
  | { type: 'DUPLICATE_NODES'; ids: string[]; offset?: Point }
  | {
      type: 'ADD_EDGE';
      fromNodeId: string;
      fromSide: PortSide;
      toNodeId: string;
      toSide: PortSide;
      label?: string;
      style?: EdgeStyle;
      recordHistory?: boolean;
    }
  | {
      type: 'UPDATE_EDGE';
      id: string;
      patch: Partial<Pick<NodalEdge, 'label' | 'style' | 'fromSide' | 'toSide'>>;
    }
  | { type: 'DELETE_EDGE'; id: string }
  | { type: 'UNDO' }
  | { type: 'REDO' };

let idCounter = 0;

export function generateCanvasId(prefix: string): string {
  idCounter += 1;
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

export function captureHistoryEntry(state: CanvasState): HistoryEntry {
  return {
    nodes: state.document.nodes,
    edges: state.document.edges,
    assets: state.assets,
    title: state.document.title,
    tags: state.document.tags,
  };
}

function pushPast(past: HistoryEntry[], entry: HistoryEntry): HistoryEntry[] {
  const next = [...past, entry];
  return next.length > MAX_HISTORY ? next.slice(next.length - MAX_HISTORY) : next;
}

export function getNextZIndex(nodes: NodalNode[], type: NodeType): number {
  const peers = nodes.filter((n) =>
    type === 'group' ? n.type === 'group' : n.type !== 'group',
  );
  if (peers.length === 0) return type === 'group' ? 0 : 1;
  return Math.max(...peers.map((n) => n.zIndex)) + 1;
}

export function getMinZIndex(nodes: NodalNode[], type: NodeType): number {
  const peers = nodes.filter((n) =>
    type === 'group' ? n.type === 'group' : n.type !== 'group',
  );
  if (peers.length === 0) return type === 'group' ? 0 : 1;
  return Math.min(...peers.map((n) => n.zIndex)) - 1;
}

export function createNodeByType(
  type: NodeType,
  position: Point,
  existingNodes: NodalNode[],
  options?: {
    centerOnPoint?: boolean;
    accent?: NodeAccent;
    initialData?: Partial<NodalNodeDataMap[NodeType]>;
  },
): NodalNode {
  const meta = NODE_TYPE_META[type];
  const width = meta.defaultWidth;
  const height = meta.defaultHeight;
  const x = options?.centerOnPoint ? Math.round(position.x - width / 2) : Math.round(position.x);
  const y = options?.centerOnPoint ? Math.round(position.y - height / 2) : Math.round(position.y);
  const zIndex = getNextZIndex(existingNodes, type);
  const ts = nowIso();
  const base = {
    x,
    y,
    width,
    height,
    zIndex,
    accent: options?.accent ?? (type === 'group' ? 'blue' : 'default'),
    locked: false,
    createdAt: ts,
    updatedAt: ts,
  };

  switch (type) {
    case 'text': {
      const node: TextNode = {
        ...base,
        id: generateCanvasId('txt'),
        type: 'text',
        data: {
          title: 'Untitled Note',
          body: '',
          tags: [],
          ...(options?.initialData as Partial<TextNode['data']> | undefined),
        },
      };
      return node;
    }
    case 'image': {
      const node: ImageNode = {
        ...base,
        id: generateCanvasId('img'),
        type: 'image',
        data: {
          title: 'Image Reference',
          caption: '',
          assetId: null,
          fit: 'contain',
          tags: [],
          ...(options?.initialData as Partial<ImageNode['data']> | undefined),
        },
      };
      return node;
    }
    case 'link': {
      const node: LinkNode = {
        ...base,
        id: generateCanvasId('lnk'),
        type: 'link',
        data: {
          url: '',
          title: '',
          description: '',
          isTwitter: false,
          note: '',
          tags: [],
          ...(options?.initialData as Partial<LinkNode['data']> | undefined),
        },
      };
      return node;
    }
    case 'checklist': {
      const node: ChecklistNode = {
        ...base,
        id: generateCanvasId('chk'),
        type: 'checklist',
        data: {
          title: 'Checklist',
          items: [
            { id: generateCanvasId('item'), text: 'First task', done: false },
          ],
          ...(options?.initialData as Partial<ChecklistNode['data']> | undefined),
        },
      };
      return node;
    }
    case 'code': {
      const node: CodeNode = {
        ...base,
        id: generateCanvasId('cod'),
        type: 'code',
        data: {
          title: 'Code Snippet',
          language: 'luau',
          code: '-- Write or paste Luau / TS / Rust snippet\n',
          ...(options?.initialData as Partial<CodeNode['data']> | undefined),
        },
      };
      return node;
    }
    case 'palette': {
      const node: PaletteNode = {
        ...base,
        id: generateCanvasId('pal'),
        type: 'palette',
        data: {
          title: 'Color Palette',
          swatches: [
            { id: generateCanvasId('sw'), hex: '#8AB4F8', label: 'Primary Blue' },
            { id: generateCanvasId('sw'), hex: '#81C995', label: 'Mint Accent' },
            { id: generateCanvasId('sw'), hex: '#FDD663', label: 'Warm Amber' },
          ],
          ...(options?.initialData as Partial<PaletteNode['data']> | undefined),
        },
      };
      return node;
    }
    case 'group': {
      const node: GroupNode = {
        ...base,
        id: generateCanvasId('grp'),
        type: 'group',
        data: {
          title: 'Section Group',
          subtitle: 'Drag header to move enclosed cards together',
          ...(options?.initialData as Partial<GroupNode['data']> | undefined),
        },
      };
      return node;
    }
    case 'creator': {
      const node: CreatorNode = {
        ...base,
        accent: options?.accent ?? 'blue',
        id: generateCanvasId('crt'),
        type: 'creator',
        data: {
          platform: 'twitter',
          url: '',
          name: '',
          handle: '',
          bio: '',
          summary: '',
          aiNotes: '',
          posts: [],
          attachments: [],
          tags: [],
          expanded: false,
          ...(options?.initialData as Partial<CreatorNode['data']> | undefined),
        },
      };
      return node;
    }
    case 'post': {
      const node: PostNode = {
        ...base,
        accent: options?.accent ?? 'blue',
        id: generateCanvasId('pst'),
        type: 'post',
        data: {
          platform: 'twitter',
          url: '',
          authorName: '',
          authorHandle: '',
          title: '',
          text: '',
          attachments: [],
          note: '',
          tags: [],
          ...(options?.initialData as Partial<PostNode['data']> | undefined),
        },
      };
      return node;
    }
  }
}

export function getNodeDisplayTitle(node: NodalNode): string {
  switch (node.type) {
    case 'link':
      return node.data.title || node.data.handle || node.data.url || 'Link Reference';
    case 'creator':
      return node.data.name || node.data.handle || node.data.url || 'Creator Account';
    case 'post':
      return (
        node.data.title ||
        (node.data.authorName
          ? `${node.data.authorName} Post`
          : node.data.authorHandle || node.data.url || 'Social / Art Post')
      );
    default:
      return node.data.title || NODE_TYPE_META[node.type].label;
  }
}

export function createInitialCanvasState(canvas: LoadedCanvas): CanvasState {
  return {
    path: canvas.path,
    document: canvas.document,
    assets: canvas.assets,
    selectedNodeIds: [],
    selectedEdgeId: null,
    past: [],
    future: [],
    isDirty: false,
    revision: 0,
  };
}

export function canvasReducer(
  state: CanvasState,
  action: CanvasAction,
): CanvasState {
  switch (action.type) {
    case 'LOAD_CANVAS':
      return createInitialCanvasState(action.canvas);

    case 'SYNC_SCENE': {
      const {nodes,edges,assets} = action.scene;
      const ids = new Set(nodes.map(n=>n.id));
      return {
        ...state,
        document: {...state.document,nodes,edges,updatedAt:nowIso()},
        assets, revision:state.revision+1, isDirty:true,
        // Private snapshot history must never roll back somebody else's edits.
        past:[], future:[],
        selectedNodeIds:state.selectedNodeIds.filter(id=>ids.has(id)),
        selectedEdgeId:edges.some(e=>e.id===state.selectedEdgeId)?state.selectedEdgeId:null,
      };
    }

    case 'MARK_SAVED':
      return {
        ...state,
        isDirty: false,
        document: action.updatedAt
          ? { ...state.document, updatedAt: action.updatedAt }
          : state.document,
      };

    case 'SET_VIEWPORT': {
      const cur = state.document.viewport;
      if (
        cur.x === action.viewport.x &&
        cur.y === action.viewport.y &&
        cur.zoom === action.viewport.zoom
      ) {
        return state;
      }
      return {
        ...state,
        document: {
          ...state.document,
          viewport: action.viewport,
        },
      };
    }

    case 'SET_GRID':
      return {
        ...state,
        document: {
          ...state.document,
          grid: {
            ...state.document.grid,
            ...action.patch,
          },
          updatedAt: nowIso(),
        },
        isDirty: true,
        revision: state.revision + 1,
      };

    case 'SELECT_NODES': {
      const validIds = action.ids.filter((id) =>
        state.document.nodes.some((n) => n.id === id),
      );
      const mode = action.mode ?? 'replace';
      let nextSelected: string[];

      if (mode === 'toggle') {
        const set = new Set(state.selectedNodeIds);
        for (const id of validIds) {
          if (set.has(id)) set.delete(id);
          else set.add(id);
        }
        nextSelected = Array.from(set);
      } else if (mode === 'add') {
        const set = new Set(state.selectedNodeIds);
        for (const id of validIds) set.add(id);
        nextSelected = Array.from(set);
      } else {
        nextSelected = validIds;
      }

      let nextNodes = state.document.nodes;
      if (action.bringToFront && validIds.length === 1) {
        const target = state.document.nodes.find((n) => n.id === validIds[0]);
        if (target) {
          const peers = state.document.nodes.filter((n) =>
            target.type === 'group' ? n.type === 'group' : n.type !== 'group',
          );
          const maxZ = peers.reduce((m, n) => Math.max(m, n.zIndex), -Infinity);
          if (target.zIndex < maxZ) {
            nextNodes = state.document.nodes.map((n) =>
              n.id === target.id ? { ...n, zIndex: maxZ + 1 } : n,
            );
          }
        }
      }

      return {
        ...state,
        selectedNodeIds: nextSelected,
        selectedEdgeId: null,
        document:
          nextNodes === state.document.nodes
            ? state.document
            : { ...state.document, nodes: nextNodes },
      };
    }

    case 'SELECT_EDGE':
      return {
        ...state,
        selectedNodeIds: [],
        selectedEdgeId: action.id,
      };

    case 'CLEAR_SELECTION':
      if (state.selectedNodeIds.length === 0 && state.selectedEdgeId === null) {
        return state;
      }
      return {
        ...state,
        selectedNodeIds: [],
        selectedEdgeId: null,
      };

    case 'PUSH_HISTORY_ENTRY':
      return {
        ...state,
        past: pushPast(state.past, action.entry),
        future: [],
      };

    case 'ADD_NODE': {
      const ts = nowIso();
      const nextAssets = action.assets
        ? { ...state.assets, ...action.assets }
        : state.assets;
      const recordHistory = action.recordHistory ?? true;
      return {
        ...state,
        past: recordHistory
          ? pushPast(state.past, captureHistoryEntry(state))
          : state.past,
        future: recordHistory ? [] : state.future,
        assets: nextAssets,
        document: {
          ...state.document,
          nodes: [...state.document.nodes, action.node],
          updatedAt: ts,
        },
        selectedNodeIds: action.select === false ? state.selectedNodeIds : [action.node.id],
        selectedEdgeId: null,
        isDirty: true,
        revision: state.revision + 1,
      };
    }

    case 'UPDATE_NODE_DATA': {
      const idx = state.document.nodes.findIndex((n) => n.id === action.id);
      if (idx === -1) return state;

      const ts = nowIso();
      const nextNodes = state.document.nodes.map((node) => {
        if (node.id !== action.id) return node;
        return {
          ...node,
          updatedAt: ts,
          data: {
            ...node.data,
            ...action.patch,
          },
        } as NodalNode;
      });
      const nextAssets = action.assets
        ? { ...state.assets, ...action.assets }
        : state.assets;
      const recordHistory = action.recordHistory ?? true;

      return {
        ...state,
        past: recordHistory
          ? pushPast(state.past, captureHistoryEntry(state))
          : state.past,
        future: recordHistory ? [] : state.future,
        assets: nextAssets,
        document: {
          ...state.document,
          nodes: nextNodes,
          updatedAt: ts,
        },
        isDirty: true,
        revision: state.revision + 1,
      };
    }

    case 'UPDATE_NODE_PROPS': {
      const exists = state.document.nodes.some((n) => n.id === action.id);
      if (!exists) return state;
      const ts = nowIso();
      const recordHistory = action.recordHistory ?? true;

      return {
        ...state,
        past: recordHistory
          ? pushPast(state.past, captureHistoryEntry(state))
          : state.past,
        future: recordHistory ? [] : state.future,
        document: {
          ...state.document,
          nodes: state.document.nodes.map((node) =>
            node.id === action.id
              ? ({ ...node, ...action.patch, updatedAt: ts } as NodalNode)
              : node,
          ),
          updatedAt: ts,
        },
        isDirty: true,
        revision: state.revision + 1,
      };
    }

    case 'SET_NODES_ACCENT': {
      const idSet = new Set(action.ids);
      if (idSet.size === 0) return state;
      const ts = nowIso();
      return {
        ...state,
        past: pushPast(state.past, captureHistoryEntry(state)),
        future: [],
        document: {
          ...state.document,
          nodes: state.document.nodes.map((node) =>
            idSet.has(node.id)
              ? ({ ...node, accent: action.accent, updatedAt: ts } as NodalNode)
              : node,
          ),
          updatedAt: ts,
        },
        isDirty: true,
        revision: state.revision + 1,
      };
    }

    case 'TOGGLE_NODES_LOCK': {
      const idSet = new Set(action.ids);
      if (idSet.size === 0) return state;
      const targets = state.document.nodes.filter((n) => idSet.has(n.id));
      if (targets.length === 0) return state;
      const shouldLock = targets.some((n) => !n.locked);
      const ts = nowIso();

      return {
        ...state,
        past: pushPast(state.past, captureHistoryEntry(state)),
        future: [],
        document: {
          ...state.document,
          nodes: state.document.nodes.map((node) =>
            idSet.has(node.id)
              ? ({ ...node, locked: shouldLock, updatedAt: ts } as NodalNode)
              : node,
          ),
          updatedAt: ts,
        },
        isDirty: true,
        revision: state.revision + 1,
      };
    }

    case 'BRING_TO_FRONT': {
      const idSet = new Set(action.ids);
      if (idSet.size === 0) return state;
      let nextNormalZ = getNextZIndex(state.document.nodes, 'text');
      let nextGroupZ = getNextZIndex(state.document.nodes, 'group');
      const ts = nowIso();

      return {
        ...state,
        past: pushPast(state.past, captureHistoryEntry(state)),
        future: [],
        document: {
          ...state.document,
          nodes: state.document.nodes.map((node) => {
            if (!idSet.has(node.id)) return node;
            const zIndex = node.type === 'group' ? nextGroupZ++ : nextNormalZ++;
            return { ...node, zIndex, updatedAt: ts } as NodalNode;
          }),
          updatedAt: ts,
        },
        isDirty: true,
        revision: state.revision + 1,
      };
    }

    case 'SEND_TO_BACK': {
      const idSet = new Set(action.ids);
      if (idSet.size === 0) return state;
      let nextNormalZ = getMinZIndex(state.document.nodes, 'text');
      let nextGroupZ = getMinZIndex(state.document.nodes, 'group');
      const ts = nowIso();

      return {
        ...state,
        past: pushPast(state.past, captureHistoryEntry(state)),
        future: [],
        document: {
          ...state.document,
          nodes: state.document.nodes.map((node) => {
            if (!idSet.has(node.id)) return node;
            const zIndex = node.type === 'group' ? nextGroupZ-- : nextNormalZ--;
            return { ...node, zIndex, updatedAt: ts } as NodalNode;
          }),
          updatedAt: ts,
        },
        isDirty: true,
        revision: state.revision + 1,
      };
    }

    case 'MOVE_NODES': {
      const ids = Object.keys(action.positions);
      if (ids.length === 0) return state;
      let changed = false;
      const ts = nowIso();

      const nextNodes = state.document.nodes.map((node) => {
        const target = action.positions[node.id];
        if (!target || node.locked) return node;
        if (node.x === target.x && node.y === target.y) return node;
        changed = true;
        return {
          ...node,
          x: target.x,
          y: target.y,
          updatedAt: ts,
        } as NodalNode;
      });

      if (!changed) return state;
      const recordHistory = action.recordHistory ?? true;

      return {
        ...state,
        past: recordHistory
          ? pushPast(state.past, captureHistoryEntry(state))
          : state.past,
        future: recordHistory ? [] : state.future,
        document: {
          ...state.document,
          nodes: nextNodes,
          updatedAt: ts,
        },
        isDirty: true,
        revision: state.revision + 1,
      };
    }

    case 'RESIZE_NODE': {
      const node = state.document.nodes.find((n) => n.id === action.id);
      if (!node || node.locked) return state;
      const minW = node.type === 'group' ? MIN_GROUP_WIDTH : MIN_NODE_WIDTH;
      const minH = node.type === 'group' ? MIN_GROUP_HEIGHT : MIN_NODE_HEIGHT;
      const width = Math.max(minW, Math.round(action.width));
      const height = Math.max(minH, Math.round(action.height));
      const x = Math.round(action.x);
      const y = Math.round(action.y);

      if (
        node.x === x &&
        node.y === y &&
        node.width === width &&
        node.height === height
      ) {
        return state;
      }

      const ts = nowIso();
      const recordHistory = action.recordHistory ?? true;
      return {
        ...state,
        past: recordHistory
          ? pushPast(state.past, captureHistoryEntry(state))
          : state.past,
        future: recordHistory ? [] : state.future,
        document: {
          ...state.document,
          nodes: state.document.nodes.map((n) =>
            n.id === action.id
              ? ({ ...n, x, y, width, height, updatedAt: ts } as NodalNode)
              : n,
          ),
          updatedAt: ts,
        },
        isDirty: true,
        revision: state.revision + 1,
      };
    }

    case 'DELETE_NODES': {
      const requested = new Set(action.ids);
      const removableIds = new Set(
        state.document.nodes
          .filter((n) => requested.has(n.id) && (action.force || !n.locked))
          .map((n) => n.id),
      );
      if (removableIds.size === 0) return state;

      const ts = nowIso();
      const nextNodes = state.document.nodes.filter((n) => !removableIds.has(n.id));
      const nextEdges = state.document.edges.filter(
        (e) => !removableIds.has(e.fromNodeId) && !removableIds.has(e.toNodeId),
      );
      const nextSelected = state.selectedNodeIds.filter(
        (id) => !removableIds.has(id),
      );

      return {
        ...state,
        past: pushPast(state.past, captureHistoryEntry(state)),
        future: [],
        document: {
          ...state.document,
          nodes: nextNodes,
          edges: nextEdges,
          updatedAt: ts,
        },
        selectedNodeIds: nextSelected,
        selectedEdgeId:
          state.selectedEdgeId &&
          nextEdges.some((e) => e.id === state.selectedEdgeId)
            ? state.selectedEdgeId
            : null,
        isDirty: true,
        revision: state.revision + 1,
      };
    }

    case 'DUPLICATE_NODES': {
      const idSet = new Set(action.ids);
      const sources = state.document.nodes.filter((n) => idSet.has(n.id));
      if (sources.length === 0) return state;

      const dx = action.offset?.x ?? 32;
      const dy = action.offset?.y ?? 32;
      const ts = nowIso();
      const idMap = new Map<string, string>();

      let nextNormalZ = getNextZIndex(state.document.nodes, 'text');
      let nextGroupZ = getNextZIndex(state.document.nodes, 'group');

      const clones: NodalNode[] = sources.map((src) => {
        const prefix = src.type.slice(0, 3);
        const newId = generateCanvasId(prefix);
        idMap.set(src.id, newId);
        const clonedData = structuredClone(src.data);
        return {
          ...src,
          id: newId,
          x: src.x + dx,
          y: src.y + dy,
          zIndex: src.type === 'group' ? nextGroupZ++ : nextNormalZ++,
          locked: false,
          createdAt: ts,
          updatedAt: ts,
          data: clonedData,
        } as NodalNode;
      });

      const clonedEdges: NodalEdge[] = [];
      for (const edge of state.document.edges) {
        const mappedFrom = idMap.get(edge.fromNodeId);
        const mappedTo = idMap.get(edge.toNodeId);
        if (mappedFrom && mappedTo) {
          clonedEdges.push({
            ...edge,
            id: generateCanvasId('edge'),
            fromNodeId: mappedFrom,
            toNodeId: mappedTo,
          });
        }
      }

      return {
        ...state,
        past: pushPast(state.past, captureHistoryEntry(state)),
        future: [],
        document: {
          ...state.document,
          nodes: [...state.document.nodes, ...clones],
          edges: [...state.document.edges, ...clonedEdges],
          updatedAt: ts,
        },
        selectedNodeIds: clones.map((c) => c.id),
        selectedEdgeId: null,
        isDirty: true,
        revision: state.revision + 1,
      };
    }

    case 'ADD_EDGE': {
      if (action.fromNodeId === action.toNodeId) return state;
      const fromExists = state.document.nodes.some((n) => n.id === action.fromNodeId);
      const toExists = state.document.nodes.some((n) => n.id === action.toNodeId);
      if (!fromExists || !toExists) return state;

      const duplicate = state.document.edges.some(
        (e) =>
          (e.fromNodeId === action.fromNodeId &&
            e.fromSide === action.fromSide &&
            e.toNodeId === action.toNodeId &&
            e.toSide === action.toSide) ||
          (e.fromNodeId === action.toNodeId &&
            e.fromSide === action.toSide &&
            e.toNodeId === action.fromNodeId &&
            e.toSide === action.fromSide),
      );
      if (duplicate) return state;

      const edge: NodalEdge = {
        id: generateCanvasId('edge'),
        fromNodeId: action.fromNodeId,
        fromSide: action.fromSide,
        toNodeId: action.toNodeId,
        toSide: action.toSide,
        label: action.label,
        style: action.style ?? 'solid',
      };

      const recordHistory = action.recordHistory ?? true;
      return {
        ...state,
        past: recordHistory
          ? pushPast(state.past, captureHistoryEntry(state))
          : state.past,
        future: recordHistory ? [] : state.future,
        document: {
          ...state.document,
          edges: [...state.document.edges, edge],
          updatedAt: nowIso(),
        },
        selectedNodeIds: [],
        selectedEdgeId: edge.id,
        isDirty: true,
        revision: state.revision + 1,
      };
    }

    case 'UPDATE_EDGE': {
      const exists = state.document.edges.some((e) => e.id === action.id);
      if (!exists) return state;
      return {
        ...state,
        past: pushPast(state.past, captureHistoryEntry(state)),
        future: [],
        document: {
          ...state.document,
          edges: state.document.edges.map((e) =>
            e.id === action.id ? { ...e, ...action.patch } : e,
          ),
          updatedAt: nowIso(),
        },
        isDirty: true,
        revision: state.revision + 1,
      };
    }

    case 'DELETE_EDGE': {
      const exists = state.document.edges.some((e) => e.id === action.id);
      if (!exists) return state;
      return {
        ...state,
        past: pushPast(state.past, captureHistoryEntry(state)),
        future: [],
        document: {
          ...state.document,
          edges: state.document.edges.filter((e) => e.id !== action.id),
          updatedAt: nowIso(),
        },
        selectedEdgeId:
          state.selectedEdgeId === action.id ? null : state.selectedEdgeId,
        isDirty: true,
        revision: state.revision + 1,
      };
    }

    case 'UNDO': {
      if (state.past.length === 0) return state;
      const previous = state.past[state.past.length - 1];
      const nextPast = state.past.slice(0, -1);
      const currentEntry = captureHistoryEntry(state);
      const nodeIdSet = new Set(previous.nodes.map((n) => n.id));
      const edgeIdSet = new Set(previous.edges.map((e) => e.id));

      return {
        ...state,
        past: nextPast,
        future: [currentEntry, ...state.future].slice(0, MAX_HISTORY),
        assets: previous.assets,
        document: {
          ...state.document,
          title: previous.title,
          tags: previous.tags,
          nodes: previous.nodes,
          edges: previous.edges,
          updatedAt: nowIso(),
        },
        selectedNodeIds: state.selectedNodeIds.filter((id) => nodeIdSet.has(id)),
        selectedEdgeId:
          state.selectedEdgeId && edgeIdSet.has(state.selectedEdgeId)
            ? state.selectedEdgeId
            : null,
        isDirty: true,
        revision: state.revision + 1,
      };
    }

    case 'REDO': {
      if (state.future.length === 0) return state;
      const next = state.future[0];
      const nextFuture = state.future.slice(1);
      const currentEntry = captureHistoryEntry(state);
      const nodeIdSet = new Set(next.nodes.map((n) => n.id));
      const edgeIdSet = new Set(next.edges.map((e) => e.id));

      return {
        ...state,
        past: pushPast(state.past, currentEntry),
        future: nextFuture,
        assets: next.assets,
        document: {
          ...state.document,
          title: next.title,
          tags: next.tags,
          nodes: next.nodes,
          edges: next.edges,
          updatedAt: nowIso(),
        },
        selectedNodeIds: state.selectedNodeIds.filter((id) => nodeIdSet.has(id)),
        selectedEdgeId:
          state.selectedEdgeId && edgeIdSet.has(state.selectedEdgeId)
            ? state.selectedEdgeId
            : null,
        isDirty: true,
        revision: state.revision + 1,
      };
    }
  }
}
