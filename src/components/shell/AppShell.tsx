import React, { useCallback, useEffect } from 'react';
import { Loader2 } from 'lucide-react';
import { windowToggleFullscreen } from '../../lib/ipc';
import { useWorkspace } from '../../state/workspaceStore';
import type { CanvasWorkspaceHandle } from '../canvas/CanvasWorkspace';
import { CommandPalette } from './CommandPalette';
import { ImageLightbox } from './ImageLightbox';
import { SettingsModal } from './SettingsModal';
import { ShortcutsModal } from './ShortcutsModal';
import { Sidebar } from './Sidebar';
import { ToastContainer } from './ToastContainer';
import { TopBar } from './TopBar';

export interface AppShellProps {
  canvasRef: React.RefObject<CanvasWorkspaceHandle | null>;
  children: React.ReactNode;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

export function AppShell({ canvasRef, children }: AppShellProps) {
  const {
    view,
    activeCanvas,
    liveDocument,
    loadingTree,
    commandPaletteOpen,
    settingsOpen,
    shortcutsOpen,
    lightboxImage,
    setCommandPaletteOpen,
    setShortcutsOpen,
    toggleSidebar,
    createNewCanvas,
    exportActiveCanvas,
    pushToast,
  } = useWorkspace();

  const handleSaveNow = useCallback(() => {
    if (view === 'canvas' && canvasRef.current) {
      void canvasRef.current.saveNow().then(() => {
        pushToast({ title: 'Canvas saved', variant: 'success' });
      });
    }
  }, [canvasRef, pushToast, view]);

  const handleExportCanvas = useCallback(() => {
    const snap = canvasRef.current?.getSnapshot();
    void exportActiveCanvas(snap?.document, snap?.assets);
  }, [canvasRef, exportActiveCanvas]);

  const handleQuickCreateCanvas = useCallback(() => {
    void createNewCanvas('', 'Untitled Canvas', 'blank');
  }, [createNewCanvas]);

  // Global shell keyboard shortcuts (Ctrl+K, Ctrl+B, Ctrl+S, ?)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();

      // Toggle Fullscreen on F11
      if (e.key === 'F11') {
        e.preventDefault();
        void windowToggleFullscreen();
        return;
      }

      // Command Palette: Ctrl+K / Cmd+K
      if (mod && key === 'k') {
        e.preventDefault();
        setCommandPaletteOpen(!commandPaletteOpen);
        return;
      }

      // Toggle Sidebar: Ctrl+B / Cmd+B
      if (mod && key === 'b' && !isEditableElement(e.target)) {
        e.preventDefault();
        toggleSidebar();
        return;
      }

      // Prevent browser Save Webpage dialog when not on canvas (CanvasWorkspace handles Ctrl+S)
      if (mod && key === 's' && view !== 'canvas') {
        e.preventDefault();
        return;
      }

      // Keyboard Shortcuts modal on `?` when not typing and no dialog open
      if (
        e.key === '?' &&
        !mod &&
        !e.altKey &&
        !isEditableElement(e.target) &&
        !commandPaletteOpen &&
        !settingsOpen &&
        !lightboxImage
      ) {
        e.preventDefault();
        setShortcutsOpen(!shortcutsOpen);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    canvasRef,
    commandPaletteOpen,
    lightboxImage,
    setCommandPaletteOpen,
    setShortcutsOpen,
    settingsOpen,
    shortcutsOpen,
    toggleSidebar,
    view,
  ]);

  const zoomPercent = Math.round(
    (liveDocument?.viewport.zoom ?? activeCanvas?.document.viewport.zoom ?? 1) * 100,
  );

  return (
    <div className="nodal-shell">
      <Sidebar />

      <div className="nodal-shell-main">
        <TopBar
          zoomPercent={zoomPercent}
          onResetZoom={() => canvasRef.current?.resetZoom()}
          onSaveNow={handleSaveNow}
          onExportCanvas={handleExportCanvas}
          onQuickCreateCanvas={handleQuickCreateCanvas}
        />

        <main className="nodal-shell-content">
          {loadingTree ? (
            <div className="nodal-loading-center">
              <Loader2 size={20} className="nodal-spin" />
              <span>Loading Nodal workspace…</span>
            </div>
          ) : (
            children
          )}
        </main>
      </div>

      {/* Global Overlays */}
      <CommandPalette
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        onAddNode={(type) => canvasRef.current?.addNodeAtCenter(type)}
        onFocusNode={(nodeId) => canvasRef.current?.focusNode(nodeId)}
        onFitToView={() => canvasRef.current?.fitToView()}
        onResetZoom={() => canvasRef.current?.resetZoom()}
        onToggleGrid={() => canvasRef.current?.toggleGrid()}
        onToggleSnap={() => canvasRef.current?.toggleSnap()}
        onUndo={() => canvasRef.current?.undo()}
        onRedo={() => canvasRef.current?.redo()}
        onSaveCanvas={handleSaveNow}
        onExportCanvas={handleExportCanvas}
      />
      <SettingsModal />
      <ShortcutsModal />
      <ImageLightbox />
      <ToastContainer />
    </div>
  );
}
