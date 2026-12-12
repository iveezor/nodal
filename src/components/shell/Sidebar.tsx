import { FriendsNav } from '../../live/FriendsPanel';
import { APP_VERSION } from './useAppUpdates';
import React, { useState } from 'react';
import {
  Clock,
  FolderOpen,
  FolderPlus,
  Home,
  Moon,
  PanelLeftClose,
  Plus,
  Search,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import { windowStartDragging, windowToggleMaximize } from '../../lib/ipc';
import { useWorkspace } from '../../state/workspaceStore';
import { FolderTree, type PendingTreeCreate } from './FolderTree';
import { NodalBrandIcon } from './NodalLogo';

export function Sidebar({ availableUpdate }: { availableUpdate?: string | null }) {
  const {
    tree,
    view,
    homeSectionFocus,
    activeCanvas,
    activeAiCanvasPaths,
    pinnedCanvasLinks,
    sidebarOpen,
    isTauri,
    expandedFolders,
    theme,
    toggleSidebar,
    toggleFolderExpanded,
    expandFolder,
    goHome,
    setTheme,
    openSettings,
    openCanvasByPath,
    createNewCanvas,
    createNewFolder,
    renameWorkspaceEntry,
    deleteWorkspaceEntry,
    moveWorkspaceEntry,
    openNodalFileFromDisk,
    importDroppedNodalFile,
  } = useWorkspace();

  const [filterQuery, setFilterQuery] = useState('');
  const [pendingCreate, setPendingCreate] = useState<PendingTreeCreate | null>(null);

  const handleStartCreate = (parentRelPath: string, kind: 'folder' | 'file') => {
    if (parentRelPath) {
      expandFolder(parentRelPath);
    }
    setPendingCreate({ parentRelPath, kind });
  };

  const handleSidebarDropFile = (e: React.DragEvent) => {
    const files = Array.from(e.dataTransfer.files ?? []);
    const nodalFile = files.find((f) => f.name.toLowerCase().endsWith('.nodal'));
    if (!nodalFile) return;
    e.preventDefault();
    e.stopPropagation();
    void importDroppedNodalFile(nodalFile);
  };

  return (
    <div
      className={`nodal-sidebar-slot${sidebarOpen ? '' : ' nodal-sidebar-slot--collapsed'}`}
      id="nodal-workspace-sidebar"
      inert={!sidebarOpen}
    >
      <aside
        className="nodal-sidebar"
        onDragOver={(e) => {
          if (Array.from(e.dataTransfer.types).includes('Files')) {
            e.preventDefault();
          }
        }}
        onDrop={handleSidebarDropFile}
      >
        {/* Header (frameless drag region) */}
        <div
          className="nodal-sidebar-header"
          data-tauri-drag-region
          onMouseDown={(e) => {
            if (e.button === 0 && e.detail === 1 && !(e.target as HTMLElement).closest('button')) {
              void windowStartDragging();
            }
          }}
          onDoubleClick={(e) => {
            if (!(e.target as HTMLElement).closest('button')) {
              void windowToggleMaximize();
            }
          }}
        >
          <button
            type="button"
            className="nodal-brand-btn"
            data-tauri-drag-region="false"
            onClick={() => goHome('overview')}
            title="Go to Home"
          >
            <NodalBrandIcon size={24} />
            <span className="nodal-brand-wordmark">Nodal</span>
          </button>
          {isTauri ? (
            <button
              type="button"
              className="nodal-version-pill"
              data-available={Boolean(availableUpdate)}
              data-tauri-drag-region="false"
              onClick={() => openSettings('updates')}
              title={availableUpdate ? `Nodal ${availableUpdate} is available` : 'Check for updates'}
            >
              {availableUpdate ? 'Update ↑' : `v${APP_VERSION}`}
            </button>
          ) : <span className="nodal-version-pill">v{APP_VERSION}</span>}

          <button
            type="button"
            className="nodal-icon-btn"
            data-tauri-drag-region="false"
            onClick={toggleSidebar}
            title="Collapse sidebar (Ctrl+B)"
            aria-label="Collapse sidebar"
            aria-controls="nodal-workspace-sidebar"
            aria-expanded={sidebarOpen}
          >
            <PanelLeftClose size={16} />
          </button>
        </div>

        {/* Quick Search Filter */}
        <div className="nodal-sidebar-search-wrap">
          <div className="nodal-sidebar-search">
            <Search size={13} className="nodal-sidebar-search-icon" />
            <input
              type="text"
              className="nodal-sidebar-search-input"
              placeholder="Filter canvases..."
              aria-label="Filter canvases"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
            />
            {filterQuery && (
              <button
                type="button"
                className="nodal-icon-btn nodal-icon-btn--sm"
                onClick={() => setFilterQuery('')}
                aria-label="Clear filter"
              >
                <X size={12} />
              </button>
            )}
          </div>
        </div>

        {/* Primary Navigation */}
        <nav className="nodal-sidebar-nav" aria-label="Primary navigation">
          <button
            type="button"
            className={`nodal-nav-row${
              view === 'home' && homeSectionFocus === 'overview' ? ' nodal-nav-row--active' : ''
            }`}
            onClick={() => goHome('overview')}
          >
            <Home size={15} />
            <span>Home</span>
          </button>
          <button
            type="button"
            className={`nodal-nav-row${
              view === 'home' && homeSectionFocus === 'recent' ? ' nodal-nav-row--active' : ''
            }`}
            onClick={() => goHome('recent')}
          >
            <Clock size={15} />
            <span>Recent Canvases</span>
          </button>
          <FriendsNav />
        </nav>

        {/* Workspace Hierarchy Header */}
        <div className="nodal-sidebar-section-bar">
          <span className="nodal-section-overline">Workspace</span>
          <div className="nodal-sidebar-section-actions">
            <button
              type="button"
              className="nodal-icon-btn nodal-icon-btn--sm"
              title="New folder"
              aria-label="New folder"
              onClick={() => handleStartCreate('', 'folder')}
            >
              <FolderPlus size={14} />
            </button>
            <button
              type="button"
              className="nodal-icon-btn nodal-icon-btn--sm"
              title="New .nodal canvas"
              aria-label="New canvas"
              onClick={() => handleStartCreate('', 'file')}
            >
              <Plus size={14} />
            </button>
          </div>
        </div>

        {/* Nested Folder & .nodal File Tree */}
        <div className="nodal-sidebar-tree-scroll">
          <FolderTree
            entries={tree?.entries ?? []}
            filterQuery={filterQuery}
            activeCanvasPath={view === 'canvas' ? (activeCanvas?.path ?? null) : null}
            activeAiCanvasPaths={activeAiCanvasPaths}
            pinnedCanvasLinks={pinnedCanvasLinks}
            expandedFolders={expandedFolders}
            pendingCreate={pendingCreate}
            onClearPendingCreate={() => setPendingCreate(null)}
            onStartCreate={handleStartCreate}
            onToggleFolder={toggleFolderExpanded}
            onOpenCanvas={(path) => {
              void openCanvasByPath(path);
            }}
            onCreateFolder={createNewFolder}
            onCreateCanvas={async (parentRelPath, name) => {
              await createNewCanvas(parentRelPath, name, 'blank');
            }}
            onRenameEntry={renameWorkspaceEntry}
            onDeleteEntry={deleteWorkspaceEntry}
            onMoveEntry={moveWorkspaceEntry}
          />
        </div>

        {/* Footer */}
        <div className="nodal-sidebar-footer">
          <button
            type="button"
            className="nodal-open-file-btn"
            onClick={() => void openNodalFileFromDisk()}
          >
            <FolderOpen size={14} />
            <span>Open .nodal File...</span>
          </button>

          <div className="nodal-sidebar-footer-row">
            <div className="nodal-theme-segmented" role="group" aria-label="Color theme">
              <button
                type="button"
                className={`nodal-theme-seg-btn${
                  theme === 'light' ? ' nodal-theme-seg-btn--active' : ''
                }`}
                onClick={() => setTheme('light')}
                aria-pressed={theme === 'light'}
              >
                <Sun size={12} />
                <span>Light</span>
              </button>
              <button
                type="button"
                className={`nodal-theme-seg-btn${
                  theme === 'dark' ? ' nodal-theme-seg-btn--active' : ''
                }`}
                onClick={() => setTheme('dark')}
                aria-pressed={theme === 'dark'}
              >
                <Moon size={12} />
                <span>Dark</span>
              </button>
            </div>

            <button
              type="button"
              className="nodal-icon-btn"
              title="Settings"
              aria-label="Open settings"
              onClick={() => openSettings('appearance')}
            >
              <Settings size={15} />
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
}
