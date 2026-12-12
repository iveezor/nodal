import { useCallback, useEffect, useRef, useState } from 'react';
import { Channel, invoke } from '@tauri-apps/api/core';
import { useWorkspace } from '../../state/workspaceStore';
import { version } from '../../../package.json';

export const APP_VERSION = version;
const CHECK = 'nodal-update-checks';
const QUIT = 'nodal-update-on-quit';
const FAILED = 'nodal-update-failed';
const HOUR = 60 * 60 * 1000;

type Offer = { version: string; ready: boolean };
type Phase =
  'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'installing' | 'error';
type Status = {
  phase: Phase;
  version?: string;
  progress?: number;
  error?: string;
  ready?: boolean;
};
function read(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* Keep in memory for this session. */
  }
}

const messages: Record<string, string> = {
  offline: 'Couldn’t reach the update service. Check your connection and retry.',
  invalid: 'Nodal couldn’t verify this update. Nothing was installed.',
  unsupported: 'Automatic installation requires an official Nodal desktop package.',
  storage: 'Couldn’t save the update. Check disk space and try again.',
  permission: 'Installation needs system approval. Retry when you’re ready.',
  missing: 'The download is missing. Check again to get a fresh copy.',
  busy: 'Another update is in progress. Try again shortly.',
  save: 'Save your canvas before restarting Nodal.',
  session: 'Return to Home before restarting so your live session can finish.',
  install: 'Installation didn’t finish. Close other copies of Nodal and retry.',
};

export function useAppUpdates(prepare?: () => Promise<'save' | 'session' | undefined>) {
  const { isTauri, pushToast } = useWorkspace();
  const [enabled, setEnabled] = useState(() => read(CHECK) !== 'off');
  const [onQuit, setOnQuit] = useState(() => read(QUIT) !== 'off');
  const [state, setState] = useState<Status>({ phase: 'idle' });
  const running = useRef(false);
  const installing = useRef(false);
  const notice = useRef('');
  const lastCheck = useRef(0);
  const prefs = useRef({ enabled, onQuit });
  prefs.current = { enabled, onQuit };
  const ready = useRef<string | null>(null);
  const failed = useRef(read(FAILED));

  const stage = useCallback(
    async (offer: Offer, automatic: boolean) => {
      const version = offer.version;
      if (!offer.ready) {
        setState({ phase: 'downloading', version, progress: 0 });
        const progress = new Channel<number>((value) =>
          setState((old) =>
            old.phase === 'downloading' && old.version === version
              ? { ...old, progress: value }
              : old,
          ),
        );
        await invoke('download_update', { version, progress });
      }
      ready.current = version;
      if (failed.current === version) {
        setState({ phase: 'error', version, ready: true, error: messages.install });
        return;
      }
      setState({ phase: 'ready', version });
      if (automatic && notice.current !== version && prefs.current.enabled) {
        notice.current = version;
        pushToast({
          title: 'Nodal ' + version + ' is ready',
          description: prefs.current.onQuit
            ? 'Installs when you quit. Open Updates to restart now.'
            : 'Open Updates to restart and install.',
        });
      }
    },
    [pushToast],
  );

  const check = useCallback(
    async (automatic = false) => {
      if (!isTauri || running.current || installing.current) return;
      running.current = true;
      lastCheck.current = Date.now();
      setState({ phase: 'checking' });
      let version: string | undefined;
      try {
        const offer = await invoke<Offer | null>('check_for_updates');
        ready.current = null;
        if (!offer) {
          setState({ phase: 'current' });
          return;
        }
        version = offer.version;
        if (!offer.ready && !prefs.current.enabled) {
          setState({ phase: 'available', version });
        } else await stage(offer, automatic);
      } catch (err) {
        const key = String(err);
        if (key === 'offline' && ready.current) {
          setState({ phase: 'ready', version: ready.current });
        } else {
          ready.current = null;
          setState({ phase: 'error', version, error: messages[key] ?? messages.offline });
        }
      } finally {
        running.current = false;
      }
    },
    [isTauri, stage],
  );

  useEffect(() => {
    if (!enabled || !isTauri) return;
    const due = () => {
      if (Date.now() - lastCheck.current >= HOUR) void check(true);
    };
    const start = window.setTimeout(due, 4000);
    const timer = window.setInterval(() => void check(true), HOUR);
    window.addEventListener('focus', due);
    return () => {
      window.clearTimeout(start);
      window.clearInterval(timer);
      window.removeEventListener('focus', due);
    };
  }, [check, enabled, isTauri]);

  async function download() {
    const version = state.version;
    if (!version || running.current || installing.current) return;
    running.current = true;
    try {
      await stage({ version, ready: false }, false);
    } catch (err) {
      setState({ phase: 'error', version, error: messages[String(err)] ?? messages.offline });
    } finally {
      running.current = false;
    }
  }

  async function install(restart = true) {
    const version = ready.current;
    if (!version || running.current || installing.current) return;
    if (!restart && (!prefs.current.enabled || !prefs.current.onQuit || failed.current === version))
      return;
    installing.current = true;
    try {
      if (restart) {
        const reason = await prepare?.();
        if (reason) throw reason;
      }
      setState({ phase: 'installing', version });
      // Clear an old failure before a successful Windows installer exits the process.
      write(FAILED, '');
      await invoke('install_update', { version, restart });
    } catch (err) {
      installing.current = false;
      const key = String(err);
      if (key !== 'save' && key !== 'session') {
        failed.current = version;
        write(FAILED, version);
      }
      if (key === 'invalid' || key === 'missing') ready.current = null;
      setState({
        phase: 'error',
        version,
        ready: !!ready.current,
        error: messages[key] ?? messages.install,
      });
    }
  }

  function setAutomatic(next: boolean) {
    setEnabled(next);
    prefs.current.enabled = next;
    write(CHECK, next ? 'on' : 'off');
    if (next) void check(true);
  }
  function setOnExit(next: boolean) {
    setOnQuit(next);
    prefs.current.onQuit = next;
    write(QUIT, next ? 'on' : 'off');
  }
  return {
    state,
    available: state.version ?? null,
    enabled,
    onQuit,
    setAutomatic,
    setOnExit,
    check,
    download,
    install,
    isInstalling: () => installing.current,
  };
}
export type AppUpdates = ReturnType<typeof useAppUpdates>;
