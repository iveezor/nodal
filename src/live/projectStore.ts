import { SharedBoard, type Scene } from './board';
import { MAX_SYNC } from './room';

// The local .nodal file remains authoritative. A private CRDT checkpoint keeps
// object and text identities stable when each device edits its copy offline.
// Neither device IDs nor merge history are embedded in exported files.
let pending: Promise<IDBDatabase> | undefined;
function db() {
  if (!pending)
    pending = new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('nodal-shared-projects', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('checkpoints');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    }).catch((e) => {
      pending = undefined;
      throw e;
    });
  return pending;
}
async function access<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
) {
  const database = await db();
  return new Promise<T>((resolve, reject) => {
    const tx = database.transaction('checkpoints', mode);
    const request = operation(tx.objectStore('checkpoints'));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error);
  });
}
export async function checkpoint(id: string, bytes: Uint8Array) {
  if (bytes.byteLength > MAX_SYNC)
    throw Error('This shared project exceeds the 64 MiB sync limit.');
  await access('readwrite', (store) => store.put(bytes, id));
}
export function forgetProject(id: string) {
  return access('readwrite', (store) => store.delete(id));
}
export function restoreBoard(bytes: Uint8Array, scene: Scene) {
  const board = new SharedBoard();
  try {
    board.receive(bytes);
    // Apply local edits from the file, including changes made outside Nodal.
    board.write(scene);
    board.read();
    board.clearHistory();
    return board;
  } catch (e) {
    board.destroy();
    throw e;
  }
}
export async function loadCheckpoint(id: string) {
  const result = await access('readonly', (store) => store.get(id));
  if (!(result instanceof Uint8Array))
    throw Error('The project checkpoint is missing. Your local file is still available.');
  return result;
}
