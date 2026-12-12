import { InstallingUpdate } from './components/shell/UpdatePanel';
import { useAppUpdates, type AppUpdates } from './components/shell/useAppUpdates';
import { LiveProvider, useLive, useGuestView } from './live/LiveSession';
import { GuestCanvas } from './live/GuestCanvas';
import type { Room } from './live/room';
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

function NodalRoot({ canvasRef, updatesRef }: {
  canvasRef: RefObject<CanvasWorkspaceHandle | null>;
  updatesRef: RefObject<AppUpdates | null>;
}) {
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

  const room = useLive()?.room;
  const guestView = useGuestView(room);
  const updates = useAppUpdates(async () => {
    if (room) return 'session';
    try {
      if (loadingCanvas || (view === 'canvas' && !canvasRef.current)) return 'save';
      if ((await canvasRef.current?.saveIfDirty()) === false) return 'save';
    } catch {
      return 'save';
    }
  });
  updatesRef.current = updates;

  const isAiWorking =
    Boolean(aiActiveSession?.active) || Object.keys(activeAiCanvasPaths).length > 0;

  // When a URL was submitted via Home's Quick-Paste Hero Bar, trigger the
  // smart Creator/Post/Link importer directly post-commit once CanvasWorkspace
  // has mounted (no RAF cleanup cancellation race when clearing pendingImportUrl).
  useEffect(() => {
    if (guestView || view !== 'canvas' || !activeCanvas || !pendingImportUrl) return;
    const handle = canvasRef.current;
    if (!handle) return;
    const urlToImport = consumePendingImportUrl();
    if (!urlToImport) return;
    void handle.importUrlAtCenter(urlToImport);
  }, [activeCanvas, consumePendingImportUrl, pendingImportUrl, view, guestView]);

  if (guestView && room) return <GuestCanvas room={room} canvasRef={canvasRef} />;
  return (
    <>
      <CustomCursor theme={theme} aiActive={isAiWorking} />
      <AppShell canvasRef={canvasRef} updates={updates}>
        {view === 'canvas' && activeCanvas ? (
          <div
            key={`canvas:${activeCanvas.path}`}
            className="nodal-view-frame nodal-page-transition"
          >
            <CanvasWorkspace
              ref={canvasRef}
              canvas={activeCanvas}
              room={room?.host?.path === activeCanvas.path ? room : undefined}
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
      {updates.state.phase === 'installing' && <InstallingUpdate />}
    </>
  );
}

export function App() {
  const canvasRef = useRef<CanvasWorkspaceHandle | null>(null);
  const roomRef = useRef<Room | undefined>(undefined);
  const updatesRef = useRef<AppUpdates | null>(null);
  const beforeLeave = useCallback(() => canvasRef.current?.saveIfDirty(), []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let closing = false;
    const unlisten = getCurrentWindow().onCloseRequested(async (event) => {
      if (closing || updatesRef.current?.isInstalling()) return event.preventDefault();
      closing = true;
      try {
        if ((await beforeLeave()) === false) return event.preventDefault();
        const room = roomRef.current;
        if (room?.guestCanvas && room.get().waitingForAck) {
          event.preventDefault();
          window.dispatchEvent(new Event('nodal:confirm-leave'));
          return;
        }
        await room?.close();
        // Only a normal, saved close may install a previously verified update.
        await updatesRef.current?.install(false);
      } catch {
        event.preventDefault();
      } finally {
        closing = false;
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
      <LiveProvider canvasRef={canvasRef} roomRef={roomRef}>
        <NodalRoot canvasRef={canvasRef} updatesRef={updatesRef} />
      </LiveProvider>
    </WorkspaceProvider>
  );
}

export default App;
