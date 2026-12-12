/**
 * Canonical TypeScript schema for Nodal (.nodal binary documents, canvas nodes,
 * edges, workspace tree, link preview metadata, social/creator importers,
 * MCP server/client configuration, and Tauri v2 IPC contracts).
 *
 * All wire objects use camelCase keys to match Rust serde `#[serde(rename_all = "camelCase")]`.
 */

export const NODAL_FILE_EXTENSION = '.nodal' as const;
export const NODAL_MIME_TYPE = 'application/x-nodal-canvas' as const;
export const NODAL_FORMAT_VERSION = 1 as const;

export type NodeType =
  | 'text'
  | 'image'
  | 'link'
  | 'checklist'
  | 'code'
  | 'palette'
  | 'group'
  | 'creator'
  | 'post';

export type NodeAccent =
  | 'default'
  | 'blue'
  | 'teal'
  | 'amber'
  | 'rose'
  | 'violet';

export type PortSide = 'top' | 'right' | 'bottom' | 'left';
export type EdgeSide = PortSide;

export type EdgeStyle = 'solid' | 'dashed';

export type CodeLanguage =
  | 'luau'
  | 'typescript'
  | 'rust'
  | 'json'
  | 'css'
  | 'plain';

export type CanvasTemplateId = 'blank' | 'roblox-research' | 'ui-inspiration';

export type SocialPlatform =
  | 'twitter'
  | 'artstation'
  | 'dribbble'
  | 'behance'
  | 'github'
  | 'youtube'
  | 'web';

export interface SocialAttachment {
  id: string;
  kind: 'image' | 'video';
  url: string;
  thumbnailUrl?: string;
  /** Optional key into NodalAssetMap for locally embedded media saved inside .nodal. */
  assetId?: string;
  alt?: string;
  width?: number;
  height?: number;
  durationSec?: number;
}

export interface CreatorPostSummary {
  id: string;
  url: string;
  title?: string;
  text: string;
  publishedAt?: string;
  attachments: SocialAttachment[];
}

export interface TextNodeData {
  title: string;
  body: string;
  tags: string[];
}

export interface ImageNodeData {
  title: string;
  caption: string;
  /** Key into NodalAssetMap; null when empty placeholder awaiting drop/upload. */
  assetId: string | null;
  naturalWidth?: number;
  naturalHeight?: number;
  fit?: 'cover' | 'contain';
  tags: string[];
}

export interface LinkNodeData {
  url: string;
  title: string;
  description: string;
  author?: string;
  handle?: string;
  siteName?: string;
  faviconUrl?: string;
  previewImage?: string;
  previewAssetId?: string | null;
  isTwitter: boolean;
  note: string;
  tags: string[];
}

export interface ChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

export interface ChecklistNodeData {
  title: string;
  items: ChecklistItem[];
}

export interface CodeNodeData {
  title: string;
  language: CodeLanguage;
  code: string;
}

export interface PaletteSwatch {
  id: string;
  hex: string;
  label: string;
}

export interface PaletteNodeData {
  title: string;
  swatches: PaletteSwatch[];
}

export interface GroupNodeData {
  title: string;
  subtitle?: string;
}

export interface CreatorNodeData {
  platform: SocialPlatform;
  url: string;
  name: string;
  handle: string;
  avatarUrl?: string;
  bannerUrl?: string;
  bio: string;
  summary: string;
  aiNotes: string;
  posts: CreatorPostSummary[];
  attachments: SocialAttachment[];
  tags: string[];
  expanded?: boolean;
  statsLabel?: string;
  fetchedAt?: string;
}

export interface PostNodeData {
  platform: SocialPlatform;
  url: string;
  authorName: string;
  authorHandle: string;
  authorAvatar?: string;
  title?: string;
  text: string;
  publishedAt?: string;
  attachments: SocialAttachment[];
  note: string;
  tags: string[];
  fetchedAt?: string;
}

export interface NodalNodeDataMap {
  text: TextNodeData;
  image: ImageNodeData;
  link: LinkNodeData;
  checklist: ChecklistNodeData;
  code: CodeNodeData;
  palette: PaletteNodeData;
  group: GroupNodeData;
  creator: CreatorNodeData;
  post: PostNodeData;
}

export interface NodalNodeBase<T extends NodeType = NodeType> {
  id: string;
  type: T;
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  accent?: NodeAccent;
  locked?: boolean;
  createdAt: string;
  updatedAt: string;
  data: NodalNodeDataMap[T];
}

export type TextNode = NodalNodeBase<'text'>;
export type ImageNode = NodalNodeBase<'image'>;
export type LinkNode = NodalNodeBase<'link'>;
export type ChecklistNode = NodalNodeBase<'checklist'>;
export type CodeNode = NodalNodeBase<'code'>;
export type PaletteNode = NodalNodeBase<'palette'>;
export type GroupNode = NodalNodeBase<'group'>;
export type CreatorNode = NodalNodeBase<'creator'>;
export type PostNode = NodalNodeBase<'post'>;

export type NodalNode =
  | TextNode
  | ImageNode
  | LinkNode
  | ChecklistNode
  | CodeNode
  | PaletteNode
  | GroupNode
  | CreatorNode
  | PostNode;

export interface NodalEdge {
  id: string;
  fromNodeId: string;
  fromSide: PortSide;
  toNodeId: string;
  toSide: PortSide;
  label?: string;
  style?: EdgeStyle;
}

export interface ViewportState {
  x: number;
  y: number;
  zoom: number;
}

export interface GridSettings {
  visible: boolean;
  snap: boolean;
  size: number;
}

export interface NodalDocument {
  version: 1;
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  viewport: ViewportState;
  grid: GridSettings;
  nodes: NodalNode[];
  edges: NodalEdge[];
  tags: string[];
}

export interface NodalAssetEntry {
  mimeType: string;
  dataUrl: string;
}

export type NodalAssetMap = Record<string, NodalAssetEntry>;

export interface LoadedCanvas {
  /** Absolute file path on desktop, or virtual workspace path in browser mode. */
  path: string;
  /** Relative path within the active workspace root, or null for external files. */
  relPath?: string | null;
  document: NodalDocument;
  assets: NodalAssetMap;
}

export interface WorkspaceNode {
  kind: 'folder' | 'file';
  name: string;
  relPath: string;
  absPath: string;
  updatedAt?: string;
  nodeCount?: number;
  tags?: string[];
  children?: WorkspaceNode[];
}

export interface RecentFileEntry {
  name: string;
  relPath?: string | null;
  absPath: string;
  folderLabel: string;
  updatedAt: string;
  nodeCount: number;
  tags: string[];
}

export interface WorkspaceTree {
  rootPath: string;
  entries: WorkspaceNode[];
  recentFiles: RecentFileEntry[];
  pendingOpenFile?: string | null;
}

export interface LinkMetadata {
  url: string;
  title: string;
  description: string;
  author?: string;
  handle?: string;
  siteName?: string;
  faviconUrl?: string;
  previewImage?: string;
  isTwitter: boolean;
}

export interface SocialUrlClassification {
  kind: 'creator' | 'post' | 'link';
  platform: SocialPlatform;
  handle?: string;
  postId?: string;
  normalizedUrl: string;
}

export interface SocialImportResult {
  kind: 'creator' | 'post' | 'link';
  platform: SocialPlatform;
  creator?: CreatorNodeData;
  post?: PostNodeData;
  link?: LinkMetadata;
  source: 'live' | 'fallback';
}

// ============================================================================
// MCP Server & AI Client Integration Types
// ============================================================================

export type McpClientCategory = 'ide' | 'desktop' | 'cli' | 'local-llm';

export interface McpClientInfo {
  id: string;
  name: string;
  category: McpClientCategory;
  detected: boolean;
  connected: boolean;
  configPath: string;
  statusNote?: string;
}

export type McpTokenMode = 'ultra-compact' | 'balanced' | 'full';

export type McpImageMaxDim = 512 | 768 | 1024;

export interface McpSettings {
  enabled: boolean;
  tokenMode: McpTokenMode;
  imageMaxDim: McpImageMaxDim;
  allowReadCanvases: boolean;
  allowReadImages: boolean;
  allowWriteBack: boolean;
}

export interface McpOverview {
  binaryPath: string;
  workspaceRoot: string;
  settings: McpSettings;
  clients: McpClientInfo[];
  sampleIndexPreview: string;
  estimatedSavingsPct: number;
  rawBytesEstimate: number;
  compactBytesEstimate: number;
}

export interface McpManualConfig {
  jsonSnippet: string;
  tomlSnippet: string;
  cliCommand: string;
}

// ============================================================================
// V3: Per-Canvas AI Pinning & Live Choreographed Co-Pilot Event Types
// ============================================================================

export interface AiCanvasLink {
  clientId: string;
  clientName: string;
  canvasPath: string;
  canvasRelPath: string;
  pinnedAt: string;
}

export interface PinCanvasResult {
  clientId: string;
  clientName: string;
  canvasPath: string;
  canvasRelPath: string;
  handoffPrompt: string;
  pinnedAt: string;
}

/**
 * Choreographed live AI canvas operation.
 * Matches Rust `#[serde(tag = "kind", rename_all = "camelCase")]` with
 * per-variant `#[serde(rename_all = "camelCase")]` fields.
 */
export type AiChoreographyOp =
  | { kind: 'inspect'; nodeId: string; label?: string }
  | { kind: 'move'; nodeId: string; toX: number; toY: number; label?: string }
  | {
      kind: 'resize';
      nodeId: string;
      toWidth: number;
      toHeight: number;
      label?: string;
    }
  | {
      kind: 'connect';
      fromNodeId: string;
      fromSide: EdgeSide;
      toNodeId: string;
      toSide: EdgeSide;
      edgeLabel?: string;
      style?: EdgeStyle;
    }
  | { kind: 'create'; node: NodalNode; label?: string }
  | {
      kind: 'update';
      nodeId: string;
      title?: string;
      body?: string;
      accent?: NodeAccent;
      label?: string;
    };

export type AiLiveEventPhase = 'start' | 'op' | 'finish';

export interface AiLiveEvent {
  id: string;
  clientId: string;
  clientName: string;
  canvasPath: string;
  phase: AiLiveEventPhase;
  statusText?: string;
  op?: AiChoreographyOp;
  timestamp: string;
}

// ============================================================================
// Workspace IPC Result Types
// ============================================================================

export interface SaveCanvasResult {
  path: string;
  updatedAt: string;
  byteSize: number;
}

export interface RenameEntryResult {
  oldPath: string;
  newPath: string;
  newRelPath: string;
  tree: WorkspaceTree;
}

export interface MoveEntryResult {
  oldPath: string;
  newPath: string;
  newRelPath: string;
  tree: WorkspaceTree;
}

export interface CreateCanvasResult {
  canvas: LoadedCanvas;
  tree: WorkspaceTree;
}

export interface ExportCanvasResult {
  exportedPath: string;
  byteSize: number;
}

export interface NodeTypeMeta {
  type: NodeType;
  label: string;
  shortLabel: string;
  description: string;
  category: 'Content' | 'References' | 'Structure';
  shortcut: string;
  defaultWidth: number;
  defaultHeight: number;
}

export const NODE_TYPE_META: Record<NodeType, NodeTypeMeta> = {
  text: {
    type: 'text',
    label: 'Text Note',
    shortLabel: 'Text',
    description: 'Markdown note for ideas, briefs, and research',
    category: 'Content',
    shortcut: 'T',
    defaultWidth: 320,
    defaultHeight: 220,
  },
  image: {
    type: 'image',
    label: 'Image Reference',
    shortLabel: 'Image',
    description: 'Embedded PNG, JPG, WebP, or SVG saved inside .nodal',
    category: 'References',
    shortcut: 'I',
    defaultWidth: 340,
    defaultHeight: 280,
  },
  creator: {
    type: 'creator',
    label: 'Creator Account',
    shortLabel: 'Creator',
    description: 'X/Twitter, ArtStation, Dribbble, or GitHub profile with art & AI notes',
    category: 'References',
    shortcut: 'A',
    defaultWidth: 372,
    defaultHeight: 288,
  },
  post: {
    type: 'post',
    label: 'Social / Art Post',
    shortLabel: 'Post',
    description: 'X/Twitter post, ArtStation artwork, or video with media gallery',
    category: 'References',
    shortcut: 'S',
    defaultWidth: 372,
    defaultHeight: 336,
  },
  link: {
    type: 'link',
    label: 'Link / Bookmark',
    shortLabel: 'Link',
    description: 'DevForum, documentation, and general web reference cards',
    category: 'References',
    shortcut: 'L',
    defaultWidth: 340,
    defaultHeight: 220,
  },
  checklist: {
    type: 'checklist',
    label: 'Checklist',
    shortLabel: 'Checklist',
    description: 'Track tasks and milestones with live progress',
    category: 'Content',
    shortcut: 'C',
    defaultWidth: 300,
    defaultHeight: 240,
  },
  code: {
    type: 'code',
    label: 'Code Snippet',
    shortLabel: 'Code',
    description: 'Luau, TypeScript, Rust, or JSON reference block',
    category: 'Content',
    shortcut: 'K',
    defaultWidth: 380,
    defaultHeight: 250,
  },
  palette: {
    type: 'palette',
    label: 'Color Palette',
    shortLabel: 'Palette',
    description: 'Curated hex swatches with one-click copy',
    category: 'References',
    shortcut: 'P',
    defaultWidth: 320,
    defaultHeight: 190,
  },
  group: {
    type: 'group',
    label: 'Group Frame',
    shortLabel: 'Group',
    description: 'Spatial container that moves grouped nodes together',
    category: 'Structure',
    shortcut: 'G',
    defaultWidth: 560,
    defaultHeight: 400,
  },
};

// ============================================================================
// URL Classification for Smart Paste & Social / Art Importer
// ============================================================================

const TWITTER_RESERVED_ROUTES = new Set([
  'home',
  'explore',
  'search',
  'notifications',
  'messages',
  'settings',
  'i',
  'compose',
  'login',
  'signup',
  'intent',
  'hashtag',
  'tos',
  'privacy',
]);

const ARTSTATION_RESERVED_ROUTES = new Set([
  'artwork',
  'projects',
  'marketplace',
  'learning',
  'jobs',
  'studios',
  'blogs',
  'channels',
  'challenges',
  'search',
  'about',
  'prints',
  'magazines',
  'community',
  'users',
]);

const ARTSTATION_RESERVED_SUBDOMAINS = new Set([
  'www',
  'cdn',
  'cdna',
  'cdnb',
  'magazine',
  'help',
  'api',
]);

const DRIBBBLE_RESERVED_ROUTES = new Set([
  'shots',
  'designers',
  'jobs',
  'hiring',
  'pro',
  'search',
  'following',
  'popular',
  'about',
  'tags',
  'signup',
  'session',
]);

const BEHANCE_RESERVED_ROUTES = new Set([
  'gallery',
  'for_you',
  'following',
  'assets',
  'jobs',
  'hire',
  'search',
  'about',
  'live',
  'galleries',
]);

const GITHUB_RESERVED_ROUTES = new Set([
  'features',
  'enterprise',
  'pricing',
  'explore',
  'topics',
  'trending',
  'collections',
  'events',
  'sponsors',
  'settings',
  'notifications',
  'new',
  'login',
  'signup',
  'marketplace',
  'orgs',
  'issues',
  'pulls',
  'search',
  'about',
  'security',
  'solutions',
]);

/**
 * Classifies a pasted or typed URL into a creator account, social/art post,
 * or standard web link across X/Twitter, ArtStation, Dribbble, Behance,
 * YouTube, and GitHub.
 */
export function classifySocialUrl(url: string): SocialUrlClassification {
  const trimmed = url.trim();
  if (!trimmed) {
    return { kind: 'link', platform: 'web', normalizedUrl: '' };
  }

  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { kind: 'link', platform: 'web', normalizedUrl: trimmed };
  }

  const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
  const segments = parsed.pathname.split('/').filter(Boolean);
  const normalizedUrl = parsed.toString();

  // Twitter / X
  if (
    host === 'x.com' ||
    host === 'twitter.com' ||
    host === 'mobile.twitter.com' ||
    host === 'fxtwitter.com' ||
    host === 'vxtwitter.com'
  ) {
    // /<user>/status/<id> or /i/web/status/<id>
    if (
      segments.length >= 3 &&
      (segments[1].toLowerCase() === 'status' || segments[1].toLowerCase() === 'statuses')
    ) {
      const user = segments[0].replace(/^@/, '');
      const postId = segments[2];
      return {
        kind: 'post',
        platform: 'twitter',
        handle: user.toLowerCase() === 'i' ? undefined : `@${user}`,
        postId,
        normalizedUrl:
          user.toLowerCase() === 'i'
            ? `https://x.com/i/status/${postId}`
            : `https://x.com/${user}/status/${postId}`,
      };
    }
    if (
      segments.length >= 4 &&
      segments[0].toLowerCase() === 'i' &&
      segments[2].toLowerCase() === 'status'
    ) {
      return {
        kind: 'post',
        platform: 'twitter',
        postId: segments[3],
        normalizedUrl: `https://x.com/i/status/${segments[3]}`,
      };
    }
    if (segments.length >= 1) {
      const rawUser = segments[0].replace(/^@/, '');
      const lower = rawUser.toLowerCase();
      const subTab = segments[1]?.toLowerCase();
      const isProfileSubTab =
        segments.length === 1 ||
        (segments.length === 2 &&
          (subTab === 'media' ||
            subTab === 'with_replies' ||
            subTab === 'highlights' ||
            subTab === 'likes'));
      if (rawUser && !TWITTER_RESERVED_ROUTES.has(lower) && isProfileSubTab) {
        return {
          kind: 'creator',
          platform: 'twitter',
          handle: `@${rawUser}`,
          normalizedUrl: `https://x.com/${rawUser}`,
        };
      }
    }
    return { kind: 'link', platform: 'twitter', normalizedUrl };
  }

  // ArtStation (subdomain <user>.artstation.com or path artstation.com/...)
  if (host === 'artstation.com' || host.endsWith('.artstation.com')) {
    if (host.endsWith('.artstation.com')) {
      const sub = host.slice(0, -'.artstation.com'.length);
      if (sub && !ARTSTATION_RESERVED_SUBDOMAINS.has(sub)) {
        if (
          segments.length >= 2 &&
          (segments[0].toLowerCase() === 'projects' ||
            segments[0].toLowerCase() === 'artwork')
        ) {
          return {
            kind: 'post',
            platform: 'artstation',
            handle: sub,
            postId: segments[1],
            normalizedUrl: `https://www.artstation.com/artwork/${segments[1]}`,
          };
        }
        return {
          kind: 'creator',
          platform: 'artstation',
          handle: sub,
          normalizedUrl: `https://www.artstation.com/${sub}`,
        };
      }
    }

    if (
      segments.length >= 2 &&
      (segments[0].toLowerCase() === 'artwork' ||
        segments[0].toLowerCase() === 'projects')
    ) {
      return {
        kind: 'post',
        platform: 'artstation',
        postId: segments[1],
        normalizedUrl: `https://www.artstation.com/artwork/${segments[1]}`,
      };
    }

    if (segments.length >= 1) {
      const user = segments[0];
      if (!ARTSTATION_RESERVED_ROUTES.has(user.toLowerCase())) {
        return {
          kind: 'creator',
          platform: 'artstation',
          handle: user,
          normalizedUrl: `https://www.artstation.com/${user}`,
        };
      }
    }
    return { kind: 'link', platform: 'artstation', normalizedUrl };
  }

  // Dribbble
  if (host === 'dribbble.com') {
    if (segments.length >= 2 && segments[0].toLowerCase() === 'shots') {
      return {
        kind: 'post',
        platform: 'dribbble',
        postId: segments[1],
        normalizedUrl,
      };
    }
    if (
      segments.length === 1 &&
      !DRIBBBLE_RESERVED_ROUTES.has(segments[0].toLowerCase())
    ) {
      return {
        kind: 'creator',
        platform: 'dribbble',
        handle: segments[0],
        normalizedUrl: `https://dribbble.com/${segments[0]}`,
      };
    }
    return { kind: 'link', platform: 'dribbble', normalizedUrl };
  }

  // Behance
  if (host === 'behance.net') {
    if (segments.length >= 2 && segments[0].toLowerCase() === 'gallery') {
      return {
        kind: 'post',
        platform: 'behance',
        postId: segments[1],
        normalizedUrl,
      };
    }
    if (
      segments.length === 1 &&
      !BEHANCE_RESERVED_ROUTES.has(segments[0].toLowerCase())
    ) {
      return {
        kind: 'creator',
        platform: 'behance',
        handle: segments[0],
        normalizedUrl: `https://www.behance.net/${segments[0]}`,
      };
    }
    return { kind: 'link', platform: 'behance', normalizedUrl };
  }

  // YouTube
  if (host === 'youtu.be') {
    if (segments.length >= 1) {
      return {
        kind: 'post',
        platform: 'youtube',
        postId: segments[0],
        normalizedUrl,
      };
    }
  }
  if (host === 'youtube.com' || host === 'm.youtube.com') {
    if (segments[0]?.toLowerCase() === 'watch') {
      const v = parsed.searchParams.get('v') ?? undefined;
      return {
        kind: 'post',
        platform: 'youtube',
        postId: v,
        normalizedUrl,
      };
    }
    if (
      segments.length >= 2 &&
      (segments[0].toLowerCase() === 'shorts' ||
        segments[0].toLowerCase() === 'live')
    ) {
      return {
        kind: 'post',
        platform: 'youtube',
        postId: segments[1],
        normalizedUrl,
      };
    }
    if (segments.length >= 1 && segments[0].startsWith('@')) {
      return {
        kind: 'creator',
        platform: 'youtube',
        handle: segments[0],
        normalizedUrl: `https://www.youtube.com/${segments[0]}`,
      };
    }
    return { kind: 'link', platform: 'youtube', normalizedUrl };
  }

  // GitHub
  if (host === 'github.com') {
    if (
      segments.length === 1 &&
      !GITHUB_RESERVED_ROUTES.has(segments[0].toLowerCase())
    ) {
      return {
        kind: 'creator',
        platform: 'github',
        handle: `@${segments[0]}`,
        normalizedUrl: `https://github.com/${segments[0]}`,
      };
    }
    return { kind: 'link', platform: 'github', normalizedUrl };
  }

  return { kind: 'link', platform: 'web', normalizedUrl };
}
