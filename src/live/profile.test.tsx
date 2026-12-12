import { cleanup, render, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LiveProvider, LiveControls, loadProfile } from './LiveSession';

const pushToast = vi.fn();
vi.mock('../state/workspaceStore', () => ({ useWorkspace: () => ({ view: 'home', pushToast }) }));
vi.mock('../lib/ipc', () => ({ isTauriRuntime: () => true }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => null }));
const mount = () =>
  render(
    <LiveProvider canvasRef={{ current: null }} roomRef={{ current: undefined }}>
      <LiveControls />
    </LiveProvider>,
  );
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});
it('creates a profile locally once and lets the user change it', () => {
  const view = mount();
  fireEvent.change(screen.getByLabelText('Display name'), { target: { value: '  River 🌱  ' } });
  fireEvent.click(screen.getByLabelText('teal'));
  fireEvent.click(screen.getByText('Continue to Nodal'));
  expect(loadProfile()).toEqual({ name: 'River 🌱', color: 'teal' });
  view.unmount();
  mount();
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByLabelText('Edit local profile'));
  fireEvent.change(screen.getByLabelText('Display name'), { target: { value: ' ' } });
  fireEvent.click(screen.getByText('Save profile'));
  expect(screen.getByRole('alert')).toBeDefined();
  expect(loadProfile()?.name).toBe('River 🌱');
  fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'River' } });
  fireEvent.click(screen.getByText('Save profile'));
  expect(loadProfile()?.name).toBe('River');
});
it('recovers from corrupt local storage and rejects an invalid invite', () => {
  localStorage.setItem('nodal.profile.v1', '?');
  mount();
  fireEvent.click(screen.getByText('Continue to Nodal'));
  fireEvent.click(screen.getByText('Join'));
  fireEvent.change(screen.getByLabelText('Invite link'), {
    target: { value: 'https://example.com' },
  });
  fireEvent.click(screen.getByText('Join canvas'));
  expect(screen.getByRole('alert').textContent).toMatch(/Paste a Nodal invite/);
});
