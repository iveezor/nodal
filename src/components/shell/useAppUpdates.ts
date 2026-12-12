import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { openExternalUrl } from '../../lib/ipc';
import { useWorkspace } from '../../state/workspaceStore';
import { version } from '../../../package.json';

export const APP_VERSION = version;
const PREF_KEY = 'nodal-update-checks';
const RELEASES = 'https://github.com/iveezor/nodal/releases';
const HOUR = 60 * 60 * 1000;

type CheckState = 'idle' | 'checking' | 'complete' | 'offline' | 'access';

export function useAppUpdates() {
  const { isTauri, pushToast } = useWorkspace();
  const [enabled, setEnabled] = useState(() => {
    try { return localStorage.getItem(PREF_KEY) !== 'off'; } catch { return true; }
  });
  const [status, setStatus] = useState<CheckState>('idle');
  const [available, setAvailable] = useState<string | null>(null);
  const lastNotification = useRef('');
  const inFlight = useRef(false);
  const lastCheck = useRef(0);

  const check = useCallback(async () => {
    if (!isTauri || inFlight.current) return;
    inFlight.current = true;
    lastCheck.current = Date.now();
    setStatus('checking');
    try {
      const latest = await invoke<string | null>('check_for_updates');
      setAvailable(latest);
      setStatus('complete');
      if (latest && lastNotification.current !== latest) {
        lastNotification.current = latest;
        pushToast({
          title: `Nodal ${latest} is available`,
          description: 'Open Settings → Updates to get the new version.',
        });
      }
    } catch (err) {
      setStatus(err === 'access' ? 'access' : 'offline');
    } finally {
      inFlight.current = false;
    }
  }, [isTauri, pushToast]);

  useEffect(() => {
    if (!enabled || !isTauri) return;
    const whenDue = () => {
      if (Date.now() - lastCheck.current >= HOUR) void check();
    };
    let interval: number | undefined;
    const startup = window.setTimeout(() => {
      whenDue();
      interval = window.setInterval(whenDue, HOUR);
    }, 4000);
    window.addEventListener('focus', whenDue);
    return () => {
      clearTimeout(startup);
      clearInterval(interval);
      window.removeEventListener('focus', whenDue);
    };
  }, [enabled, isTauri, check]);

  function setAutomatic(next: boolean) {
    setEnabled(next);
    try { localStorage.setItem(PREF_KEY, next ? 'on' : 'off'); } catch { /* Session only. */ }
  }

  async function openReleases() {
    const url = available ? `${RELEASES}/tag/v${available}` : RELEASES;
    try {
      await openExternalUrl(url);
    } catch {
      pushToast({ title: 'Could not open GitHub Releases', description: url, variant: 'error' });
    }
  }

  return { available, status, check, openReleases, enabled, setAutomatic };
}

export type AppUpdates = ReturnType<typeof useAppUpdates>;
