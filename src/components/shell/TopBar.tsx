import React, { useCallback, useEffect, useState } from 'react';
import {
  Download,
  HelpCircle,
  Maximize2,
  Minimize2,
  Minus,
  Moon,
  PanelLeftOpen,
  Plus,
  Search,
  Square,
  Sun,
  X,
} from 'lucide-react';
import {
  windowClose,
  windowIsFullscreen,
  windowIsMaximized,
  windowMinimize,
  windowStartDragging,
  windowToggleFullscreen,
  windowToggleMaximize,
} from '../../lib/ipc';
import { useWorkspace } from '../../state/workspaceStore';

export interface TopBarProps {
  zoomPercent: number;
  onResetZoom: () => void;
  onSaveNow: () => void;
  onExportCanvas: () => void;
  onQuickCreateCanvas: () => void;
}

function RestoreWindowIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path
        d="M3.5 3.5V2.25C3.5 1.84 3.84 1.5 4.25 1.5H9.75C10.16 1.5 10.5 1.84 10.5 2.25V7.75C10.5 8.16 10.16 8.5 9.75 8.5H8.5"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      <rect
        x="1.5"
        y="3.5"
        width="7"
        height="7"
        rx="1.1"
        stroke="currentColor"
        strokeWidth="1.2"
      />
    </svg>
  );
}

export function TopBar({
  zoomPercent,
  onResetZoom,
  onSaveNow,
  onExportCanvas,
  onQuickCreateCanvas,
}: TopBarProps) {
  const {
    view,
    activeCanvas,
    liveDocument,
    saveStatus,
    sidebarOpen,
    theme,
    toggleSidebar,
    toggleTheme,
    goHome,
    setCommandPaletteOpen,
    setShortcutsOpen,
  } = useWorkspace();

  const [isMaximized, setIsMaximized] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const syncWindowState = useCallback(async () => {
    try {
      const [max, full] = await Promise.all([
        windowIsMaximized(),
        windowIsFullscreen(),
      ]);
      setIsMaximized(max);
      setIsFullscreen(full);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void syncWindowState();
    const onResize = () => void syncWindowState();
    const onFsChange = () => void syncWindowState();
    window.addEventListener('resize', onResize);
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      window.removeEventListener('resize', onResize);
      document.removeEventListener('fullscreenchange', onFsChange);
    };
  }, [syncWindowState]);

  const handleToggleMaximize = useCallback(async () => {
    const next = await windowToggleMaximize();
    setIsMaximized(next);
  }, []);

  const handleToggleFullscreen = useCallback(async () => {
    const next = await windowToggleFullscreen();
    setIsFullscreen(next);
  }, []);

  const handleHeaderDoubleClick = (e: React.MouseEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).closest('button, input, a')) return;
    void handleToggleMaximize();
  };

  const handleHeaderMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    if (e.button !== 0 || e.detail > 1) return;
    if ((e.target as HTMLElement).closest('button, input, a')) return;
    void windowStartDragging();
  };

  const isMac =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform);

  const renderBreadcrumbs = () => {
    if (view !== 'canvas' || !activeCanvas) {
      return (
        <div className="nodal-breadcrumbs" data-tauri-drag-region>
          <span className="nodal-crumb-current" data-tauri-drag-region>
            Home
          </span>
        </div>
      );
    }

    const relPath = activeCanvas.relPath;
    const rawParts = relPath
      ? relPath.split('/').filter(Boolean)
      : [
          activeCanvas.path.replace(/\\/g, '/').split('/').pop() ||
            `${liveDocument?.title ?? activeCanvas.document.title}.nodal`,
        ];

    const folders = rawParts.slice(0, -1);
    const fileName =
      rawParts[rawParts.length - 1] ?? `${activeCanvas.document.title}.nodal`;

    return (
      <div className="nodal-breadcrumbs" aria-label="Canvas breadcrumb">
        {folders.length === 0 ? (
          <>
            <button
              type="button"
              className="nodal-crumb-btn"
              data-tauri-drag-region="false"
              onClick={() => goHome('overview')}
            >
              Workspace
            </button>
            <span className="nodal-crumb-sep">/</span>
          </>
        ) : (
          folders.map((folder, index) => (
            <React.Fragment key={`${folder}-${index}`}>
              <button
                type="button"
                className="nodal-crumb-btn"
                data-tauri-drag-region="false"
                onClick={() => goHome('overview')}
                title={folder}
              >
                {folder}
              </button>
              <span className="nodal-crumb-sep">/</span>
            </React.Fragment>
          ))
        )}
        <span className="nodal-crumb-current" title={fileName} data-tauri-drag-region>
          {fileName}
        </span>
      </div>
    );
  };

  const saveLabel =
    saveStatus === 'saving'
      ? 'Saving…'
      : saveStatus === 'unsaved'
        ? 'Unsaved'
        : 'Saved';

  return (
    <header
      className="nodal-topbar"
      data-tauri-drag-region
      onMouseDown={handleHeaderMouseDown}
      onDoubleClick={handleHeaderDoubleClick}
    >
      {/* Left: Expand toggle + Breadcrumbs + Breathing save status */}
      <div className="nodal-topbar-left" data-tauri-drag-region>
        {!sidebarOpen && (
          <button
            type="button"
            className="nodal-icon-btn"
            data-tauri-drag-region="false"
            onClick={toggleSidebar}
            title="Expand sidebar (Ctrl+B)"
            aria-label="Expand sidebar"
          >
            <PanelLeftOpen size={16} />
          </button>
        )}

        {renderBreadcrumbs()}

        {view === 'canvas' && activeCanvas && (
          <button
            type="button"
            className="nodal-save-pill"
            data-tauri-drag-region="false"
            onClick={onSaveNow}
            title={
              saveStatus === 'saved'
                ? 'All changes saved to .nodal (Ctrl+S)'
                : 'Click to save now (Ctrl+S)'
            }
          >
            <span
              className={`nodal-save-dot${
                saveStatus === 'saving'
                  ? ' nodal-save-dot--saving'
                  : saveStatus === 'unsaved'
                    ? ' nodal-save-dot--unsaved'
                    : ''
              }`}
            />
            <span>{saveLabel}</span>
          </button>
        )}
      </div>

      {/* Center: Quick Command Palette Pill */}
      <button
        type="button"
        className="nodal-cmdk-pill"
        data-tauri-drag-region="false"
        onClick={() => setCommandPaletteOpen(true)}
        aria-label="Open Command Palette"
      >
        <span className="nodal-cmdk-pill-left">
          <Search size={13} />
          <span>Jump to canvas, add node, or command...</span>
        </span>
        <kbd>{isMac ? '⌘ K' : 'Ctrl K'}</kbd>
      </button>

      {/* Right: Contextual controls + Theme + Shortcuts + Frameless Window Controls */}
      <div className="nodal-topbar-right" data-tauri-drag-region>
        {view === 'canvas' && activeCanvas ? (
          <>
            <button
              type="button"
              className="nodal-zoom-pill"
              data-tauri-drag-region="false"
              onClick={onResetZoom}
              title="Reset zoom to 100% (Ctrl+0)"
              aria-label={`Zoom ${zoomPercent}%, click to reset`}
            >
              {zoomPercent}%
            </button>
            <button
              type="button"
              className="nodal-btn-ghost"
              data-tauri-drag-region="false"
              onClick={onExportCanvas}
              title="Export portable .nodal file"
            >
              <Download size={13} />
              <span>Export</span>
            </button>
          </>
        ) : (
          <button
            type="button"
            className="nodal-btn-pill-primary nodal-btn-pill-primary--sm"
            data-tauri-drag-region="false"
            onClick={onQuickCreateCanvas}
          >
            <Plus size={13} />
            <span>New Canvas</span>
          </button>
        )}

        <button
          type="button"
          className="nodal-icon-btn"
          data-tauri-drag-region="false"
          onClick={toggleTheme}
          title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
          aria-label={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
        >
          {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
        </button>

        <button
          type="button"
          className="nodal-icon-btn"
          data-tauri-drag-region="false"
          onClick={() => setShortcutsOpen(true)}
          title="Keyboard shortcuts (?)"
          aria-label="Keyboard shortcuts"
        >
          <HelpCircle size={15} />
        </button>

        <span className="nodal-topbar-divider" aria-hidden="true" />

        {/* Native-Style Frameless Window Controls */}
        <div
          className="nodal-win-controls"
          role="group"
          aria-label="Window controls"
          data-tauri-drag-region="false"
        >
          <button
            type="button"
            className="nodal-win-btn"
            data-tauri-drag-region="false"
            onClick={() => void handleToggleFullscreen()}
            title={isFullscreen ? 'Exit Fullscreen (F11)' : 'Fullscreen (F11)'}
            aria-label={isFullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen'}
          >
            {isFullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>
          <button
            type="button"
            className="nodal-win-btn"
            data-tauri-drag-region="false"
            onClick={() => void windowMinimize()}
            title="Minimize window"
            aria-label="Minimize window"
          >
            <Minus size={14} />
          </button>
          <button
            type="button"
            className="nodal-win-btn"
            data-tauri-drag-region="false"
            onClick={() => void handleToggleMaximize()}
            title={isMaximized ? 'Restore window' : 'Maximize window'}
            aria-label={isMaximized ? 'Restore window' : 'Maximize window'}
          >
            {isMaximized ? <RestoreWindowIcon /> : <Square size={11} />}
          </button>
          <button
            type="button"
            className="nodal-win-btn nodal-win-btn--close"
            data-tauri-drag-region="false"
            onClick={() => void windowClose()}
            title="Close Nodal"
            aria-label="Close window"
          >
            <X size={14} />
          </button>
        </div>
      </div>
    </header>
  );
}
