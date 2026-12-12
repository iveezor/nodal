import React from 'react';
import {
  Grid3X3,
  Magnet,
  Maximize2,
  Minus,
  Plus,
  Redo2,
  Undo2,
} from 'lucide-react';

export interface CanvasDockProps {
  zoom: number;
  gridVisible: boolean;
  snapEnabled: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onOpenAddMenu: () => void;
  onToggleGrid: () => void;
  onToggleSnap: () => void;
  onFitToView: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
}

export const CanvasDock: React.FC<CanvasDockProps> = ({
  zoom,
  gridVisible,
  snapEnabled,
  canUndo,
  canRedo,
  onOpenAddMenu,
  onToggleGrid,
  onToggleSnap,
  onFitToView,
  onUndo,
  onRedo,
  onZoomIn,
  onZoomOut,
  onResetZoom,
}) => {
  const zoomPct = Math.round(zoom * 100);

  return (
    <div
      className="nodal-canvas-dock"
      role="toolbar"
      aria-label="Canvas controls"
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className="nodal-dock-primary-btn"
        title="Add Node (Shift+A or Right-Click)"
        onClick={onOpenAddMenu}
      >
        <Plus size={14} />
        Add Node
      </button>

      <div className="nodal-dock-sep" />

      <button
        type="button"
        className={`nodal-dock-btn ${gridVisible ? 'is-active' : ''}`}
        title={gridVisible ? 'Hide dot grid' : 'Show dot grid'}
        aria-pressed={gridVisible}
        onClick={onToggleGrid}
      >
        <Grid3X3 size={14} />
        <span>Grid</span>
      </button>

      <button
        type="button"
        className={`nodal-dock-btn ${snapEnabled ? 'is-active' : ''}`}
        title={snapEnabled ? 'Disable grid snap' : 'Enable grid snap'}
        aria-pressed={snapEnabled}
        onClick={onToggleSnap}
      >
        <Magnet size={14} />
      </button>

      <button
        type="button"
        className="nodal-dock-btn"
        title="Fit all nodes to view (F)"
        onClick={onFitToView}
      >
        <Maximize2 size={13} />
        <span>Fit</span>
      </button>

      <div className="nodal-dock-sep" />

      <button
        type="button"
        className="nodal-dock-btn"
        title="Undo (Ctrl+Z)"
        aria-label="Undo"
        disabled={!canUndo}
        onClick={onUndo}
      >
        <Undo2 size={14} />
      </button>

      <button
        type="button"
        className="nodal-dock-btn"
        title="Redo (Ctrl+Shift+Z)"
        aria-label="Redo"
        disabled={!canRedo}
        onClick={onRedo}
      >
        <Redo2 size={14} />
      </button>

      <div className="nodal-dock-sep" />

      <button
        type="button"
        className="nodal-dock-btn"
        title="Zoom out (Ctrl+-)"
        aria-label="Zoom out"
        onClick={onZoomOut}
      >
        <Minus size={13} />
      </button>

      <button
        type="button"
        className="nodal-dock-btn nodal-dock-zoom-btn"
        title="Reset zoom to 100% (Ctrl+0)"
        onClick={onResetZoom}
      >
        {zoomPct}%
      </button>

      <button
        type="button"
        className="nodal-dock-btn"
        title="Zoom in (Ctrl+=)"
        aria-label="Zoom in"
        onClick={onZoomIn}
      >
        <Plus size={13} />
      </button>
    </div>
  );
};
