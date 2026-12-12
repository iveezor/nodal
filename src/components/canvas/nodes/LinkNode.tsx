import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  Globe,
  Pencil,
  RefreshCw,
  X,
} from 'lucide-react';
import type {
  LinkNode as LinkNodeModel,
  PortSide,
  ViewportState,
} from '../../../types/nodal';
import { fetchLinkMetadata, openExternalUrl } from '../../../lib/ipc';
import type { CanvasToastPayload } from '../CanvasWorkspace';
import type { AiActiveNodeHighlight } from '../../../state/aiChoreographer';
import { NodeCard } from './NodeCard';

export interface LinkNodeProps {
  node: LinkNodeModel;
  viewport: ViewportState;
  selected: boolean;
  isDragging?: boolean;
  isConnectTarget?: boolean;
  aiHighlight?: AiActiveNodeHighlight | null;
  onSelect: (nodeId: string, shiftKey: boolean) => void;
  onStartDrag: (nodeId: string, e: React.PointerEvent) => void;
  onStartResize: (nodeId: string, e: React.PointerEvent) => void;
  onStartConnect: (nodeId: string, side: PortSide, e: React.PointerEvent) => void;
  onContextMenu: (nodeId: string, e: React.MouseEvent) => void;
  onUpdateData: (
    id: string,
    patch: Partial<LinkNodeModel['data']>,
    recordHistory?: boolean,
  ) => void;
  onNotify?: (toast: CanvasToastPayload) => void;
}

function getDomainLabel(url: string, fallback?: string): string {
  if (!url) return fallback || 'link';
  try {
    const parsed = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
    return parsed.hostname.replace(/^www\./, '');
  } catch {
    return fallback || 'link';
  }
}

function getInitials(author?: string, handle?: string): string {
  const src = (author || handle || 'X').replace(/^@/, '').trim();
  const parts = src.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return src.slice(0, 2).toUpperCase() || 'X';
}

export const LinkNode: React.FC<LinkNodeProps> = ({
  node,
  viewport,
  selected,
  isDragging,
  isConnectTarget,
  aiHighlight,
  onSelect,
  onStartDrag,
  onStartResize,
  onStartConnect,
  onContextMenu,
  onUpdateData,
  onNotify,
}) => {
  const [urlDraft, setUrlDraft] = useState(node.data.url);
  const [editingUrl, setEditingUrl] = useState(!node.data.url);
  const [loading, setLoading] = useState(false);
  const [noteDraft, setNoteDraft] = useState(node.data.note);
  const [tagDraft, setTagDraft] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setUrlDraft(node.data.url);
    if (node.data.url) setEditingUrl(false);
  }, [node.data.url]);

  useEffect(() => {
    setNoteDraft(node.data.note);
  }, [node.data.note]);

  const handleFetchMetadata = async (rawUrl: string) => {
    const trimmed = rawUrl.trim();
    if (!trimmed) return;
    const normalized = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : `https://${trimmed}`;

    setLoading(true);
    setEditingUrl(false);
    try {
      const meta = await fetchLinkMetadata(normalized);
      onUpdateData(
        node.id,
        {
          url: meta.url || normalized,
          title: meta.title || normalized,
          description: meta.description || '',
          author: meta.author,
          handle: meta.handle,
          siteName: meta.siteName,
          faviconUrl: meta.faviconUrl,
          previewImage: meta.previewImage,
          isTwitter: meta.isTwitter,
        },
        true,
      );
    } catch {
      onUpdateData(
        node.id,
        {
          url: normalized,
          title: getDomainLabel(normalized),
          isTwitter: /(^|\.)(x|twitter)\.com/i.test(normalized),
        },
        true,
      );
    } finally {
      setLoading(false);
    }
  };

  const handleCopyUrl = async () => {
    if (!node.data.url) return;
    try {
      await navigator.clipboard.writeText(node.data.url);
      setCopied(true);
      onNotify?.({ title: 'Link copied', description: node.data.url, variant: 'info' });
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      onNotify?.({ title: 'Could not copy link', variant: 'warning' });
    }
  };

  const commitNote = () => {
    if (noteDraft !== node.data.note) {
      onUpdateData(node.id, { note: noteDraft }, true);
    }
  };

  const addTag = () => {
    const clean = tagDraft.trim().replace(/^#+/, '').toLowerCase();
    setTagDraft('');
    if (!clean || node.data.tags.includes(clean)) return;
    onUpdateData(node.id, { tags: [...node.data.tags, clean] }, true);
  };

  const removeTag = (tag: string) => {
    onUpdateData(
      node.id,
      { tags: node.data.tags.filter((t) => t !== tag) },
      true,
    );
  };

  const domainPill = node.data.isTwitter
    ? 'x.com'
    : getDomainLabel(node.data.url, node.data.siteName);

  const headerTitle =
    node.data.title ||
    (node.data.isTwitter && node.data.handle
      ? `${node.data.author || node.data.handle} on X`
      : 'Link Reference');

  return (
    <NodeCard
      node={node}
      viewport={viewport}
      title={headerTitle}
      onTitleChange={(nextTitle) => onUpdateData(node.id, { title: nextTitle }, true)}
      headerRight={
        <>
          <span className="nodal-node-pill">{domainPill}</span>
          {!node.locked && node.data.url && (
            <button
              type="button"
              className="nodal-node-icon-btn"
              title="Edit URL"
              onClick={() => setEditingUrl((v) => !v)}
            >
              <Pencil size={11} />
            </button>
          )}
        </>
      }
      selected={selected}
      isDragging={isDragging}
      isConnectTarget={isConnectTarget}
      aiHighlight={aiHighlight}
      onSelect={onSelect}
      onStartDrag={onStartDrag}
      onStartResize={onStartResize}
      onStartConnect={onStartConnect}
      onContextMenu={onContextMenu}
    >
      {(editingUrl || !node.data.url) && (
        <form
          className="nodal-link-url-form"
          onSubmit={(e) => {
            e.preventDefault();
            void handleFetchMetadata(urlDraft);
          }}
        >
          <input
            className="nodal-link-url-input"
            value={urlDraft}
            placeholder="https://x.com/creator or devforum.roblox.com/..."
            aria-label="Reference URL"
            onChange={(e) => setUrlDraft(e.target.value)}
            onKeyDown={(e) => e.stopPropagation()}
          />
          <button
            type="submit"
            className="nodal-link-fetch-btn"
            disabled={loading || !urlDraft.trim()}
          >
            {loading ? '...' : 'Fetch'}
          </button>
        </form>
      )}

      {loading ? (
        <div className="nodal-shimmer-stack" aria-label="Fetching link metadata">
          <div className="nodal-shimmer-bar" style={{ width: '58%' }} />
          <div className="nodal-shimmer-bar" style={{ width: '92%' }} />
          <div className="nodal-shimmer-bar" style={{ width: '76%' }} />
        </div>
      ) : node.data.url ? (
        <>
          {node.data.isTwitter ? (
            <div className="nodal-twitter-header">
              <div className="nodal-twitter-avatar" aria-hidden="true">
                {getInitials(node.data.author, node.data.handle)}
              </div>
              <div className="nodal-twitter-identity">
                <span className="nodal-twitter-author">
                  {node.data.author || node.data.title || 'X Creator'}
                </span>
                <span className="nodal-twitter-handle">
                  {node.data.handle || '@creator'}
                </span>
              </div>
              <span className="nodal-x-badge" title="X / Twitter Creator Reference">
                𝕏
              </span>
            </div>
          ) : (
            <div className="nodal-link-site-row">
              {node.data.faviconUrl ? (
                <img
                  decoding="async"
                  className="nodal-link-favicon"
                  src={node.data.faviconUrl}
                  alt=""
                />
              ) : (
                <Globe size={14} color="var(--accent)" />
              )}
              <span className="nodal-link-title">{node.data.title || node.data.url}</span>
            </div>
          )}

          {node.data.description && (
            <p className="nodal-link-excerpt">
              {node.data.isTwitter ? `“${node.data.description}”` : node.data.description}
            </p>
          )}

          {node.data.previewImage && (
            <img
              decoding="async"
              className="nodal-link-thumb"
              src={node.data.previewImage}
              alt={node.data.title}
              draggable={false}
            />
          )}

          <input
            className="nodal-link-note-input"
            value={noteDraft}
            placeholder="Personal reference note..."
            disabled={node.locked}
            aria-label="Personal reference note"
            onChange={(e) => setNoteDraft(e.target.value)}
            onBlur={commitNote}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
          />

          <div className="nodal-link-footer">
            <div className="nodal-tags-row" style={{ flex: 1, minWidth: 0 }}>
              {node.data.tags.map((tag) => (
                <span key={tag} className="nodal-tag-chip">
                  #{tag}
                  {!node.locked && (
                    <button
                      type="button"
                      className="nodal-tag-remove"
                      aria-label={`Remove tag ${tag}`}
                      onClick={() => removeTag(tag)}
                    >
                      <X size={9} />
                    </button>
                  )}
                </span>
              ))}
              {!node.locked && (
                <input
                  className="nodal-tag-input"
                  value={tagDraft}
                  placeholder="+ tag"
                  aria-label="Add link tag"
                  onChange={(e) => setTagDraft(e.target.value)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter' || e.key === ',') {
                      e.preventDefault();
                      addTag();
                    }
                  }}
                  onBlur={addTag}
                />
              )}
            </div>

            <div className="nodal-link-actions">
              <button
                type="button"
                className="nodal-node-icon-btn"
                title="Refresh metadata"
                onClick={() => void handleFetchMetadata(node.data.url)}
              >
                <RefreshCw size={11} />
              </button>
              <button
                type="button"
                className="nodal-node-icon-btn"
                title="Copy URL"
                onClick={() => void handleCopyUrl()}
              >
                {copied ? <Check size={11} color="var(--status-saved)" /> : <Copy size={11} />}
              </button>
              <button
                type="button"
                className="nodal-link-open-btn"
                title="Open in browser"
                onClick={() => void openExternalUrl(node.data.url)}
              >
                Open
                <ExternalLink size={11} />
              </button>
            </div>
          </div>
        </>
      ) : (
        <span className="nodal-text-placeholder" style={{ fontSize: 11.5 }}>
          Paste an X/Twitter creator, DevForum post, GitHub repo, or icon pack URL above.
        </span>
      )}
    </NodeCard>
  );
};
