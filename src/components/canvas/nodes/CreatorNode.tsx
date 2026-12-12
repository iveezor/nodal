import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ExternalLink,
  ImagePlus,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  CreatorNode as CreatorNodeModel,
  CreatorPostSummary,
  NodalAssetMap,
  PortSide,
  SocialAttachment,
  SocialPlatform,
  ViewportState,
} from '../../../types/nodal';
import { importSocialUrl, openExternalUrl } from '../../../lib/ipc';
import { generateCanvasId } from '../../../state/canvasStore';
import type { CanvasToastPayload, LightboxImage } from '../CanvasWorkspace';
import type { AiActiveNodeHighlight } from '../../../state/aiChoreographer';
import { readImageFileAsAsset } from './ImageNode';
import { NodeCard } from './NodeCard';

export interface CreatorNodeProps {
  node: CreatorNodeModel;
  viewport: ViewportState;
  assets: NodalAssetMap;
  selected: boolean;
  isDragging?: boolean;
  isConnectTarget?: boolean;
  isImporting?: boolean;
  aiHighlight?: AiActiveNodeHighlight | null;
  onSelect: (nodeId: string, shiftKey: boolean) => void;
  onStartDrag: (nodeId: string, e: React.PointerEvent) => void;
  onStartResize: (nodeId: string, e: React.PointerEvent) => void;
  onStartConnect: (nodeId: string, side: PortSide, e: React.PointerEvent) => void;
  onContextMenu: (nodeId: string, e: React.MouseEvent) => void;
  onUpdateData: (
    id: string,
    patch: Partial<CreatorNodeModel['data']>,
    recordHistory?: boolean,
    newAssets?: NodalAssetMap,
  ) => void;
  onOpenLightbox: (image: LightboxImage) => void;
  onNotify?: (toast: CanvasToastPayload) => void;
}

export function getPlatformBadge(
  platform: SocialPlatform,
  kind: 'creator' | 'post',
): { label: string; dotColor: string } {
  switch (platform) {
    case 'twitter':
      return {
        label: kind === 'creator' ? '𝕏 Account' : '𝕏 Post',
        dotColor: 'var(--tint-blue-dot)',
      };
    case 'artstation':
      return {
        label: kind === 'creator' ? 'ArtStation' : 'ArtStation',
        dotColor: '#13AFF0',
      };
    case 'dribbble':
      return {
        label: kind === 'creator' ? 'Dribbble' : 'Dribbble Shot',
        dotColor: 'var(--tint-rose-dot)',
      };
    case 'behance':
      return {
        label: kind === 'creator' ? 'Behance' : 'Behance',
        dotColor: 'var(--tint-blue-dot)',
      };
    case 'github':
      return {
        label: 'GitHub',
        dotColor: 'var(--text-secondary)',
      };
    case 'youtube':
      return {
        label: kind === 'creator' ? 'YouTube' : 'YouTube',
        dotColor: 'var(--tint-rose-dot)',
      };
    default:
      return {
        label: kind === 'creator' ? 'Creator' : 'Post',
        dotColor: 'var(--tint-default-dot)',
      };
  }
}

export function getInitials(name?: string, handle?: string): string {
  const src = (name || handle || 'CR').replace(/^@/, '').trim();
  const parts = src.split(/[\s_-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return src.slice(0, 2).toUpperCase() || 'CR';
}

export function resolveAttachmentSrc(
  att: SocialAttachment,
  assets: NodalAssetMap,
  preferThumb = true,
): string {
  if (att.assetId && assets[att.assetId]?.dataUrl) {
    return assets[att.assetId].dataUrl;
  }
  if (preferThumb && att.thumbnailUrl) return att.thumbnailUrl;
  return att.url || att.thumbnailUrl || '';
}

export const CreatorNode: React.FC<CreatorNodeProps> = ({
  node,
  viewport,
  assets,
  selected,
  isDragging,
  isConnectTarget,
  isImporting = false,
  aiHighlight,
  onSelect,
  onStartDrag,
  onStartResize,
  onStartConnect,
  onContextMenu,
  onUpdateData,
  onOpenLightbox,
  onNotify,
}) => {
  const [urlDraft, setUrlDraft] = useState(node.data.url);
  const [editingUrl, setEditingUrl] = useState(!node.data.url);
  const [loading, setLoading] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [aiNotesDraft, setAiNotesDraft] = useState(node.data.aiNotes);
  const [tagDraft, setTagDraft] = useState('');
  const [addPostUrl, setAddPostUrl] = useState('');
  const [addingPost, setAddingPost] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setUrlDraft(node.data.url);
    if (node.data.url) setEditingUrl(false);
  }, [node.data.url]);

  useEffect(() => {
    setAvatarFailed(false);
  }, [node.data.avatarUrl]);

  useEffect(() => {
    setAiNotesDraft(node.data.aiNotes);
  }, [node.data.aiNotes]);

  const allAttachments = useMemo(() => {
    const seen = new Set<string>();
    const list: SocialAttachment[] = [];
    const pushUnique = (att: SocialAttachment) => {
      const key = att.assetId || att.thumbnailUrl || att.url || att.id;
      if (seen.has(key)) return;
      seen.add(key);
      list.push(att);
    };
    for (const att of node.data.attachments) pushUnique(att);
    for (const post of node.data.posts) {
      for (const att of post.attachments) pushUnique(att);
    }
    return list;
  }, [node.data.attachments, node.data.posts]);

  const handleImportProfile = async (rawUrl: string) => {
    const trimmed = rawUrl.trim();
    if (!trimmed) return;
    setLoading(true);
    setEditingUrl(false);
    try {
      const res = await importSocialUrl(trimmed);
      if (res.creator) {
        onUpdateData(
          node.id,
          {
            ...res.creator,
            aiNotes: node.data.aiNotes || res.creator.aiNotes,
            expanded: node.data.expanded ?? false,
          },
          true,
        );
      } else if (res.post) {
        onUpdateData(
          node.id,
          {
            platform: res.platform,
            url: res.post.url,
            name: res.post.authorName,
            handle: res.post.authorHandle,
            avatarUrl: res.post.authorAvatar,
            summary: res.post.text.slice(0, 140),
            posts: [
              {
                id: generateCanvasId('cpost'),
                url: res.post.url,
                title: res.post.title,
                text: res.post.text,
                publishedAt: res.post.publishedAt,
                attachments: res.post.attachments,
              },
            ],
            attachments: res.post.attachments,
            tags: res.post.tags,
            fetchedAt: res.post.fetchedAt,
          },
          true,
        );
      }
      onNotify?.({
        title: 'Creator profile updated',
        description: res.creator?.handle || trimmed,
        variant: 'success',
      });
    } catch {
      onNotify?.({ title: 'Could not refresh creator profile', variant: 'warning' });
    } finally {
      setLoading(false);
    }
  };

  const handleAddPostByUrl = async () => {
    const trimmed = addPostUrl.trim();
    if (!trimmed || node.locked) return;
    setAddingPost(true);
    setAddPostUrl('');
    try {
      const res = await importSocialUrl(trimmed);
      let nextPost: CreatorPostSummary;
      if (res.post) {
        nextPost = {
          id: generateCanvasId('cpost'),
          url: res.post.url,
          title: res.post.title,
          text: res.post.text,
          publishedAt: res.post.publishedAt,
          attachments: res.post.attachments,
        };
      } else if (res.link) {
        nextPost = {
          id: generateCanvasId('cpost'),
          url: res.link.url,
          title: res.link.title,
          text: res.link.description || res.link.title,
          attachments: res.link.previewImage
            ? [
                {
                  id: generateCanvasId('att'),
                  kind: 'image',
                  url: res.link.previewImage,
                  thumbnailUrl: res.link.previewImage,
                  alt: res.link.title,
                },
              ]
            : [],
        };
      } else {
        nextPost = {
          id: generateCanvasId('cpost'),
          url: trimmed,
          text: trimmed,
          attachments: [],
        };
      }

      onUpdateData(
        node.id,
        {
          posts: [nextPost, ...node.data.posts],
          attachments: [...nextPost.attachments, ...node.data.attachments],
        },
        true,
      );
      onNotify?.({ title: 'Post added to creator', variant: 'success' });
    } catch {
      onNotify?.({ title: 'Could not import post URL', variant: 'warning' });
    } finally {
      setAddingPost(false);
    }
  };

  const handleAttachLocalImage = async (file: File | undefined) => {
    if (!file || !file.type.startsWith('image/') || node.locked) return;
    try {
      const parsed = await readImageFileAsAsset(file);
      const attachment: SocialAttachment = {
        id: generateCanvasId('att'),
        kind: 'image',
        url: '',
        assetId: parsed.assetId,
        alt: parsed.fileName,
        width: parsed.naturalWidth,
        height: parsed.naturalHeight,
      };
      onUpdateData(
        node.id,
        { attachments: [attachment, ...node.data.attachments] },
        true,
        {
          [parsed.assetId]: {
            mimeType: parsed.mimeType,
            dataUrl: parsed.dataUrl,
          },
        },
      );
      onNotify?.({ title: 'Reference image attached', variant: 'success' });
    } catch {
      // Ignore broken file
    }
  };

  const commitAiNotes = () => {
    if (aiNotesDraft !== node.data.aiNotes) {
      onUpdateData(node.id, { aiNotes: aiNotesDraft }, true);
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

  const badge = getPlatformBadge(node.data.platform, 'creator');
  const expanded = Boolean(node.data.expanded);
  const busy = loading || isImporting;
  const visibleThumbs = allAttachments.slice(0, 4);
  const overflowCount = Math.max(0, allAttachments.length - 4);
  const headerTitle = node.data.name || node.data.handle || 'Creator Account';

  const openAttachmentInLightbox = (att: SocialAttachment) => {
    const fullSrc = resolveAttachmentSrc(att, assets, false);
    if (!fullSrc) return;
    onOpenLightbox({
      src: fullSrc,
      title: att.alt || `${headerTitle} Reference`,
      caption: node.data.handle || node.data.url,
      naturalWidth: att.width,
      naturalHeight: att.height,
    });
  };

  return (
    <NodeCard
      node={node}
      viewport={viewport}
      title={headerTitle}
      onTitleChange={(nextTitle) => onUpdateData(node.id, { name: nextTitle }, true)}
      autoHeight={expanded}
      zBoost={expanded ? 500 : 0}
      headerRight={
        <>
          <span className="nodal-platform-pill">
            <span
              className="nodal-platform-dot"
              style={{ background: badge.dotColor }}
              aria-hidden="true"
            />
            {badge.label}
          </span>
          {!node.locked && node.data.url && (
            <>
              <button
                type="button"
                className="nodal-node-icon-btn"
                title="Edit profile URL"
                onClick={() => setEditingUrl((v) => !v)}
              >
                <Pencil size={11} />
              </button>
              <button
                type="button"
                className="nodal-node-icon-btn"
                title="Refresh creator profile"
                onClick={() => void handleImportProfile(node.data.url)}
              >
                <RefreshCw size={11} />
              </button>
            </>
          )}
          {node.data.url && (
            <button
              type="button"
              className="nodal-node-icon-btn"
              title="Open creator profile"
              aria-label="Open creator profile"
              onClick={() => void openExternalUrl(node.data.url)}
            >
              <ExternalLink size={11} />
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
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
        style={{ display: 'none' }}
        onChange={(e) => {
          void handleAttachLocalImage(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {(editingUrl || !node.data.url) && (
        <form
          className="nodal-link-url-form"
          onSubmit={(e) => {
            e.preventDefault();
            void handleImportProfile(urlDraft);
          }}
        >
          <input
            className="nodal-link-url-input"
            value={urlDraft}
            placeholder="https://x.com/artist or artstation.com/artist"
            aria-label="Creator profile URL"
            onChange={(e) => setUrlDraft(e.target.value)}
            onKeyDown={(e) => e.stopPropagation()}
          />
          <button
            type="submit"
            className="nodal-link-fetch-btn"
            disabled={busy || !urlDraft.trim()}
          >
            {busy ? '...' : 'Import'}
          </button>
        </form>
      )}

      {busy ? (
        <div className="nodal-shimmer-stack" aria-label="Importing creator profile">
          <div className="nodal-shimmer-bar" style={{ width: '52%' }} />
          <div className="nodal-shimmer-bar" style={{ width: '94%' }} />
          <div className="nodal-shimmer-bar" style={{ width: '78%' }} />
        </div>
      ) : node.data.url || node.data.name ? (
        <>
          {/* Identity Strip */}
          <div className="nodal-creator-identity">
            {node.data.avatarUrl && !avatarFailed ? (
              <img
                decoding="async"
                className="nodal-creator-avatar-img"
                src={node.data.avatarUrl}
                alt={headerTitle}
                draggable={false}
                onError={() => setAvatarFailed(true)}
              />
            ) : (
              <div className="nodal-creator-avatar-fallback" aria-hidden="true">
                {getInitials(node.data.name, node.data.handle)}
              </div>
            )}

            <div className="nodal-creator-id-text">
              <span className="nodal-creator-name">{headerTitle}</span>
              <span className="nodal-creator-meta">
                {node.data.handle && (
                  <span className="nodal-creator-handle">{node.data.handle}</span>
                )}
                {node.data.statsLabel && (
                  <span className="nodal-creator-stats"> · {node.data.statsLabel}</span>
                )}
              </span>
            </div>
          </div>

          {/* Concise 2-Line Style Summary */}
          {(node.data.summary || node.data.bio) && (
            <p className="nodal-creator-summary">
              {node.data.summary || node.data.bio}
            </p>
          )}

          {/* 4-Thumb Concise Attachment Mosaic */}
          {visibleThumbs.length > 0 && (
            <div className="nodal-creator-mosaic" data-nodal-interactive="true">
              {visibleThumbs.map((att, idx) => {
                const thumbSrc = resolveAttachmentSrc(att, assets, true);
                const showOverflow = idx === 3 && overflowCount > 0;
                return (
                  <button
                    key={att.id}
                    type="button"
                    className="nodal-creator-thumb-btn"
                    title={att.alt || 'Inspect artwork in Lightbox'}
                    onClick={(e) => {
                      e.stopPropagation();
                      openAttachmentInLightbox(att);
                    }}
                  >
                    {thumbSrc ? (
                      <img
                        decoding="async"
                        className="nodal-creator-thumb-img"
                        src={thumbSrc}
                        alt={att.alt || 'Creator attachment'}
                        draggable={false}
                      />
                    ) : (
                      <span className="nodal-creator-thumb-placeholder">media</span>
                    )}
                    {att.kind === 'video' && !showOverflow && (
                      <span className="nodal-thumb-video-pill" aria-hidden="true">
                        <Play size={10} fill="currentColor" />
                      </span>
                    )}
                    {showOverflow && (
                      <span className="nodal-thumb-overflow">
                        +{overflowCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {/* Compact Tags */}
          <div className="nodal-tags-row" data-nodal-interactive="true">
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
                aria-label="Add creator tag"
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

          {/* Expand / Collapse Dropdown Toggle */}
          <button
            type="button"
            className={`nodal-creator-expand-btn ${expanded ? 'is-expanded' : ''}`}
            aria-expanded={expanded}
            onClick={(e) => {
              e.stopPropagation();
              onUpdateData(node.id, { expanded: !expanded }, false);
            }}
          >
            <span>
              {expanded
                ? 'Hide details & posts'
                : `Expand details & posts (${node.data.posts.length})`}
            </span>
            <ChevronDown size={13} className="nodal-creator-expand-chevron" />
          </button>

          {/* Expanded Dropdown Content */}
          {expanded && (
            <div className="nodal-creator-dropdown" data-nodal-interactive="true">
              {/* Editable AI Style Brief */}
              <div className="nodal-creator-section">
                <div className="nodal-creator-section-label">
                  <Sparkles size={11} />
                  <span>AI Style Brief</span>
                </div>
                <textarea
                  className="nodal-creator-ai-notes"
                  rows={2}
                  value={aiNotesDraft}
                  disabled={node.locked}
                  placeholder="Tell your connected MCP AI what to study from this creator..."
                  aria-label="AI Style Brief"
                  onChange={(e) => setAiNotesDraft(e.target.value)}
                  onBlur={commitAiNotes}
                  onKeyDown={(e) => e.stopPropagation()}
                />
              </div>

              {/* Bio (if distinct from summary) */}
              {node.data.bio && node.data.bio.trim() !== node.data.summary.trim() && (
                <div className="nodal-creator-section">
                  <div className="nodal-creator-section-label">
                    <span>Bio</span>
                  </div>
                  <p className="nodal-creator-bio">{node.data.bio}</p>
                </div>
              )}

              {/* Posts / Artworks List */}
              <div className="nodal-creator-section">
                <div className="nodal-creator-section-label">
                  <span>Collected Posts &amp; Artworks ({node.data.posts.length})</span>
                </div>
                {node.data.posts.length === 0 ? (
                  <span className="nodal-text-placeholder" style={{ fontSize: 11 }}>
                    No posts collected yet — paste a post URL below.
                  </span>
                ) : (
                  <div className="nodal-creator-posts-list">
                    {node.data.posts.map((post) => {
                      const firstAtt = post.attachments[0];
                      const thumbSrc = firstAtt
                        ? resolveAttachmentSrc(firstAtt, assets, true)
                        : '';
                      return (
                        <div key={post.id} className="nodal-creator-post-row">
                          {firstAtt && thumbSrc && (
                            <button
                              type="button"
                              className="nodal-creator-post-thumb"
                              title="Inspect artwork"
                              onClick={() => openAttachmentInLightbox(firstAtt)}
                            >
                              <img decoding="async" src={thumbSrc} alt="" draggable={false} />
                            </button>
                          )}
                          <div className="nodal-creator-post-copy">
                            {post.title && (
                              <span className="nodal-creator-post-title">
                                {post.title}
                              </span>
                            )}
                            <span className="nodal-creator-post-text">
                              {post.text}
                            </span>
                          </div>
                          {post.url && (
                            <button
                              type="button"
                              className="nodal-node-icon-btn"
                              title="Open post"
                              aria-label="Open post"
                              onClick={() => void openExternalUrl(post.url)}
                            >
                              <ExternalLink size={11} />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Inline Quick-Add Post URL or Local Image */}
              {!node.locked && (
                <div className="nodal-creator-quick-add">
                  <input
                    className="nodal-creator-quick-input"
                    value={addPostUrl}
                    placeholder="+ Paste post URL..."
                    aria-label="Add post URL to creator"
                    onChange={(e) => setAddPostUrl(e.target.value)}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleAddPostByUrl();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="nodal-node-icon-btn"
                    title="Add post URL"
                    disabled={addingPost || !addPostUrl.trim()}
                    onClick={() => void handleAddPostByUrl()}
                  >
                    <Plus size={12} />
                  </button>
                  <button
                    type="button"
                    className="nodal-node-icon-btn"
                    title="Attach local reference image"
                    aria-label="Attach local image"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <ImagePlus size={13} strokeWidth={1.7} aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
          )}
        </>
      ) : (
        <span className="nodal-text-placeholder" style={{ fontSize: 11.5 }}>
          Paste an X/Twitter account or ArtStation artist link above to pull bio, posts, and artwork.
        </span>
      )}
    </NodeCard>
  );
};
