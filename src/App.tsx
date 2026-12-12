import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isTauriRuntime } from './lib/ipc';
import { Loader2 } from 'lucide-react';
import {
  CanvasWorkspace,
  type CanvasWorkspaceHandle,
} from './components/canvas/CanvasWorkspace';
import { AppShell } from './components/shell/AppShell';
import { CustomCursor } from './components/shell/CustomCursor';
import { HomeView } from './components/shell/HomeView';
import { WorkspaceProvider, useWorkspace } from './state/workspaceStore';

function NodalRoot({ canvasRef }: { canvasRef: RefObject<CanvasWorkspaceHandle | null> }) {
  const {
    view,
    activeCanvas,
    loadingCanvas,
    theme,
    pendingImportUrl,
    consumePendingImportUrl,
    saveActiveCanvas,
    setLiveSnapshot,
    setDirty,
    openLightbox,
    pushToast,
    mcpOverview,
    pinnedCanvasLinks,
    pinActiveCanvasForClient,
    openSettings,
    aiActiveSession,
    activeAiCanvasPaths,
    setAiSessionActivity,
  } = useWorkspace();


  const isAiWorking =
    Boolean(aiActiveSession?.active) || Object.keys(activeAiCanvasPaths).length > 0;

  // When a URL was submitted via Home's Quick-Paste Hero Bar, trigger the
  // smart Creator/Post/Link importer directly post-commit once CanvasWorkspace
  // has mounted (no RAF cleanup cancellation race when clearing pendingImportUrl).
  useEffect(() => {
    if (view !== 'canvas' || !activeCanvas || !pendingImportUrl) return;
    const handle = canvasRef.current;
    if (!handle) return;
    const urlToImport = consumePendingImportUrl();
    if (!urlToImport) return;
    void handle.importUrlAtCenter(urlToImport);
  }, [activeCanvas, consumePendingImportUrl, pendingImportUrl, view]);

  return (
    <>
      <CustomCursor theme={theme} aiActive={isAiWorking} />
      <AppShell canvasRef={canvasRef}>
        {view === 'canvas' && activeCanvas ? (
          <div
            key={`canvas:${activeCanvas.path}`}
            className="nodal-view-frame nodal-page-transition"
          >
            <CanvasWorkspace
              ref={canvasRef}
              canvas={activeCanvas}
              theme={theme}
              onSave={saveActiveCanvas}
              onDocumentChange={setLiveSnapshot}
              onDirtyChange={setDirty}
              onOpenLightbox={openLightbox}
              onNotify={pushToast}
              mcpClients={mcpOverview?.clients ?? []}
              pinnedLinks={pinnedCanvasLinks}
              onPinCanvas={pinActiveCanvasForClient}
              onOpenMcpSettings={() => openSettings('mcp')}
              aiActiveSession={aiActiveSession}
              onAiSessionChange={setAiSessionActivity}
            />
          </div>
        ) : loadingCanvas ? (
          <div className="nodal-loading-center">
            <Loader2 size={20} className="nodal-spin" />
            <span>Opening .nodal canvas…</span>
          </div>
        ) : (
          <div key="home" className="nodal-view-frame">
            <HomeView />
          </div>
        )}
      </AppShell>
    </>
  );
}

export function App() {
  const canvasRef = useRef<CanvasWorkspaceHandle | null>(null);
  const beforeLeave = useCallback(() => canvasRef.current?.saveIfDirty(), []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const unlisten = getCurrentWindow().onCloseRequested(async (event) => {
      try {
        if ((await beforeLeave()) === false) event.preventDefault();
      } catch {
        event.preventDefault();
      }
    });
    return () => { void unlisten.then(stop => stop()); };
  }, [beforeLeave]);

  useEffect(() => {
    // Cancel the webview default even where controls stop propagation. Custom
    // React menus still receive the event in the sidebar and on the canvas.
    const preventWebviewMenu = (event: MouseEvent) => event.preventDefault();
    window.addEventListener('contextmenu', preventWebviewMenu, true);
    return () => window.removeEventListener('contextmenu', preventWebviewMenu, true);
  }, []);

  return (
    <WorkspaceProvider beforeLeave={beforeLeave}>
      <NodalRoot canvasRef={canvasRef} />
    </WorkspaceProvider>
  );
}

export default App;
