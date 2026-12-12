import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppUpdates } from '../useAppUpdates';

const { invoke, pushToast } = vi.hoisted(() => ({ invoke: vi.fn(), pushToast: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({
  invoke,
  Channel: class {
    constructor(public onmessage: (value: number) => void) {}
  },
}));
vi.mock('../../../state/workspaceStore', () => ({
  useWorkspace: () => ({ isTauri: true, pushToast }),
}));

const offer = { version: '0.3.12', ready: false };
const cached = { ...offer, ready: true };
const launch = () => act(() => vi.advanceTimersByTimeAsync(4100));
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe('App updates', () => {
  it('stages one background download, checks hourly and installs on normal quit without reopening', async () => {
    invoke
      .mockImplementation(async (op: string) => (op === 'check_for_updates' ? cached : undefined))
      .mockResolvedValueOnce(offer);
    const { result } = renderHook(() => useAppUpdates());
    await launch();
    expect(result.current.state.phase).toBe('ready');
    expect(invoke.mock.calls.map((c) => c[0])).toEqual(['check_for_updates', 'download_update']);
    await act(() => vi.advanceTimersByTimeAsync(7200000));
    expect(invoke.mock.calls.filter((c) => c[0] === 'check_for_updates')).toHaveLength(3);
    expect(invoke.mock.calls.filter((c) => c[0] === 'download_update')).toHaveLength(1);
    expect(pushToast).toHaveBeenCalledTimes(1);
    await act(() => result.current.install(false));
    expect(invoke).toHaveBeenLastCalledWith('install_update', {
      version: offer.version,
      restart: false,
    });
  });

  it('preserves the old opt-out through remount and supports a fully manual update', async () => {
    const first = renderHook(() => useAppUpdates());
    act(() => first.result.current.setAutomatic(false));
    first.unmount();
    const { result } = renderHook(() => useAppUpdates());
    await launch();
    expect(invoke).not.toHaveBeenCalled();
    invoke.mockResolvedValueOnce(offer);
    await act(() => result.current.check());
    expect(result.current.state.phase).toBe('available');
    expect(invoke).toHaveBeenCalledTimes(1);
    await act(() => result.current.download());
    await act(() => result.current.install(false));
    expect(invoke).toHaveBeenCalledTimes(2);
    await act(() => result.current.install());
    expect(invoke).toHaveBeenLastCalledWith('install_update', {
      version: offer.version,
      restart: true,
    });
  });

  it('displays progress, prevents duplicate checks, and never installs an unverified file', async () => {
    let fail!: (reason: string) => void;
    invoke.mockResolvedValueOnce(offer).mockImplementationOnce((_, { progress }) => {
      progress.onmessage(37);
      return new Promise((_, reject) => {
        fail = reject;
      });
    });
    const { result } = renderHook(() => useAppUpdates());
    await launch();
    expect(result.current.state.progress).toBe(37);
    await act(() => result.current.check());
    act(() => result.current.setAutomatic(false));
    await act(async () => fail('invalid'));
    await act(() => result.current.install());
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(result.current.state.error).toMatch(/verify/);
  });

  it.each(['save', 'session'] as const)('blocks a restart on a %s conflict', async (reason) => {
    invoke.mockResolvedValueOnce(cached);
    const { result } = renderHook(() => useAppUpdates(async () => reason));
    await launch();
    await act(() => result.current.install());
    expect(result.current.isInstalling()).toBe(false);
    expect(result.current.state.ready).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('honors the install-on-quit preference and allows retry after canceled approval', async () => {
    invoke.mockResolvedValueOnce(cached).mockRejectedValueOnce('permission');
    const { result } = renderHook(() => useAppUpdates());
    await launch();
    act(() => result.current.setOnExit(false));
    await act(() => result.current.install(false));
    expect(invoke).toHaveBeenCalledTimes(1);
    await act(() => result.current.install());
    expect(result.current.state.error).toMatch(/approval/);
    act(() => result.current.setOnExit(true));
    await act(() => result.current.install(false));
    expect(invoke).toHaveBeenCalledTimes(2);
    await act(() => result.current.install());
    expect(invoke).toHaveBeenCalledTimes(3);
  });

  it('recovers from an offline check and leaves an up-to-date installation alone', async () => {
    invoke.mockRejectedValueOnce('offline').mockResolvedValueOnce(null);
    const { result } = renderHook(() => useAppUpdates());
    await launch();
    expect(result.current.state.error).toMatch(/connection/);
    await act(() => result.current.check());
    expect(result.current.state.phase).toBe('current');
    expect(pushToast).not.toHaveBeenCalled();
  });
});
