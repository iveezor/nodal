import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Archive, ArchiveRestore, ChevronLeft, ChevronRight, Folder, FolderInput,
  Folders, Pencil, Trash2, X,
} from 'lucide-react';
import { clampPopoverPosition } from '../../lib/canvasMath';
import { ARCHIVE_FOLDER, canMoveInto, folderPaths, isArchived } from '../../lib/workspacePaths';
import type { WorkspaceNode } from '../../types/nodal';

export interface MenuTarget {
  node: WorkspaceNode;
  row: HTMLElement;
  x: number;
  y: number;
  keyboard: boolean;
}

interface Props {
  target: MenuTarget;
  entries: WorkspaceNode[];
  onClose: () => void;
  onRename: () => void;
  onDelete: () => void;
  onMove: (folder: string) => void;
}

export function WorkspaceMenu({ target, entries, onClose, onRename, onDelete, onMove }: Props) {
  const menu = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<'actions' | 'move' | 'delete'>('actions');
  const { node, row } = target;
  const archived = isArchived(node.relPath);
  const destinations = page === 'move' ? ['', ...folderPaths(entries)] : [];

  useLayoutEffect(() => {
    const el = menu.current!;
    const point = clampPopoverPosition(target, { width: el.offsetWidth, height: el.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight }, 8);
    el.style.left = point.x + 'px';
    el.style.top = point.y + 'px';
    el.scrollTop = 0;
    const first = el.querySelector<HTMLButtonElement>('button:enabled');
    const focus = target.keyboard || page !== 'actions' ? first : el;
    focus?.focus({ preventScroll: true });
  }, [page, target]);

  useEffect(() => {
    const outside = (e: Event) => {
      if (!(e.target instanceof Node) || !menu.current?.contains(e.target)) onClose();
    };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('scroll', outside, true);
    window.addEventListener('resize', onClose);
    window.addEventListener('blur', onClose);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('scroll', outside, true);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('blur', onClose);
    };
  }, [onClose]);

  const run = (action?: () => void) => {
    onClose();
    row.focus({ preventScroll: true });
    action?.();
  };

  const handleKey = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Escape' || e.key === 'Tab') {
      if (e.key === 'Escape') e.preventDefault();
      run();
    } else if (e.key === 'ArrowLeft' && page !== 'actions') {
      setPage('actions');
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
      e.preventDefault();
      const items = Array.from(menu.current!.querySelectorAll<HTMLButtonElement>('button:enabled'));
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      const last = items.length - 1;
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? last :
        e.key === 'ArrowDown' ? (i + 1) % items.length : i <= 0 ? last : i - 1;
      items[next]?.focus();
    }
  };

  return createPortal(
    <div className="nodal-context-menu nodal-workspace-menu" ref={menu} tabIndex={-1}
      role="menu" aria-label={`Actions for ${node.name}`} onKeyDown={handleKey}>
      {page === 'actions' && <>
        <div className="nodal-workspace-menu-name" title={node.relPath}>{node.name}</div>
        <button type="button" role="menuitem" className="nodal-context-item" onClick={() => run(onRename)}>
          <Pencil size={14} /><span className="nodal-context-item-label">Rename</span><kbd aria-hidden="true">F2</kbd>
        </button>
        <button type="button" role="menuitem" className="nodal-context-item"
          onClick={() => setPage('move')} onKeyDown={e => { if (e.key === 'ArrowRight') setPage('move'); }}>
          <FolderInput size={14} /><span className="nodal-context-item-label">Move to</span><ChevronRight size={13} />
        </button>
        {node.relPath !== ARCHIVE_FOLDER && (
          <button type="button" role="menuitem" className="nodal-context-item"
            title={archived ? 'Restore to workspace root' : 'Move into the Archive folder'}
            onClick={() => run(() => onMove(archived ? '' : ARCHIVE_FOLDER))}>
            {archived ? <><ArchiveRestore size={14} />Restore</> : <><Archive size={14} />Archive</>}
          </button>
        )}
        <div className="nodal-context-divider" role="separator" />
        <button type="button" role="menuitem" className="nodal-context-item is-danger" onClick={() => setPage('delete')}>
          <Trash2 size={14} />Delete
        </button>
      </>}
      {page === 'move' && <>
        <button type="button" role="menuitem" className="nodal-context-item" onClick={() => setPage('actions')}>
          <ChevronLeft size={14} />Move to
        </button>
        <div className="nodal-context-divider" role="separator" />
        {destinations.map(path => (
          <button key={path} type="button" role="menuitem" className="nodal-context-item"
            title={path || 'Workspace'} disabled={!canMoveInto(node.relPath, path)}
            onClick={() => run(() => onMove(path))}>
            {path ? <Folder size={14} /> : <Folders size={14} />}
            <span className="nodal-context-item-label">{path || 'Workspace'}</span>
          </button>
        ))}
        {destinations.length === 1 && <p>Create a folder in the sidebar to move this canvas.</p>}
      </>}
      {page === 'delete' && <>
        <p>Permanently delete <strong>{node.name}</strong>{node.kind === 'folder' ? ' and everything inside it' : ''}?</p>
        <button type="button" role="menuitem" className="nodal-context-item" onClick={() => run()}>
          <X size={14} />Cancel
        </button>
        <button type="button" role="menuitem" className="nodal-context-item is-danger" onClick={() => run(onDelete)}>
          <Trash2 size={14} />Delete {node.kind === 'folder' ? 'folder' : 'canvas'}
        </button>
      </>}
    </div>,
    document.body,
  );
}
