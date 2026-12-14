import { checkpoint } from '../../live/projectStore';
import type { Room } from '../../live/room';
import { PeerCursor } from '../../live/GuestCanvas';
import { flushSync } from 'react-dom';
import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import {
  classifySocialUrl,
  type AiCanvasLink,
  type LoadedCanvas,
  type McpClientInfo,
  type NodalAssetMap,
  type NodalDocument,
  type NodalEdge,
  type NodalNode,
  type NodalNodeDataMap,
  type NodeAccent,
  type NodeType,
  type PinCanvasResult,
  type PortSide,
  type ViewportState,
} from '../../types/nodal';
import {
  fetchLinkMetadata,
  importSocialUrl,
  onAiLiveEvent,
} from '../../lib/ipc';
import {
  computeAlignmentSnap,
  computeFitViewport,
  computeFocusNodeViewport,
  cullVisibleNodes,
  findNonOverlappingPosition,
  getAdaptiveGridMetrics,
  getGroupMemberIds,
  getNearestPortSide,
  getNodeRect,
  getNodesInMarquee,
  normalizeRect,
  pointInRect,
  screenToWorld,
  snapValue,
  worldToScreen,
  zoomAtPoint,
  type AlignmentGuide,
  type Point,
  type Rect,
  type Size,
} from '../../lib/canvasMath';
import {
  type CanvasAction,
  canvasReducer,
  captureHistoryEntry,
  createInitialCanvasState,
  createNodeByType,
  type HistoryEntry,
} from '../../state/canvasStore';
import {
  createAiChoreographer,
  IDLE_AI_VISUAL_STATE,
  planSmartCanvasArrangement,
  type AiChoreographerController,
  type AiChoreographerVisualState,
} from '../../state/aiChoreographer';
import { TextNode } from './nodes/TextNode';
import { ImageNode, readImageFileAsAsset } from './nodes/ImageNode';
import { LinkNode } from './nodes/LinkNode';
import { ChecklistNode } from './nodes/ChecklistNode';
import { CodeNode } from './nodes/CodeNode';
import { PaletteNode } from './nodes/PaletteNode';
import { GroupNode } from './nodes/GroupNode';
import { CreatorNode } from './nodes/CreatorNode';
import { PostNode } from './nodes/PostNode';
import { EdgeLayer, type DraftEdgeState } from './EdgeLayer';
import { CanvasContextMenu, type ContextMenuState } from './CanvasContextMenu';
import { useCanvasCamera, wheelExponent } from './useCanvasCamera';
import { CanvasDock } from './CanvasDock';
import { Minimap } from './Minimap';
import { ConnectCanvasMenu } from './ConnectCanvasMenu';
import './canvas.css';

export interface LightboxImage {
  src: string;
  title: string;
  caption?: string;
  naturalWidth?: number;
  naturalHeight?: number;
}

export interface CanvasToastPayload {
  title: string;
  description?: string;
  variant?: 'info' | 'success' | 'warning' | 'error';
}

export interface AiSessionState {
  active: boolean;
  clientId: string;
  clientName: string;
  canvasPath: string;
  statusText?: string;
  activeNodeIds?: string[];
}

export interface CanvasWorkspaceHandle {
  addNodeAtCenter: (type: NodeType) => void;
  importUrlAtCenter: (url: string) => Promise<void>;
  focusNode: (nodeId: string) => void;
  fitToView: () => void;
  resetZoom: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  toggleGrid: () => void;
  toggleSnap: () => void;
  undo: () => void;
  redo: () => void;
  saveNow: () => Promise<boolean>;
  saveIfDirty: () => Promise<boolean> | undefined;
  getSnapshot: () => { document: NodalDocument; assets: NodalAssetMap };
}

export interface CanvasWorkspaceProps {
  room?: Room;
  canvas: LoadedCanvas;
  theme: 'light' | 'dark';
  onSave: (
    document: NodalDocument,
    assets: NodalAssetMap,
  ) => Promise<boolean | void> | void;
  onDocumentChange?: (document: NodalDocument, assets: NodalAssetMap) => void;
  onDirtyChange?: (isDirty: boolean) => void;
  onOpenLightbox: (image: LightboxImage) => void;
  onNotify?: (toast: CanvasToastPayload) => void;
  mcpClients?: McpClientInfo[];
  pinnedLinks?: AiCanvasLink[];
  onPinCanvas?: (clientId: string) => Promise<PinCanvasResult | null | void>;
  onOpenMcpSettings?: () => void;
  aiActiveSession?: AiSessionState | null;
  onAiSessionChange?: (session: AiSessionState | null) => void;
}

type ActivePointerSession =
  | {
      kind: 'pan';
      pointerId: number;
      startClient: Point;
      startViewport: ViewportState;
    }
  | {
      kind: 'marquee';
      pointerId: number;
      startScreen: Point;
      additive: boolean;
    }
  | {
      kind: 'drag-nodes';
      pointerId: number;
      primaryId: string;
      startWorld: Point;
      initialPositions: Record<string, Point>;
      draggedIds: string[];
      snapshot: HistoryEntry;
      historyPushed: boolean;
    }
  | {
      kind: 'resize-node';
      pointerId: number;
      nodeId: string;
      startWorld: Point;
      initialRect: Rect;
      snapshot: HistoryEntry;
      historyPushed: boolean;
    }
  | {
      kind: 'connect';
      pointerId: number;
      fromNodeId: string;
      fromSide: PortSide;
    };

function isEditableElementFocused(target?: EventTarget | null): boolean {
  const el =
    target instanceof HTMLElement
      ? target
      : document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
  if (!el) return false;
  const tag = el.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    el.isContentEditable
  );
}

function isModalDialogOpen(): boolean {
  return Boolean(document.querySelector('[role="dialog"], [aria-modal="true"]'));
}

function blurActiveEditable(): void {
  const active = document.activeElement;
  if (
    active instanceof HTMLElement &&
    (active.tagName === 'INPUT' ||
      active.tagName === 'TEXTAREA' ||
      active.tagName === 'SELECT' ||
      active.isContentEditable)
  ) {
    active.blur();
  }
}

function looksLikeImportableUrl(text: string): boolean {
  if (/^https?:\/\/\S+$/i.test(text)) return true;
  if (/\s/.test(text)) return false;
  return /^(?:www\.)?(?:x\.com|twitter\.com|artstation\.com|[a-z0-9-]+\.artstation\.com|dribbble\.com|behance\.net|youtube\.com|youtu\.be|github\.com)\/\S+$/i.test(
    text,
  );
}

const AUTOSAVE_DELAY_MS = 900;

export const CanvasWorkspace = forwardRef<
  CanvasWorkspaceHandle,
  CanvasWorkspaceProps
>(function CanvasWorkspace(
  {
    canvas,
    room,
    theme,
    onSave,
    onDocumentChange,
    onDirtyChange,
    onOpenLightbox,
    onNotify,
    mcpClients = [],
    pinnedLinks = [],
    onPinCanvas,
    onOpenMcpSettings,
    aiActiveSession = null,
    onAiSessionChange,
  },
  ref,
) {
  const [state, localDispatch] = useReducer(
    canvasReducer,
    canvas,
    createInitialCanvasState,
  );

  const liveRef = useRef(room);
  liveRef.current = room;
  const dispatch = useCallback((action: CanvasAction) => {
    if (liveRef.current && action.type === 'UNDO') return liveRef.current.board.undo();
    if (liveRef.current && action.type === 'REDO') return liveRef.current.board.redo();
    localDispatch(action);
  }, []);

  useLayoutEffect(() => {
    if (!room) return;
    room.board.onChange = (scene) => flushSync(() => localDispatch({ type: 'SYNC_SCENE', scene }));
    const hideCursor = () => room.cursor(null);
    window.addEventListener('blur', hideCursor);
    return () => {
      window.removeEventListener('blur', hideCursor);
      room.board.onChange = undefined;
    };
  }, [room]);

  useLayoutEffect(() => {
    room?.board.write({
      nodes: state.document.nodes,
      edges: state.document.edges,
      assets: state.assets,
    });
  }, [room, state.document.nodes, state.document.edges, state.assets]);

  const containerRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef(state);

  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;

  const onDocumentChangeRef = useRef(onDocumentChange);
  onDocumentChangeRef.current = onDocumentChange;

  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;

  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;

  const onAiSessionChangeRef = useRef(onAiSessionChange);
  onAiSessionChangeRef.current = onAiSessionChange;

  const [aiVisual, setAiVisual] = useState<AiChoreographerVisualState>(
    IDLE_AI_VISUAL_STATE,
  );
  const choreographerRef = useRef<AiChoreographerController | null>(null);

  const [containerSize, setContainerSize] = useState<Size>({
    width: 1200,
    height: 760,
  });
  const [isPanning, setIsPanning] = useState(false);
  const [spacePressed, setSpacePressed] = useState(false);
  const [isDragOverFiles, setIsDragOverFiles] = useState(false);
  const [draggingNodeIds, setDraggingNodeIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [importingNodeIds, setImportingNodeIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [marqueeScreen, setMarqueeScreen] = useState<Rect | null>(null);
  const [alignmentGuides, setAlignmentGuides] = useState<AlignmentGuide[]>([]);
  const [draftEdge, setDraftEdge] = useState<DraftEdgeState | null>(null);
  const draftEdgeRef = useRef<DraftEdgeState | null>(null);
  draftEdgeRef.current = draftEdge;

  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const expandedHeights = useRef(new WeakMap<NodalNode, number>());
  const pointerSessionRef = useRef<ActivePointerSession | null>(null);
  const lastMouseClientRef = useRef<Point | null>(null);
  const { view, base: viewport, transform, animateViewportTo, cancelCameraAnim, zoomBy, panTo } =
    useCanvasCamera(state.document.viewport, containerSize, dispatch);
  stateRef.current = view === state.document.viewport ? state :
    { ...state, document: { ...state.document, viewport: view } };
  const autosaveTimerRef = useRef<number | null>(null);
  const loadedPathRef = useRef<string>(canvas.path);

  // Initialize Live AI Choreographer & subscribe to Rust/Browser `nodal://ai-event`
  useEffect(() => {
    if (liveRef.current?.guestCanvas) return;
    const controller = createAiChoreographer({
      getState: () => stateRef.current,
      dispatch,
      onVisualChange: (visual) => setAiVisual(visual),
      onSessionChange: (session) => onAiSessionChangeRef.current?.(session),
    });
    choreographerRef.current = controller;

    let disposed = false;
    let unlistenFn: (() => void) | null = null;

    const normalizeCanvasPath = (p: string) =>
      p.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();

    void onAiLiveEvent((event) => {
      if (disposed) return;
      const curPath = loadedPathRef.current;
      const evPath = event.canvasPath;
      const matches =
        evPath === curPath ||
        normalizeCanvasPath(evPath) === normalizeCanvasPath(curPath) ||
        normalizeCanvasPath(curPath).endsWith(normalizeCanvasPath(evPath)) ||
        normalizeCanvasPath(evPath).endsWith(normalizeCanvasPath(curPath));
      if (matches) {
        controller.handleLiveEvent(event);
      }
    }).then((unlisten) => {
      if (disposed) unlisten();
      else unlistenFn = unlisten;
    });

    return () => {
      disposed = true;
      unlistenFn?.();
      controller.dispose();
      choreographerRef.current = null;
    };
  }, []);

  // Sync when switching `.nodal` files
  useEffect(() => {
    if (loadedPathRef.current !== canvas.path) {
      loadedPathRef.current = canvas.path;
      choreographerRef.current?.stop();
      cancelCameraAnim();
      if (autosaveTimerRef.current !== null) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      pointerSessionRef.current = null;
      setIsPanning(false);
      setDraggingNodeIds(new Set());
      setImportingNodeIds(new Set());
      setContextMenu(null);
      setDraftEdge(null);
      setAlignmentGuides([]);
      setMarqueeScreen(null);
      dispatch({ type: 'LOAD_CANVAS', canvas });
    }
  }, [canvas, cancelCameraAnim]);

  useEffect(() => {
    return () => {
      if (autosaveTimerRef.current !== null) {
        window.clearTimeout(autosaveTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setContainerSize({ width: rect.width, height: rect.height });
      }
    };
    updateSize();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(updateSize);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', updateSize);
    return () => window.removeEventListener('resize', updateSize);
  }, []);

  useEffect(() => {
    onDocumentChangeRef.current?.(state.document, state.assets);
  }, [state.document, state.assets]);

  useEffect(() => {
    onDirtyChangeRef.current?.(state.isDirty);
  }, [state.isDirty]);

  const saveNow = useCallback(async () => {
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    const { document: doc, assets, revision } = stateRef.current;
    const shared = liveRef.current;
    const bytes = shared?.project ? shared.board.diff() : undefined;
    const saved = await onSaveRef.current(doc, assets);
    if (saved !== false && bytes && shared?.project && liveRef.current === shared) {
      try {
        await checkpoint(shared.project.id, bytes);
      } catch {
        onNotifyRef.current?.({ title: 'Saved locally. Could not save sync history.', variant: 'error' });
        return false;
      }
    }
    if (saved === false) return false;
    // A slow write must never mark a later edit as saved.
    if (stateRef.current.revision !== revision) {
      onDirtyChangeRef.current?.(true);
      return false;
    }
    dispatch({ type: 'MARK_SAVED', updatedAt: new Date().toISOString() });
    return true;
  }, []);

  const saveIfDirty = useCallback(() => {
    // Inline editors commit their drafts on blur, including on a native close.
    if (containerRef.current?.contains(document.activeElement) && isEditableElementFocused()) {
      flushSync(blurActiveEditable);
    }
    return stateRef.current.isDirty ? saveNow() : undefined;
  }, [saveNow]);

  useEffect(() => {
    if (!state.isDirty || state.revision === 0) return;
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
    }
    autosaveTimerRef.current = window.setTimeout(() => {
      autosaveTimerRef.current = null;
      void saveNow();
    }, AUTOSAVE_DELAY_MS);

    return () => {
      if (autosaveTimerRef.current !== null) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
    };
  }, [state.isDirty, state.revision, saveNow]);

  const getLocalScreenPoint = useCallback((clientX: number, clientY: number): Point => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return { x: clientX, y: clientY };
    return { x: clientX - rect.left, y: clientY - rect.top };
  }, []);

  const getViewportCenterWorld = useCallback((): Point => {
    const centerScreen: Point = {
      x: containerSize.width / 2,
      y: containerSize.height / 2,
    };
    return screenToWorld(centerScreen, stateRef.current.document.viewport);
  }, [containerSize]);

  const addNodeAtWorld = useCallback(
    (
      type: NodeType,
      worldPos: Point,
      options?: {
        centerOnPoint?: boolean;
        initialData?: Partial<NodalNodeDataMap[NodeType]>;
        assets?: NodalAssetMap;
      },
    ) => {
      const { nodes, grid } = stateRef.current.document;
      const baseNode = createNodeByType(type, worldPos, nodes, {
        centerOnPoint: options?.centerOnPoint ?? false,
        initialData: options?.initialData,
      });
      const snappedOrigin: Point = grid.snap
        ? {
            x: snapValue(baseNode.x, grid.size),
            y: snapValue(baseNode.y, grid.size),
          }
        : { x: baseNode.x, y: baseNode.y };
      const step = grid.snap ? Math.max(grid.size * 2, 48) : 44;
      const finalPos =
        type === 'group'
          ? snappedOrigin
          : findNonOverlappingPosition(snappedOrigin, nodes, step, 28);
      const node: NodalNode = {
        ...baseNode,
        x: Math.round(finalPos.x),
        y: Math.round(finalPos.y),
      };
      dispatch({ type: 'ADD_NODE', node, assets: options?.assets, select: true });
      return node;
    },
    [],
  );

  const markImporting = useCallback((nodeId: string, active: boolean) => {
    setImportingNodeIds((prev) => {
      const next = new Set(prev);
      if (active) next.add(nodeId);
      else next.delete(nodeId);
      return next;
    });
  }, []);

  /**
   * Smart URL Importer shared by Ctrl+V and Home Quick-Paste bar:
   * classifies X/Twitter accounts, X posts, ArtStation artists/artworks,
   * Dribbble/Behance/GitHub/YouTube, and regular web links.
   */
  const importUrlAtPosition = useCallback(
    async (rawUrl: string, worldPos: Point): Promise<void> => {
      const trimmed = rawUrl.trim();
      if (!trimmed) return;
      const cls = classifySocialUrl(trimmed);
      const targetUrl = cls.normalizedUrl || trimmed;

      if (cls.kind === 'creator') {
        const created = addNodeAtWorld('creator', worldPos, {
          centerOnPoint: true,
          initialData: {
            platform: cls.platform,
            url: targetUrl,
            handle: cls.handle ?? '',
            name: cls.handle?.replace(/^@/, '') || 'Creator',
          },
        });
        markImporting(created.id, true);
        onNotifyRef.current?.({
          title: 'Importing creator account',
          description: cls.handle || targetUrl,
          variant: 'info',
        });
        try {
          const res = await importSocialUrl(targetUrl);
          if (res.creator) {
            dispatch({
              type: 'UPDATE_NODE_DATA',
              id: created.id,
              recordHistory: false,
              patch: res.creator,
            });
          } else if (res.post) {
            dispatch({
              type: 'UPDATE_NODE_DATA',
              id: created.id,
              recordHistory: false,
              patch: {
                platform: res.platform,
                url: res.post.url,
                name: res.post.authorName,
                handle: res.post.authorHandle,
                avatarUrl: res.post.authorAvatar,
                summary: res.post.text.slice(0, 140),
                attachments: res.post.attachments,
                tags: res.post.tags,
              },
            });
          }
          onNotifyRef.current?.({
            title: 'Creator card ready',
            description: res.creator?.handle || res.creator?.name || targetUrl,
            variant: 'success',
          });
        } catch {
          onNotifyRef.current?.({
            title: 'Creator card created',
            description: 'Live profile fetch unavailable; edit details inline.',
            variant: 'warning',
          });
        } finally {
          markImporting(created.id, false);
        }
        return;
      }

      if (cls.kind === 'post') {
        const created = addNodeAtWorld('post', worldPos, {
          centerOnPoint: true,
          initialData: {
            platform: cls.platform,
            url: targetUrl,
            authorHandle: cls.handle ?? '',
            authorName: cls.handle?.replace(/^@/, '') || '',
          },
        });
        markImporting(created.id, true);
        onNotifyRef.current?.({
          title: 'Importing social / art post',
          description: targetUrl,
          variant: 'info',
        });
        try {
          const res = await importSocialUrl(targetUrl);
          if (res.post) {
            dispatch({
              type: 'UPDATE_NODE_DATA',
              id: created.id,
              recordHistory: false,
              patch: res.post,
            });
          } else if (res.link) {
            dispatch({
              type: 'UPDATE_NODE_DATA',
              id: created.id,
              recordHistory: false,
              patch: {
                platform: res.platform,
                url: res.link.url,
                authorName: res.link.author || res.link.siteName || 'Creator',
                authorHandle: res.link.handle || '',
                title: res.link.title,
                text: res.link.description,
              },
            });
          }
          onNotifyRef.current?.({
            title: 'Post card ready',
            description: res.post?.title || res.post?.authorHandle || targetUrl,
            variant: 'success',
          });
        } catch {
          onNotifyRef.current?.({
            title: 'Post card created',
            description: 'Offline fallback populated.',
            variant: 'warning',
          });
        } finally {
          markImporting(created.id, false);
        }
        return;
      }

      // Standard web link -> LinkNode
      const created = addNodeAtWorld('link', worldPos, {
        centerOnPoint: true,
        initialData: {
          url: targetUrl,
          title: targetUrl,
          isTwitter: cls.platform === 'twitter',
        },
      });
      onNotifyRef.current?.({
        title: 'Link card created',
        description: 'Fetching preview metadata...',
        variant: 'info',
      });
      try {
        const meta = await fetchLinkMetadata(targetUrl);
        dispatch({
          type: 'UPDATE_NODE_DATA',
          id: created.id,
          recordHistory: false,
          patch: {
            url: meta.url || targetUrl,
            title: meta.title || targetUrl,
            description: meta.description || '',
            author: meta.author,
            handle: meta.handle,
            siteName: meta.siteName,
            faviconUrl: meta.faviconUrl,
            previewImage: meta.previewImage,
            isTwitter: meta.isTwitter,
          },
        });
      } catch {
        // Fallback already populated
      }
    },
    [addNodeAtWorld, markImporting],
  );

  const importUrlAtCenter = useCallback(
    async (url: string) => {
      const center = getViewportCenterWorld();
      await importUrlAtPosition(url, center);
    },
    [getViewportCenterWorld, importUrlAtPosition],
  );

  const addNodeAtCenter = useCallback(
    (type: NodeType) => {
      const center = getViewportCenterWorld();
      addNodeAtWorld(type, center, { centerOnPoint: true });
    },
    [getViewportCenterWorld, addNodeAtWorld],
  );

  const focusNode = useCallback(
    (nodeId: string) => {
      const node = stateRef.current.document.nodes.find((n) => n.id === nodeId);
      if (!node) return;
      dispatch({
        type: 'SELECT_NODES',
        ids: [node.id],
        mode: 'replace',
        bringToFront: true,
      });
      const target = computeFocusNodeViewport(node, containerSize, 1);
      animateViewportTo(target, 260);
    },
    [containerSize, animateViewportTo],
  );

  const fitToView = useCallback(() => {
    const target = computeFitViewport(
      stateRef.current.document.nodes,
      containerSize,
      72,
      1.2,
    );
    animateViewportTo(target, 260);
  }, [containerSize, animateViewportTo]);

  const zoomStep = useCallback(
    (factor: number) => {
      zoomBy(factor, { x: containerSize.width / 2, y: containerSize.height / 2 }, 195);
    },
    [containerSize, zoomBy],
  );

  const resetZoom = useCallback(() => {
    const vp = stateRef.current.document.viewport;
    const centerScreen = {
      x: containerSize.width / 2,
      y: containerSize.height / 2,
    };
    const target = zoomAtPoint(vp, centerScreen, 1);
    animateViewportTo(target, 200);
  }, [containerSize, animateViewportTo]);

  useImperativeHandle(
    ref,
    () => ({
      addNodeAtCenter,
      importUrlAtCenter,
      focusNode,
      fitToView,
      resetZoom,
      zoomIn: () => zoomStep(1.2),
      zoomOut: () => zoomStep(1 / 1.2),
      toggleGrid: () =>
        dispatch({
          type: 'SET_GRID',
          patch: { visible: !stateRef.current.document.grid.visible },
        }),
      toggleSnap: () =>
        dispatch({
          type: 'SET_GRID',
          patch: { snap: !stateRef.current.document.grid.snap },
        }),
      undo: () => dispatch({ type: 'UNDO' }),
      redo: () => dispatch({ type: 'REDO' }),
      saveNow,
      saveIfDirty,
      getSnapshot: () => ({
        document: stateRef.current.document,
        assets: stateRef.current.assets,
      }),
    }),
    [
      addNodeAtCenter,
      importUrlAtCenter,
      focusNode,
      fitToView,
      resetZoom,
      zoomStep,
      saveNow,
      saveIfDirty,
    ],
  );

  const finishCanvasGesture = useCallback(() => {
    const session = pointerSessionRef.current;
    if (session?.kind !== 'marquee' && session?.kind !== 'pan') return false;
    pointerSessionRef.current = null;
    if (session.kind === 'pan') {
      cancelCameraAnim();
      setIsPanning(false);
    } else {
      setMarqueeScreen(null);
    }
    const root = containerRef.current;
    if (root?.hasPointerCapture?.(session.pointerId)) root.releasePointerCapture(session.pointerId);
    return true;
  }, [cancelCameraAnim]);

  // Window-level pointer listeners for crisp tracking at any zoom without hijacking dblclick
  useEffect(() => {
    const handleWindowPointerMove = (e: PointerEvent) => {
      // Avoid a layout read on every hover. Shift+A resolves to local coordinates on demand.
      lastMouseClientRef.current = { x: e.clientX, y: e.clientY };

      const session = pointerSessionRef.current;
      if (!session || session.pointerId !== e.pointerId) return;

      const curState = stateRef.current;

      if (session.kind === 'pan') {
        const dx = e.clientX - session.startClient.x;
        const dy = e.clientY - session.startClient.y;
        panTo({
          x: session.startViewport.x + dx,
          y: session.startViewport.y + dy,
          zoom: session.startViewport.zoom,
        });
        return;
      }

      const screenPt = getLocalScreenPoint(e.clientX, e.clientY);
      if (session.kind === 'marquee') {
        const box = normalizeRect(session.startScreen, screenPt);
        setMarqueeScreen(box.width > 3 || box.height > 3 ? box : null);
        return;
      }

      if (session.kind === 'drag-nodes') {
        const worldPt = screenToWorld(screenPt, curState.document.viewport);
        let dx = worldPt.x - session.startWorld.x;
        let dy = worldPt.y - session.startWorld.y;

        if (!session.historyPushed && (Math.abs(dx) > 1.5 || Math.abs(dy) > 1.5)) {
          session.historyPushed = true;
          setDraggingNodeIds(new Set(session.draggedIds));
          dispatch({ type: 'PUSH_HISTORY_ENTRY', entry: session.snapshot });
        }
        if (!session.historyPushed) return;

        const primaryInit = session.initialPositions[session.primaryId];
        const primaryNode = curState.document.nodes.find(
          (n) => n.id === session.primaryId,
        );

        if (curState.document.grid.snap && !e.altKey && primaryInit) {
          const snappedX = snapValue(primaryInit.x + dx, curState.document.grid.size);
          const snappedY = snapValue(primaryInit.y + dy, curState.document.grid.size);
          dx = snappedX - primaryInit.x;
          dy = snappedY - primaryInit.y;
        }

        if (primaryInit && primaryNode && !e.altKey) {
          const draggedSet = new Set(session.draggedIds);
          const movingRect: Rect = {
            x: primaryInit.x + dx,
            y: primaryInit.y + dy,
            width: primaryNode.width,
            height: primaryNode.height,
          };
          const siblingRects = curState.document.nodes
            .filter((n) => !draggedSet.has(n.id) && n.type !== 'group')
            .map(getNodeRect);
          const align = computeAlignmentSnap(movingRect, siblingRects, 6);
          dx += align.dx;
          dy += align.dy;
          setAlignmentGuides(align.guides);
        } else {
          setAlignmentGuides([]);
        }

        const positions: Record<string, Point> = {};
        for (const id of session.draggedIds) {
          const init = session.initialPositions[id];
          if (!init) continue;
          positions[id] = {
            x: Math.round(init.x + dx),
            y: Math.round(init.y + dy),
          };
        }

        dispatch({ type: 'MOVE_NODES', positions, recordHistory: false });
        return;
      }

      if (session.kind === 'resize-node') {
        const worldPt = screenToWorld(screenPt, curState.document.viewport);
        const dx = worldPt.x - session.startWorld.x;
        const dy = worldPt.y - session.startWorld.y;

        if (!session.historyPushed && (Math.abs(dx) > 1.5 || Math.abs(dy) > 1.5)) {
          session.historyPushed = true;
          dispatch({ type: 'PUSH_HISTORY_ENTRY', entry: session.snapshot });
        }
        if (!session.historyPushed) return;

        let nextW = session.initialRect.width + dx;
        let nextH = session.initialRect.height + dy;
        if (curState.document.grid.snap && !e.altKey) {
          nextW = snapValue(nextW, curState.document.grid.size);
          nextH = snapValue(nextH, curState.document.grid.size);
        }

        dispatch({
          type: 'RESIZE_NODE',
          id: session.nodeId,
          x: session.initialRect.x,
          y: session.initialRect.y,
          width: nextW,
          height: nextH,
          recordHistory: false,
        });
        return;
      }

      if (session.kind === 'connect') {
        const worldPt = screenToWorld(screenPt, curState.document.viewport);
        const candidates = curState.document.nodes
          .filter((n) => n.id !== session.fromNodeId && n.type !== 'group')
          .sort((a, b) => b.zIndex - a.zIndex);

        let targetNodeId: string | undefined;
        let targetSide: PortSide | undefined;
        for (const cand of candidates) {
          const hitRect: Rect = {
            x: cand.x - 14,
            y: cand.y - 14,
            width: cand.width + 28,
            height: cand.height + 28,
          };
          if (pointInRect(worldPt, hitRect)) {
            targetNodeId = cand.id;
            targetSide = getNearestPortSide(cand, worldPt);
            break;
          }
        }

        setDraftEdge({
          fromNodeId: session.fromNodeId,
          fromSide: session.fromSide,
          cursorWorld: worldPt,
          targetNodeId,
          targetSide,
        });
      }
    };

    // During a shared drag the reducer also writes a CRDT transaction.
    // Skip superseded samples before layout, snapping, history and encoding.
    let moveFrame: number | undefined;
    let pendingMove: PointerEvent | undefined;
    const cancelMove = () => {
      if (moveFrame !== undefined) cancelAnimationFrame(moveFrame);
      moveFrame = undefined;
      pendingMove = undefined;
    };
    const onMove = (e: PointerEvent) => {
      const session = pointerSessionRef.current;
      if (!liveRef.current || (session?.kind !== 'drag-nodes' && session?.kind !== 'resize-node')) {
        handleWindowPointerMove(e);
        return;
      }
      if (session.pointerId !== e.pointerId) return;
      pendingMove = e;
      moveFrame ??= requestAnimationFrame(() => {
        const latest = pendingMove;
        pendingMove = undefined;
        moveFrame = undefined;
        if (latest && pointerSessionRef.current === session) handleWindowPointerMove(latest);
      });
    };

    const handleWindowPointerUp = (e: PointerEvent) => {
      const session = pointerSessionRef.current;
      if (!session || session.pointerId !== e.pointerId) return;
      cancelMove();
      if (liveRef.current && e.type === 'pointerup' &&
          (session.kind === 'drag-nodes' || session.kind === 'resize-node')) {
        handleWindowPointerMove(e);
      }
      if (session.kind === 'pan') {
        if (e.type === 'pointerup') handleWindowPointerMove(e);
        finishCanvasGesture();
        return;
      }

      if (session.kind === 'marquee') {
        finishCanvasGesture();
        if (e.type === 'pointercancel') return;
        const rectScreen = normalizeRect(session.startScreen, getLocalScreenPoint(e.clientX, e.clientY));
        if (rectScreen.width > 3 || rectScreen.height > 3) {
          const vp = stateRef.current.document.viewport;
          const topLeft = screenToWorld({ x: rectScreen.x, y: rectScreen.y }, vp);
          const bottomRight = screenToWorld(
            {
              x: rectScreen.x + rectScreen.width,
              y: rectScreen.y + rectScreen.height,
            },
            vp,
          );
          const worldMarquee = normalizeRect(topLeft, bottomRight);
          const matchedIds = getNodesInMarquee(
            worldMarquee,
            stateRef.current.document.nodes,
            expandedHeights.current,
          );
          dispatch({
            type: 'SELECT_NODES',
            ids: matchedIds,
            mode: session.additive ? 'add' : 'replace',
          });
        } else if (!session.additive) {
          dispatch({ type: 'CLEAR_SELECTION' });
        }
        return;
      }

      pointerSessionRef.current = null;
      if (session.kind === 'drag-nodes') {
        setDraggingNodeIds(new Set());
        setAlignmentGuides([]);
        return;
      }

      if (session.kind === 'connect') {
        const currentDraft = draftEdgeRef.current;
        setDraftEdge(null);
        if (currentDraft?.targetNodeId && currentDraft.targetSide) {
          dispatch({
            type: 'ADD_EDGE',
            fromNodeId: currentDraft.fromNodeId,
            fromSide: currentDraft.fromSide,
            toNodeId: currentDraft.targetNodeId,
            toSide: currentDraft.targetSide,
          });
        }
      }
    };

    const onBlur = () => {
      cancelMove();
      setSpacePressed(false);
      finishCanvasGesture();
    };
    window.addEventListener('blur', onBlur);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', handleWindowPointerUp);
    window.addEventListener('pointercancel', handleWindowPointerUp);
    return () => {
      window.removeEventListener('blur', onBlur);
      cancelMove();
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', handleWindowPointerUp);
      window.removeEventListener('pointercancel', handleWindowPointerUp);
    };
  }, [getLocalScreenPoint, finishCanvasGesture, panTo]);

  // Smooth Wheel / Pinch Zoom toward cursor
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && !e.ctrlKey && !e.metaKey) {
        const scrollable = target.closest(
          '.nodal-text-preview, .nodal-text-editor, .nodal-checklist-list, .nodal-code-textarea, .nodal-palette-grid, .nodal-creator-posts-list',
        ) as HTMLElement | null;
        if (scrollable && scrollable.scrollHeight > scrollable.clientHeight + 2) {
          const atTop = scrollable.scrollTop <= 0 && e.deltaY < 0;
          const atBottom =
            scrollable.scrollTop + scrollable.clientHeight >=
              scrollable.scrollHeight - 1 && e.deltaY > 0;
          if (!atTop && !atBottom) {
            return;
          }
        }
      }

      e.preventDefault();
      if (pointerSessionRef.current || !e.deltaY) return;
      const pinch = e.ctrlKey || e.metaKey;
      const exponent = wheelExponent(e.deltaY, e.deltaMode, pinch);
      zoomBy(Math.exp(exponent), getLocalScreenPoint(e.clientX, e.clientY), pinch ? 110 : 180);
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [zoomBy, getLocalScreenPoint]);

  // Global Keyboard Shortcuts + Smart Ctrl+V Paste
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;

      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void saveNow().then(saved => {
          if (saved) onNotifyRef.current?.({ title: 'Canvas saved', variant: 'success' });
        });
        return;
      }

      if (isEditableElementFocused(e.target) || isModalDialogOpen()) {
        return;
      }

      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        setSpacePressed(true);
        return;
      }

      if (e.key === 'Escape') {
        if (finishCanvasGesture()) return;
        choreographerRef.current?.stop();
        setContextMenu(null);
        setDraftEdge(null);
        dispatch({ type: 'CLEAR_SELECTION' });
        return;
      }

      if (e.shiftKey && !mod && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        const client = lastMouseClientRef.current;
        const screenPos = client ? getLocalScreenPoint(client.x, client.y) : { x: 520, y: 340 };
        const worldPos = screenToWorld(
          screenPos,
          stateRef.current.document.viewport,
        );
        setContextMenu({ kind: 'add', screenPos, worldPos });
        return;
      }

      if (!mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        fitToView();
        return;
      }

      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          dispatch({ type: 'REDO' });
        } else {
          dispatch({ type: 'UNDO' });
        }
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        dispatch({ type: 'REDO' });
        return;
      }

      if (mod && e.key.toLowerCase() === 'd') {
        if (stateRef.current.selectedNodeIds.length > 0) {
          e.preventDefault();
          dispatch({
            type: 'DUPLICATE_NODES',
            ids: stateRef.current.selectedNodeIds,
          });
        }
        return;
      }

      if (mod && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        dispatch({
          type: 'SELECT_NODES',
          ids: stateRef.current.document.nodes.map((n) => n.id),
          mode: 'replace',
        });
        return;
      }

      if (mod && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        zoomStep(1.2);
        return;
      }
      if (mod && e.key === '-') {
        e.preventDefault();
        zoomStep(1 / 1.2);
        return;
      }
      if (mod && e.key === '0') {
        e.preventDefault();
        resetZoom();
        return;
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        const { selectedNodeIds, selectedEdgeId } = stateRef.current;
        if (selectedNodeIds.length > 0) {
          e.preventDefault();
          dispatch({ type: 'DELETE_NODES', ids: selectedNodeIds });
        } else if (selectedEdgeId) {
          e.preventDefault();
          dispatch({ type: 'DELETE_EDGE', id: selectedEdgeId });
        }
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setSpacePressed(false);
      }
    };

    const handlePaste = async (e: ClipboardEvent) => {
      if (isEditableElementFocused(e.target) || isModalDialogOpen()) return;
      const dt = e.clipboardData;
      if (!dt) return;

      // 1. Pasted image(s) -> full-resolution embedded ImageNode in NodalAssetMap
      const imageFiles: File[] = [];
      for (const item of Array.from(dt.items)) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) imageFiles.push(file);
        }
      }

      if (imageFiles.length > 0) {
        e.preventDefault();
        const center = getViewportCenterWorld();
        for (let i = 0; i < imageFiles.length; i++) {
          try {
            const parsed = await readImageFileAsAsset(imageFiles[i]);
            addNodeAtWorld(
              'image',
              { x: center.x + i * 32, y: center.y + i * 32 },
              {
                centerOnPoint: true,
                initialData: {
                  title: parsed.fileName || 'Pasted Image',
                  assetId: parsed.assetId,
                  naturalWidth: parsed.naturalWidth,
                  naturalHeight: parsed.naturalHeight,
                },
                assets: {
                  [parsed.assetId]: {
                    mimeType: parsed.mimeType,
                    dataUrl: parsed.dataUrl,
                  },
                },
              },
            );
          } catch {
            // Skip unreadable image
          }
        }
        onNotifyRef.current?.({
          title: 'Image pasted onto canvas',
          description: 'Embedded in .nodal binary container',
          variant: 'success',
        });
        return;
      }

      // 2. Pasted URL -> classifySocialUrl -> CreatorNode / PostNode / LinkNode!
      const rawText = dt.getData('text/plain')?.trim();
      if (!rawText) return;
      e.preventDefault();
      const center = getViewportCenterWorld();

      if (looksLikeImportableUrl(rawText)) {
        await importUrlAtPosition(rawText, center);
        return;
      }

      // 3. Plain text -> TextNode
      const firstLine = rawText.split('\n')[0].slice(0, 42).trim();
      addNodeAtWorld('text', center, {
        centerOnPoint: true,
        initialData: {
          title: firstLine || 'Pasted Note',
          body: rawText,
        },
      });
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('paste', handlePaste);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('paste', handlePaste);
    };
  }, [
    saveNow,
    fitToView,
    finishCanvasGesture,
    getLocalScreenPoint,
    zoomStep,
    resetZoom,
    getViewportCenterWorld,
    addNodeAtWorld,
    importUrlAtPosition,
  ]);

  const handleCanvasPointerDownCapture = (e: React.PointerEvent<HTMLDivElement>) => {
    cancelCameraAnim();
    if (pointerSessionRef.current) return;
    const empty = e.target === e.currentTarget;
    const overBoard = empty || (e.target instanceof Element && e.target.closest('.nodal-world-layer'));
    if (!overBoard) return;

    // Capture before card and edge handlers so middle-drag works over content.
    // A trackpad or touch screen can still pan without a middle mouse button.
    const pan = e.button === 1 ||
      (e.button === 0 && (spacePressed || (empty && e.pointerType === 'touch')));
    if (!pan && !(empty && e.button === 0)) return;
    e.preventDefault();
    e.stopPropagation();
    blurActiveEditable();
    setContextMenu(null);
    const client = { x: e.clientX, y: e.clientY };
    lastMouseClientRef.current = client;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    if (pan) {
      setIsPanning(true);
      pointerSessionRef.current = {
        kind: 'pan',
        pointerId: e.pointerId,
        startClient: client,
        startViewport: stateRef.current.document.viewport,
      };
    } else {
      pointerSessionRef.current = {
        kind: 'marquee',
        pointerId: e.pointerId,
        startScreen: getLocalScreenPoint(client.x, client.y),
        additive: e.shiftKey,
      };
    }
  };

  const handleSelectNode = useCallback((nodeId: string, shiftKey: boolean) => {
    setContextMenu(null);
    dispatch({
      type: 'SELECT_NODES',
      ids: [nodeId],
      mode: shiftKey ? 'toggle' : 'replace',
      bringToFront: !shiftKey,
    });
  }, []);

  const handleStartNodeDrag = useCallback(
    (nodeId: string, e: React.PointerEvent) => {
      blurActiveEditable();

      setContextMenu(null);
      cancelCameraAnim();

      const curState = stateRef.current;
      const clickedNode = curState.document.nodes.find((n) => n.id === nodeId);
      if (!clickedNode) return;

      let activeSelection = curState.selectedNodeIds;
      if (e.shiftKey) {
        dispatch({ type: 'SELECT_NODES', ids: [nodeId], mode: 'toggle' });
        const nextSet = new Set(activeSelection);
        if (nextSet.has(nodeId)) {
          nextSet.delete(nodeId);
          return;
        }
        nextSet.add(nodeId);
        activeSelection = Array.from(nextSet);
      } else if (!activeSelection.includes(nodeId)) {
        dispatch({
          type: 'SELECT_NODES',
          ids: [nodeId],
          mode: 'replace',
          bringToFront: true,
        });
        activeSelection = [nodeId];
      } else if (activeSelection.length === 1) {
        dispatch({
          type: 'SELECT_NODES',
          ids: [nodeId],
          mode: 'replace',
          bringToFront: true,
        });
      }

      if (clickedNode.locked) return;

      const draggedSet = new Set<string>();
      for (const selId of activeSelection) {
        const node = curState.document.nodes.find((n) => n.id === selId);
        if (!node || node.locked) continue;
        draggedSet.add(node.id);
        if (node.type === 'group') {
          for (const memberId of getGroupMemberIds(node, curState.document.nodes)) {
            const member = curState.document.nodes.find((n) => n.id === memberId);
            if (member && !member.locked) {
              draggedSet.add(memberId);
            }
          }
        }
      }

      if (draggedSet.size === 0) return;

      const initialPositions: Record<string, Point> = {};
      for (const id of draggedSet) {
        const n = curState.document.nodes.find((item) => item.id === id);
        if (n) initialPositions[id] = { x: n.x, y: n.y };
      }

      const startScreen = getLocalScreenPoint(e.clientX, e.clientY);
      const startWorld = screenToWorld(startScreen, curState.document.viewport);

      pointerSessionRef.current = {
        kind: 'drag-nodes',
        pointerId: e.pointerId,
        primaryId: nodeId,
        startWorld,
        initialPositions,
        draggedIds: Array.from(draggedSet),
        snapshot: captureHistoryEntry(curState),
        historyPushed: false,
      };
    },
    [cancelCameraAnim, getLocalScreenPoint],
  );

  const handleStartNodeResize = useCallback(
    (nodeId: string, e: React.PointerEvent) => {
      blurActiveEditable();
      const curState = stateRef.current;
      const node = curState.document.nodes.find((n) => n.id === nodeId);
      if (!node || node.locked) return;

      setContextMenu(null);
      cancelCameraAnim();
      const startScreen = getLocalScreenPoint(e.clientX, e.clientY);
      const startWorld = screenToWorld(startScreen, curState.document.viewport);

      pointerSessionRef.current = {
        kind: 'resize-node',
        pointerId: e.pointerId,
        nodeId,
        startWorld,
        initialRect: getNodeRect(node),
        snapshot: captureHistoryEntry(curState),
        historyPushed: false,
      };
    },
    [cancelCameraAnim, getLocalScreenPoint],
  );

  const handleStartConnect = useCallback(
    (nodeId: string, side: PortSide, e: React.PointerEvent) => {
      blurActiveEditable();
      setContextMenu(null);
      const screenPt = getLocalScreenPoint(e.clientX, e.clientY);
      const worldPt = screenToWorld(screenPt, stateRef.current.document.viewport);

      pointerSessionRef.current = {
        kind: 'connect',
        pointerId: e.pointerId,
        fromNodeId: nodeId,
        fromSide: side,
      };
      setDraftEdge({
        fromNodeId: nodeId,
        fromSide: side,
        cursorWorld: worldPt,
      });
    },
    [getLocalScreenPoint],
  );

  const handleCanvasContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const screenPos = getLocalScreenPoint(e.clientX, e.clientY);
    const worldPos = screenToWorld(screenPos, stateRef.current.document.viewport);
    setContextMenu({ kind: 'add', screenPos, worldPos });
  };

  const handleNodeContextMenu = useCallback(
    (nodeId: string, e: React.MouseEvent) => {
      if (!stateRef.current.selectedNodeIds.includes(nodeId)) {
        dispatch({
          type: 'SELECT_NODES',
          ids: [nodeId],
          mode: 'replace',
          bringToFront: true,
        });
      }
      const screenPos = getLocalScreenPoint(e.clientX, e.clientY);
      setContextMenu({ kind: 'node', screenPos, nodeId });
    },
    [getLocalScreenPoint],
  );

  const handleCanvasDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (Array.from(e.dataTransfer.types).includes('Files')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      if (!isDragOverFiles) setIsDragOverFiles(true);
    }
  };

  const handleCanvasDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (e.currentTarget === e.target) {
      setIsDragOverFiles(false);
    }
  };

  const handleCanvasDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOverFiles(false);
    const files = Array.from(e.dataTransfer.files).filter((f) =>
      f.type.startsWith('image/'),
    );
    if (files.length === 0) return;

    const screenPt = getLocalScreenPoint(e.clientX, e.clientY);
    const dropWorld = screenToWorld(screenPt, stateRef.current.document.viewport);

    for (let i = 0; i < files.length; i++) {
      try {
        const parsed = await readImageFileAsAsset(files[i]);
        addNodeAtWorld(
          'image',
          { x: dropWorld.x + i * 36, y: dropWorld.y + i * 36 },
          {
            centerOnPoint: true,
            initialData: {
              title: parsed.fileName,
              assetId: parsed.assetId,
              naturalWidth: parsed.naturalWidth,
              naturalHeight: parsed.naturalHeight,
            },
            assets: {
              [parsed.assetId]: {
                mimeType: parsed.mimeType,
                dataUrl: parsed.dataUrl,
              },
            },
          },
        );
      } catch {
        // Ignore broken drops
      }
    }

    onNotifyRef.current?.({
      title: `Added ${files.length} image ${files.length === 1 ? 'reference' : 'references'}`,
      description: 'Saved directly inside .nodal binary',
      variant: 'success',
    });
  };

  const handleUpdateNodeData = useCallback(
    (
      id: string,
      patch: Partial<NodalNodeDataMap[NodeType]>,
      recordHistory = true,
      newAssets?: NodalAssetMap,
    ) => {
      dispatch({
        type: 'UPDATE_NODE_DATA',
        id,
        patch,
        recordHistory,
        assets: newAssets,
      });
    },
    [],
  );

  const selectedSet = useMemo(
    () => new Set(state.selectedNodeIds),
    [state.selectedNodeIds],
  );

  const pinnedNodeIds = useMemo(() => {
    const pinned = new Set<string>(state.selectedNodeIds);
    for (const id of draggingNodeIds) pinned.add(id);
    for (const id of importingNodeIds) pinned.add(id);
    for (const id of Object.keys(aiVisual.activeNodes)) pinned.add(id);
    return pinned;
  }, [state.selectedNodeIds, draggingNodeIds, importingNodeIds, aiVisual.activeNodes]);

  const handleWatchAiArrange = useCallback(
    (clientId: string, clientName: string) => {
      const ops = planSmartCanvasArrangement(stateRef.current.document);
      if (ops.length === 0) {
        onNotifyRef.current?.({
          title: 'Nothing to arrange yet',
          description: 'Add a few cards first, then let AI organize them.',
          variant: 'info',
        });
        return;
      }
      choreographerRef.current?.runPlan(
        clientId,
        clientName,
        loadedPathRef.current,
        ops,
      );
    },
    [],
  );

  const handleStopAi = useCallback(() => {
    choreographerRef.current?.stop();
  }, []);

  const isAiLiveOnThisCanvas =
    aiVisual.active ||
    Boolean(
      aiActiveSession?.active && aiActiveSession.canvasPath === canvas.path,
    );
  const liveAiClientName =
    aiVisual.clientName || aiActiveSession?.clientName || 'AI';
  const liveAiStatusText =
    aiVisual.statusText ||
    aiActiveSession?.statusText ||
    `${liveAiClientName} working on canvas…`;

  const ghostCursorScreen = useMemo(() => {
    if (!aiVisual.cursor || !aiVisual.cursor.visible) return null;
    return worldToScreen(
      { x: aiVisual.cursor.worldX, y: aiVisual.cursor.worldY },
      view,
    );
  }, [aiVisual.cursor, view]);

  const { grid } = state.document;

  // Viewport culling with generous 320px screen buffer -> fast native-DPI rendering even on huge boards!
  const visibleNodes = useMemo(
    () =>
      cullVisibleNodes(
        state.document.nodes,
        containerSize,
        viewport,
        320,
        pinnedNodeIds,
        expandedHeights.current,
      ),
    [state.document.nodes, containerSize, viewport, pinnedNodeIds],
  );

  const visibleGroupNodes = useMemo(
    () =>
      visibleNodes
        .filter((n): n is Extract<NodalNode, { type: 'group' }> => n.type === 'group')
        .sort((a, b) => a.zIndex - b.zIndex),
    [visibleNodes],
  );

  const visibleCardNodes = useMemo(
    () =>
      visibleNodes
        .filter((n) => n.type !== 'group')
        .sort((a, b) => a.zIndex - b.zIndex),
    [visibleNodes],
  );

  // Expanded profiles grow beyond their saved, collapsed height. Measure in
  // unscaled layout pixels so zooming cannot change their world-space bounds.
  useLayoutEffect(() => {
    const root = containerRef.current;
    if (!root || typeof ResizeObserver === 'undefined') return;
    const expanded = visibleCardNodes.filter(n => n.type === 'creator' && n.data.expanded);
    if (!expanded.length) return;
    const byId = new Map(expanded.map(n => [n.id, n]));
    const observer = new ResizeObserver(entries => {
      for (const entry of entries) {
        const el = entry.target as HTMLElement;
        const node = byId.get(el.dataset.nodeId ?? '');
        if (node && el.offsetHeight) expandedHeights.current.set(node, el.offsetHeight);
      }
    });
    root.querySelectorAll('.nodal-node-card.is-auto-height').forEach(el => observer.observe(el));
    return () => observer.disconnect();
  }, [visibleCardNodes]);

  const groupMemberCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const grp of visibleGroupNodes) {
      map.set(grp.id, getGroupMemberIds(grp, state.document.nodes).length);
    }
    return map;
  }, [visibleGroupNodes, state.document.nodes]);

  const gridMetrics = useMemo(
    () => getAdaptiveGridMetrics(grid.size, view.zoom),
    [grid.size, view.zoom],
  );

  // A camera frame moves the whole scene. Only redraw cards and connectors
  // when their content changes or the camera needs fresh rasterized detail.
  const world = useMemo(() => (
    <>
      {/* Layer 1: Group Frames behind cards */}
      <div className="nodal-groups-layer">
        {visibleGroupNodes.map((group) => (
          <GroupNode
            key={group.id}
            node={group}
            viewport={viewport}
            memberCount={groupMemberCounts.get(group.id) ?? 0}
            selected={selectedSet.has(group.id)}
            aiHighlight={aiVisual.activeNodes[group.id] ?? null}
            onSelect={handleSelectNode}
            onStartDrag={handleStartNodeDrag}
            onStartResize={handleStartNodeResize}
            onContextMenu={handleNodeContextMenu}
            onUpdateData={handleUpdateNodeData}
          />
        ))}
      </div>

      {/* Layer 2: Screen-Space Razor-Sharp Vector Connectors & Alignment Guides */}
      <EdgeLayer
        nodes={state.document.nodes}
        edges={state.document.edges}
        viewport={viewport}
        selectedEdgeId={state.selectedEdgeId}
        draftEdge={draftEdge}
        aiAnimatedEdge={aiVisual.animatedEdge}
        alignmentGuides={alignmentGuides}
        onSelectEdge={(edgeId) => dispatch({ type: 'SELECT_EDGE', id: edgeId })}
        onUpdateEdge={(edgeId, patch: Partial<Pick<NodalEdge, 'label' | 'style'>>) =>
          dispatch({ type: 'UPDATE_EDGE', id: edgeId, patch })
        }
        onDeleteEdge={(edgeId) => dispatch({ type: 'DELETE_EDGE', id: edgeId })}
      />

      {/* Layer 3: Viewport-Culled Native-DPI Node Cards */}
      <div className="nodal-nodes-layer">
        {visibleCardNodes.map((node) => {
          const common = {
            viewport,
            selected: selectedSet.has(node.id),
            isDragging: draggingNodeIds.has(node.id),
            isConnectTarget: draftEdge?.targetNodeId === node.id,
            aiHighlight: aiVisual.activeNodes[node.id] ?? null,
            onSelect: handleSelectNode,
            onStartDrag: handleStartNodeDrag,
            onStartResize: handleStartNodeResize,
            onStartConnect: handleStartConnect,
            onContextMenu: handleNodeContextMenu,
          };

          switch (node.type) {
            case 'text':
              return (
                <TextNode
                  key={node.id}
                  node={node}
                  {...common}
                  onUpdateData={handleUpdateNodeData}
                />
              );
            case 'image':
              return (
                <ImageNode
                  key={node.id}
                  node={node}
                  assets={state.assets}
                  {...common}
                  onUpdateData={handleUpdateNodeData}
                  onOpenLightbox={onOpenLightbox}
                />
              );
            case 'link':
              return (
                <LinkNode
                  key={node.id}
                  node={node}
                  {...common}
                  onUpdateData={handleUpdateNodeData}
                  onNotify={onNotify}
                />
              );
            case 'checklist':
              return (
                <ChecklistNode
                  key={node.id}
                  node={node}
                  {...common}
                  onUpdateData={handleUpdateNodeData}
                />
              );
            case 'code':
              return (
                <CodeNode
                  key={node.id}
                  node={node}
                  {...common}
                  onUpdateData={handleUpdateNodeData}
                  onNotify={onNotify}
                />
              );
            case 'palette':
              return (
                <PaletteNode
                  key={node.id}
                  node={node}
                  {...common}
                  onUpdateData={handleUpdateNodeData}
                  onNotify={onNotify}
                />
              );
            case 'creator':
              return (
                <CreatorNode
                  key={node.id}
                  node={node}
                  assets={state.assets}
                  isImporting={importingNodeIds.has(node.id)}
                  {...common}
                  onUpdateData={handleUpdateNodeData}
                  onOpenLightbox={onOpenLightbox}
                  onNotify={onNotify}
                />
              );
            case 'post':
              return (
                <PostNode
                  key={node.id}
                  node={node}
                  assets={state.assets}
                  isImporting={importingNodeIds.has(node.id)}
                  {...common}
                  onUpdateData={handleUpdateNodeData}
                  onOpenLightbox={onOpenLightbox}
                  onNotify={onNotify}
                />
              );
            default:
              return null;
          }
        })}
      </div>
    </>
  ), [
    viewport, visibleGroupNodes, visibleCardNodes, groupMemberCounts, selectedSet,
    aiVisual.activeNodes, aiVisual.animatedEdge, state.document.nodes, state.document.edges,
    state.selectedEdgeId, state.assets, draftEdge, alignmentGuides, draggingNodeIds, importingNodeIds,
    handleSelectNode, handleStartNodeDrag, handleStartNodeResize, handleStartConnect,
    handleNodeContextMenu, handleUpdateNodeData, onOpenLightbox, onNotify,
  ]);

  const targetContextNode =
    contextMenu?.kind === 'node'
      ? state.document.nodes.find((n) => n.id === contextMenu.nodeId) ?? null
      : null;

  const rootClassName = [
    'nodal-canvas-root',
    isPanning || spacePressed ? 'is-panning' : '',
    marqueeScreen ? 'is-marquee' : '',
    draftEdge ? 'is-connecting' : '',
    isDragOverFiles ? 'is-drag-over' : '',
    isAiLiveOnThisCanvas ? 'is-ai-working' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      ref={containerRef}
      className={rootClassName}
      data-theme={theme}
      data-testid="nodal-canvas-workspace"
      data-cursor={isPanning || spacePressed ? 'grabbing' : 'default'}
      data-ai-active={isAiLiveOnThisCanvas ? 'true' : undefined}
      data-viewport-x={view.x.toFixed(1)}
      data-viewport-y={view.y.toFixed(1)}
      data-viewport-zoom={view.zoom.toFixed(3)}
      tabIndex={0}
      onPointerMoveCapture={room ? e => room.cursor(screenToWorld(
        getLocalScreenPoint(e.clientX,e.clientY),stateRef.current.document.viewport,
      )) : undefined}
      onPointerLeave={room ? ()=>room.cursor(null) : undefined}
      onPointerDownCapture={handleCanvasPointerDownCapture}
      onLostPointerCapture={e => {
        if (e.pointerId === pointerSessionRef.current?.pointerId) finishCanvasGesture();
      }}
      onAuxClick={e => { if (e.button === 1) e.preventDefault(); }}
      onContextMenu={handleCanvasContextMenu}
      onDragOver={handleCanvasDragOver}
      onDragLeave={handleCanvasDragLeave}
      onDrop={(e) => void handleCanvasDrop(e)}
    >
      {/* Adaptive Infinite Dot Grid */}
      {grid.visible && (
        <div
          className="nodal-canvas-grid"
          aria-hidden="true"
          style={{
            opacity: gridMetrics.dotOpacity,
            backgroundImage:
              'radial-gradient(circle, var(--canvas-dot) 1.15px, transparent 1.15px)',
            backgroundSize: `${gridMetrics.stepScreen}px ${gridMetrics.stepScreen}px`,
            backgroundPosition: `${view.x}px ${view.y}px`,
          }}
        />
      )}

      <div
        className="nodal-world-layer"
        style={{ transform }}
        data-testid="nodal-world-layer"
        data-viewport-x={view.x.toFixed(1)}
        data-viewport-y={view.y.toFixed(1)}
        data-viewport-zoom={view.zoom.toFixed(3)}
      >
        {world}
      </div>

      {/* Live AI Co-Pilot Ghost Cursor */}
      {aiVisual.cursor && ghostCursorScreen && (
        <div
          className={`nodal-ai-ghost-cursor ${
            aiVisual.cursor.isDragging ? 'is-dragging' : ''
          }`}
          data-testid="ai-ghost-cursor"
          style={{
            transform: `translate3d(${ghostCursorScreen.x}px, ${ghostCursorScreen.y}px, 0)`,
          }}
          aria-hidden="true"
        >
          <span className="nodal-ai-ghost-halo" />
          <svg
            className="nodal-ai-ghost-arrow"
            width="18"
            height="18"
            viewBox="0 0 20 20"
            fill="none"
          >
            <path
              d="M3.5 2.5L16.5 9.2L10.5 11.2L8.2 17L3.5 2.5Z"
              fill="var(--accent-strong)"
              stroke="var(--bg-elevated)"
              strokeWidth="1.5"
              strokeLinejoin="round"
            />
          </svg>
          <span className="nodal-ai-ghost-pill">
            <span className="nodal-ai-ghost-spark">✦</span>
            <span>{aiVisual.cursor.clientName}</span>
          </span>
        </div>
      )}

      {/* Compact Top-Center Live AI Status Pill + Stop */}
      {isAiLiveOnThisCanvas && (
        <div
          className="nodal-canvas-ai-pill"
          data-testid="canvas-ai-status-pill"
          role="status"
          aria-live="polite"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span className="nodal-canvas-ai-pill-spark" aria-hidden="true">
            ✦
          </span>
          <span className="nodal-canvas-ai-pill-client">{liveAiClientName}</span>
          <span className="nodal-canvas-ai-pill-sep">·</span>
          <span className="nodal-canvas-ai-pill-text">{liveAiStatusText}</span>
          <button
            type="button"
            className="nodal-canvas-ai-stop-btn"
            data-cursor="pointer"
            onClick={handleStopAi}
          >
            Stop
          </button>
        </div>
      )}

      {/* Top-Right Per-Canvas "Connect Canvas" Dropdown (directly beneath TopBar window controls) */}
      {room && <PeerCursor room={room} view={view}/>}
      {!room?.guestCanvas && <ConnectCanvasMenu
        canvasPath={canvas.path}
        canvasRelPath={canvas.relPath}
        mcpClients={mcpClients}
        pinnedLinks={pinnedLinks}
        aiActive={isAiLiveOnThisCanvas}
        aiClientName={liveAiClientName}
        hasNodes={state.document.nodes.some((n) => n.type !== 'group')}
        onPinCanvas={onPinCanvas}
        onOpenMcpSettings={onOpenMcpSettings}
        onWatchAiArrange={handleWatchAiArrange}
        onStopAi={handleStopAi}
        onNotify={onNotify}
      />}

      {/* Empty Canvas Welcome Hint */}
      {state.document.nodes.length === 0 && (
        <div className="nodal-canvas-empty-hint">
          <div className="nodal-canvas-empty-title">Infinite Spatial Canvas</div>
          <div className="nodal-canvas-empty-sub">
            <span>Right-click or press</span>
            <span className="nodal-kbd">Shift A</span>
            <span>to add a node • Press</span>
            <span className="nodal-kbd">Ctrl V</span>
            <span>to paste X accounts, posts, ArtStation art &amp; images</span>
          </div>
        </div>
      )}

      {/* Canvas selection rectangle */}
      {marqueeScreen && (
        <div
          className="nodal-marquee-box"
          style={{
            left: marqueeScreen.x,
            top: marqueeScreen.y,
            width: marqueeScreen.width,
            height: marqueeScreen.height,
          }}
        />
      )}

      {/* Right-Click / Shift+A Context Menu */}
      {contextMenu && (
        <CanvasContextMenu
          menu={contextMenu}
          containerSize={containerSize}
          targetNode={targetContextNode}
          onAddNode={(type, worldPos) => {
            addNodeAtWorld(type, worldPos, { centerOnPoint: false });
          }}
          onDuplicateNode={(nodeId) => {
            const ids = state.selectedNodeIds.includes(nodeId)
              ? state.selectedNodeIds
              : [nodeId];
            dispatch({ type: 'DUPLICATE_NODES', ids });
          }}
          onSetAccent={(nodeId, accent: NodeAccent) => {
            const ids = state.selectedNodeIds.includes(nodeId)
              ? state.selectedNodeIds
              : [nodeId];
            dispatch({ type: 'SET_NODES_ACCENT', ids, accent });
          }}
          onToggleLock={(nodeId) => {
            const ids = state.selectedNodeIds.includes(nodeId)
              ? state.selectedNodeIds
              : [nodeId];
            dispatch({ type: 'TOGGLE_NODES_LOCK', ids });
          }}
          onBringToFront={(nodeId) => {
            const ids = state.selectedNodeIds.includes(nodeId)
              ? state.selectedNodeIds
              : [nodeId];
            dispatch({ type: 'BRING_TO_FRONT', ids });
          }}
          onSendToBack={(nodeId) => {
            const ids = state.selectedNodeIds.includes(nodeId)
              ? state.selectedNodeIds
              : [nodeId];
            dispatch({ type: 'SEND_TO_BACK', ids });
          }}
          onDeleteNode={(nodeId) => {
            const ids = state.selectedNodeIds.includes(nodeId)
              ? state.selectedNodeIds
              : [nodeId];
            dispatch({ type: 'DELETE_NODES', ids, force: true });
          }}
          onClose={() => setContextMenu(null)}
        />
      )}

      {/* Floating Bottom Dock */}
      <CanvasDock
        zoom={view.zoom}
        gridVisible={grid.visible}
        snapEnabled={grid.snap}
        canUndo={room ? room.board.canUndo() : state.past.length > 0}
        canRedo={room ? room.board.canRedo() : state.future.length > 0}
        onOpenAddMenu={() => {
          setContextMenu((prev) => {
            if (prev?.kind === 'add') return null;
            const anchorScreen: Point = {
              x: containerSize.width / 2 - 124,
              y: Math.max(24, containerSize.height - 460),
            };
            const worldPos = getViewportCenterWorld();
            return { kind: 'add', screenPos: anchorScreen, worldPos };
          });
        }}
        onToggleGrid={() =>
          dispatch({ type: 'SET_GRID', patch: { visible: !grid.visible } })
        }
        onToggleSnap={() =>
          dispatch({ type: 'SET_GRID', patch: { snap: !grid.snap } })
        }
        onFitToView={fitToView}
        onUndo={() => dispatch({ type: 'UNDO' })}
        onRedo={() => dispatch({ type: 'REDO' })}
        onZoomIn={() => zoomStep(1.2)}
        onZoomOut={() => zoomStep(1 / 1.2)}
        onResetZoom={resetZoom}
      />

      {/* Collapsible Spatial Minimap */}
      <Minimap
        nodes={state.document.nodes}
        selectedNodeIds={state.selectedNodeIds}
        viewport={view}
        containerSize={containerSize}
        onPanToWorldPoint={(worldX, worldY) => {
          cancelCameraAnim();
          const vp = stateRef.current.document.viewport;
          dispatch({
            type: 'SET_VIEWPORT',
            viewport: {
              x: containerSize.width / 2 - worldX * vp.zoom,
              y: containerSize.height / 2 - worldY * vp.zoom,
              zoom: vp.zoom,
            },
          });
        }}
      />
    </div>
  );
});
