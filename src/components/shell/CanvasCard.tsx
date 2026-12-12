import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUpRight, Copy, Ellipsis, Folder, Pencil, Trash2 } from 'lucide-react';
import { useWorkspace } from '../../state/workspaceStore';
import type { RecentFileEntry } from '../../types/nodal';
import { CanvasPreview } from './CanvasPreview';
import { NodalFileIcon } from './NodalLogo';
import './CanvasCard.css';

function relativeTime(iso: string) {
  const date = new Date(iso);
  const minutes = Math.floor((Date.now() - date.getTime()) / 60000);
  if (!Number.isFinite(minutes)) return '';
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  if (minutes < 2880) return 'Yesterday';
  if (minutes < 10080) return `${Math.floor(minutes / 1440)}d ago`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

type Panel = 'menu' | 'rename' | 'delete' | null;

export function CanvasCard({ entry }: { entry: RecentFileEntry }) {
  const {
    activeCanvas, saveStatus, openCanvasByPath, renameWorkspaceEntry,
    deleteWorkspaceEntry, pushToast, isTauri,
  } = useWorkspace();
  const id = useId();
  const card = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const openAtEnd = useRef(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [draft, setDraft] = useState('');
  const title = entry.name.replace(/\.nodal$/i, '') || entry.name;
  const newName = draft.trim().replace(/\.nodal$/i, '').trim();
  const time = relativeTime(entry.updatedAt);
  const editing = panel === 'rename' || panel === 'delete';
  const protectedFile = activeCanvas?.path === entry.absPath && saveStatus !== 'saved';
  const disabledReason = protectedFile ? 'Save this canvas before changing its file.' : undefined;

  function dismiss() {
    restoreFocus.current = true;
    setPanel(null);
  }

  useLayoutEffect(() => {
    if (!panel) {
      if (restoreFocus.current) trigger.current?.focus({ preventScroll: true });
      restoreFocus.current = false;
      return;
    }
    if (panel === 'menu') {
      const items = card.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:enabled');
      if (items?.length) items[openAtEnd.current ? items.length - 1 : 0].focus();
      openAtEnd.current = false;
    }
    if (panel === 'rename') {
      nameInput.current?.focus();
      nameInput.current?.select();
    }
    if (panel === 'delete') cancel.current?.focus();

    function outside(event: PointerEvent) {
      if (!card.current?.contains(event.target as Node)) setPanel(null);
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [panel]);

  async function copyPath() {
    dismiss();
    try {
      await navigator.clipboard.writeText(isTauri ? entry.absPath : entry.relPath || entry.absPath);
      pushToast({ title: 'Canvas path copied', variant: 'success' });
    } catch {
      pushToast({ title: 'Could not copy the canvas path', variant: 'error' });
    }
  }

  function submit() {
    if (!entry.relPath || protectedFile) return;
    if (panel === 'delete') {
      void deleteWorkspaceEntry(entry.relPath);
    } else if (panel === 'rename') {
      if (!newName || /^\.{1,2}$/.test(newName) || /[<>:"/\\|?*]/.test(newName)) {
        nameInput.current?.setCustomValidity('Enter a file name without path separators or special characters.');
        nameInput.current?.reportValidity();
        return;
      }
      if (newName !== title) void renameWorkspaceEntry(entry.relPath, newName);
    }
    dismiss();
  }

  return (
    <article
      ref={card}
      className="nodal-canvas-card"
      onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setPanel(null);
      }}
      onKeyDown={event => {
        if (panel && event.key === 'Escape') {
          event.preventDefault();
          dismiss();
        }
      }}
    >
      <button
        type="button"
        className="nodal-card-open"
        aria-label={`Open ${entry.name}`}
        aria-describedby={`${id}-meta`}
        aria-hidden={editing || undefined}
        tabIndex={editing ? -1 : 0}
        onClick={() => void openCanvasByPath(entry.absPath)}
      >
        <span className="nodal-canvas-card-preview" aria-hidden="true">
          <CanvasPreview entry={entry} />
        </span>
        <span className="nodal-card-body">
          <span className="nodal-card-name">
            <NodalFileIcon size={15} active />
            <span title={title}>{title}</span>
          </span>
          <span className="nodal-card-meta" id={`${id}-meta`}>
            <Folder size={12} aria-hidden="true" />
            <span className="nodal-card-folder" title={entry.folderLabel}>{entry.folderLabel}</span>
            <span>{entry.nodeCount} {entry.nodeCount === 1 ? 'node' : 'nodes'}</span>
            {time && <time dateTime={entry.updatedAt} title={new Date(entry.updatedAt).toLocaleString()}>{time}</time>}
          </span>
        </span>
      </button>
      <button
        ref={trigger}
        type="button"
        className="nodal-card-more"
        title={panel ? undefined : 'Canvas actions'}
        aria-label={`Actions for ${entry.name}`}
        aria-expanded={panel === 'menu'}
        aria-haspopup="menu"
        aria-controls={panel === 'menu' ? id : undefined}
        tabIndex={editing ? -1 : 0}
        aria-hidden={editing || undefined}
        onClick={() => setPanel(panel === 'menu' ? null : 'menu')}
        onKeyDown={event => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            openAtEnd.current = event.key === 'ArrowUp';
            setPanel('menu');
          }
        }}
      >
        <Ellipsis size={18} />
      </button>

      {panel === 'menu' && (
        <div
          role="menu"
          id={id}
          aria-label={`Actions for ${entry.name}`}
          className="nodal-card-menu"
          onKeyDown={event => {
            if (event.key === 'Tab') {
              dismiss();
              return;
            }
            const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'));
            const index = items.indexOf(event.target as HTMLButtonElement);
            const positions: Record<string, number> = {
              ArrowDown: (index + 1) % items.length,
              ArrowUp: (index + items.length - 1) % items.length,
              Home: 0,
              End: items.length - 1,
            };
            const target = items[positions[event.key]];
            if (!target) return;
            event.preventDefault();
            target.focus();
          }}
        >
          <button type="button" role="menuitem" tabIndex={-1} onClick={() => {
            dismiss();
            void openCanvasByPath(entry.absPath);
          }}>
            <ArrowUpRight size={15} /> Open canvas
          </button>
          <button type="button" role="menuitem" tabIndex={-1} onClick={copyPath}>
            <Copy size={14} /> Copy path
          </button>
          {entry.relPath && (
            <>
              <button
                type="button" role="menuitem" tabIndex={-1}
                disabled={protectedFile} title={disabledReason}
                onClick={() => {
                  setDraft(title);
                  setPanel('rename');
                }}
              >
                <Pencil size={14} /> Rename…
              </button>
              <button
                type="button" role="menuitem" tabIndex={-1}
                disabled={protectedFile} title={disabledReason}
                className="nodal-card-danger" onClick={() => setPanel('delete')}
              >
                <Trash2 size={14} /> Delete…
              </button>
            </>
          )}
        </div>
      )}

      {editing && (
        <form
          role="dialog"
          className="nodal-card-confirm"
          aria-labelledby={`${id}-heading`}
          onSubmit={event => {
            event.preventDefault();
            submit();
          }}
        >
          <strong id={`${id}-heading`}>{panel === 'rename' ? 'Rename canvas' : 'Delete canvas?'}</strong>
          {panel === 'rename' ? (
            <input
              ref={nameInput}
              aria-label="Canvas name"
              required
              value={draft}
              onChange={event => {
                event.target.setCustomValidity('');
                setDraft(event.target.value);
              }}
            />
          ) : (
            <p>This permanently deletes <b>{entry.relPath}</b> from your workspace.</p>
          )}
          <div>
            <button ref={cancel} type="button" className="nodal-btn-ghost" onClick={dismiss}>Cancel</button>
            <button
              type="submit"
              disabled={protectedFile || (panel === 'rename' && !newName)}
              className={panel === 'delete' ? 'nodal-btn-ghost nodal-card-danger' : 'nodal-btn-ghost'}
            >
              {panel === 'delete' ? 'Delete file' : 'Rename'}
            </button>
          </div>
        </form>
      )}
    </article>
  );
}
