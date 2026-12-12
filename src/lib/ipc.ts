import { invoke } from '@tauri-apps/api/core';
import { browserPreview, type PreviewGraph } from './canvasPreview';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { save as saveDialog } from '@tauri-apps/plugin-dialog';
import {
  NODAL_FILE_EXTENSION,
  NODAL_MIME_TYPE,
  classifySocialUrl,
  type AiCanvasLink,
  type AiLiveEvent,
  type CanvasTemplateId,
  type CreateCanvasResult,
  type CreatorNodeData,
  type ExportCanvasResult,
  type LinkMetadata,
  type LoadedCanvas,
  type McpClientInfo,
  type McpManualConfig,
  type McpOverview,
  type McpSettings,
  type MoveEntryResult,
  type NodalAssetMap,
  type NodalDocument,
  type PinCanvasResult,
  type PostNodeData,
  type RecentFileEntry,
  type RenameEntryResult,
  type SaveCanvasResult,
  type SocialAttachment,
  type SocialImportResult,
  type SocialPlatform,
  type WorkspaceNode,
  type WorkspaceTree,
} from '../types/nodal';

/**
 * 8-byte binary header for the custom `.nodal` file format:
 *   ASCII "NODAL" + major(0) + minor(1) + flags(0)
 * Matches `src-tauri/src/nodal_format.rs` byte-for-byte.
 */
export const NODAL_BINARY_MAGIC = new Uint8Array([
  0x4e, 0x4f, 0x44, 0x41, 0x4c, 0x00, 0x01, 0x00,
]);

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

// ============================================================================
// Binary `.nodal` Codec (shared between browser export/import & unit tests)
// ============================================================================

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32(bytes: Uint8Array, length = bytes.length): number {
  let crc = 0xffffffff;
  for (let i = 0; i < length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToUint8(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function dataUrlToBytes(dataUrl: string, fallbackMime: string): { mimeType: string; bytes: Uint8Array } {
  const commaIdx = dataUrl.indexOf(',');
  if (!dataUrl.startsWith('data:') || commaIdx === -1) {
    return { mimeType: fallbackMime, bytes: new TextEncoder().encode(dataUrl) };
  }
  const meta = dataUrl.slice(5, commaIdx);
  const payload = dataUrl.slice(commaIdx + 1);
  const isBase64 = meta.includes(';base64');
  const mimeType = meta.replace(';base64', '').replace(';charset=utf-8', '') || fallbackMime;
  if (isBase64) {
    return { mimeType, bytes: base64ToUint8(payload) };
  }
  return { mimeType, bytes: new TextEncoder().encode(decodeURIComponent(payload)) };
}

function bytesToDataUrl(mimeType: string, bytes: Uint8Array): string {
  return `data:${mimeType};base64,${uint8ToBase64(bytes)}`;
}

/**
 * Encodes a `NodalDocument` and its embedded `NodalAssetMap` into the custom
 * binary `.nodal` container format with trailing IEEE CRC32 integrity checksum.
 */
export function encodeNodalBinary(
  document: NodalDocument,
  assets: NodalAssetMap = {},
): Uint8Array {
  const encoder = new TextEncoder();
  const manifestBytes = encoder.encode(JSON.stringify(document));

  const assetEntries = Object.keys(assets)
    .sort()
    .map((id) => {
      const entry = assets[id];
      const decoded = dataUrlToBytes(entry.dataUrl, entry.mimeType);
      return {
        idBytes: encoder.encode(id),
        mimeBytes: encoder.encode(entry.mimeType || decoded.mimeType),
        dataBytes: decoded.bytes,
      };
    });

  let totalLength =
    NODAL_BINARY_MAGIC.length + // 8-byte header
    4 + // manifest_len u32 LE
    manifestBytes.length +
    4; // asset_count u32 LE

  for (const asset of assetEntries) {
    totalLength +=
      4 +
      asset.idBytes.length +
      4 +
      asset.mimeBytes.length +
      8 +
      asset.dataBytes.length;
  }
  totalLength += 4; // trailing CRC32 u32 LE

  const output = new Uint8Array(totalLength);
  const view = new DataView(output.buffer);
  let offset = 0;

  output.set(NODAL_BINARY_MAGIC, offset);
  offset += NODAL_BINARY_MAGIC.length;

  view.setUint32(offset, manifestBytes.length, true);
  offset += 4;
  output.set(manifestBytes, offset);
  offset += manifestBytes.length;

  view.setUint32(offset, assetEntries.length, true);
  offset += 4;

  for (const asset of assetEntries) {
    view.setUint32(offset, asset.idBytes.length, true);
    offset += 4;
    output.set(asset.idBytes, offset);
    offset += asset.idBytes.length;

    view.setUint32(offset, asset.mimeBytes.length, true);
    offset += 4;
    output.set(asset.mimeBytes, offset);
    offset += asset.mimeBytes.length;

    view.setBigUint64(offset, BigInt(asset.dataBytes.length), true);
    offset += 8;
    output.set(asset.dataBytes, offset);
    offset += asset.dataBytes.length;
  }

  const checksum = computeCrc32(output, offset);
  view.setUint32(offset, checksum, true);

  return output;
}

/**
 * Decodes and strictly validates a `.nodal` binary buffer (magic header,
 * format version, bounds, and CRC32 integrity checksum).
 */
export function decodeNodalBinary(bytes: Uint8Array): {
  document: NodalDocument;
  assets: NodalAssetMap;
} {
  const minSize = NODAL_BINARY_MAGIC.length + 4 + 4 + 4;
  if (bytes.length < minSize) {
    throw new Error('Invalid .nodal file: file is truncated or too small.');
  }

  for (let i = 0; i < 5; i++) {
    if (bytes[i] !== NODAL_BINARY_MAGIC[i]) {
      throw new Error('Invalid .nodal file: unrecognized magic header.');
    }
  }
  if (bytes[5] !== 0x00 || bytes[6] !== 0x01) {
    throw new Error(
      `Unsupported .nodal format version ${bytes[5]}.${bytes[6]} (expected 0.1).`,
    );
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const payloadEnd = bytes.length - 4;
  const expectedCrc = view.getUint32(payloadEnd, true);
  const actualCrc = computeCrc32(bytes, payloadEnd);
  if (expectedCrc !== actualCrc) {
    throw new Error(
      `Corrupted .nodal file: CRC32 mismatch (expected 0x${expectedCrc.toString(16)}, got 0x${actualCrc.toString(16)}).`,
    );
  }

  const decoder = new TextDecoder();
  let offset = NODAL_BINARY_MAGIC.length;

  const ensureBytes = (count: number) => {
    if (offset + count > payloadEnd) {
      throw new Error('Invalid .nodal file: unexpected end of binary payload.');
    }
  };

  ensureBytes(4);
  const manifestLen = view.getUint32(offset, true);
  offset += 4;
  ensureBytes(manifestLen);
  const manifestJson = decoder.decode(bytes.subarray(offset, offset + manifestLen));
  offset += manifestLen;

  const document = JSON.parse(manifestJson) as NodalDocument;

  ensureBytes(4);
  const assetCount = view.getUint32(offset, true);
  offset += 4;

  const assets: NodalAssetMap = {};
  for (let i = 0; i < assetCount; i++) {
    ensureBytes(4);
    const idLen = view.getUint32(offset, true);
    offset += 4;
    ensureBytes(idLen);
    const id = decoder.decode(bytes.subarray(offset, offset + idLen));
    offset += idLen;

    ensureBytes(4);
    const mimeLen = view.getUint32(offset, true);
    offset += 4;
    ensureBytes(mimeLen);
    const mimeType = decoder.decode(bytes.subarray(offset, offset + mimeLen));
    offset += mimeLen;

    ensureBytes(8);
    const dataLenBig = view.getBigUint64(offset, true);
    offset += 8;
    const dataLen = Number(dataLenBig);
    ensureBytes(dataLen);
    const assetData = bytes.subarray(offset, offset + dataLen);
    offset += dataLen;

    assets[id] = {
      mimeType,
      dataUrl: bytesToDataUrl(mimeType, assetData),
    };
  }

  return { document, assets };
}

// ============================================================================
// Browser Fallback Workspace Store (IndexedDB + localStorage/memory fallback)
// ============================================================================

const BROWSER_DB_NAME = 'nodal-workspace-v1';
const BROWSER_DB_STORE = 'kv';
const BROWSER_STATE_KEY = 'workspace-state-v4';
const LOCAL_STORAGE_KEY = 'nodal-browser-workspace-v4';
const BROWSER_MCP_STORAGE_KEY = 'nodal-browser-mcp-v1';
const EXTERNAL_BROWSER_EVENT = 'nodal://open-file';

interface BrowserFileRecord {
  relPath: string;
  document: NodalDocument;
  assets: NodalAssetMap;
}

interface BrowserWorkspaceState {
  rootPath: string;
  folders: string[];
  files: Record<string, BrowserFileRecord>;
  recentPaths: string[];
}

let memoryFallbackState: BrowserWorkspaceState | null = null;
const pendingBrowserFiles = new Map<
  string,
  { fileName: string; document: NodalDocument; assets: NodalAssetMap }
>();

function makeSvgDataUrl(svg: string): string {
  return `data:image/svg+xml;base64,${uint8ToBase64(new TextEncoder().encode(svg))}`;
}

function makeAvatarSvgDataUrl(initials: string, accentHex: string): string {
  const safe = initials.slice(0, 2).toUpperCase().replace(/[^A-Z0-9]/g, 'N');
  return makeSvgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80" fill="none">
  <rect width="80" height="80" rx="40" fill="#1E1F20"/>
  <circle cx="40" cy="40" r="38" stroke="${accentHex}" stroke-opacity="0.45" stroke-width="2"/>
  <circle cx="40" cy="40" r="32" fill="${accentHex}" fill-opacity="0.14"/>
  <text x="40" y="47" text-anchor="middle" fill="${accentHex}" font-family="Inter, system-ui, sans-serif" font-size="24" font-weight="600">${safe}</text>
</svg>`);
}

const STARTER_ART_VOXEL_BADGES_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 320" fill="none">
  <rect width="480" height="320" rx="14" fill="#131314"/>
  <rect x="16" y="16" width="448" height="288" rx="10" fill="#1E1F20" stroke="#333538"/>
  <text x="36" y="48" fill="#E3E3E3" font-family="Inter, sans-serif" font-size="13" font-weight="600">2px Vector Badge Pack — Keylines</text>
  <g transform="translate(36, 74)">
    <rect width="120" height="196" rx="14" fill="#25272A" stroke="#3C4043"/>
    <circle cx="60" cy="76" r="32" fill="#8AB4F8" fill-opacity="0.16" stroke="#8AB4F8" stroke-width="2.5"/>
    <path d="M60 54L67 69L83 71L71 82L74 98L60 90L46 98L49 82L37 71L53 69L60 54Z" fill="#8AB4F8"/>
    <rect x="28" y="138" width="64" height="8" rx="4" fill="#E3E3E3" fill-opacity="0.8"/>
    <rect x="38" y="156" width="44" height="6" rx="3" fill="#8E918F"/>
  </g>
  <g transform="translate(180, 74)">
    <rect width="120" height="196" rx="14" fill="#25272A" stroke="#3C4043"/>
    <rect x="30" y="46" width="60" height="60" rx="14" fill="#5EEAD4" fill-opacity="0.16" stroke="#5EEAD4" stroke-width="2.5"/>
    <path d="M48 76L56 84L74 66" stroke="#5EEAD4" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
    <rect x="28" y="138" width="64" height="8" rx="4" fill="#E3E3E3" fill-opacity="0.8"/>
    <rect x="38" y="156" width="44" height="6" rx="3" fill="#8E918F"/>
  </g>
  <g transform="translate(324, 74)">
    <rect width="120" height="196" rx="14" fill="#25272A" stroke="#3C4043"/>
    <polygon points="60,44 90,100 30,100" fill="#C4B5FD" fill-opacity="0.16" stroke="#C4B5FD" stroke-width="2.5" stroke-linejoin="round"/>
    <circle cx="60" cy="80" r="6" fill="#C4B5FD"/>
    <rect x="28" y="138" width="64" height="8" rx="4" fill="#E3E3E3" fill-opacity="0.8"/>
    <rect x="38" y="156" width="44" height="6" rx="3" fill="#8E918F"/>
  </g>
</svg>`;

const STARTER_ART_HUD_CARD_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 320" fill="none">
  <rect width="480" height="320" rx="14" fill="#131314"/>
  <rect x="24" y="24" width="432" height="272" rx="14" fill="#18191B" stroke="#333538"/>
  <rect x="44" y="46" width="160" height="12" rx="6" fill="#8AB4F8"/>
  <rect x="44" y="70" width="240" height="8" rx="4" fill="#44474A"/>
  <rect x="44" y="102" width="392" height="72" rx="12" fill="#202225" stroke="#35373A"/>
  <circle cx="84" cy="138" r="20" fill="#8AB4F8" fill-opacity="0.18" stroke="#8AB4F8" stroke-width="2"/>
  <rect x="118" y="124" width="144" height="10" rx="5" fill="#E3E3E3"/>
  <rect x="118" y="144" width="96" height="8" rx="4" fill="#8E918F"/>
  <rect x="342" y="122" width="76" height="32" rx="16" fill="#8AB4F8"/>
  <rect x="44" y="192" width="392" height="72" rx="12" fill="#202225" stroke="#35373A"/>
  <circle cx="84" cy="228" r="20" fill="#81C995" fill-opacity="0.18" stroke="#81C995" stroke-width="2"/>
  <rect x="118" y="214" width="172" height="10" rx="5" fill="#E3E3E3"/>
  <rect x="118" y="234" width="120" height="8" rx="4" fill="#8E918F"/>
  <rect x="342" y="212" width="76" height="32" rx="16" fill="#2D2F33" stroke="#45484D"/>
</svg>`;

const STARTER_ART_RADIAL_MENU_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 320" fill="none">
  <rect width="480" height="320" rx="14" fill="#131314"/>
  <circle cx="240" cy="160" r="112" stroke="#2D3035" stroke-width="24"/>
  <circle cx="240" cy="160" r="112" stroke="#8AB4F8" stroke-width="24" stroke-dasharray="140 600" stroke-linecap="round"/>
  <circle cx="240" cy="160" r="64" fill="#1E1F20" stroke="#3C4043" stroke-width="1.5"/>
  <circle cx="240" cy="160" r="18" fill="#8AB4F8" fill-opacity="0.22" stroke="#8AB4F8" stroke-width="2"/>
  <text x="240" y="294" text-anchor="middle" fill="#9AA0A6" font-family="Inter, sans-serif" font-size="12">Radial Ability Wheel — 60fps Controller Ergonomics</text>
</svg>`;

const STARTER_ART_BEVEL_KIT_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 320" fill="none">
  <rect width="480" height="320" rx="14" fill="#131314"/>
  <rect x="24" y="24" width="432" height="272" rx="12" fill="#1E1F20" stroke="#333538"/>
  <g transform="translate(56, 68)">
    <rect width="160" height="160" rx="34" fill="#282B30" stroke="#8AB4F8" stroke-width="3"/>
    <rect x="10" y="10" width="140" height="140" rx="26" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="2"/>
    <path d="M80 42L96 72L128 78L104 102L110 134L80 118L50 134L56 102L32 78L64 72L80 42Z" fill="#8AB4F8"/>
  </g>
  <g transform="translate(260, 74)">
    <text x="0" y="24" fill="#E3E3E3" font-family="Inter, sans-serif" font-size="14" font-weight="600">22% Radius Rule</text>
    <text x="0" y="52" fill="#9AA0A6" font-family="Inter, sans-serif" font-size="12">• Outer stroke: 2px crisp</text>
    <text x="0" y="78" fill="#9AA0A6" font-family="Inter, sans-serif" font-size="12">• Inner highlight: 12% white</text>
    <text x="0" y="104" fill="#9AA0A6" font-family="Inter, sans-serif" font-size="12">• Optical padding: 24% inset</text>
    <rect x="0" y="128" width="144" height="30" rx="8" fill="#8AB4F8" fill-opacity="0.14" stroke="#8AB4F8" stroke-opacity="0.4"/>
    <text x="72" y="148" text-anchor="middle" fill="#8AB4F8" font-family="JetBrains Mono, monospace" font-size="11">r = height * 0.22</text>
  </g>
</svg>`;

const STARTER_ART_SCIFI_INVENTORY_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 360" fill="none">
  <rect width="600" height="360" rx="14" fill="#111315"/>
  <rect x="20" y="20" width="560" height="320" rx="12" fill="#181A1E" stroke="#30343B"/>
  <text x="42" y="54" fill="#E8EAED" font-family="Inter, sans-serif" font-size="15" font-weight="600">LOADOUT // INVENTORY MATRIX</text>
  <rect x="456" y="38" width="102" height="24" rx="12" fill="#5EEAD4" fill-opacity="0.15" stroke="#5EEAD4" stroke-opacity="0.45"/>
  <text x="507" y="54" text-anchor="middle" fill="#5EEAD4" font-family="JetBrains Mono, monospace" font-size="10">TIER IV</text>
  <g transform="translate(42, 78)">
    <rect width="100" height="100" rx="12" fill="#202329" stroke="#8AB4F8" stroke-width="1.5"/>
    <circle cx="50" cy="46" r="22" fill="#8AB4F8" fill-opacity="0.2" stroke="#8AB4F8" stroke-width="2"/>
    <rect x="116" width="100" height="100" rx="12" fill="#202329" stroke="#32363D"/>
    <rect x="144" y="26" width="44" height="44" rx="10" fill="#5EEAD4" fill-opacity="0.2" stroke="#5EEAD4" stroke-width="2"/>
    <rect x="232" width="100" height="100" rx="12" fill="#202329" stroke="#32363D"/>
    <polygon points="282,24 306,68 258,68" fill="#FCD34D" fill-opacity="0.2" stroke="#FCD34D" stroke-width="2"/>
    <rect x="348" width="168" height="224" rx="12" fill="#14161A" stroke="#2D3138"/>
    <rect x="366" y="22" width="100" height="10" rx="5" fill="#E8EAED"/>
    <rect x="366" y="44" width="132" height="7" rx="3.5" fill="#5F6368"/>
    <rect x="366" y="60" width="110" height="7" rx="3.5" fill="#3C4043"/>
    <rect x="366" y="172" width="132" height="32" rx="16" fill="#8AB4F8"/>
  </g>
  <g transform="translate(42, 194)">
    <rect width="100" height="108" rx="12" fill="#202329" stroke="#32363D"/>
    <rect x="116" width="100" height="108" rx="12" fill="#202329" stroke="#32363D"/>
    <rect x="232" width="100" height="108" rx="12" fill="#202329" stroke="#32363D"/>
  </g>
</svg>`;

const STARTER_ART_TURNTABLE_POSTER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 270" fill="none">
  <rect width="480" height="270" rx="12" fill="#131518"/>
  <ellipse cx="240" cy="204" rx="136" ry="26" fill="#8AB4F8" fill-opacity="0.12" stroke="#8AB4F8" stroke-opacity="0.35"/>
  <rect x="172" y="54" width="136" height="136" rx="22" fill="#1E2126" stroke="#8AB4F8" stroke-width="2"/>
  <circle cx="240" cy="122" r="32" fill="#8AB4F8" fill-opacity="0.18" stroke="#8AB4F8" stroke-width="2"/>
  <polygon points="232,108 258,122 232,136" fill="#E8EAED"/>
  <text x="240" y="250" text-anchor="middle" fill="#9AA0A6" font-family="Inter, sans-serif" font-size="11">Interactive HUD Motion &amp; Hover Reel — 0:24</text>
</svg>`;

const STARTER_UI_SHEET_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400" fill="none">
  <rect width="640" height="400" rx="16" fill="#131314"/>
  <rect x="20" y="20" width="600" height="360" rx="12" fill="#1E1F20" stroke="#333537" stroke-width="1.5"/>
  <text x="44" y="56" fill="#E8EAED" font-family="Inter, system-ui, sans-serif" font-size="16" font-weight="600">Roblox HUD &amp; Shop Icon Exploration — v2</text>
  <text x="44" y="76" fill="#9AA0A6" font-family="Inter, system-ui, sans-serif" font-size="12">Clean 2px outline • Soft bevel shading • High readability at 48x48</text>
  <g transform="translate(44, 102)">
    <rect width="124" height="124" rx="18" fill="#25272A" stroke="#3C4043"/>
    <circle cx="62" cy="54" r="28" fill="#8AB4F8" fill-opacity="0.18" stroke="#8AB4F8" stroke-width="2.5"/>
    <path d="M62 34L68 48L83 50L72 60L75 75L62 67L49 75L52 60L41 50L56 48L62 34Z" fill="#8AB4F8"/>
    <text x="62" y="106" text-anchor="middle" fill="#BDC1C6" font-family="Inter, sans-serif" font-size="11">VIP PASS</text>
  </g>
  <g transform="translate(186, 102)">
    <rect width="124" height="124" rx="18" fill="#25272A" stroke="#3C4043"/>
    <rect x="34" y="34" width="56" height="42" rx="10" fill="#81C995" fill-opacity="0.18" stroke="#81C995" stroke-width="2.5"/>
    <path d="M46 55H78M62 43V67" stroke="#81C995" stroke-width="3" stroke-linecap="round"/>
    <text x="62" y="106" text-anchor="middle" fill="#BDC1C6" font-family="Inter, sans-serif" font-size="11">INVENTORY</text>
  </g>
  <g transform="translate(328, 102)">
    <rect width="124" height="124" rx="18" fill="#25272A" stroke="#3C4043"/>
    <polygon points="62,28 88,74 36,74" fill="#FDD663" fill-opacity="0.18" stroke="#FDD663" stroke-width="2.5" stroke-linejoin="round"/>
    <circle cx="62" cy="58" r="6" fill="#FDD663"/>
    <text x="62" y="106" text-anchor="middle" fill="#BDC1C6" font-family="Inter, sans-serif" font-size="11">2X BOOST</text>
  </g>
  <g transform="translate(470, 102)">
    <rect width="124" height="124" rx="18" fill="#25272A" stroke="#3C4043"/>
    <rect x="36" y="32" width="52" height="52" rx="14" fill="#F28B82" fill-opacity="0.18" stroke="#F28B82" stroke-width="2.5"/>
    <path d="M51 58L59 66L75 49" stroke="#F28B82" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
    <text x="62" y="106" text-anchor="middle" fill="#BDC1C6" font-family="Inter, sans-serif" font-size="11">DAILY QUEST</text>
  </g>
  <rect x="44" y="250" width="550" height="104" rx="12" fill="#17181A" stroke="#2D2F31"/>
  <rect x="64" y="272" width="160" height="14" rx="7" fill="#8AB4F8" fill-opacity="0.85"/>
  <rect x="64" y="298" width="320" height="10" rx="5" fill="#3C4043"/>
  <rect x="64" y="318" width="240" height="10" rx="5" fill="#2D2F31"/>
  <rect x="458" y="278" width="114" height="44" rx="22" fill="#8AB4F8"/>
  <text x="515" y="305" text-anchor="middle" fill="#131314" font-family="Inter, sans-serif" font-size="13" font-weight="600">EQUIP</text>
</svg>`;

const STARTER_ICON_GRID_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 360" fill="none">
  <rect width="600" height="360" rx="14" fill="#131314"/>
  <g stroke="#28292A" stroke-width="1">
    <path d="M0 60H600M0 120H600M0 180H600M0 240H600M0 300H600"/>
    <path d="M100 0V360M200 0V360M300 0V360M400 0V360M500 0V360"/>
  </g>
  <rect x="42" y="42" width="516" height="276" rx="14" fill="#1E1F20" fill-opacity="0.92" stroke="#3C4043"/>
  <text x="72" y="84" fill="#E8EAED" font-family="Inter, sans-serif" font-size="15" font-weight="600">Vector Icon Silhouette Grid — 24px Keylines</text>
  <circle cx="150" cy="194" r="54" stroke="#8AB4F8" stroke-width="2" stroke-dasharray="4 4"/>
  <rect x="112" y="156" width="76" height="76" rx="16" stroke="#9AA0A6" stroke-width="1.5"/>
  <path d="M150 170L168 186V214H132V186L150 170Z" fill="#8AB4F8" fill-opacity="0.24" stroke="#8AB4F8" stroke-width="2.5"/>
  <circle cx="300" cy="194" r="54" stroke="#81C995" stroke-width="2" stroke-dasharray="4 4"/>
  <rect x="262" y="156" width="76" height="76" rx="16" stroke="#9AA0A6" stroke-width="1.5"/>
  <circle cx="300" cy="194" r="22" fill="#81C995" fill-opacity="0.24" stroke="#81C995" stroke-width="2.5"/>
  <circle cx="450" cy="194" r="54" stroke="#C58AF9" stroke-width="2" stroke-dasharray="4 4"/>
  <rect x="412" y="156" width="76" height="76" rx="16" stroke="#9AA0A6" stroke-width="1.5"/>
  <path d="M430 210L450 174L470 210H430Z" fill="#C58AF9" fill-opacity="0.24" stroke="#C58AF9" stroke-width="2.5" stroke-linejoin="round"/>
</svg>`;

function generateId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

function normalizeRelPath(relPath: string): string {
  return relPath
    .replace(/\\/g, '/')
    .split('/')
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
    .join('/');
}

function ensureNodalExtension(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return `Untitled${NODAL_FILE_EXTENSION}`;
  return trimmed.toLowerCase().endsWith(NODAL_FILE_EXTENSION)
    ? trimmed
    : `${trimmed}${NODAL_FILE_EXTENSION}`;
}

function stripNodalExtension(name: string): string {
  return name.toLowerCase().endsWith(NODAL_FILE_EXTENSION)
    ? name.slice(0, -NODAL_FILE_EXTENSION.length)
    : name;
}

function joinRelPath(parent: string, child: string): string {
  const cleanParent = normalizeRelPath(parent);
  const cleanChild = normalizeRelPath(child);
  return cleanParent ? `${cleanParent}/${cleanChild}` : cleanChild;
}

function toVirtualAbsPath(rootPath: string, relPath: string): string {
  const cleanRel = normalizeRelPath(relPath);
  return cleanRel ? `${rootPath}/${cleanRel}` : rootPath;
}

function fromVirtualAbsPath(rootPath: string, absPath: string): string | null {
  const prefix = `${rootPath}/`;
  if (absPath.startsWith(prefix)) {
    return normalizeRelPath(absPath.slice(prefix.length));
  }
  if (absPath === rootPath) return '';
  return null;
}

export function createTemplateDocument(
  title: string,
  template: CanvasTemplateId = 'blank',
): { document: NodalDocument; assets: NodalAssetMap } {
  const ts = nowIso();
  const cleanTitle = stripNodalExtension(title) || 'Untitled Canvas';

  if (template === 'roblox-research') {
    const groupId = generateId('grp');
    const noteId = generateId('txt');
    const linkId = generateId('lnk');
    const checkId = generateId('chk');
    const codeId = generateId('cod');

    return {
      document: {
        version: 1,
        id: generateId('doc'),
        title: cleanTitle,
        createdAt: ts,
        updatedAt: ts,
        viewport: { x: 80, y: 60, zoom: 1 },
        grid: { visible: true, snap: true, size: 24 },
        tags: ['roblox', 'research'],
        nodes: [
          {
            id: groupId,
            type: 'group',
            x: 40,
            y: 40,
            width: 740,
            height: 460,
            zIndex: 0,
            accent: 'blue',
            createdAt: ts,
            updatedAt: ts,
            data: {
              title: 'Core Loop & Research',
              subtitle: 'Drop screenshots, X/Twitter clips, and gameplay specs here',
            },
          },
          {
            id: noteId,
            type: 'text',
            x: 72,
            y: 112,
            width: 310,
            height: 220,
            zIndex: 1,
            accent: 'default',
            createdAt: ts,
            updatedAt: ts,
            data: {
              title: 'Game Pillar Notes',
              body: '# 30-Second Loop\n\n- **Action**: Instant tactile feedback within 3 seconds of spawn\n- **Reward**: Clear progression milestone every 2 minutes\n- **Social**: Visible upgrades in the shared lobby\n\nUse `Shift+A` or right-click to add nodes.',
              tags: ['design', 'core-loop'],
            },
          },
          {
            id: linkId,
            type: 'link',
            x: 420,
            y: 112,
            width: 328,
            height: 210,
            zIndex: 2,
            accent: 'blue',
            createdAt: ts,
            updatedAt: ts,
            data: {
              url: 'https://create.roblox.com/docs/ui',
              title: 'Roblox Creator Docs — UI & Layout',
              description: 'Official layout constraints, TweenService motion, and cross-device input scaling reference.',
              siteName: 'Roblox Creator Hub',
              isTwitter: false,
              note: 'Reference for console + mobile thumb-zone spacing.',
              tags: ['docs', 'ui'],
            },
          },
          {
            id: checkId,
            type: 'checklist',
            x: 72,
            y: 356,
            width: 310,
            height: 220,
            zIndex: 3,
            accent: 'teal',
            createdAt: ts,
            updatedAt: ts,
            data: {
              title: 'Prototype Milestones',
              items: [
                { id: generateId('item'), text: 'Gather 5 HUD & icon references', done: true },
                { id: generateId('item'), text: 'Prototype core interaction in Studio', done: false },
                { id: generateId('item'), text: 'Validate mobile touch controls', done: false },
              ],
            },
          },
          {
            id: codeId,
            type: 'code',
            x: 420,
            y: 356,
            width: 360,
            height: 220,
            zIndex: 4,
            accent: 'violet',
            createdAt: ts,
            updatedAt: ts,
            data: {
              title: 'Reward Hook (Luau)',
              language: 'luau',
              code: 'local function awardCurrency(player: Player, amount: number)\n\tlocal profile = Profiles[player]\n\tif not profile then return end\n\tprofile.Data.Coins += amount\nend',
            },
          },
        ],
        edges: [
          {
            id: generateId('edge'),
            fromNodeId: noteId,
            fromSide: 'right',
            toNodeId: linkId,
            toSide: 'left',
            style: 'solid',
          },
          {
            id: generateId('edge'),
            fromNodeId: noteId,
            fromSide: 'bottom',
            toNodeId: checkId,
            toSide: 'top',
            style: 'dashed',
          },
        ],
      },
      assets: {},
    };
  }

  if (template === 'ui-inspiration') {
    const imgId = generateId('img');
    const palId = generateId('pal');
    const linkId = generateId('lnk');
    const assetId = generateId('asset');

    return {
      document: {
        version: 1,
        id: generateId('doc'),
        title: cleanTitle,
        createdAt: ts,
        updatedAt: ts,
        viewport: { x: 80, y: 60, zoom: 1 },
        grid: { visible: true, snap: true, size: 24 },
        tags: ['ui', 'icons', 'inspiration'],
        nodes: [
          {
            id: imgId,
            type: 'image',
            x: 80,
            y: 80,
            width: 420,
            height: 300,
            zIndex: 1,
            accent: 'blue',
            createdAt: ts,
            updatedAt: ts,
            data: {
              title: 'Icon Keyline & Silhouette Sheet',
              caption: 'Click image to inspect in Lightbox • Drop PNG/SVG onto canvas to add more',
              assetId,
              naturalWidth: 600,
              naturalHeight: 360,
              fit: 'contain',
              tags: ['icons', 'keylines'],
            },
          },
          {
            id: palId,
            type: 'palette',
            x: 540,
            y: 80,
            width: 320,
            height: 210,
            zIndex: 2,
            accent: 'default',
            createdAt: ts,
            updatedAt: ts,
            data: {
              title: 'Surface & Accent Palette',
              swatches: [
                { id: generateId('sw'), hex: '#131314', label: 'Canvas Base' },
                { id: generateId('sw'), hex: '#1E1F20', label: 'Card Surface' },
                { id: generateId('sw'), hex: '#8AB4F8', label: 'Primary Blue' },
                { id: generateId('sw'), hex: '#81C995', label: 'Success Mint' },
              ],
            },
          },
          {
            id: linkId,
            type: 'link',
            x: 540,
            y: 320,
            width: 340,
            height: 210,
            zIndex: 3,
            accent: 'blue',
            createdAt: ts,
            updatedAt: ts,
            data: {
              url: 'https://x.com/471bit',
              title: '471bit (@471bit) on X',
              description: 'Clean voxel & vector UI icon proportions, chunky silhouettes, and high-contrast trim sheets.',
              author: '471bit',
              handle: '@471bit',
              siteName: 'X (Twitter)',
              isTwitter: true,
              note: 'Great reference for crisp readability at small HUD sizes.',
              tags: ['twitter', 'icons', 'vectors'],
            },
          },
        ],
        edges: [
          {
            id: generateId('edge'),
            fromNodeId: imgId,
            fromSide: 'right',
            toNodeId: palId,
            toSide: 'left',
            label: 'colors',
            style: 'solid',
          },
        ],
      },
      assets: {
        [assetId]: {
          mimeType: 'image/svg+xml',
          dataUrl: makeSvgDataUrl(STARTER_ICON_GRID_SVG),
        },
      },
    };
  }

  return {
    document: {
      version: 1,
      id: generateId('doc'),
      title: cleanTitle,
      createdAt: ts,
      updatedAt: ts,
      viewport: { x: 0, y: 0, zoom: 1 },
      grid: { visible: true, snap: true, size: 24 },
      tags: [],
      nodes: [],
      edges: [],
    },
    assets: {},
  };
}

function createStarterWorkspaceState(): BrowserWorkspaceState {
  const t1 = '2026-12-12T10:15:00.000Z';
  const t2 = '2026-12-11T18:40:00.000Z';
  const t3 = '2026-12-10T14:20:00.000Z';

  const uiRefRel = 'Roblox Development/UI & Icon References.nodal';
  const gameLoopRel = 'Roblox Development/Game Loop & Mechanics.nodal';
  const twitterRel = 'Creator Bookmarks/Twitter Vector Artists.nodal';

  const uiRefDoc: NodalDocument = {
    version: 1,
    id: 'doc-roblox-ui-refs',
    title: 'UI & Icon References',
    createdAt: t3,
    updatedAt: t1,
    viewport: { x: 40, y: 36, zoom: 0.92 },
    grid: { visible: true, snap: true, size: 24 },
    tags: ['roblox', 'ui', 'icons', 'twitter'],
    nodes: [
      {
        id: 'grp-visual-refs',
        type: 'group',
        x: 48,
        y: 48,
        width: 828,
        height: 564,
        zIndex: 0,
        accent: 'blue',
        createdAt: t3,
        updatedAt: t1,
        data: {
          title: 'UI & Vector Icon Reference Wall',
          subtitle: 'Collected Twitter/X creators, icon keylines, and HUD proportions',
        },
      },
      {
        id: 'img-hud-sheet',
        type: 'image',
        x: 72,
        y: 120,
        width: 408,
        height: 312,
        zIndex: 1,
        accent: 'blue',
        createdAt: t3,
        updatedAt: t1,
        data: {
          title: 'HUD & Shop Icon Exploration v2',
          caption: '2px outline weight with high-contrast badge silhouettes for 48x48 buttons',
          assetId: 'asset-ui-ref-sheet',
          naturalWidth: 640,
          naturalHeight: 400,
          fit: 'contain',
          tags: ['hud', 'icons', 'sheet'],
        },
      },
      {
        id: 'lnk-twitter-471bit',
        type: 'link',
        x: 504,
        y: 120,
        width: 348,
        height: 264,
        zIndex: 2,
        accent: 'blue',
        createdAt: t3,
        updatedAt: t1,
        data: {
          url: 'https://x.com/471bit/status/184210948271001',
          title: '471bit (@471bit) on X',
          description: 'Sharing a breakdown of crisp vector silhouettes, 2-tone bevel borders, and clean studs texture rhythm for Roblox UI badges.',
          author: '471bit',
          handle: '@471bit',
          siteName: 'X (Twitter)',
          isTwitter: true,
          note: 'Study the stroke-to-corner-radius ratio for our Shop & Pass cards.',
          tags: ['twitter', 'vectors', 'icons'],
        },
      },
      {
        id: 'pal-hud-tokens',
        type: 'palette',
        x: 504,
        y: 408,
        width: 348,
        height: 168,
        zIndex: 3,
        accent: 'default',
        createdAt: t3,
        updatedAt: t1,
        data: {
          title: 'Studio & HUD Surface Palette',
          swatches: [
            { id: 'sw-1', hex: '#131314', label: 'Base Surface' },
            { id: 'sw-2', hex: '#1E1F20', label: 'Card Panel' },
            { id: 'sw-3', hex: '#8AB4F8', label: 'Focus Blue' },
            { id: 'sw-4', hex: '#81C995', label: 'Reward Mint' },
            { id: 'sw-5', hex: '#FDD663', label: 'Boost Gold' },
          ],
        },
      },
      {
        id: 'txt-direction',
        type: 'text',
        x: 924,
        y: 72,
        width: 348,
        height: 288,
        zIndex: 4,
        accent: 'default',
        createdAt: t3,
        updatedAt: t1,
        data: {
          title: 'Art Direction Notes',
          body: '# Visual Hierarchy Rules\n\n- Keep surfaces **calm monochrome** so icons pop\n- Use `UIScale` spring tweens (`0.96 -> 1.0`) on hover\n- Avoid rainbow gradients; reserve accent color for primary CTA\n- Test readability at *720p mobile viewport*',
          tags: ['direction', 'polish'],
        },
      },
      {
        id: 'chk-ui-polish',
        type: 'checklist',
        x: 924,
        y: 384,
        width: 348,
        height: 288,
        zIndex: 5,
        accent: 'teal',
        createdAt: t3,
        updatedAt: t1,
        data: {
          title: 'UI Implementation Checklist',
          items: [
            { id: 'chk-1', text: 'Collect vector icon references from X', done: true },
            { id: 'chk-2', text: 'Lock 1px hairline border & corner tokens', done: true },
            { id: 'chk-3', text: 'Build reusable UIStroke + UIScale button module', done: true },
            { id: 'chk-4', text: 'Add gamepad focus ring navigation', done: false },
            { id: 'chk-5', text: 'Export final 256px crisp icon sheet', done: false },
          ],
        },
      },
      {
        id: 'cod-luau-tween',
        type: 'code',
        x: 72,
        y: 636,
        width: 528,
        height: 276,
        zIndex: 6,
        accent: 'violet',
        createdAt: t3,
        updatedAt: t1,
        data: {
          title: 'Spring Button Hover (Luau)',
          language: 'luau',
          code: 'local TweenService = game:GetService("TweenService")\nlocal SPRING = TweenInfo.new(0.18, Enum.EasingStyle.Quad, Enum.EasingDirection.Out)\n\nlocal function bindHover(button: GuiButton, scale: UIScale)\n\tbutton.MouseEnter:Connect(function()\n\t\tTweenService:Create(scale, SPRING, { Scale = 1.04 }):Play()\n\tend)\n\tbutton.MouseLeave:Connect(function()\n\t\tTweenService:Create(scale, SPRING, { Scale = 1.0 }):Play()\n\tend)\nend',
        },
      },
    ],
    edges: [
      {
        id: 'edge-sheet-notes',
        fromNodeId: 'lnk-twitter-471bit',
        fromSide: 'right',
        toNodeId: 'txt-direction',
        toSide: 'left',
        label: 'principles',
        style: 'solid',
      },
      {
        id: 'edge-notes-check',
        fromNodeId: 'txt-direction',
        fromSide: 'bottom',
        toNodeId: 'chk-ui-polish',
        toSide: 'top',
        style: 'solid',
      },
      {
        id: 'edge-sheet-code',
        fromNodeId: 'img-hud-sheet',
        fromSide: 'bottom',
        toNodeId: 'cod-luau-tween',
        toSide: 'top',
        label: 'motion',
        style: 'dashed',
      },
    ],
  };

  const gameLoopDoc: NodalDocument = {
    version: 1,
    id: 'doc-roblox-loop',
    title: 'Game Loop & Mechanics',
    createdAt: t3,
    updatedAt: t2,
    viewport: { x: 60, y: 50, zoom: 1 },
    grid: { visible: true, snap: true, size: 24 },
    tags: ['roblox', 'economy', 'luau'],
    nodes: [
      {
        id: 'grp-loop',
        type: 'group',
        x: 48,
        y: 48,
        width: 760,
        height: 400,
        zIndex: 0,
        accent: 'teal',
        createdAt: t3,
        updatedAt: t2,
        data: {
          title: 'Core Gameplay Loop',
          subtitle: 'Session retention cadence & ProfileStore persistence',
        },
      },
      {
        id: 'txt-loop',
        type: 'text',
        x: 72,
        y: 120,
        width: 320,
        height: 240,
        zIndex: 1,
        accent: 'default',
        createdAt: t3,
        updatedAt: t2,
        data: {
          title: 'Progression Cadence',
          body: '# Minute 1 to Minute 15\n\n- **0:00–0:30**: First win + immediate upgrade prompt\n- **2:00**: Unlock second zone gate\n- **5:00**: First rare egg hatch with celebration VFX\n- **10:00**: Rebirth teaser visible on HUD',
          tags: ['retention', 'onboarding'],
        },
      },
      {
        id: 'cod-profilestore',
        type: 'code',
        x: 432,
        y: 120,
        width: 350,
        height: 240,
        zIndex: 2,
        accent: 'blue',
        createdAt: t3,
        updatedAt: t2,
        data: {
          title: 'Player Data Schema (Luau)',
          language: 'luau',
          code: 'export type PlayerProfile = {\n\tCoins: number,\n\tRebirths: number,\n\tUnlockedZones: { [string]: boolean },\n\tInventory: { string },\n}\n\nlocal DEFAULT_DATA: PlayerProfile = {\n\tCoins = 0,\n\tRebirths = 0,\n\tUnlockedZones = { Starter = true },\n\tInventory = {},\n}',
        },
      },
      {
        id: 'chk-launch',
        type: 'checklist',
        x: 72,
        y: 480,
        width: 320,
        height: 210,
        zIndex: 3,
        accent: 'amber',
        createdAt: t3,
        updatedAt: t2,
        data: {
          title: 'Pre-Playtest Gate',
          items: [
            { id: 'g-1', text: 'Verify ProfileStore session lock on rejoin', done: true },
            { id: 'g-2', text: 'Balance zone 2 upgrade cost curve', done: false },
            { id: 'g-3', text: 'Audit RemoteEvent rate limits', done: false },
          ],
        },
      },
    ],
    edges: [
      {
        id: 'edge-loop-schema',
        fromNodeId: 'txt-loop',
        fromSide: 'right',
        toNodeId: 'cod-profilestore',
        toSide: 'left',
        label: 'persists',
        style: 'solid',
      },
    ],
  };

  const twitterDoc: NodalDocument = {
    version: 1,
    id: 'doc-twitter-artists',
    title: 'Twitter Vector Artists',
    createdAt: t3,
    updatedAt: t1,
    viewport: { x: 24, y: 24, zoom: 0.88 },
    grid: { visible: true, snap: true, size: 24 },
    tags: ['twitter', 'artstation', 'creators', 'vectors', 'icons'],
    nodes: [
      {
        id: 'crt-kurovectors',
        type: 'creator',
        x: 48,
        y: 48,
        width: 396,
        height: 312,
        zIndex: 1,
        accent: 'blue',
        createdAt: t3,
        updatedAt: t1,
        data: {
          platform: 'twitter',
          url: 'https://x.com/kurovectors',
          name: 'Kuro Vectors',
          handle: '@kurovectors',
          avatarUrl: makeAvatarSvgDataUrl('KV', '#8AB4F8'),
          bio: 'Game UI designer crafting crisp 2px geometric icons, calm dark HUDs, and tactile Roblox shop layouts.',
          summary:
            'Clean 2px outline voxel icons, disciplined 24px optical keylines, and restrained monochrome HUD cards with high mobile legibility.',
          aiNotes:
            'Match the 2px stroke-to-22% corner-radius proportion, calm monochrome card hierarchy, and subtle inner rim highlights without neon glow.',
          statsLabel: '48.2K followers · 312 posts',
          expanded: false,
          tags: ['icons', 'vectors', 'roblox-ui'],
          fetchedAt: t1,
          attachments: [
            {
              id: 'att-kv-1',
              kind: 'image',
              url: makeSvgDataUrl(STARTER_ART_VOXEL_BADGES_SVG),
              assetId: 'asset-art-badges',
              alt: '2px Vector Badge Pack keyline exploration',
              width: 480,
              height: 320,
            },
            {
              id: 'att-kv-2',
              kind: 'image',
              url: makeSvgDataUrl(STARTER_ART_HUD_CARD_SVG),
              assetId: 'asset-art-hud-card',
              alt: 'Monochrome HUD card hierarchy study',
              width: 480,
              height: 320,
            },
            {
              id: 'att-kv-3',
              kind: 'image',
              url: makeSvgDataUrl(STARTER_ART_RADIAL_MENU_SVG),
              assetId: 'asset-art-radial',
              alt: 'Radial ability menu ergonomics',
              width: 480,
              height: 320,
            },
            {
              id: 'att-kv-4',
              kind: 'image',
              url: makeSvgDataUrl(STARTER_ART_BEVEL_KIT_SVG),
              assetId: 'asset-art-bevel',
              alt: '22% corner radius bevel ratio rule',
              width: 480,
              height: 320,
            },
          ],
          posts: [
            {
              id: 'kv-post-1',
              url: 'https://x.com/kurovectors/status/185002918231',
              title: '24px Vector Badge Grid',
              text: 'Built a 24px keyline set for currency, VIP pass, and quest icons so every silhouette reads clearly at 48x48 on mobile.',
              publishedAt: '2026-12-08',
              attachments: [
                {
                  id: 'att-kv-p1',
                  kind: 'image',
                  url: makeSvgDataUrl(STARTER_ART_VOXEL_BADGES_SVG),
                  assetId: 'asset-art-badges',
                  alt: '2px Vector Badge Pack',
                },
              ],
            },
            {
              id: 'kv-post-2',
              url: 'https://x.com/kurovectors/status/184910445120',
              title: 'Calm Dark HUD Hierarchy',
              text: 'Swapping heavy drop shadows for 1px hairline separation cut visual noise in our shop dialog in half.',
              publishedAt: '2026-12-04',
              attachments: [
                {
                  id: 'att-kv-p2',
                  kind: 'image',
                  url: makeSvgDataUrl(STARTER_ART_HUD_CARD_SVG),
                  assetId: 'asset-art-hud-card',
                  alt: 'Monochrome HUD cards',
                },
              ],
            },
            {
              id: 'kv-post-3',
              url: 'https://x.com/kurovectors/status/184771002311',
              title: 'Controller Radial Wheel Spacing',
              text: 'Radial menus feel effortless when active segments highlight with a restrained single accent instead of rainbow gradients.',
              publishedAt: '2026-11-29',
              attachments: [
                {
                  id: 'att-kv-p3',
                  kind: 'image',
                  url: makeSvgDataUrl(STARTER_ART_RADIAL_MENU_SVG),
                  assetId: 'asset-art-radial',
                  alt: 'Radial ability menu',
                },
              ],
            },
          ],
        },
      },
      {
        id: 'pst-artstation-hud',
        type: 'post',
        x: 528,
        y: 48,
        width: 408,
        height: 372,
        zIndex: 2,
        accent: 'teal',
        createdAt: t3,
        updatedAt: t1,
        data: {
          platform: 'artstation',
          url: 'https://www.artstation.com/artwork/nodalHudKit',
          authorName: 'Sora Takahashi',
          authorHandle: 'soratakahashi',
          authorAvatar: makeAvatarSvgDataUrl('ST', '#5EEAD4'),
          title: 'Minimalist Sci-Fi Inventory & HUD Kit',
          text: 'Dark-surface inventory matrix with 1px hairline separation, calm tier chips, and crisp slot hover springs. Includes artwork sheet and motion turntable reel.',
          publishedAt: '2026-12-09',
          attachments: [
            {
              id: 'att-as-1',
              kind: 'image',
              url: makeSvgDataUrl(STARTER_ART_SCIFI_INVENTORY_SVG),
              assetId: 'asset-art-scifi-inv',
              alt: 'Loadout inventory matrix mockup',
              width: 600,
              height: 360,
            },
            {
              id: 'att-as-2',
              kind: 'video',
              url: 'https://www.artstation.com/artwork/nodalHudKit',
              thumbnailUrl: makeSvgDataUrl(STARTER_ART_TURNTABLE_POSTER_SVG),
              assetId: 'asset-art-turntable',
              alt: 'HUD hover & slot drag motion reel',
              width: 480,
              height: 270,
              durationSec: 24,
            },
          ],
          note: 'Great reference for inventory slot spacing and restrained tier badges.',
          tags: ['artstation', 'hud', 'inventory'],
          fetchedAt: t1,
        },
      },
      {
        id: 'pst-twitter-bevels',
        type: 'post',
        x: 972,
        y: 48,
        width: 372,
        height: 348,
        zIndex: 3,
        accent: 'violet',
        createdAt: t3,
        updatedAt: t1,
        data: {
          platform: 'twitter',
          url: 'https://x.com/471bit/status/184210948271001',
          authorName: '471bit',
          authorHandle: '@471bit',
          authorAvatar: makeAvatarSvgDataUrl('47', '#C4B5FD'),
          text: 'Why chunky 2px bevel silhouettes read 3x clearer on mobile Roblox screens: lock inner highlights to 12% opacity and round corners to 22% of badge height.',
          publishedAt: '2026-12-06',
          attachments: [
            {
              id: 'att-471-1',
              kind: 'image',
              url: makeSvgDataUrl(STARTER_ART_BEVEL_KIT_SVG),
              assetId: 'asset-art-bevel',
              alt: '22% corner radius bevel ratio rule',
              width: 480,
              height: 320,
            },
          ],
          note: 'Apply directly to VIP pass & daily reward icons.',
          tags: ['twitter', 'keylines', 'mobile-ui'],
          fetchedAt: t1,
        },
      },
      {
        id: 'img-keylines',
        type: 'image',
        x: 48,
        y: 408,
        width: 408,
        height: 288,
        zIndex: 4,
        accent: 'teal',
        createdAt: t3,
        updatedAt: t3,
        data: {
          title: '24px Icon Keyline Reference',
          caption: 'Consistent optical volume across circle, square, and triangle icons',
          assetId: 'asset-icon-grid',
          naturalWidth: 600,
          naturalHeight: 360,
          fit: 'contain',
          tags: ['keylines', 'grid'],
        },
      },
      {
        id: 'txt-bookmark-tips',
        type: 'text',
        x: 528,
        y: 456,
        width: 408,
        height: 272,
        zIndex: 5,
        accent: 'default',
        createdAt: t3,
        updatedAt: t1,
        data: {
          title: 'Smart Capture & MCP Workflow',
          body: '# Instant Reference Capture\n\n- Paste any `x.com/<user>` or `artstation.com/<artist>` URL with **Ctrl+V** to create a Creator card\n- Paste any X post or ArtStation artwork URL for a **Post** card with media gallery\n- Connect your AI in **Settings → MCP Servers** to share the canvas outline first and let it request individual cards as needed',
          tags: ['workflow', 'mcp'],
        },
      },
    ],
    edges: [
      {
        id: 'edge-c1-keyline',
        fromNodeId: 'crt-kurovectors',
        fromSide: 'bottom',
        toNodeId: 'img-keylines',
        toSide: 'top',
        label: 'keylines',
        style: 'solid',
      },
      {
        id: 'edge-c1-artstation',
        fromNodeId: 'crt-kurovectors',
        fromSide: 'right',
        toNodeId: 'pst-artstation-hud',
        toSide: 'left',
        label: 'hud study',
        style: 'dashed',
      },
    ],
  };

  return {
    rootPath: 'Nodal Workspace',
    folders: ['Roblox Development', 'Creator Bookmarks'],
    files: {
      [uiRefRel]: {
        relPath: uiRefRel,
        document: uiRefDoc,
        assets: {
          'asset-ui-ref-sheet': {
            mimeType: 'image/svg+xml',
            dataUrl: makeSvgDataUrl(STARTER_UI_SHEET_SVG),
          },
        },
      },
      [gameLoopRel]: {
        relPath: gameLoopRel,
        document: gameLoopDoc,
        assets: {},
      },
      [twitterRel]: {
        relPath: twitterRel,
        document: twitterDoc,
        assets: {
          'asset-icon-grid': {
            mimeType: 'image/svg+xml',
            dataUrl: makeSvgDataUrl(STARTER_ICON_GRID_SVG),
          },
          'asset-art-badges': {
            mimeType: 'image/svg+xml',
            dataUrl: makeSvgDataUrl(STARTER_ART_VOXEL_BADGES_SVG),
          },
          'asset-art-hud-card': {
            mimeType: 'image/svg+xml',
            dataUrl: makeSvgDataUrl(STARTER_ART_HUD_CARD_SVG),
          },
          'asset-art-radial': {
            mimeType: 'image/svg+xml',
            dataUrl: makeSvgDataUrl(STARTER_ART_RADIAL_MENU_SVG),
          },
          'asset-art-bevel': {
            mimeType: 'image/svg+xml',
            dataUrl: makeSvgDataUrl(STARTER_ART_BEVEL_KIT_SVG),
          },
          'asset-art-scifi-inv': {
            mimeType: 'image/svg+xml',
            dataUrl: makeSvgDataUrl(STARTER_ART_SCIFI_INVENTORY_SVG),
          },
          'asset-art-turntable': {
            mimeType: 'image/svg+xml',
            dataUrl: makeSvgDataUrl(STARTER_ART_TURNTABLE_POSTER_SVG),
          },
        },
      },
    },
    recentPaths: [
      `Nodal Workspace/${uiRefRel}`,
      `Nodal Workspace/${gameLoopRel}`,
      `Nodal Workspace/${twitterRel}`,
    ],
  };
}

function openBrowserDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(BROWSER_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(BROWSER_DB_STORE)) {
          db.createObjectStore(BROWSER_DB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readBrowserState(): Promise<BrowserWorkspaceState> {
  if (memoryFallbackState) {
    return memoryFallbackState;
  }

  const db = await openBrowserDb();
  if (db) {
    const stored = await new Promise<BrowserWorkspaceState | null>((resolve) => {
      try {
        const tx = db.transaction(BROWSER_DB_STORE, 'readonly');
        const store = tx.objectStore(BROWSER_DB_STORE);
        const req = store.get(BROWSER_STATE_KEY);
        req.onsuccess = () => resolve((req.result as BrowserWorkspaceState) ?? null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    if (stored && stored.files) {
      memoryFallbackState = stored;
      return stored;
    }
  }

  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(LOCAL_STORAGE_KEY) : null;
    if (raw) {
      const parsed = JSON.parse(raw) as BrowserWorkspaceState;
      if (parsed && parsed.files) {
        memoryFallbackState = parsed;
        return parsed;
      }
    }
  } catch {
    // Ignore storage read errors in restricted contexts.
  }

  const starter = createStarterWorkspaceState();
  await writeBrowserState(starter);
  return starter;
}

async function writeBrowserState(state: BrowserWorkspaceState): Promise<void> {
  memoryFallbackState = state;

  const db = await openBrowserDb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(BROWSER_DB_STORE, 'readwrite');
        tx.objectStore(BROWSER_DB_STORE).put(state, BROWSER_STATE_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(state));
    }
  } catch {
    // Quota exceeded when large images are stored; IndexedDB already holds them.
  }
}

function buildWorkspaceTreeFromBrowserState(state: BrowserWorkspaceState): WorkspaceTree {
  const folderMap = new Map<string, WorkspaceNode>();
  const rootEntries: WorkspaceNode[] = [];

  const ensureFolderNode = (folderRel: string): WorkspaceNode => {
    const existing = folderMap.get(folderRel);
    if (existing) return existing;

    const parts = folderRel.split('/');
    const name = parts[parts.length - 1];
    const node: WorkspaceNode = {
      kind: 'folder',
      name,
      relPath: folderRel,
      absPath: toVirtualAbsPath(state.rootPath, folderRel),
      children: [],
    };
    folderMap.set(folderRel, node);

    if (parts.length === 1) {
      rootEntries.push(node);
    } else {
      const parentRel = parts.slice(0, -1).join('/');
      const parentNode = ensureFolderNode(parentRel);
      parentNode.children = parentNode.children ?? [];
      parentNode.children.push(node);
    }
    return node;
  };

  for (const folder of state.folders) {
    const clean = normalizeRelPath(folder);
    if (clean) ensureFolderNode(clean);
  }

  for (const record of Object.values(state.files)) {
    const cleanRel = normalizeRelPath(record.relPath);
    const parts = cleanRel.split('/');
    const name = parts[parts.length - 1];
    const fileNode: WorkspaceNode = {
      kind: 'file',
      name,
      relPath: cleanRel,
      absPath: toVirtualAbsPath(state.rootPath, cleanRel),
      updatedAt: record.document.updatedAt,
      nodeCount: record.document.nodes.length,
      tags: record.document.tags,
    };

    if (parts.length === 1) {
      rootEntries.push(fileNode);
    } else {
      const parentRel = parts.slice(0, -1).join('/');
      const parentNode = ensureFolderNode(parentRel);
      parentNode.children = parentNode.children ?? [];
      parentNode.children.push(fileNode);
    }
  }

  const sortNodes = (nodes: WorkspaceNode[]) => {
    nodes.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });
    for (const node of nodes) {
      if (node.children) sortNodes(node.children);
    }
  };
  sortNodes(rootEntries);

  const recentFiles: RecentFileEntry[] = [];
  const seen = new Set<string>();

  const pushRecent = (absPath: string) => {
    if (seen.has(absPath)) return;
    const rel = fromVirtualAbsPath(state.rootPath, absPath);
    if (!rel || !state.files[rel]) return;
    const record = state.files[rel];
    const parts = rel.split('/');
    const fileName = parts[parts.length - 1];
    const folderLabel = parts.length > 1 ? parts.slice(0, -1).join(' / ') : 'Workspace Root';
    seen.add(absPath);
    recentFiles.push({
      name: fileName,
      relPath: rel,
      absPath,
      folderLabel,
      updatedAt: record.document.updatedAt,
      nodeCount: record.document.nodes.length,
      tags: record.document.tags,
    });
  };

  for (const recentAbs of state.recentPaths) {
    pushRecent(recentAbs);
  }
  const allSorted = Object.values(state.files).sort((a, b) =>
    b.document.updatedAt.localeCompare(a.document.updatedAt),
  );
  for (const record of allSorted) {
    pushRecent(toVirtualAbsPath(state.rootPath, record.relPath));
  }

  return {
    rootPath: state.rootPath,
    entries: rootEntries,
    recentFiles: recentFiles.slice(0, 12),
    pendingOpenFile: null,
  };
}

function touchRecentPath(state: BrowserWorkspaceState, absPath: string): void {
  state.recentPaths = [absPath, ...state.recentPaths.filter((p) => p !== absPath)].slice(0, 20);
}

function buildBrowserLinkMetadata(rawUrl: string): LinkMetadata {
  const trimmed = rawUrl.trim();
  const normalizedUrl = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(normalizedUrl);
  } catch {
    return {
      url: trimmed,
      title: trimmed || 'Untitled Link',
      description: 'Reference link',
      isTwitter: false,
    };
  }

  const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
  const pathParts = parsed.pathname.split('/').filter(Boolean);

  const isTwitter =
    host === 'x.com' ||
    host === 'twitter.com' ||
    host === 'mobile.twitter.com' ||
    host === 'fxtwitter.com' ||
    host === 'vxtwitter.com';

  if (isTwitter) {
    const rawHandle = pathParts[0] && pathParts[0] !== 'i' ? pathParts[0].replace(/^@/, '') : 'creator';
    const handle = `@${rawHandle}`;
    const isStatus = pathParts[1] === 'status' && Boolean(pathParts[2]);
    return {
      url: parsed.toString(),
      title: isStatus ? `${rawHandle} (${handle}) on X` : `${handle} — X Profile`,
      description: isStatus
        ? `Bookmarked post #${pathParts[2]} by ${handle}. Open on X or attach your visual research notes below.`
        : `Creator profile for ${handle} on X. Gather reference posts, icon packs, and motion threads.`,
      author: rawHandle,
      handle,
      siteName: 'X (Twitter)',
      isTwitter: true,
    };
  }

  const cleanSlug = (slug: string) =>
    decodeURIComponent(slug)
      .replace(/[-_]+/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());

  if (host === 'github.com' && pathParts.length >= 2) {
    return {
      url: parsed.toString(),
      title: `${pathParts[0]}/${pathParts[1]}`,
      description: `GitHub repository by ${pathParts[0]} (${parsed.pathname}).`,
      author: pathParts[0],
      siteName: 'GitHub',
      isTwitter: false,
    };
  }

  if (host === 'devforum.roblox.com') {
    const topicSlug = pathParts[0] === 't' && pathParts[1] ? cleanSlug(pathParts[1]) : 'Roblox DevForum Topic';
    return {
      url: parsed.toString(),
      title: topicSlug,
      description: 'Roblox Developer Forum discussion, open-source module, or resource breakdown.',
      siteName: 'Roblox DevForum',
      isTwitter: false,
    };
  }

  if (host === 'create.roblox.com') {
    const lastSeg = pathParts[pathParts.length - 1];
    return {
      url: parsed.toString(),
      title: lastSeg ? `Roblox Docs — ${cleanSlug(lastSeg)}` : 'Roblox Creator Hub',
      description: 'Official Roblox Engine API documentation, Studio guides, and UI layout specs.',
      siteName: 'Roblox Creator Hub',
      isTwitter: false,
    };
  }

  if (host === 'figma.com') {
    const nameSeg = pathParts[2] ? cleanSlug(pathParts[2]) : 'Figma Design File';
    return {
      url: parsed.toString(),
      title: nameSeg,
      description: 'Interactive Figma UI mockup, design system tokens, or vector icon kit.',
      siteName: 'Figma',
      isTwitter: false,
    };
  }

  const tail = pathParts[pathParts.length - 1];
  return {
    url: parsed.toString(),
    title: tail ? `${cleanSlug(tail)} — ${host}` : host,
    description: `Saved web reference from ${host}.`,
    siteName: host,
    isTwitter: false,
  };
}

// ============================================================================
// Unified IPC API (Tauri v2 Native + Seamless Browser Fallback)
// ============================================================================

export async function getWorkspaceTree(): Promise<WorkspaceTree> {
  if (isTauriRuntime()) {
    return invoke<WorkspaceTree>('get_workspace_tree');
  }
  const state = await readBrowserState();
  return buildWorkspaceTreeFromBrowserState(state);
}

export async function setWorkspaceRoot(rootPath: string): Promise<WorkspaceTree> {
  if (isTauriRuntime()) {
    return invoke<WorkspaceTree>('set_workspace_root', { rootPath });
  }
  const state = await readBrowserState();
  const nextRoot = rootPath.trim() || 'Nodal Workspace';
  const prevRoot = state.rootPath;
  state.rootPath = nextRoot;
  state.recentPaths = state.recentPaths.map((p) =>
    p.startsWith(`${prevRoot}/`) ? `${nextRoot}/${p.slice(prevRoot.length + 1)}` : p,
  );
  await writeBrowserState(state);
  return buildWorkspaceTreeFromBrowserState(state);
}

export async function createFolder(
  parentRelPath: string,
  name: string,
): Promise<WorkspaceTree> {
  if (isTauriRuntime()) {
    return invoke<WorkspaceTree>('create_folder', { parentRelPath, name });
  }
  const state = await readBrowserState();
  const cleanName = name.trim().replace(/[\\/]+/g, '-');
  if (!cleanName) throw new Error('Folder name cannot be empty.');
  const folderRel = joinRelPath(parentRelPath, cleanName);
  if (!state.folders.includes(folderRel)) {
    state.folders.push(folderRel);
  }
  await writeBrowserState(state);
  return buildWorkspaceTreeFromBrowserState(state);
}

export async function renameEntry(
  relPath: string,
  newName: string,
): Promise<RenameEntryResult> {
  if (isTauriRuntime()) {
    return invoke<RenameEntryResult>('rename_entry', { relPath, newName });
  }
  const state = await readBrowserState();
  const cleanOldRel = normalizeRelPath(relPath);
  const parts = cleanOldRel.split('/');
  const parentRel = parts.slice(0, -1).join('/');
  const isFile = Boolean(state.files[cleanOldRel]);

  const cleanNewName = isFile
    ? ensureNodalExtension(newName.replace(/[\\/]+/g, '-'))
    : newName.trim().replace(/[\\/]+/g, '-');
  if (!cleanNewName) throw new Error('Name cannot be empty.');

  const newRelPath = joinRelPath(parentRel, cleanNewName);
  const oldPath = toVirtualAbsPath(state.rootPath, cleanOldRel);
  const newPath = toVirtualAbsPath(state.rootPath, newRelPath);

  if (newRelPath !== cleanOldRel && (state.files[newRelPath] || state.folders.includes(newRelPath))) {
    throw new Error(`An entry named "${cleanNewName}" already exists here.`);
  }
  if (isFile) {
    const record = state.files[cleanOldRel];
    delete state.files[cleanOldRel];
    record.relPath = newRelPath;
    record.document = {
      ...record.document,
      title: stripNodalExtension(cleanNewName),
      updatedAt: nowIso(),
    };
    state.files[newRelPath] = record;
    state.recentPaths = state.recentPaths.map((p) => (p === oldPath ? newPath : p));
  } else {
    const oldPrefix = `${cleanOldRel}/`;
    state.folders = state.folders.map((f) => {
      if (f === cleanOldRel) return newRelPath;
      if (f.startsWith(oldPrefix)) return `${newRelPath}/${f.slice(oldPrefix.length)}`;
      return f;
    });
    const nextFiles: Record<string, BrowserFileRecord> = {};
    for (const [k, rec] of Object.entries(state.files)) {
      if (k.startsWith(oldPrefix)) {
        const mappedRel = `${newRelPath}/${k.slice(oldPrefix.length)}`;
        nextFiles[mappedRel] = { ...rec, relPath: mappedRel };
      } else {
        nextFiles[k] = rec;
      }
    }
    state.files = nextFiles;
    const oldAbsPrefix = `${oldPath}/`;
    state.recentPaths = state.recentPaths.map((p) =>
      p.startsWith(oldAbsPrefix) ? `${newPath}/${p.slice(oldAbsPrefix.length)}` : p,
    );
  }

  await writeBrowserState(state);
  return {
    oldPath,
    newPath,
    newRelPath,
    tree: buildWorkspaceTreeFromBrowserState(state),
  };
}

export async function deleteEntry(relPath: string): Promise<WorkspaceTree> {
  if (isTauriRuntime()) {
    return invoke<WorkspaceTree>('delete_entry', { relPath });
  }
  const state = await readBrowserState();
  const cleanRel = normalizeRelPath(relPath);
  const prefix = `${cleanRel}/`;

  if (state.files[cleanRel]) {
    delete state.files[cleanRel];
  } else {
    state.folders = state.folders.filter((f) => f !== cleanRel && !f.startsWith(prefix));
    for (const key of Object.keys(state.files)) {
      if (key.startsWith(prefix)) {
        delete state.files[key];
      }
    }
  }

  const removedAbs = toVirtualAbsPath(state.rootPath, cleanRel);
  state.recentPaths = state.recentPaths.filter(
    (p) => p !== removedAbs && !p.startsWith(`${removedAbs}/`),
  );

  await writeBrowserState(state);
  return buildWorkspaceTreeFromBrowserState(state);
}

export async function moveEntry(
  sourceRelPath: string,
  targetFolderRelPath: string,
): Promise<MoveEntryResult> {
  if (isTauriRuntime()) {
    return invoke<MoveEntryResult>('move_entry', {
      sourceRelPath,
      targetFolderRelPath,
    });
  }
  const state = await readBrowserState();
  const cleanSource = normalizeRelPath(sourceRelPath);
  const cleanTarget = normalizeRelPath(targetFolderRelPath);
  const baseName = cleanSource.split('/').pop() ?? cleanSource;
  const newRelPath = joinRelPath(cleanTarget, baseName);

  if (
    cleanSource === newRelPath ||
    (cleanTarget !== '' && cleanTarget.startsWith(`${cleanSource}/`))
  ) {
    const samePath = toVirtualAbsPath(state.rootPath, cleanSource);
    return {
      oldPath: samePath,
      newPath: samePath,
      newRelPath: cleanSource,
      tree: buildWorkspaceTreeFromBrowserState(state),
    };
  }

  if (state.files[newRelPath] || state.folders.includes(newRelPath)) {
    throw new Error(`An entry named "${baseName}" already exists in the destination folder.`);
  }

  const oldPath = toVirtualAbsPath(state.rootPath, cleanSource);
  const newPath = toVirtualAbsPath(state.rootPath, newRelPath);

  if (cleanTarget && !state.folders.includes(cleanTarget)) {
    state.folders.push(cleanTarget);
  }

  if (state.files[cleanSource]) {
    const rec = state.files[cleanSource];
    delete state.files[cleanSource];
    state.files[newRelPath] = { ...rec, relPath: newRelPath };
    state.recentPaths = state.recentPaths.map((p) => (p === oldPath ? newPath : p));
  } else {
    const oldPrefix = `${cleanSource}/`;
    state.folders = state.folders.map((f) => {
      if (f === cleanSource) return newRelPath;
      if (f.startsWith(oldPrefix)) return `${newRelPath}/${f.slice(oldPrefix.length)}`;
      return f;
    });
    const nextFiles: Record<string, BrowserFileRecord> = {};
    for (const [k, rec] of Object.entries(state.files)) {
      if (k.startsWith(oldPrefix)) {
        const mappedRel = `${newRelPath}/${k.slice(oldPrefix.length)}`;
        nextFiles[mappedRel] = { ...rec, relPath: mappedRel };
      } else {
        nextFiles[k] = rec;
      }
    }
    state.files = nextFiles;
    const oldAbsPrefix = `${oldPath}/`;
    state.recentPaths = state.recentPaths.map((p) =>
      p.startsWith(oldAbsPrefix) ? `${newPath}/${p.slice(oldAbsPrefix.length)}` : p,
    );
  }

  await writeBrowserState(state);
  return {
    oldPath,
    newPath,
    newRelPath,
    tree: buildWorkspaceTreeFromBrowserState(state),
  };
}

export async function createCanvas(
  parentRelPath: string,
  name: string,
  template: CanvasTemplateId = 'blank',
): Promise<CreateCanvasResult> {
  if (isTauriRuntime()) {
    return invoke<CreateCanvasResult>('create_canvas', {
      parentRelPath,
      name,
      template,
    });
  }
  const state = await readBrowserState();
  const cleanParent = normalizeRelPath(parentRelPath);
  if (cleanParent && !state.folders.includes(cleanParent)) {
    state.folders.push(cleanParent);
  }

  let fileName = ensureNodalExtension(name.replace(/[\\/]+/g, '-'));
  let relPath = joinRelPath(cleanParent, fileName);
  let suffix = 2;
  while (state.files[relPath]) {
    const stem = stripNodalExtension(fileName);
    relPath = joinRelPath(cleanParent, `${stem} ${suffix}${NODAL_FILE_EXTENSION}`);
    suffix++;
  }
  fileName = relPath.split('/').pop() ?? fileName;

  const { document, assets } = createTemplateDocument(fileName, template);
  state.files[relPath] = { relPath, document, assets };
  const absPath = toVirtualAbsPath(state.rootPath, relPath);
  touchRecentPath(state, absPath);

  await writeBrowserState(state);
  return {
    canvas: {
      path: absPath,
      relPath,
      document,
      assets,
    },
    tree: buildWorkspaceTreeFromBrowserState(state),
  };
}

/** Read only what the Home card needs, without opening or reordering canvases. */
export async function previewCanvas(path: string): Promise<PreviewGraph> {
  if (isTauriRuntime()) return invoke<PreviewGraph>('preview_canvas', { path });
  const state = await readBrowserState();
  const rel = fromVirtualAbsPath(state.rootPath, path) ?? normalizeRelPath(path);
  const record = pendingBrowserFiles.get(path) ?? state.files[rel];
  if (!record) throw new Error('Preview unavailable');
  return browserPreview(record.document, record.assets);
}

export async function openCanvas(path: string): Promise<LoadedCanvas> {
  if (isTauriRuntime()) {
    return invoke<LoadedCanvas>('open_canvas', { path });
  }

  const pending = pendingBrowserFiles.get(path);
  if (pending) {
    return {
      path,
      relPath: null,
      document: structuredClone(pending.document),
      assets: structuredClone(pending.assets),
    };
  }

  const state = await readBrowserState();
  const rel = fromVirtualAbsPath(state.rootPath, path) ?? normalizeRelPath(path);
  const record = state.files[rel];
  if (!record) {
    throw new Error(`Canvas not found: ${path}`);
  }
  const absPath = toVirtualAbsPath(state.rootPath, rel);
  touchRecentPath(state, absPath);
  await writeBrowserState(state);

  return {
    path: absPath,
    relPath: rel,
    document: structuredClone(record.document),
    assets: structuredClone(record.assets),
  };
}

export async function saveCanvas(
  path: string,
  document: NodalDocument,
  assets: NodalAssetMap,
): Promise<SaveCanvasResult> {
  if (isTauriRuntime()) {
    return invoke<SaveCanvasResult>('save_canvas', { path, document, assets });
  }

  const updatedDoc: NodalDocument = {
    ...document,
    updatedAt: nowIso(),
  };
  const encoded = encodeNodalBinary(updatedDoc, assets);

  if (pendingBrowserFiles.has(path)) {
    const existing = pendingBrowserFiles.get(path)!;
    pendingBrowserFiles.set(path, {
      ...existing,
      document: structuredClone(updatedDoc),
      assets: structuredClone(assets),
    });
    return {
      path,
      updatedAt: updatedDoc.updatedAt,
      byteSize: encoded.byteLength,
    };
  }

  const state = await readBrowserState();
  const rel = fromVirtualAbsPath(state.rootPath, path) ?? normalizeRelPath(path);
  state.files[rel] = {
    relPath: rel,
    document: structuredClone(updatedDoc),
    assets: structuredClone(assets),
  };
  const absPath = toVirtualAbsPath(state.rootPath, rel);
  touchRecentPath(state, absPath);
  await writeBrowserState(state);

  return {
    path: absPath,
    updatedAt: updatedDoc.updatedAt,
    byteSize: encoded.byteLength,
  };
}

export async function exportCanvasCopy(
  sourcePath: string,
  options?: {
    destPath?: string;
    document?: NodalDocument;
    assets?: NodalAssetMap;
  },
): Promise<ExportCanvasResult | null> {
  if (isTauriRuntime()) {
    let destPath = options?.destPath;
    if (!destPath) {
      const defaultName = ensureNodalExtension(
        options?.document?.title || sourcePath.split(/[\\/]/).pop() || 'canvas',
      );
      const picked = await saveDialog({
        title: 'Export .nodal Canvas',
        defaultPath: defaultName,
        filters: [{ name: 'Nodal Canvas', extensions: ['nodal'] }],
      });
      if (!picked) return null;
      destPath = picked;
    }
    return invoke<ExportCanvasResult>('export_canvas_copy', {
      sourcePath,
      destPath,
      document: options?.document,
      assets: options?.assets,
    });
  }

  let doc = options?.document;
  let assets = options?.assets ?? {};
  if (!doc) {
    const loaded = await openCanvas(sourcePath);
    doc = loaded.document;
    assets = loaded.assets;
  }

  const bytes = encodeNodalBinary(doc, assets);
  const fileName = ensureNodalExtension(doc.title || 'canvas');

  if (typeof document !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: NODAL_MIME_TYPE });
    const blobUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  }

  return {
    exportedPath: fileName,
    byteSize: bytes.byteLength,
  };
}

export async function importCanvasFile(
  sourcePath: string,
  targetFolderRelPath = '',
): Promise<CreateCanvasResult> {
  if (isTauriRuntime()) {
    return invoke<CreateCanvasResult>('import_canvas_file', {
      sourcePath,
      targetFolderRelPath,
    });
  }

  const pending = pendingBrowserFiles.get(sourcePath);
  if (!pending) {
    throw new Error(`No imported .nodal file found for "${sourcePath}".`);
  }

  const state = await readBrowserState();
  const cleanTarget = normalizeRelPath(targetFolderRelPath);
  if (cleanTarget && !state.folders.includes(cleanTarget)) {
    state.folders.push(cleanTarget);
  }

  const baseName = ensureNodalExtension(pending.fileName || pending.document.title);
  let relPath = joinRelPath(cleanTarget, baseName);
  let suffix = 2;
  while (state.files[relPath]) {
    const stem = stripNodalExtension(baseName);
    relPath = joinRelPath(cleanTarget, `${stem} ${suffix}${NODAL_FILE_EXTENSION}`);
    suffix++;
  }

  const importedDoc: NodalDocument = {
    ...structuredClone(pending.document),
    title: stripNodalExtension(relPath.split('/').pop() ?? baseName),
    updatedAt: nowIso(),
  };
  const importedAssets = structuredClone(pending.assets);

  state.files[relPath] = {
    relPath,
    document: importedDoc,
    assets: importedAssets,
  };
  const absPath = toVirtualAbsPath(state.rootPath, relPath);
  touchRecentPath(state, absPath);
  await writeBrowserState(state);

  return {
    canvas: {
      path: absPath,
      relPath,
      document: importedDoc,
      assets: importedAssets,
    },
    tree: buildWorkspaceTreeFromBrowserState(state),
  };
}

/**
 * Helper for browser drag-and-drop or direct Uint8Array `.nodal` import.
 */
export async function importNodalBinaryBytes(
  fileName: string,
  bytes: Uint8Array,
  targetFolderRelPath = '',
): Promise<CreateCanvasResult> {
  if (isTauriRuntime()) {
    const metadata = new URLSearchParams({ name: fileName, folder: targetFolderRelPath });
    return invoke<CreateCanvasResult>('import_canvas_bytes', bytes, {
      headers: { 'x-nodal-import': metadata.toString() },
    });
  }
  const decoded = decodeNodalBinary(bytes);
  const virtualKey = `external://${ensureNodalExtension(fileName)}`;
  pendingBrowserFiles.set(virtualKey, {
    fileName: ensureNodalExtension(fileName),
    document: decoded.document,
    assets: decoded.assets,
  });
  return importCanvasFile(virtualKey, targetFolderRelPath);
}

export async function fetchLinkMetadata(url: string): Promise<LinkMetadata> {
  if (isTauriRuntime()) {
    return invoke<LinkMetadata>('fetch_link_metadata', { url });
  }
  await new Promise((resolve) => setTimeout(resolve, 90));
  return buildBrowserLinkMetadata(url);
}

export async function getStartupOpenFile(): Promise<string | null> {
  if (isTauriRuntime()) {
    return invoke<string | null>('get_startup_open_file');
  }
  return null;
}

export async function openExternalUrl(url: string): Promise<void> {
  if (isTauriRuntime()) {
    await invoke<void>('open_external_url', { url });
    return;
  }
  if (typeof window !== 'undefined') {
    const normalized = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    window.open(normalized, '_blank', 'noopener,noreferrer');
  }
}

export async function openNodalFileDialog(): Promise<string | null> {
  if (isTauriRuntime()) {
    return invoke<string | null>('open_nodal_file_dialog');
  }

  if (typeof document === 'undefined') {
    return null;
  }

  return new Promise<string | null>((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = `${NODAL_FILE_EXTENSION},${NODAL_MIME_TYPE}`;
    input.style.display = 'none';
    document.body.appendChild(input);

    let settled = false;
    const cleanup = () => {
      input.remove();
    };

    input.addEventListener('cancel', () => {
      if (!settled) {
        settled = true;
        cleanup();
        resolve(null);
      }
    });

    input.addEventListener('change', async () => {
      if (settled) return;
      settled = true;
      const file = input.files?.[0];
      cleanup();
      if (!file) {
        resolve(null);
        return;
      }
      try {
        const buffer = await file.arrayBuffer();
        const decoded = decodeNodalBinary(new Uint8Array(buffer));
        const virtualPath = `external://${ensureNodalExtension(file.name)}`;
        pendingBrowserFiles.set(virtualPath, {
          fileName: ensureNodalExtension(file.name),
          document: decoded.document,
          assets: decoded.assets,
        });
        resolve(virtualPath);
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });

    input.click();
  });
}

export async function pickWorkspaceFolderDialog(): Promise<string | null> {
  if (isTauriRuntime()) {
    return invoke<string | null>('pick_workspace_folder_dialog');
  }
  return null;
}

export function onExternalOpenFile(cb: (filePath: string) => void): () => void {
  if (isTauriRuntime()) {
    let disposed = false;
    let unlistenFn: (() => void) | null = null;
    void listen<string>(EXTERNAL_BROWSER_EVENT, (event) => {
      if (!disposed && typeof event.payload === 'string' && event.payload.length > 0) {
        cb(event.payload);
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenFn = unlisten;
      }
    });
    return () => {
      disposed = true;
      if (unlistenFn) unlistenFn();
    };
  }

  if (typeof window === 'undefined') {
    return () => {};
  }

  const handler = (event: Event) => {
    const custom = event as CustomEvent<string>;
    if (typeof custom.detail === 'string' && custom.detail.length > 0) {
      cb(custom.detail);
    }
  };
  window.addEventListener(EXTERNAL_BROWSER_EVENT, handler);
  return () => window.removeEventListener(EXTERNAL_BROWSER_EVENT, handler);
}

// ============================================================================
// V2: Smart Social / Creator & Post Importer (Tauri Native + Browser Fallback)
// ============================================================================

function formatCompactCount(value: number | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(value);
}

function humanizeHandle(raw: string): string {
  const cleaned = raw.replace(/^@/, '').replace(/[-_]+/g, ' ').trim();
  if (!cleaned) return 'Creator';
  return cleaned.replace(/\b\w/g, (c) => c.toUpperCase());
}

function platformAccentHex(platform: SocialPlatform): string {
  switch (platform) {
    case 'twitter':
      return '#8AB4F8';
    case 'artstation':
      return '#5EEAD4';
    case 'dribbble':
      return '#FDA4AF';
    case 'behance':
      return '#93C5FD';
    case 'youtube':
      return '#F28B82';
    case 'github':
      return '#C4B5FD';
    default:
      return '#8AB4F8';
  }
}

function buildFallbackCreatorData(
  platform: SocialPlatform,
  normalizedUrl: string,
  rawHandle?: string,
): CreatorNodeData {
  const ts = nowIso();
  const cleanHandle = (rawHandle || 'creator').replace(/^@/, '');
  const displayHandle =
    platform === 'twitter' || platform === 'youtube' || platform === 'github'
      ? `@${cleanHandle}`
      : cleanHandle;
  const displayName = humanizeHandle(cleanHandle);
  const accent = platformAccentHex(platform);

  const sampleAttachments: SocialAttachment[] = [
    {
      id: generateId('att'),
      kind: 'image',
      url: makeSvgDataUrl(
        platform === 'artstation' ? STARTER_ART_SCIFI_INVENTORY_SVG : STARTER_ART_VOXEL_BADGES_SVG,
      ),
      alt: `${displayName} featured reference sheet`,
      width: 480,
      height: 320,
    },
    {
      id: generateId('att'),
      kind: 'image',
      url: makeSvgDataUrl(STARTER_ART_HUD_CARD_SVG),
      alt: `${displayName} interface layout breakdown`,
      width: 480,
      height: 320,
    },
    {
      id: generateId('att'),
      kind: 'image',
      url: makeSvgDataUrl(STARTER_ART_RADIAL_MENU_SVG),
      alt: `${displayName} interaction study`,
      width: 480,
      height: 320,
    },
    {
      id: generateId('att'),
      kind: 'image',
      url: makeSvgDataUrl(STARTER_ART_BEVEL_KIT_SVG),
      alt: `${displayName} silhouette & trim study`,
      width: 480,
      height: 320,
    },
  ];

  const isArtStation = platform === 'artstation';
  const summary = isArtStation
    ? `ArtStation portfolio for ${displayName} — concept art, clean interface frames, and game-ready visual studies.`
    : platform === 'twitter'
      ? `${displayName} (${displayHandle}) on X — curated visual references, UI icon breakdowns, and design threads.`
      : `${displayName} on ${platform} — saved creator profile for visual style and asset research.`;

  return {
    platform,
    url: normalizedUrl,
    name: displayName,
    handle: displayHandle,
    avatarUrl: makeAvatarSvgDataUrl(displayName.slice(0, 2), accent),
    bio: isArtStation
      ? `3D / UI Concept Artist on ArtStation (${displayHandle}). Portfolio studies, HUD explorations, and material breakdowns.`
      : `Creator profile (${displayHandle}) bookmarked in Nodal for visual craft, layout rhythm, and reference study.`,
    summary,
    aiNotes:
      'Focus on visual hierarchy, silhouette clarity, surface contrast, and repeatable component proportions.',
    statsLabel: isArtStation ? 'ArtStation Portfolio · 4 curated pieces' : 'Creator Profile · 3 saved posts',
    expanded: false,
    fetchedAt: ts,
    tags: [platform, 'creator', 'reference'],
    attachments: sampleAttachments,
    posts: [
      {
        id: generateId('post'),
        url: normalizedUrl,
        title: isArtStation ? 'HUD & Inventory Concept Sheet' : 'Pinned Iconography Breakdown',
        text: isArtStation
          ? 'Layered interface composition with 1px structural borders, restrained accent emphasis, and readable slot states.'
          : 'Exploring crisp 2px geometric icon silhouettes with balanced negative space for small HUD buttons.',
        publishedAt: ts.slice(0, 10),
        attachments: [sampleAttachments[0]],
      },
      {
        id: generateId('post'),
        url: normalizedUrl,
        title: isArtStation ? 'Radial Ability Menu Exploration' : 'Surface & Contrast Study',
        text: 'Clean neutral surfaces let focal game art and interactive states stand out without competing noise.',
        publishedAt: ts.slice(0, 10),
        attachments: [sampleAttachments[1]],
      },
      {
        id: generateId('post'),
        url: normalizedUrl,
        title: isArtStation ? 'Trim & Silhouette Proportions' : 'Corner Radius & Micro-Motion',
        text: 'Consistent optical padding and gentle hover lift keep complex menus calm and scannable.',
        publishedAt: ts.slice(0, 10),
        attachments: [sampleAttachments[2]],
      },
    ],
  };
}

function buildFallbackPostData(
  platform: SocialPlatform,
  normalizedUrl: string,
  rawHandle?: string,
  postId?: string,
): PostNodeData {
  const ts = nowIso();
  const cleanHandle = (rawHandle || (platform === 'artstation' ? 'artist' : 'creator')).replace(/^@/, '');
  const displayHandle =
    platform === 'twitter' || platform === 'youtube' || platform === 'github'
      ? `@${cleanHandle}`
      : cleanHandle;
  const authorName = humanizeHandle(cleanHandle);
  const accent = platformAccentHex(platform);

  if (platform === 'artstation') {
    return {
      platform: 'artstation',
      url: normalizedUrl,
      authorName,
      authorHandle: displayHandle,
      authorAvatar: makeAvatarSvgDataUrl(authorName.slice(0, 2), accent),
      title: postId ? `ArtStation Artwork (${postId})` : 'ArtStation Artwork Reference',
      text: 'Captured ArtStation project featuring high-contrast HUD layouts, modular icon frames, and an animated turnaround preview.',
      publishedAt: ts.slice(0, 10),
      attachments: [
        {
          id: generateId('att'),
          kind: 'image',
          url: makeSvgDataUrl(STARTER_ART_SCIFI_INVENTORY_SVG),
          alt: 'ArtStation primary artwork frame',
          width: 600,
          height: 360,
        },
        {
          id: generateId('att'),
          kind: 'video',
          url: normalizedUrl,
          thumbnailUrl: makeSvgDataUrl(STARTER_ART_TURNTABLE_POSTER_SVG),
          alt: 'Artwork motion turnaround preview',
          width: 480,
          height: 270,
          durationSec: 18,
        },
      ],
      note: 'Click any image to open full-resolution lightbox or add personal study notes.',
      tags: ['artstation', 'artwork', 'reference'],
      fetchedAt: ts,
    };
  }

  if (platform === 'youtube') {
    return {
      platform: 'youtube',
      url: normalizedUrl,
      authorName,
      authorHandle: displayHandle,
      authorAvatar: makeAvatarSvgDataUrl('YT', accent),
      title: postId ? `YouTube Breakdown (${postId})` : 'YouTube Video Reference',
      text: 'Bookmarked video reference for motion study, UI polish, or gameplay breakdown.',
      publishedAt: ts.slice(0, 10),
      attachments: [
        {
          id: generateId('att'),
          kind: 'video',
          url: normalizedUrl,
          thumbnailUrl: makeSvgDataUrl(STARTER_ART_TURNTABLE_POSTER_SVG),
          alt: 'YouTube video preview',
          width: 480,
          height: 270,
          durationSec: 145,
        },
      ],
      note: 'Timestamp key motion curves and UI transitions below.',
      tags: ['youtube', 'video', 'motion'],
      fetchedAt: ts,
    };
  }

  return {
    platform,
    url: normalizedUrl,
    authorName,
    authorHandle: displayHandle,
    authorAvatar: makeAvatarSvgDataUrl(authorName.slice(0, 2), accent),
    title: platform === 'twitter' ? undefined : `${humanizeHandle(platform)} Post`,
    text:
      platform === 'twitter'
        ? `Saved X post${postId ? ` #${postId}` : ''} by ${displayHandle} — crisp icon proportions, tactile 1px borders, and high-contrast visual hierarchy.`
        : `Saved visual post${postId ? ` (${postId})` : ''} from ${platform}.`,
    publishedAt: ts.slice(0, 10),
    attachments: [
      {
        id: generateId('att'),
        kind: 'image',
        url: makeSvgDataUrl(STARTER_ART_BEVEL_KIT_SVG),
        alt: 'Attached post visual reference',
        width: 480,
        height: 320,
      },
      {
        id: generateId('att'),
        kind: 'image',
        url: makeSvgDataUrl(STARTER_ART_HUD_CARD_SVG),
        alt: 'Attached secondary frame',
        width: 480,
        height: 320,
      },
    ],
    note: 'Add your personal craft notes for AI and future design sessions.',
    tags: [platform, 'post', 'reference'],
    fetchedAt: ts,
  };
}

interface FxTwitterUserResponse {
  code?: number;
  user?: {
    screen_name?: string;
    name?: string;
    description?: string;
    avatar_url?: string;
    banner_url?: string;
    followers?: number;
    tweets?: number;
    url?: string;
  };
}

interface FxTwitterStatusResponse {
  code?: number;
  tweet?: {
    id?: string;
    url?: string;
    text?: string;
    created_at?: string;
    author?: {
      name?: string;
      screen_name?: string;
      avatar_url?: string;
    };
    media?: {
      all?: Array<{
        type?: string;
        url?: string;
        thumbnail_url?: string;
        width?: number;
        height?: number;
        duration?: number;
        altText?: string;
      }>;
    };
  };
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 2600): Promise<T | null> {
  if (typeof fetch !== 'function') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return null;
    return (await response.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function importSocialUrl(url: string): Promise<SocialImportResult> {
  if (isTauriRuntime()) {
    return invoke<SocialImportResult>('import_social_url', { url });
  }

  const classified = classifySocialUrl(url);
  const ts = nowIso();

  if (classified.kind === 'link') {
    const link = await fetchLinkMetadata(classified.normalizedUrl || url);
    return {
      kind: 'link',
      platform: classified.platform,
      link,
      source: 'fallback',
    };
  }

  // Try CORS-friendly api.fxtwitter.com for real Twitter/X accounts & snowflake posts
  if (classified.platform === 'twitter') {
    const rawUser = classified.handle?.replace(/^@/, '');

    if (classified.kind === 'post' && classified.postId && /^\d{15,22}$/.test(classified.postId)) {
      const endpoint = rawUser
        ? `https://api.fxtwitter.com/${encodeURIComponent(rawUser)}/status/${encodeURIComponent(classified.postId)}`
        : `https://api.fxtwitter.com/i/status/${encodeURIComponent(classified.postId)}`;
      const payload = await fetchJsonWithTimeout<FxTwitterStatusResponse>(endpoint);
      if (payload?.tweet) {
        const tw = payload.tweet;
        const authorScreen = tw.author?.screen_name || rawUser || 'creator';
        const mediaItems = tw.media?.all ?? [];
        const attachments: SocialAttachment[] = mediaItems
          .filter((m) => Boolean(m.url || m.thumbnail_url))
          .map((m, idx) => ({
            id: `fx-att-${idx + 1}`,
            kind: m.type === 'video' || m.type === 'gif' ? 'video' : 'image',
            url: m.url || m.thumbnail_url || classified.normalizedUrl,
            thumbnailUrl: m.thumbnail_url,
            alt: m.altText || undefined,
            width: m.width,
            height: m.height,
            durationSec: typeof m.duration === 'number' ? Math.round(m.duration) : undefined,
          }));

        return {
          kind: 'post',
          platform: 'twitter',
          source: 'live',
          post: {
            platform: 'twitter',
            url: tw.url || classified.normalizedUrl,
            authorName: tw.author?.name || humanizeHandle(authorScreen),
            authorHandle: `@${authorScreen}`,
            authorAvatar: tw.author?.avatar_url?.replace('_normal.', '_200x200.'),
            text: tw.text || '',
            publishedAt: tw.created_at,
            attachments,
            note: '',
            tags: ['twitter', 'post'],
            fetchedAt: ts,
          },
        };
      }
    }

    if (classified.kind === 'creator' && rawUser && /^[A-Za-z0-9_]{1,15}$/.test(rawUser)) {
      const payload = await fetchJsonWithTimeout<FxTwitterUserResponse>(
        `https://api.fxtwitter.com/${encodeURIComponent(rawUser)}`,
      );
      if (payload?.user) {
        const u = payload.user;
        const screenName = u.screen_name || rawUser;
        const bio = (u.description || '').trim();
        const statsParts: string[] = [];
        if (typeof u.followers === 'number') {
          statsParts.push(`${formatCompactCount(u.followers)} followers`);
        }
        if (typeof u.tweets === 'number') {
          statsParts.push(`${formatCompactCount(u.tweets)} posts`);
        }
        return {
          kind: 'creator',
          platform: 'twitter',
          source: 'live',
          creator: {
            platform: 'twitter',
            url: u.url || `https://x.com/${screenName}`,
            name: u.name || humanizeHandle(screenName),
            handle: `@${screenName}`,
            avatarUrl: u.avatar_url?.replace('_normal.', '_200x200.'),
            bannerUrl: u.banner_url,
            bio: bio || `X creator profile for @${screenName}.`,
            summary:
              bio.length > 140
                ? `${bio.slice(0, 137).trim()}…`
                : bio || `Creator profile for @${screenName} on X.`,
            aiNotes: '',
            posts: [],
            attachments: [],
            tags: ['twitter', 'creator'],
            expanded: false,
            statsLabel: statsParts.join(' · ') || 'X Profile',
            fetchedAt: ts,
          },
        };
      }
    }
  }

  await new Promise((resolve) => setTimeout(resolve, 90));

  if (classified.kind === 'creator') {
    return {
      kind: 'creator',
      platform: classified.platform,
      creator: buildFallbackCreatorData(
        classified.platform,
        classified.normalizedUrl,
        classified.handle,
      ),
      source: 'fallback',
    };
  }

  return {
    kind: 'post',
    platform: classified.platform,
    post: buildFallbackPostData(
      classified.platform,
      classified.normalizedUrl,
      classified.handle,
      classified.postId,
    ),
    source: 'fallback',
  };
}

// ============================================================================
// V2: Native Rust MCP Server & AI Client Auto-Discovery (Tauri + Browser Fallback)
// ============================================================================

interface BrowserMcpState {
  settings: McpSettings;
  connectedClientIds: string[];
}

const DEFAULT_MCP_SETTINGS: McpSettings = {
  enabled: true,
  tokenMode: 'ultra-compact',
  imageMaxDim: 768,
  allowReadCanvases: true,
  allowReadImages: true,
  allowWriteBack: false,
};

let memoryMcpState: BrowserMcpState | null = null;

function readBrowserMcpState(): BrowserMcpState {
  if (memoryMcpState) return memoryMcpState;
  try {
    const raw =
      typeof localStorage !== 'undefined'
        ? localStorage.getItem(BROWSER_MCP_STORAGE_KEY)
        : null;
    if (raw) {
      const parsed = JSON.parse(raw) as BrowserMcpState;
      if (parsed && parsed.settings && Array.isArray(parsed.connectedClientIds)) {
        memoryMcpState = parsed;
        return parsed;
      }
    }
  } catch {
    // Ignore restricted storage errors.
  }
  memoryMcpState = {
    settings: { ...DEFAULT_MCP_SETTINGS },
    connectedClientIds: ['antigravity'],
  };
  return memoryMcpState;
}

function writeBrowserMcpState(next: BrowserMcpState): void {
  memoryMcpState = next;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(BROWSER_MCP_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore storage write errors.
  }
}

function buildBrowserMcpClients(connectedIds: string[]): McpClientInfo[] {
  const connected = new Set(connectedIds);
  const catalog: Array<Omit<McpClientInfo, 'connected'>> = [
    {
      id: 'antigravity',
      name: 'Antigravity',
      category: 'ide',
      detected: true,
      configPath: '~/.gemini/antigravity/mcp_config.json',
      statusNote: 'Detected MCP config',
    },
    {
      id: 'cursor',
      name: 'Cursor',
      category: 'ide',
      detected: true,
      configPath: '~/.cursor/mcp.json',
      statusNote: 'Detected MCP config',
    },
    {
      id: 'claude-code',
      name: 'Claude Code',
      category: 'cli',
      detected: true,
      configPath: '~/.claude.json',
      statusNote: 'Detected CLI installation',
    },
    {
      id: 'vscode-copilot',
      name: 'VS Code / Copilot',
      category: 'ide',
      detected: true,
      configPath: '~/.config/Code/User/mcp.json',
      statusNote: 'Detected VS Code user config',
    },
    {
      id: 'claude-desktop',
      name: 'Claude Desktop',
      category: 'desktop',
      detected: false,
      configPath: '~/.config/Claude/claude_desktop_config.json',
      statusNote: 'Not detected (click Connect to create config)',
    },
    {
      id: 'windsurf',
      name: 'Windsurf',
      category: 'ide',
      detected: false,
      configPath: '~/.codeium/windsurf/mcp_config.json',
      statusNote: 'Not detected',
    },
    {
      id: 'codex-chatgpt',
      name: 'OpenAI Codex / ChatGPT',
      category: 'cli',
      detected: false,
      configPath: '~/.codex/config.toml',
      statusNote: 'TOML MCP bridge supported',
    },
    {
      id: 'lm-studio',
      name: 'LM Studio',
      category: 'local-llm',
      detected: false,
      configPath: '~/.lmstudio/mcp.json',
      statusNote: 'Local LLM MCP config',
    },
    {
      id: 'ollama-local',
      name: 'Ollama / Local LLM',
      category: 'local-llm',
      detected: false,
      configPath: '~/.ollama/nodal-mcp.json',
      statusNote: 'Stdio MCP bridge for local models',
    },
  ];

  return catalog.map((c) => ({
    ...c,
    connected: connected.has(c.id),
  }));
}

async function buildBrowserMcpOverview(): Promise<McpOverview> {
  const ws = await readBrowserState();
  const mcpState = readBrowserMcpState();
  const encoder = new TextEncoder();

  const records = Object.values(ws.files).sort((a, b) =>
    a.relPath.localeCompare(b.relPath),
  );

  let rawBytesEstimate = 0;
  const indexLines: string[] = ['# nodal_index (relPath | title | nodes | edges | tags)'];
  const outlineLines: string[] = [];

  for (const rec of records) {
    rawBytesEstimate += encoder.encode(JSON.stringify(rec.document)).byteLength;
    for (const asset of Object.values(rec.assets)) {
      rawBytesEstimate += encoder.encode(asset.dataUrl).byteLength;
    }
    const tagsStr = rec.document.tags.join(',');
    indexLines.push(
      `${rec.relPath} | ${rec.document.title} | ${rec.document.nodes.length}n | ${rec.document.edges.length}e | ${tagsStr}`,
    );
  }

  const featured =
    records.find((r) => r.document.nodes.some((n) => n.type === 'creator')) ??
    records[0];
  if (featured) {
    outlineLines.push('', `# nodal_outline: ${featured.relPath}`);
    featured.document.nodes.forEach((node, idx) => {
      const handle = node.type === 'group' ? `g${idx + 1}` : `n${idx + 1}`;
      if (node.type === 'creator') {
        const summaryClip =
          mcpState.settings.tokenMode === 'ultra-compact'
            ? node.data.summary.slice(0, 64)
            : node.data.summary.slice(0, 120);
        outlineLines.push(
          `${handle} [creator:${node.data.platform}] ${node.data.handle} | ${node.data.posts.length} posts, ${node.data.attachments.length} imgs | "${summaryClip}"`,
        );
      } else if (node.type === 'post') {
        const snippet = node.data.text.slice(0, 60);
        outlineLines.push(
          `${handle} [post:${node.data.platform}] ${node.data.authorHandle} | ${node.data.attachments.length} media | "${snippet}"`,
        );
      } else if (node.type === 'checklist') {
        const done = node.data.items.filter((i) => i.done).length;
        outlineLines.push(
          `${handle} [checklist] ${node.data.title} (${done}/${node.data.items.length})`,
        );
      } else if (node.type === 'image') {
        outlineLines.push(
          `${handle} [image] ${node.data.title} (${node.data.naturalWidth ?? 0}x${node.data.naturalHeight ?? 0})`,
        );
      } else if (node.type === 'code') {
        outlineLines.push(
          `${handle} [code:${node.data.language}] ${node.data.title}`,
        );
      } else if (node.type === 'palette') {
        outlineLines.push(
          `${handle} [palette] ${node.data.title} (${node.data.swatches.map((s) => s.hex).join(' ')})`,
        );
      } else if (node.type === 'link') {
        outlineLines.push(
          `${handle} [link] ${node.data.title} (${node.data.url})`,
        );
      } else if (node.type === 'group') {
        outlineLines.push(`${handle} [group] ${node.data.title}`);
      } else {
        outlineLines.push(`${handle} [text] ${node.data.title}`);
      }
    });
    for (const edge of featured.document.edges) {
      const fromIdx = featured.document.nodes.findIndex((n) => n.id === edge.fromNodeId);
      const toIdx = featured.document.nodes.findIndex((n) => n.id === edge.toNodeId);
      if (fromIdx >= 0 && toIdx >= 0) {
        const label = edge.label ? ` [${edge.label}]` : '';
        outlineLines.push(`edge: n${fromIdx + 1} -> n${toIdx + 1}${label}`);
      }
    }
  }

  const sampleIndexPreview = [...indexLines, ...outlineLines].join('\n');
  const modeMultiplier =
    mcpState.settings.tokenMode === 'ultra-compact'
      ? 1
      : mcpState.settings.tokenMode === 'balanced'
        ? 1.55
        : 2.35;
  const compactBytesEstimate = Math.max(
    180,
    Math.round(encoder.encode(sampleIndexPreview).byteLength * modeMultiplier),
  );
  const safeRaw = Math.max(rawBytesEstimate, compactBytesEstimate + 1);
  const estimatedSavingsPct = Math.max(
    0,
    Math.min(98, Math.round((1 - compactBytesEstimate / safeRaw) * 100)),
  );

  return {
    binaryPath: 'nodal-mcp',
    workspaceRoot: ws.rootPath,
    settings: { ...mcpState.settings },
    clients: buildBrowserMcpClients(mcpState.connectedClientIds),
    sampleIndexPreview,
    estimatedSavingsPct,
    rawBytesEstimate: safeRaw,
    compactBytesEstimate,
  };
}

export async function mcpScanClients(): Promise<McpOverview> {
  if (isTauriRuntime()) {
    return invoke<McpOverview>('mcp_scan_clients');
  }
  return buildBrowserMcpOverview();
}

export async function mcpConnectClient(clientId: string): Promise<McpOverview> {
  if (isTauriRuntime()) {
    return invoke<McpOverview>('mcp_connect_client', { clientId });
  }
  const state = readBrowserMcpState();
  if (!state.connectedClientIds.includes(clientId)) {
    state.connectedClientIds = [...state.connectedClientIds, clientId];
    writeBrowserMcpState(state);
  }
  return buildBrowserMcpOverview();
}

export async function mcpDisconnectClient(clientId: string): Promise<McpOverview> {
  if (isTauriRuntime()) {
    return invoke<McpOverview>('mcp_disconnect_client', { clientId });
  }
  const state = readBrowserMcpState();
  state.connectedClientIds = state.connectedClientIds.filter((id) => id !== clientId);
  writeBrowserMcpState(state);
  return buildBrowserMcpOverview();
}

export async function mcpConnectAllDetected(): Promise<McpOverview> {
  if (isTauriRuntime()) {
    return invoke<McpOverview>('mcp_connect_all_detected');
  }
  const state = readBrowserMcpState();
  const detectedIds = buildBrowserMcpClients(state.connectedClientIds)
    .filter((c) => c.detected)
    .map((c) => c.id);
  const merged = Array.from(new Set([...state.connectedClientIds, ...detectedIds]));
  writeBrowserMcpState({ ...state, connectedClientIds: merged });
  return buildBrowserMcpOverview();
}

export async function mcpUpdateSettings(settings: McpSettings): Promise<McpOverview> {
  if (isTauriRuntime()) {
    return invoke<McpOverview>('mcp_update_settings', { settings });
  }
  const state = readBrowserMcpState();
  writeBrowserMcpState({ ...state, settings: { ...settings } });
  return buildBrowserMcpOverview();
}

export async function mcpGetManualConfig(): Promise<McpManualConfig> {
  if (isTauriRuntime()) {
    return invoke<McpManualConfig>('mcp_get_manual_config');
  }
  const ws = await readBrowserState();
  const bin = 'nodal-mcp';
  const workspace = ws.rootPath;
  const jsonSnippet = JSON.stringify(
    {
      mcpServers: {
        nodal: {
          command: bin,
          args: ['--workspace', workspace],
        },
      },
    },
    null,
    2,
  );
  const tomlSnippet = `[mcp_servers.nodal]\ncommand = "${bin}"\nargs = ["--workspace", "${workspace}"]`;
  const cliCommand = `${bin} --workspace "${workspace}"`;
  return { jsonSnippet, tomlSnippet, cliCommand };
}

// ============================================================================
// V2: Native Frameless Window Controls (Tauri v2 + Browser Fallback)
// ============================================================================

let browserMaximized = false;

export async function windowMinimize(): Promise<void> {
  if (isTauriRuntime()) {
    await getCurrentWindow().minimize();
  }
}

export async function windowToggleMaximize(): Promise<boolean> {
  if (isTauriRuntime()) {
    const win = getCurrentWindow();
    await win.toggleMaximize();
    return win.isMaximized();
  }
  browserMaximized = !browserMaximized;
  return browserMaximized;
}

export async function windowToggleFullscreen(): Promise<boolean> {
  if (isTauriRuntime()) {
    const win = getCurrentWindow();
    const next = !(await win.isFullscreen());
    await win.setFullscreen(next);
    return next;
  }
  if (typeof document === 'undefined') return false;
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
      return false;
    }
    if (typeof document.documentElement.requestFullscreen === 'function') {
      await document.documentElement.requestFullscreen();
      return true;
    }
  } catch {
    // Fullscreen may be blocked outside user gesture or in headless browser.
  }
  return Boolean(document.fullscreenElement);
}

export async function windowIsMaximized(): Promise<boolean> {
  if (isTauriRuntime()) {
    return getCurrentWindow().isMaximized();
  }
  return browserMaximized;
}

export async function windowIsFullscreen(): Promise<boolean> {
  if (isTauriRuntime()) {
    return getCurrentWindow().isFullscreen();
  }
  return typeof document !== 'undefined' && Boolean(document.fullscreenElement);
}

export async function windowClose(): Promise<void> {
  if (isTauriRuntime()) {
    await getCurrentWindow().close();
  }
}

export async function windowStartDragging(): Promise<void> {
  if (isTauriRuntime()) {
    await getCurrentWindow().startDragging();
  }
}

// ============================================================================
// V3: Per-Canvas AI Pinning & Live Choreographed AI Event Bridge
// ============================================================================

const BROWSER_AI_LINKS_STORAGE_KEY = 'nodal-browser-ai-links-v1';
const BROWSER_AI_LIVE_EVENT = 'nodal:ai-live-event';
const TAURI_AI_LIVE_EVENT = 'nodal://ai-event';

let memoryAiLinks: AiCanvasLink[] | null = null;

function readBrowserAiLinks(): AiCanvasLink[] {
  if (memoryAiLinks) return memoryAiLinks;
  try {
    const raw =
      typeof localStorage !== 'undefined'
        ? localStorage.getItem(BROWSER_AI_LINKS_STORAGE_KEY)
        : null;
    if (raw) {
      const parsed = JSON.parse(raw) as AiCanvasLink[];
      if (Array.isArray(parsed)) {
        memoryAiLinks = parsed;
        return parsed;
      }
    }
  } catch {
    // Ignore storage read errors in restricted contexts.
  }
  memoryAiLinks = [];
  return memoryAiLinks;
}

function writeBrowserAiLinks(links: AiCanvasLink[]): void {
  memoryAiLinks = links;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(BROWSER_AI_LINKS_STORAGE_KEY, JSON.stringify(links));
    }
  } catch {
    // Ignore storage write errors.
  }
}

export async function mcpPinCanvasForClient(
  clientId: string,
  canvasPath: string,
): Promise<PinCanvasResult> {
  if (isTauriRuntime()) {
    return invoke<PinCanvasResult>('mcp_pin_canvas_for_client', {
      clientId,
      canvasPath,
    });
  }

  const ws = await readBrowserState();
  const clients = buildBrowserMcpClients(readBrowserMcpState().connectedClientIds);
  const matchedClient = clients.find((c) => c.id === clientId);
  const clientName = matchedClient?.name ?? clientId;
  const canvasRelPath =
    fromVirtualAbsPath(ws.rootPath, canvasPath) ?? normalizeRelPath(canvasPath);
  const pinnedAt = nowIso();
  const handoffPrompt = `Use Nodal MCP on pinned canvas: "${canvasRelPath || canvasPath}"`;

  const link: AiCanvasLink = {
    clientId,
    clientName,
    canvasPath,
    canvasRelPath,
    pinnedAt,
  };
  const nextLinks = [
    link,
    ...readBrowserAiLinks().filter((existing) => existing.clientId !== clientId),
  ];
  writeBrowserAiLinks(nextLinks);

  return {
    ...link,
    handoffPrompt,
  };
}

export async function mcpGetActiveCanvasLinks(): Promise<AiCanvasLink[]> {
  if (isTauriRuntime()) {
    return invoke<AiCanvasLink[]>('mcp_get_active_canvas_links');
  }
  return [...readBrowserAiLinks()];
}

export function emitBrowserAiEvent(event: AiLiveEvent): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<AiLiveEvent>(BROWSER_AI_LIVE_EVENT, { detail: event }),
  );
}

export async function onAiLiveEvent(
  callback: (event: AiLiveEvent) => void,
): Promise<() => void> {
  const cleanups: Array<() => void> = [];

  if (typeof window !== 'undefined') {
    const browserHandler = (event: Event) => {
      const custom = event as CustomEvent<AiLiveEvent>;
      if (custom.detail && typeof custom.detail.canvasPath === 'string') {
        callback(custom.detail);
      }
    };
    window.addEventListener(BROWSER_AI_LIVE_EVENT, browserHandler);
    cleanups.push(() =>
      window.removeEventListener(BROWSER_AI_LIVE_EVENT, browserHandler),
    );
  }

  if (isTauriRuntime()) {
    const unlisten = await listen<AiLiveEvent>(TAURI_AI_LIVE_EVENT, (event) => {
      if (event.payload && typeof event.payload.canvasPath === 'string') {
        callback(event.payload);
      }
    });
    cleanups.push(unlisten);
  }

  return () => {
    for (const cleanup of cleanups) {
      cleanup();
    }
  };
}
