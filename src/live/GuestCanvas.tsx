import { useEffect, useRef, useSyncExternalStore, type RefObject } from 'react';
import { Download, Maximize2, Minus, X, LogOut, MousePointer2 } from 'lucide-react';
import { CanvasWorkspace, type CanvasWorkspaceHandle } from '../components/canvas/CanvasWorkspace';
import { ImageLightbox } from '../components/shell/ImageLightbox';
import { ToastContainer } from '../components/shell/ToastContainer';
import { CustomCursor } from '../components/shell/CustomCursor';
import { useWorkspace } from '../state/workspaceStore';
import {
  exportCanvasCopy,
  windowStartDragging,
  windowMinimize,
  windowToggleMaximize,
  windowClose,
} from '../lib/ipc';
import { worldToScreen } from '../lib/canvasMath';
import type { ViewportState } from '../types/nodal';
import { colors, LiveControls, useLive, useRoomStatus } from './LiveSession';
import type { Room, Point } from './room';
import { smoothCursor } from './cursor';

export function PeerCursor({ room, view }: { room: Room; view: ViewportState }) {
  const peer = useSyncExternalStore(room.subscribe, () => room.get().peer);
  const el = useRef<HTMLDivElement>(null);
  const last = useRef<Point | null>(null);
  const viewport = useRef(view);
  viewport.current = view;
  const paint = (at: Point | null) => {
    last.current = at;
    if (!el.current) return;
    el.current.hidden = !at;
    if (at) {
      const { x, y } = worldToScreen(at, viewport.current);
      el.current.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
    }
  };
  useEffect(() => {
    const move = smoothCursor(paint);
    const stop = room.listenCursor(move);
    return () => {
      stop();
      move(null);
    };
  }, [room]);
  useEffect(() => paint(last.current), [view, peer]);
  if (!peer) return null;
  return (
    <div
      className="live-cursor"
      aria-hidden="true"
      ref={el}
      hidden
      style={{ color: colors[peer.color] }}
    >
      <MousePointer2 fill="currentColor" stroke="white" size={22} />
      <span style={{ background: colors[peer.color] }}>{peer.name}</span>
    </div>
  );
}

function GuestSaveStatus({ room }: { room: Room }) {
  const live = useLive()!;
  const status = useRoomStatus(room)!;
  const online = status.phase === 'live';
  return (
    <button
      className={'live-state' + (online ? '' : ' offline')}
      onClick={() => live.open('session')}
    >
      {online
        ? status.waitingForAck
          ? 'Syncing…'
          : 'Synced · Host saves'
        : status.phase === 'syncing' || status.phase === 'connecting'
          ? 'Connecting…'
          : 'Offline · Reconnect'}
    </button>
  );
}

export function GuestCanvas({
  room,
  canvasRef,
}: {
  room: Room;
  canvasRef: RefObject<CanvasWorkspaceHandle | null>;
}) {
  const { theme, openLightbox, pushToast } = useWorkspace();
  const live = useLive()!;
  const board = room.guestCanvas!;
  const exportCopy = async () => {
    const handle = canvasRef.current;
    if (!handle) return;
    await handle.saveIfDirty();
    const snap = handle.getSnapshot();
    try {
      const result = await exportCanvasCopy(board.path, {
        ...snap,
        document: {
          ...snap.document,
          title:
            snap.document.title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 100) + ' copy',
        },
      });
      if (result) pushToast({ title: 'Saved a local copy', variant: 'success' });
    } catch {
      pushToast({ title: 'Could not save a local copy', variant: 'error' });
    }
  };
  return (
    <div className="nodal-shell">
      <CustomCursor theme={theme} aiActive={false} />
      <div className="nodal-shell-main">
        <header
          className="live-guest-bar"
          data-tauri-drag-region
          onMouseDown={(e) => {
            if (e.button === 0 && !(e.target as HTMLElement).closest('button'))
              void windowStartDragging();
          }}
        >
          <button className="nodal-btn-ghost" onClick={() => live.open('leave')}>
            <LogOut size={14} />
            Leave
          </button>
          <strong title={board.document.title}>{board.document.title}</strong>
          <GuestSaveStatus room={room} />
          <button className="nodal-btn-ghost" onClick={exportCopy}>
            <Download size={14} />
            Export copy
          </button>
          <LiveControls />
          <button
            className="nodal-icon-btn"
            aria-label="Minimize"
            onClick={() => void windowMinimize()}
          >
            <Minus size={14} />
          </button>
          <button
            className="nodal-icon-btn"
            aria-label="Maximize"
            onClick={() => void windowToggleMaximize()}
          >
            <Maximize2 size={14} />
          </button>
          <button
            className="nodal-icon-btn"
            aria-label="Close window"
            onClick={() => void windowClose()}
          >
            <X size={15} />
          </button>
        </header>
        <main className="nodal-shell-content">
          <div className="nodal-view-frame">
            <CanvasWorkspace
              ref={canvasRef}
              canvas={board}
              theme={theme}
              room={room}
              onSave={async () => true}
              onOpenLightbox={openLightbox}
              onNotify={(toast) => {
                if (toast.title !== 'Canvas saved') pushToast(toast);
              }}
            />
          </div>
        </main>
      </div>
      <ImageLightbox />
      <ToastContainer />
    </div>
  );
}
