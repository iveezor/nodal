import type { WorkspaceNode } from '../types/nodal';

export const ARCHIVE_FOLDER = 'Archive';

export function isArchived(path: string | null | undefined) {
  return path?.startsWith(ARCHIVE_FOLDER + '/') ?? false;
}

export function canMoveInto(source: string, destination: string) {
  const parent = source.slice(0, Math.max(0, source.lastIndexOf('/')));
  return Boolean(source) && destination !== parent && destination !== source &&
    !destination.startsWith(source + '/');
}

export function folderPaths(entries: WorkspaceNode[]): string[] {
  return entries.flatMap(entry => entry.kind === 'folder'
    ? [entry.relPath, ...folderPaths(entry.children ?? [])]
    : []);
}
