import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { onDesktopDrop } from '../lib/desktopDrop';
import { ARCHIVE_FOLDER, isArchived } from '../lib/workspacePaths';
import {
  createCanvas,
  createFolder,
  deleteEntry,
  exportCanvasCopy,
  getStartupOpenFile,
  getWorkspaceTree,
  importCanvasFile,
  importNodalBinaryBytes,
  isTauriRuntime,
  mcpConnectAllDetected,
  mcpConnectClient,
  mcpDisconnectClient,
  mcpGetActiveCanvasLinks,
  mcpPinCanvasForClient,
  mcpScanClients,
  mcpUpdateSettings,
  moveEntry,
  onAiLiveEvent,
  onExternalOpenFile,
  openCanvas,
  openNodalFileDialog,
  pickWorkspaceFolderDialog,
  renameEntry,
  saveCanvas,
  setWorkspaceRoot,
} from '../lib/ipc';
import {
  classifySocialUrl,
  type AiCanvasLink,
  type AiLiveEvent,
  type CanvasTemplateId,
  type LoadedCanvas,
  type McpOverview,
  type McpSettings,
  type NodalAssetMap,
  type NodalDocument,
  type PinCanvasResult,
  type WorkspaceNode,
  type WorkspaceTree,
} from '../types/nodal';

export type ThemeMode = 'light' | 'dark';
export type AppView = 'home' | 'canvas';
export type SaveStatus = 'saved' | 'saving' | 'unsaved';
export type ToastVariant = 'info' | 'success' | 'warning' | 'error';
export type SettingsTab = 'appearance' | 'mcp' | 'workspace' | 'updates';

export interface ToastItem {
  id: string;
  title: string;
  description?: string;
  variant: ToastVariant;
}

export interface LightboxPayload {
  src: string;
  title: string;
  caption?: string;
  naturalWidth?: number;
  naturalHeight?: number;
}

export interface ActiveAiCanvasState {
  active: boolean;
  clientId: string;
  clientName: string;
  canvasPath: string;
  statusText?: string;
  activeNodeIds?: string[];
}

export interface WorkspaceContextValue {
  // Core workspace data
  tree: WorkspaceTree | null;
  loadingTree: boolean;
  view: AppView;
  activeCanvas: LoadedCanvas | null;
  loadingCanvas: boolean;
  liveDocument: NodalDocument | null;
  liveAssets: NodalAssetMap;
  saveStatus: SaveStatus;
  isTauri: boolean;

  // Shell UI state
  theme: ThemeMode;
  breathingVisuals: boolean;
  sidebarOpen: boolean;
  expandedFolders: Record<string, boolean>;
  homeSectionFocus: 'overview' | 'recent';
  commandPaletteOpen: boolean;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  shortcutsOpen: boolean;
  lightboxImage: LightboxPayload | null;
  toasts: ToastItem[];
  pendingImportUrl: string | null;

  // MCP overview & live AI co-pilot state
  mcpOverview: McpOverview | null;
  mcpLoading: boolean;
  pinnedCanvasLinks: AiCanvasLink[];
  aiActiveSession: ActiveAiCanvasState | null;
  activeAiCanvasPaths: Record<string, { clientName: string; statusText?: string }>;

  // Preferences
  defaultGridVisible: boolean;
  defaultSnapEnabled: boolean;
  setDefaultGridVisible: (v: boolean) => void;
  setDefaultSnapEnabled: (v: boolean) => void;
  setBreathingVisuals: (v: boolean) => void;

  // Navigation & UI controls
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  setSidebarOpen: (open: boolean) => void;
  toggleSidebar: () => void;
  toggleFolderExpanded: (relPath: string) => void;
  expandFolder: (relPath: string) => void;
  goHome: (section?: 'overview' | 'recent') => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  setSettingsTab: (tab: SettingsTab) => void;
  openSettings: (tab?: SettingsTab) => void;
  setShortcutsOpen: (open: boolean) => void;
  openLightbox: (img: LightboxPayload) => void;
  closeLightbox: () => void;
  pushToast: (toast: { title: string; description?: string; variant?: ToastVariant }) => void;
  dismissToast: (id: string) => void;

  // Live canvas sync hooks
  setLiveSnapshot: (doc: NodalDocument, assets: NodalAssetMap) => void;
  setDirty: (dirty: boolean) => void;
  consumePendingImportUrl: () => string | null;
  quickImportUrlFromHome: (rawUrl: string) => Promise<void>;

  // MCP & AI canvas pinning actions
  refreshMcpOverview: () => Promise<McpOverview | null>;
  connectMcpClient: (clientId: string) => Promise<void>;
  disconnectMcpClient: (clientId: string) => Promise<void>;
  connectAllMcpClients: () => Promise<void>;
  updateMcpSettings: (settings: McpSettings) => Promise<void>;
  pinActiveCanvasForClient: (clientId: string) => Promise<PinCanvasResult | null>;
  setAiSessionActivity: (session: ActiveAiCanvasState | null) => void;

  // File & workspace actions
  refreshTree: () => Promise<WorkspaceTree | null>;
  openCanvasByPath: (path: string) => Promise<void>;
  createNewCanvas: (
    parentRelPath: string,
    name: string,
    template?: CanvasTemplateId,
  ) => Promise<LoadedCanvas | null>;
  createNewFolder: (parentRelPath: string, name: string) => Promise<void>;
  renameWorkspaceEntry: (relPath: string, newName: string) => Promise<void>;
  deleteWorkspaceEntry: (relPath: string) => Promise<void>;
  moveWorkspaceEntry: (sourceRelPath: string, targetFolderRelPath: string) => Promise<void>;
  saveActiveCanvas: (document: NodalDocument, assets: NodalAssetMap) => Promise<boolean>;
  exportActiveCanvas: (
    overrideDocument?: NodalDocument,
    overrideAssets?: NodalAssetMap,
  ) => Promise<void>;
  openNodalFileFromDisk: () => Promise<void>;
  importNodalFileToWorkspace: (targetFolderRelPath?: string) => Promise<void>;
  importDroppedNodalFile: (file: File, targetFolderRelPath?: string) => Promise<void>;
  changeWorkspaceRoot: (customPath?: string) => Promise<void>;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

function getInitialTheme(): ThemeMode {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.dataset.theme;
    if (attr === 'light' || attr === 'dark') return attr;
  }
  try {
    const saved = localStorage.getItem('nodal-theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore storage errors
  }
  return 'dark';
}

function collectInitialExpandedFolders(
  entries: WorkspaceNode[],
  depth = 0,
  acc: Record<string, boolean> = {},
): Record<string, boolean> {
  for (const node of entries) {
    if (node.kind === 'folder') {
      if (depth <= 1) {
        acc[node.relPath] = true;
      }
      if (node.children) {
        collectInitialExpandedFolders(node.children, depth + 1, acc);
      }
    }
  }
  return acc;
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function basenameOf(filePath: string): string {
  const parts = filePath.replace(/\\/g, '/').split('/');
  return parts[parts.length - 1] || filePath;
}

function deriveCanvasTitleFromUrl(rawUrl: string): string {
  const classified = classifySocialUrl(rawUrl);
  if (classified.handle) {
    const clean = classified.handle.replace(/^@/, '').replace(/[^a-zA-Z0-9 _-]+/g, ' ').trim();
    if (clean) return `${clean} Refs`;
  }
  if (classified.platform === 'artstation') return 'ArtStation Study';
  if (classified.platform === 'twitter') return 'X Reference Board';
  if (classified.platform === 'dribbble') return 'Dribbble Board';
  if (classified.platform === 'behance') return 'Behance Board';
  if (classified.platform === 'youtube') return 'Video Reference Board';
  return 'Reference Board';
}

function notifyProjectPath(root: string, rel: string, to: string | null) {
  if (!root) return;
  const separator = root.includes('\\') ? '\\' : '/';
  const from = root.replace(/[\\/]$/, '') + separator + rel.replaceAll('/', separator);
  window.dispatchEvent(new CustomEvent('nodal:project-path', { detail: { from, to } }));
}

export function WorkspaceProvider({ children, beforeLeave }: {
  children: React.ReactNode;
  beforeLeave?: () => Promise<boolean> | undefined;
}) {
  const [tree, setTree] = useState<WorkspaceTree | null>(null);
  const [loadingTree, setLoadingTree] = useState(true);
  const [view, setView] = useState<AppView>('home');
  const [homeSectionFocus, setHomeSectionFocus] = useState<'overview' | 'recent'>('overview');
  const [activeCanvas, setActiveCanvas] = useState<LoadedCanvas | null>(null);
  const [loadingCanvas, setLoadingCanvas] = useState(false);
  const [liveDocument, setLiveDocument] = useState<NodalDocument | null>(null);
  const [liveAssets, setLiveAssets] = useState<NodalAssetMap>({});
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('saved');

  const [theme, setThemeState] = useState<ThemeMode>(getInitialTheme);
  const [breathingVisuals, setBreathingVisualsState] = useState<boolean>(() => {
    try {
      return localStorage.getItem('nodal-pref-breathing') !== 'false';
    } catch {
      return true;
    }
  });
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('appearance');
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<LightboxPayload | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [pendingImportUrl, setPendingImportUrl] = useState<string | null>(null);

  const [mcpOverview, setMcpOverview] = useState<McpOverview | null>(null);
  const [mcpLoading, setMcpLoading] = useState(false);
  const [pinnedCanvasLinks, setPinnedCanvasLinks] = useState<AiCanvasLink[]>([]);
  const [aiActiveSession, setAiActiveSession] = useState<ActiveAiCanvasState | null>(null);
  const [activeAiCanvasPaths, setActiveAiCanvasPaths] = useState<
    Record<string, { clientName: string; statusText?: string }>
  >({});
  const aiDecayTimersRef = useRef<Map<string, number>>(new Map());

  const [defaultGridVisible, setDefaultGridVisible] = useState(() => {
    try {
      return localStorage.getItem('nodal-pref-grid') !== 'false';
    } catch {
      return true;
    }
  });
  const [defaultSnapEnabled, setDefaultSnapEnabled] = useState(() => {
    try {
      return localStorage.getItem('nodal-pref-snap') !== 'false';
    } catch {
      return true;
    }
  });

  const initializedFoldersRef = useRef(false);
  const rootRef = useRef('');
  rootRef.current = tree?.rootPath ?? '';
  const activeCanvasRef = useRef<LoadedCanvas | null>(null);
  activeCanvasRef.current = activeCanvas;
  const pendingImportUrlRef = useRef<string | null>(null);
  pendingImportUrlRef.current = pendingImportUrl;

  const isTauri = useMemo(() => isTauriRuntime(), []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const pushToast = useCallback(
    (toast: { title: string; description?: string; variant?: ToastVariant }) => {
      const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const next: ToastItem = {
        id,
        title: toast.title,
        description: toast.description,
        variant: toast.variant ?? 'info',
      };
      setToasts((prev) => [...prev.slice(-3), next]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, 3600);
    },
    [],
  );

  const setTheme = useCallback((nextTheme: ThemeMode) => {
    setThemeState(nextTheme);
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = nextTheme;
    }
    try {
      localStorage.setItem('nodal-theme', nextTheme);
    } catch {
      // ignore storage errors
    }
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => {
      const next: ThemeMode = prev === 'dark' ? 'light' : 'dark';
      if (typeof document !== 'undefined') {
        document.documentElement.dataset.theme = next;
      }
      try {
        localStorage.setItem('nodal-theme', next);
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  const setBreathingVisuals = useCallback((enabled: boolean) => {
    setBreathingVisualsState(enabled);
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.breathing = enabled ? 'on' : 'off';
    }
    try {
      localStorage.setItem('nodal-pref-breathing', String(enabled));
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = theme;
      document.documentElement.dataset.breathing = breathingVisuals ? 'on' : 'off';
    }
  }, [breathingVisuals, theme]);

  const handleSetDefaultGridVisible = useCallback((v: boolean) => {
    setDefaultGridVisible(v);
    try {
      localStorage.setItem('nodal-pref-grid', String(v));
    } catch {
      // ignore
    }
  }, []);

  const handleSetDefaultSnapEnabled = useCallback((v: boolean) => {
    setDefaultSnapEnabled(v);
    try {
      localStorage.setItem('nodal-pref-snap', String(v));
    } catch {
      // ignore
    }
  }, []);

  const toggleSidebar = useCallback(() => {
    setSidebarOpen((prev) => !prev);
  }, []);

  const toggleFolderExpanded = useCallback((relPath: string) => {
    setExpandedFolders((prev) => ({ ...prev, [relPath]: !prev[relPath] }));
  }, []);

  const expandFolder = useCallback((relPath: string) => {
    if (!relPath) return;
    const segments = relPath.split('/').filter(Boolean);
    setExpandedFolders((prev) => {
      const next = { ...prev };
      let cursor = '';
      for (const seg of segments) {
        cursor = cursor ? `${cursor}/${seg}` : seg;
        next[cursor] = true;
      }
      return next;
    });
  }, []);

  const goHome = useCallback(async (section: 'overview' | 'recent' = 'overview') => {
    const pending = beforeLeave?.();
    if (pending && !(await pending)) return;
    setHomeSectionFocus(section);
    setView('home');
  }, [beforeLeave]);

  const openSettings = useCallback((tab: SettingsTab = 'appearance') => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  }, []);

  const openLightbox = useCallback((img: LightboxPayload) => {
    setLightboxImage(img);
  }, []);

  const closeLightbox = useCallback(() => {
    setLightboxImage(null);
  }, []);

  const setLiveSnapshot = useCallback((doc: NodalDocument, assets: NodalAssetMap) => {
    setLiveDocument(doc);
    setLiveAssets(assets);
  }, []);

  const setDirty = useCallback((dirty: boolean) => {
    setSaveStatus((prev) => {
      if (dirty) return prev === 'saving' ? 'saving' : 'unsaved';
      return prev === 'saving' ? 'saving' : 'saved';
    });
  }, []);

  const consumePendingImportUrl = useCallback((): string | null => {
    const current = pendingImportUrlRef.current;
    if (current) {
      pendingImportUrlRef.current = null;
      setPendingImportUrl(null);
    }
    return current;
  }, []);

  const refreshMcpOverview = useCallback(async (): Promise<McpOverview | null> => {
    setMcpLoading(true);
    try {
      const next = await mcpScanClients();
      setMcpOverview(next);
      return next;
    } catch (err) {
      pushToast({
        title: 'MCP scan failed',
        description: err instanceof Error ? err.message : String(err),
        variant: 'error',
      });
      return null;
    } finally {
      setMcpLoading(false);
    }
  }, [pushToast]);

  const connectMcpClient = useCallback(
    async (clientId: string) => {
      try {
        const next = await mcpConnectClient(clientId);
        setMcpOverview(next);
        const target = next.clients.find((c) => c.id === clientId);
        pushToast({
          title: `Connected ${target?.name ?? clientId}`,
          description: 'Nodal MCP server registered safely',
          variant: 'success',
        });
      } catch (err) {
        pushToast({
          title: 'Could not connect AI client',
          description: err instanceof Error ? err.message : String(err),
          variant: 'error',
        });
      }
    },
    [pushToast],
  );

  const disconnectMcpClient = useCallback(
    async (clientId: string) => {
      try {
        const next = await mcpDisconnectClient(clientId);
        setMcpOverview(next);
        const target = next.clients.find((c) => c.id === clientId);
        pushToast({
          title: `Disconnected ${target?.name ?? clientId}`,
          variant: 'info',
        });
      } catch (err) {
        pushToast({
          title: 'Could not disconnect AI client',
          description: err instanceof Error ? err.message : String(err),
          variant: 'error',
        });
      }
    },
    [pushToast],
  );

  const connectAllMcpClients = useCallback(async () => {
    setMcpLoading(true);
    try {
      const next = await mcpConnectAllDetected();
      setMcpOverview(next);
      const count = next.clients.filter((c) => c.connected).length;
      pushToast({
        title: `Connected ${count} AI ${count === 1 ? 'client' : 'clients'}`,
        description: 'Restart your AI app if needed to pick up Nodal MCP tools',
        variant: 'success',
      });
    } catch (err) {
      pushToast({
        title: 'Auto-connect failed',
        description: err instanceof Error ? err.message : String(err),
        variant: 'error',
      });
    } finally {
      setMcpLoading(false);
    }
  }, [pushToast]);

  const updateMcpSettings = useCallback(
    async (settings: McpSettings) => {
      try {
        const next = await mcpUpdateSettings(settings);
        setMcpOverview(next);
      } catch (err) {
        pushToast({
          title: 'Could not save MCP settings',
          description: err instanceof Error ? err.message : String(err),
          variant: 'error',
        });
      }
    },
    [pushToast],
  );

  const pinActiveCanvasForClient = useCallback(
    async (clientId: string): Promise<PinCanvasResult | null> => {
      const current = activeCanvasRef.current;
      if (!current) return null;
      try {
        const res = await mcpPinCanvasForClient(clientId, current.path);
        const links = await mcpGetActiveCanvasLinks().catch(() => null);
        if (links) {
          setPinnedCanvasLinks(links);
        } else {
          setPinnedCanvasLinks((prev) => [
            {
              clientId: res.clientId,
              clientName: res.clientName,
              canvasPath: res.canvasPath,
              canvasRelPath: res.canvasRelPath,
              pinnedAt: res.pinnedAt,
            },
            ...prev.filter((item) => item.clientId !== res.clientId),
          ]);
        }
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(res.handoffPrompt);
          }
        } catch {
          // Clipboard may be unavailable in restricted contexts
        }
        pushToast({
          title: `Sent canvas to ${res.clientName}`,
          description: res.canvasRelPath || basenameOf(res.canvasPath),
          variant: 'success',
        });
        return res;
      } catch (err) {
        pushToast({
          title: 'Could not pin canvas',
          description: err instanceof Error ? err.message : String(err),
          variant: 'error',
        });
        return null;
      }
    },
    [pushToast],
  );

  const setAiSessionActivity = useCallback((session: ActiveAiCanvasState | null) => {
    setAiActiveSession(session);
    if (!session || !session.active) {
      setActiveAiCanvasPaths({});
      return;
    }
    setActiveAiCanvasPaths((prev) => ({
      ...prev,
      [session.canvasPath]: {
        clientName: session.clientName,
        statusText: session.statusText,
      },
    }));
  }, []);

  const refreshTree = useCallback(async (): Promise<WorkspaceTree | null> => {
    try {
      const nextTree = await getWorkspaceTree();
      setTree(nextTree);
      if (!initializedFoldersRef.current) {
        initializedFoldersRef.current = true;
        setExpandedFolders(collectInitialExpandedFolders(nextTree.entries));
      }
      return nextTree;
    } catch (err) {
      pushToast({
        title: 'Could not load workspace',
        description: err instanceof Error ? err.message : String(err),
        variant: 'error',
      });
      return null;
    } finally {
      setLoadingTree(false);
    }
  }, [pushToast]);

  const openCanvasByPath = useCallback(
    async (filePath: string) => {
      if ((await beforeLeave?.()) === false) return;
      setLoadingCanvas(true);
      try {
        const loaded = await openCanvas(filePath);
        setActiveCanvas(loaded);
        setLiveDocument(loaded.document);
        setLiveAssets(loaded.assets);
        setSaveStatus('saved');
        setView('canvas');
        if (loaded.relPath) {
          const parentDir = loaded.relPath.split('/').slice(0, -1).join('/');
          if (parentDir) expandFolder(parentDir);
        }
        void getWorkspaceTree()
          .then((nextTree) => setTree(nextTree))
          .catch(() => {});
      } catch (err) {
        pushToast({
          title: 'Failed to open canvas',
          description: err instanceof Error ? err.message : String(err),
          variant: 'error',
        });
      } finally {
        setLoadingCanvas(false);
      }
    },
    [beforeLeave, expandFolder, pushToast],
  );

  // Initial load + startup .nodal file + live OS file-open listener + background MCP status
  useEffect(() => {
    let mounted = true;
    void (async () => {
      const loadedTree = await refreshTree();
      if (!mounted) return;
      void mcpScanClients()
        .then((overview) => {
          if (mounted) setMcpOverview(overview);
        })
        .catch(() => {});
      void mcpGetActiveCanvasLinks()
        .then((links) => {
          if (mounted) setPinnedCanvasLinks(links);
        })
        .catch(() => {});
      try {
        const startupPath = (await getStartupOpenFile()) ?? loadedTree?.pendingOpenFile ?? null;
        if (startupPath && mounted) {
          await openCanvasByPath(startupPath);
          pushToast({
            title: `Opened ${basenameOf(startupPath)}`,
            description: 'Loaded from .nodal file association',
            variant: 'info',
          });
        }
      } catch {
        // ignore startup open errors
      }
    })();

    const unlisten = onExternalOpenFile((filePath) => {
      void (async () => {
        await openCanvasByPath(filePath);
        pushToast({
          title: `Opened ${basenameOf(filePath)}`,
          description: 'Loaded external .nodal file',
          variant: 'info',
        });
      })();
    });

    let disposedAi = false;
    let unlistenAi: (() => void) | null = null;
    const handleAiEvent = (evt: AiLiveEvent) => {
      if (disposedAi || !evt.canvasPath) return;
      const key = evt.canvasPath;
      const prevTimer = aiDecayTimersRef.current.get(key);
      if (prevTimer !== undefined) {
        window.clearTimeout(prevTimer);
        aiDecayTimersRef.current.delete(key);
      }

      if (evt.phase === 'finish') {
        const windDown = window.setTimeout(() => {
          aiDecayTimersRef.current.delete(key);
          setActiveAiCanvasPaths((prev) => {
            if (!(key in prev)) return prev;
            const next = { ...prev };
            delete next[key];
            return next;
          });
          setAiActiveSession((prev) => (prev?.canvasPath === key ? null : prev));
        }, 380);
        aiDecayTimersRef.current.set(key, windDown);
        return;
      }

      const activeNodeIds: string[] = [];
      if (evt.op) {
        if ('nodeId' in evt.op && evt.op.nodeId) activeNodeIds.push(evt.op.nodeId);
        if ('fromNodeId' in evt.op && evt.op.fromNodeId) activeNodeIds.push(evt.op.fromNodeId);
        if ('toNodeId' in evt.op && evt.op.toNodeId) activeNodeIds.push(evt.op.toNodeId);
        if (evt.op.kind === 'create' && evt.op.node?.id) activeNodeIds.push(evt.op.node.id);
      }

      setActiveAiCanvasPaths((prev) => ({
        ...prev,
        [key]: { clientName: evt.clientName, statusText: evt.statusText },
      }));
      setAiActiveSession({
        active: true,
        clientId: evt.clientId,
        clientName: evt.clientName,
        canvasPath: key,
        statusText: evt.statusText,
        activeNodeIds,
      });

      // Guard against stale glow if an external MCP client crashes mid-turn
      const safetyTimer = window.setTimeout(() => {
        aiDecayTimersRef.current.delete(key);
        setActiveAiCanvasPaths((prev) => {
          if (!(key in prev)) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
        setAiActiveSession((prev) => (prev?.canvasPath === key ? null : prev));
      }, 12000);
      aiDecayTimersRef.current.set(key, safetyTimer);
    };

    void onAiLiveEvent(handleAiEvent).then((fn) => {
      if (disposedAi) {
        fn();
      } else {
        unlistenAi = fn;
      }
    });

    return () => {
      mounted = false;
      disposedAi = true;
      unlisten();
      if (unlistenAi) unlistenAi();
      for (const timer of aiDecayTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      aiDecayTimersRef.current.clear();
    };
  }, [openCanvasByPath, pushToast, refreshTree]);

  const createNewCanvas = useCallback(
    async (
      parentRelPath: string,
      name: string,
      template: CanvasTemplateId = 'blank',
    ): Promise<LoadedCanvas | null> => {
      try {
        if ((await beforeLeave?.()) === false) return null;
        const res = await createCanvas(parentRelPath, name, template);
        setTree(res.tree);
        if (parentRelPath) expandFolder(parentRelPath);
        setActiveCanvas(res.canvas);
        setLiveDocument(res.canvas.document);
        setLiveAssets(res.canvas.assets);
        setSaveStatus('saved');
        setView('canvas');
        pushToast({
          title: `Created ${res.canvas.document.title}.nodal`,
          variant: 'success',
        });
        return res.canvas;
      } catch (err) {
        pushToast({
          title: 'Could not create canvas',
          description: err instanceof Error ? err.message : String(err),
          variant: 'error',
        });
        return null;
      }
    },
    [beforeLeave, expandFolder, pushToast],
  );

  const quickImportUrlFromHome = useCallback(
    async (rawUrl: string) => {
      const trimmed = rawUrl.trim();
      if (!trimmed) return;
      const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
      const title = deriveCanvasTitleFromUrl(normalized);
      pendingImportUrlRef.current = normalized;
      setPendingImportUrl(normalized);
      const created = await createNewCanvas('', title, 'blank');
      if (!created) {
        pendingImportUrlRef.current = null;
        setPendingImportUrl(null);
      }
    },
    [createNewCanvas],
  );

  const createNewFolder = useCallback(
    async (parentRelPath: string, name: string) => {
      try {
        const nextTree = await createFolder(parentRelPath, name);
        setTree(nextTree);
        const newRel = parentRelPath ? `${parentRelPath}/${name.trim()}` : name.trim();
        expandFolder(newRel);
        pushToast({
          title: `Created folder "${name.trim()}"`,
          variant: 'success',
        });
      } catch (err) {
        pushToast({
          title: 'Could not create folder',
          description: err instanceof Error ? err.message : String(err),
          variant: 'error',
        });
      }
    },
    [expandFolder, pushToast],
  );

  // Serialize path changes with autosaves so a delayed write cannot recreate a
  // deleted file or save an old copy at the previous location.
  const writes = useRef(Promise.resolve());
  const enqueueWrite = useCallback((work: () => Promise<void>) => {
    const next = writes.current.then(work);
    writes.current = next.catch(() => {});
    return next;
  }, []);
  const live = useRef({ liveDocument, liveAssets, saveStatus });
  live.current = { liveDocument, liveAssets, saveStatus };

  const relocate = useCallback((source: string, value: string, action: 'rename' | 'move') =>
    enqueueWrite(async () => {
      try {
        const current = activeCanvasRef.current;
        const rel = current?.relPath;
        const affected = rel && (rel === source || rel.startsWith(source + '/'));
        const { liveDocument: doc, liveAssets: assets, saveStatus: status } = live.current;
        // A path change remounts the board. Keep the latest edits and images,
        // including those still inside the autosave debounce window.
        if (current && affected && doc && status !== 'saved') {
          await saveCanvas(current.path, doc, assets);
        }
        const res = action === 'rename' ? await renameEntry(source, value) : await moveEntry(source, value);
        notifyProjectPath(rootRef.current, source, res.newPath);
        setTree(res.tree);
        if (action === 'move' && value) expandFolder(value);

        if (current && affected && activeCanvasRef.current === current) {
          const suffix = rel.slice(source.length);
          const document = { ...(doc ?? current.document) };
          if (action === 'rename' && !suffix) document.title = basenameOf(res.newPath).replace(/\.nodal$/i, '');
          const next = {
            ...current, document, assets: doc ? assets : current.assets,
            path: res.newPath + (res.newPath.includes('\\') ? suffix.replaceAll('/', '\\') : suffix),
            relPath: res.newRelPath + suffix,
          };
          activeCanvasRef.current = next;
          setActiveCanvas(next);
          setLiveDocument(document);
          setSaveStatus('saved');
        }

        if (action === 'rename') {
          pushToast({ title: `Renamed to ${basenameOf(res.newPath)}` });
        } else if (value === ARCHIVE_FOLDER && !isArchived(source)) {
          pushToast({ title: `Archived ${basenameOf(source)}`, description: 'Find it in the Archive folder.' });
        } else if (isArchived(source) && !value) {
          pushToast({ title: `Restored ${basenameOf(source)} to the workspace` });
        } else {
          pushToast({ title: `Moved ${basenameOf(source)}`, description: value || 'Workspace' });
        }
      } catch (err) {
        pushToast({
          title: action === 'rename' ? 'Rename failed' : 'Move failed',
          description: err instanceof Error ? err.message : String(err),
          variant: 'error',
        });
      }
    }), [enqueueWrite, expandFolder, pushToast]);

  const renameWorkspaceEntry = useCallback(
    (path: string, name: string) => relocate(path, name, 'rename'), [relocate],
  );
  const moveWorkspaceEntry = useCallback(
    (path: string, folder: string) => relocate(path, folder, 'move'), [relocate],
  );

  const deleteWorkspaceEntry = useCallback(
    (relPath: string) => enqueueWrite(async () => {
      try {
        const nextTree = await deleteEntry(relPath);
        notifyProjectPath(rootRef.current, relPath, null);
        setTree(nextTree);
        const current = activeCanvasRef.current;
        if (current?.relPath === relPath || current?.relPath?.startsWith(relPath + '/')) {
          activeCanvasRef.current = null;
          setActiveCanvas(null);
          setLiveDocument(null);
          setLiveAssets({});
          setSaveStatus('saved');
          setView('home');
        }
        pushToast({ title: `Deleted ${basenameOf(relPath)}` });
      } catch (err) {
        pushToast({
          title: 'Delete failed',
          description: err instanceof Error ? err.message : String(err),
          variant: 'error',
        });
      }
    }),
    [enqueueWrite, pushToast],
  );

  const saveActiveCanvas = useCallback(
    async (document: NodalDocument, assets: NodalAssetMap) => {
      const current = activeCanvasRef.current;
      if (!current) return false;
      let saved = false;
      await enqueueWrite(async () => {
        if (activeCanvasRef.current !== current) return;
        setSaveStatus('saving');
        try {
          await saveCanvas(current.path, document, assets);
          if (activeCanvasRef.current !== current) return;
          saved = true;
          setSaveStatus('saved');
          void getWorkspaceTree()
            .then((nextTree) => { if (activeCanvasRef.current === current) setTree(nextTree); })
            .catch(() => {});
        } catch (err) {
          setSaveStatus('unsaved');
          pushToast({
            title: 'Save failed',
            description: err instanceof Error ? err.message : String(err),
            variant: 'error',
          });
        }
      });
      return saved;
    },
    [enqueueWrite, pushToast],
  );

  const exportActiveCanvas = useCallback(
    async (overrideDocument?: NodalDocument, overrideAssets?: NodalAssetMap) => {
      const current = activeCanvasRef.current;
      if (!current) return;
      const docToExport = overrideDocument ?? liveDocument ?? current.document;
      const assetsToExport = overrideAssets ?? liveAssets ?? current.assets;
      try {
        const res = await exportCanvasCopy(current.path, {
          document: docToExport,
          assets: assetsToExport,
        });
        if (!res) return;
        pushToast({
          title: `Exported ${basenameOf(res.exportedPath)}`,
          description: `${formatByteSize(res.byteSize)} binary .nodal package`,
          variant: 'success',
        });
      } catch (err) {
        pushToast({
          title: 'Export failed',
          description: err instanceof Error ? err.message : String(err),
          variant: 'error',
        });
      }
    },
    [liveAssets, liveDocument, pushToast],
  );

  const openNodalFileFromDisk = useCallback(async () => {
    try {
      const picked = await openNodalFileDialog();
      if (!picked) return;
      await openCanvasByPath(picked);
      pushToast({
        title: `Opened ${basenameOf(picked)}`,
        variant: 'success',
      });
    } catch (err) {
      pushToast({
        title: 'Could not open .nodal file',
        description: err instanceof Error ? err.message : String(err),
        variant: 'error',
      });
    }
  }, [openCanvasByPath, pushToast]);

  const importNodalFileToWorkspace = useCallback(
    async (targetFolderRelPath = '') => {
      try {
        const picked = await openNodalFileDialog();
        if (!picked) return;
        if ((await beforeLeave?.()) === false) return;
        const res = await importCanvasFile(picked, targetFolderRelPath);
        setTree(res.tree);
        if (targetFolderRelPath) expandFolder(targetFolderRelPath);
        setActiveCanvas(res.canvas);
        setLiveDocument(res.canvas.document);
        setLiveAssets(res.canvas.assets);
        setSaveStatus('saved');
        setView('canvas');
        pushToast({
          title: `Imported ${res.canvas.document.title}.nodal`,
          description: 'Added to your local workspace',
          variant: 'success',
        });
      } catch (err) {
        pushToast({
          title: 'Import failed',
          description: err instanceof Error ? err.message : String(err),
          variant: 'error',
        });
      }
    },
    [beforeLeave, expandFolder, pushToast],
  );

  const importDroppedNodalFile = useCallback(
    async (file: File | string, targetFolderRelPath = '') => {
      try {
        if ((await beforeLeave?.()) === false) return;
        const res = typeof file === 'string'
          ? await importCanvasFile(file, targetFolderRelPath)
          : await importNodalBinaryBytes(
              file.name,
              new Uint8Array(await file.arrayBuffer()),
              targetFolderRelPath,
            );
        setTree(res.tree);
        if (targetFolderRelPath) expandFolder(targetFolderRelPath);
        setActiveCanvas(res.canvas);
        setLiveDocument(res.canvas.document);
        setLiveAssets(res.canvas.assets);
        setSaveStatus('saved');
        setView('canvas');
        pushToast({
          title: `Imported ${res.canvas.document.title}.nodal`,
          variant: 'success',
        });
      } catch (err) {
        pushToast({
          title: 'Invalid .nodal file',
          description: err instanceof Error ? err.message : String(err),
          variant: 'error',
        });
      }
    },
    [beforeLeave, expandFolder, pushToast],
  );

  useEffect(() => {
    if (!isTauri || !navigator.userAgent.includes('Linux')) return;
    const unlisten = onDesktopDrop(importDroppedNodalFile, (title) => {
      pushToast({ title, variant: 'error' });
    });
    return () => { void unlisten.then(stop => stop()); };
  }, [importDroppedNodalFile, isTauri, pushToast]);

  const changeWorkspaceRoot = useCallback(
    async (customPath?: string) => {
      try {
        let nextPath = customPath;
        if (!nextPath) {
          const picked = await pickWorkspaceFolderDialog();
          if (!picked) return;
          nextPath = picked;
        }
        if ((await beforeLeave?.()) === false) return;
        const nextTree = await setWorkspaceRoot(nextPath);
        setTree(nextTree);
        setExpandedFolders(collectInitialExpandedFolders(nextTree.entries));
        setActiveCanvas(null);
        setLiveDocument(null);
        setLiveAssets({});
        setView('home');
        void refreshMcpOverview();
        pushToast({
          title: 'Workspace folder updated',
          description: nextTree.rootPath,
          variant: 'success',
        });
      } catch (err) {
        pushToast({
          title: 'Could not switch workspace',
          description: err instanceof Error ? err.message : String(err),
          variant: 'error',
        });
      }
    },
    [beforeLeave, pushToast, refreshMcpOverview],
  );

  const value: WorkspaceContextValue = {
    tree,
    loadingTree,
    view,
    activeCanvas,
    loadingCanvas,
    liveDocument,
    liveAssets,
    saveStatus,
    isTauri,
    theme,
    breathingVisuals,
    sidebarOpen,
    expandedFolders,
    homeSectionFocus,
    commandPaletteOpen,
    settingsOpen,
    settingsTab,
    shortcutsOpen,
    lightboxImage,
    toasts,
    pendingImportUrl,
    mcpOverview,
    mcpLoading,
    pinnedCanvasLinks,
    aiActiveSession,
    activeAiCanvasPaths,
    defaultGridVisible,
    defaultSnapEnabled,
    setDefaultGridVisible: handleSetDefaultGridVisible,
    setDefaultSnapEnabled: handleSetDefaultSnapEnabled,
    setBreathingVisuals,
    setTheme,
    toggleTheme,
    setSidebarOpen,
    toggleSidebar,
    toggleFolderExpanded,
    expandFolder,
    goHome,
    setCommandPaletteOpen,
    setSettingsOpen,
    setSettingsTab,
    openSettings,
    setShortcutsOpen,
    openLightbox,
    closeLightbox,
    pushToast,
    dismissToast,
    setLiveSnapshot,
    setDirty,
    consumePendingImportUrl,
    quickImportUrlFromHome,
    refreshMcpOverview,
    connectMcpClient,
    disconnectMcpClient,
    connectAllMcpClients,
    updateMcpSettings,
    pinActiveCanvasForClient,
    setAiSessionActivity,
    refreshTree,
    openCanvasByPath,
    createNewCanvas,
    createNewFolder,
    renameWorkspaceEntry,
    deleteWorkspaceEntry,
    moveWorkspaceEntry,
    saveActiveCanvas,
    exportActiveCanvas,
    openNodalFileFromDisk,
    importNodalFileToWorkspace,
    importDroppedNodalFile,
    changeWorkspaceRoot,
  };

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) {
    throw new Error('useWorkspace must be used inside <WorkspaceProvider>');
  }
  return ctx;
}
