import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppUpdates } from '../useAppUpdates';

const { invoke, pushToast, openExternalUrl } = vi.hoisted(() => ({
  invoke: vi.fn(), pushToast: vi.fn(), openExternalUrl: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('../../../lib/ipc', () => ({ openExternalUrl }));
vi.mock('../../../state/workspaceStore', () => ({ useWorkspace: () => ({ isTauri: true, pushToast }) }));

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe('App updates', () => {
  it('checks on launch and hourly, announces once and only opens GitHub on request', async () => {
    invoke.mockResolvedValue('0.3.9');
    const { result } = renderHook(() => useAppUpdates());
    await act(() => vi.advanceTimersByTimeAsync(4100));
    expect(result.current.available).toBe('0.3.9');
    await act(() => vi.advanceTimersByTimeAsync(7200000));
    expect(invoke.mock.calls.length).toBeGreaterThan(1);
    expect(pushToast).toHaveBeenCalledTimes(1);
    expect(openExternalUrl).not.toHaveBeenCalled();
    await act(() => result.current.openReleases());
    expect(openExternalUrl).toHaveBeenCalledWith('https://github.com/iveezor/nodal/releases/tag/v0.3.9');
  });

  it('preserves opt-out, allows a manual check and distinguishes missing releases from offline', async () => {
    const first = renderHook(() => useAppUpdates());
    act(() => first.result.current.setAutomatic(false));
    first.unmount();
    const { result } = renderHook(() => useAppUpdates());
    await act(() => vi.advanceTimersByTimeAsync(7200000));
    expect(invoke).not.toHaveBeenCalled();
    for (const message of ['access', 'offline']) {
      invoke.mockRejectedValueOnce(message);
      await act(() => result.current.check());
      expect(result.current.status).toBe(message);
    }
    invoke.mockResolvedValueOnce(null);
    await act(() => result.current.check());
    expect(result.current.status).toBe('complete');
    expect(result.current.available).toBeNull();
    expect(pushToast).not.toHaveBeenCalled();
  });
});
