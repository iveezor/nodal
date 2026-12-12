import { useEffect, useRef } from 'react';
import { ArrowDownToLine, CircleCheck, CircleAlert, Loader2, RefreshCw } from 'lucide-react';
import { APP_VERSION, type AppUpdates } from './useAppUpdates';
import './updates.css';

export function UpdatePanel({ updates }: { updates: AppUpdates }) {
  const { state, enabled, onQuit } = updates;
  const { phase, version, progress } = state;
  const ready = phase === 'ready' || state.ready;
  const busy = ['checking', 'downloading', 'installing'].includes(phase);
  const download = phase === 'available';
  const Icon = busy
    ? Loader2
    : phase === 'error'
      ? CircleAlert
      : ready || phase === 'current'
        ? CircleCheck
        : ArrowDownToLine;
  const info = {
    idle: 'Check for a newer version of Nodal.',
    checking: 'Checking for updates…',
    current: 'You’re up to date.',
    downloading: progress === 100 ? 'Verifying signature…' : 'Downloading update…',
    installing: 'Installing update…',
    ready:
      enabled && onQuit
        ? 'Verified. Installs when you quit, or restart now.'
        : 'Verified. Restart to finish updating.',
    available: 'Download here to update Nodal.',
    error: state.error,
  }[phase];
  return (
    <div className="nodal-setting-row nodal-update-card">
      <span className="nodal-update-icon" aria-hidden="true">
        <Icon size={18} className={busy ? 'live-spin' : undefined} />
      </span>
      <div className="nodal-update-copy" role="status">
        <div className="nodal-setting-label">
          Nodal {APP_VERSION}
          {version && <span> → {version}</span>}
        </div>
        <div className="nodal-setting-desc">{info}</div>
        {phase === 'downloading' && (
          <progress value={progress || undefined} max={100} aria-label="Update download" />
        )}
      </div>
      {busy ? (
        phase === 'downloading' && <span>{progress ? progress + '%' : ''}</span>
      ) : ready ? (
        <button
          type="button"
          className="nodal-btn-pill-primary"
          onClick={() => void updates.install()}
        >
          <RefreshCw size={13} /> Update &amp; restart
        </button>
      ) : download ? (
        <button
          type="button"
          className="nodal-btn-pill-primary"
          onClick={() => void updates.download()}
        >
          Download update
        </button>
      ) : (
        <button type="button" className="nodal-btn-ghost" onClick={() => void updates.check()}>
          {phase === 'error' ? 'Retry' : 'Check now'}
        </button>
      )}
    </div>
  );
}

export function InstallingUpdate() {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="live-dialog nodal-update-wait"
      aria-label="Installing update"
      onCancel={(e) => e.preventDefault()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <Loader2 className="live-spin" size={24} />
      <h2>Updating Nodal</h2>
      <p role="status">Your work is saved. Approve the system prompt if one appears.</p>
    </dialog>
  );
}
