import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

interface DesktopDrop {
  x: number;
  y: number;
  board: string | null;
  images: { id: string; mime: string; name: string }[];
  skipped: boolean;
}

// WebKitGTK reports widget coordinates in logical pixels. Keep DOM drop
// handling for the other platforms and for in-app workspace moves.
export async function handleDesktopDrop(
  drop: DesktopDrop,
  importBoard: (path: string) => Promise<void>,
  warn: (message: string) => void,
) {
  const { x, y, board, images } = drop;
  const target = document.elementFromPoint(x, y);
  if (!target) return;
  if (board && target.closest('.nodal-home-scroll, .nodal-sidebar')) {
    await importBoard(board);
    return;
  }
  const canvas = target.closest('.nodal-canvas-root');
  if (!canvas) return;
  if (drop.skipped) warn('Drop up to 32 supported images at a time, 64 MB in total.');
  if (!images.length) return;
  try {
    const dataTransfer = new DataTransfer();
    for (const { id, mime, name } of images) {
      const bytes = await invoke<ArrayBuffer>('take_dropped_image', { id });
      dataTransfer.items.add(new File([bytes], name, { type: mime }));
    }
    // The user may have switched canvases while the files were loading.
    if (!target.isConnected || !canvas.contains(target)) return;
    target.dispatchEvent(new DragEvent('drop', {
      bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer,
    }));
  } catch {
    warn('Could not load the dropped images. Try dropping them again.');
  }
}

export function onDesktopDrop(importBoard: (path: string) => Promise<void>, warn: (message: string) => void) {
  return listen<DesktopDrop>('nodal://desktop-drop', ({ payload }) => {
    void handleDesktopDrop(payload, importBoard, warn);
  });
}
