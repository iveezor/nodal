import React, { useEffect, useRef, useState } from 'react';
import {
  ExternalLink,
  ImagePlus,
  Maximize2,
  Pencil,
  Play,
  RefreshCw,
  X,
} from 'lucide-react';
import type {
  NodalAssetMap,
  PortSide,
  PostNode as PostNodeModel,
  SocialAttachment,
  ViewportState,
} from '../../../types/nodal';
import { importSocialUrl, openExternalUrl } from '../../../lib/ipc';
import { generateCanvasId } from '../../../state/canvasStore';
import type { CanvasToastPayload, LightboxImage } from '../CanvasWorkspace';
import {
  getInitials,
  getPlatformBadge,
  resolveAttachmentSrc,
} from './CreatorNode';
import type { AiActiveNodeHighlight } from '../../../state/aiChoreographer';
import { readImageFileAsAsset } from './ImageNode';
import { NodeCard } from './NodeCard';

export interface PostNodeProps {
  node: PostNodeModel;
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
    patch: Partial<PostNodeModel['data']>,
    recordHistory?: boolean,
    newAssets?: NodalAssetMap,
  ) => void;
  onOpenLightbox: (image: LightboxImage) => void;
  onNotify?: (toast: CanvasToastPayload) => void;
}

function isDirectVideoUrl(url: string): boolean {
  return /^data:video\//i.test(url) || /\.(mp4|webm|mov)(\?.*)?$/i.test(url);
}

function formatDuration(sec?: number): string | null {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return null;
  const total = Math.round(sec);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${mins}:${rem.toString().padStart(2, '0')}`;
}

function formatShortDate(iso?: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export const PostNode: React.FC<PostNodeProps> = ({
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
  const [editingText, setEditingText] = useState(false);
  const [textDraft, setTextDraft] = useState(node.data.text);
  const [noteDraft, setNoteDraft] = useState(node.data.note);
  const [tagDraft, setTagDraft] = useState('');
  const textAreaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setUrlDraft(node.data.url);
    if (node.data.url) setEditingUrl(false);
  }, [node.data.url]);

  useEffect(() => {
    setAvatarFailed(false);
  }, [node.data.authorAvatar]);

  useEffect(() => {
    if (!editingText) setTextDraft(node.data.text);
  }, [node.data.text, editingText]);

  useEffect(() => {
    setNoteDraft(node.data.note);
  }, [node.data.note]);

  useEffect(() => {
    if (editingText && textAreaRef.current) {
      textAreaRef.current.focus();
    }
  }, [editingText]);

  const handleImportPost = async (rawUrl: string) => {
    const trimmed = rawUrl.trim();
    if (!trimmed) return;
    setLoading(true);
    setEditingUrl(false);
    try {
      const res = await importSocialUrl(trimmed);
      if (res.post) {
        onUpdateData(
          node.id,
          {
            ...res.post,
            note: node.data.note || res.post.note,
          },
          true,
        );
      } else if (res.creator) {
        onUpdateData(
          node.id,
          {
            platform: res.platform,
            url: res.creator.url,
            authorName: res.creator.name,
            authorHandle: res.creator.handle,
            authorAvatar: res.creator.avatarUrl,
            title: res.creator.name,
            text: res.creator.summary || res.creator.bio,
            attachments: res.creator.attachments,
            tags: res.creator.tags,
            fetchedAt: res.creator.fetchedAt,
          },
          true,
        );
      } else if (res.link) {
        onUpdateData(
          node.id,
          {
            platform: res.platform,
            url: res.link.url,
            authorName: res.link.author || res.link.siteName || 'Web',
            authorHandle: res.link.handle || '',
            title: res.link.title,
            text: res.link.description,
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
          },
          true,
        );
      }
      onNotify?.({ title: 'Post imported', variant: 'success' });
    } catch {
      onNotify?.({ title: 'Could not refresh post', variant: 'warning' });
    } finally {
      setLoading(false);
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
        { attachments: [...node.data.attachments, attachment] },
        true,
        {
          [parsed.assetId]: {
            mimeType: parsed.mimeType,
            dataUrl: parsed.dataUrl,
          },
        },
      );
      onNotify?.({ title: 'Media attached to post', variant: 'success' });
    } catch {
      // Ignore unreadable drop
    }
  };

  const commitText = () => {
    setEditingText(false);
    if (textDraft !== node.data.text) {
      onUpdateData(node.id, { text: textDraft }, true);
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

  const badge = getPlatformBadge(node.data.platform, 'post');
  const busy = loading || isImporting;
  const headerTitle =
    node.data.title ||
    (node.data.authorName ? `${node.data.authorName}` : 'Social / Art Post');
  const dateLabel = formatShortDate(node.data.publishedAt);

  const openImageLightbox = (att: SocialAttachment) => {
    const src = resolveAttachmentSrc(att, assets, false);
    if (!src) return;
    onOpenLightbox({
      src,
      title: att.alt || headerTitle,
      caption: node.data.authorHandle || node.data.url,
      naturalWidth: att.width,
      naturalHeight: att.height,
    });
  };

  return (
    <NodeCard
      node={node}
      viewport={viewport}
      title={headerTitle}
      onTitleChange={(nextTitle) => onUpdateData(node.id, { title: nextTitle }, true)}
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
                title="Edit post URL"
                onClick={() => setEditingUrl((v) => !v)}
              >
                <Pencil size={11} />
              </button>
              <button
                type="button"
                className="nodal-node-icon-btn"
                title="Refresh post"
                onClick={() => void handleImportPost(node.data.url)}
              >
                <RefreshCw size={11} />
              </button>
            </>
          )}
          {node.data.url && (
            <button
              type="button"
              className="nodal-node-icon-btn"
              title="Open original post"
              aria-label="Open original post"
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
            void handleImportPost(urlDraft);
          }}
        >
          <input
            className="nodal-link-url-input"
            value={urlDraft}
            placeholder="https://x.com/user/status/... or artstation.com/artwork/..."
            aria-label="Post URL"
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
        <div className="nodal-shimmer-stack" aria-label="Importing social post">
          <div className="nodal-shimmer-bar" style={{ width: '48%' }} />
          <div className="nodal-shimmer-bar" style={{ width: '96%' }} />
          <div className="nodal-shimmer-bar" style={{ width: '82%' }} />
        </div>
      ) : node.data.url || node.data.text || node.data.attachments.length > 0 ? (
        <>
          {/* Author Row */}
          <div className="nodal-post-author-row">
            {node.data.authorAvatar && !avatarFailed ? (
              <img
                decoding="async"
                className="nodal-post-avatar-img"
                src={node.data.authorAvatar}
                alt={node.data.authorName || 'Author'}
                draggable={false}
                onError={() => setAvatarFailed(true)}
              />
            ) : (
              <div className="nodal-post-avatar-fallback" aria-hidden="true">
                {getInitials(node.data.authorName, node.data.authorHandle)}
              </div>
            )}
            <div className="nodal-post-author-meta">
              <span className="nodal-post-author-name">
                {node.data.authorName || 'Creator'}
              </span>
              <span className="nodal-post-author-handle">
                {node.data.authorHandle}
                {dateLabel ? ` · ${dateLabel}` : ''}
              </span>
            </div>
          </div>

          {/* Post Copy */}
          {editingText ? (
            <textarea
              ref={textAreaRef}
              className="nodal-post-text-editor"
              rows={3}
              value={textDraft}
              onChange={(e) => setTextDraft(e.target.value)}
              onBlur={commitText}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Escape') commitText();
              }}
            />
          ) : (
            node.data.text && (
              <p
                className="nodal-post-copy"
                data-nodal-interactive="true"
                title={node.locked ? undefined : 'Double-click to edit post copy'}
                onDoubleClick={(e) => {
                  if (node.locked) return;
                  e.stopPropagation();
                  setEditingText(true);
                }}
              >
                {node.data.text}
              </p>
            )
          )}

          {/* Media Attachments Gallery (Images & Videos) */}
          {node.data.attachments.length > 0 && (
            <div
              className={`nodal-post-gallery ${
                node.data.attachments.length === 1 ? 'is-single' : 'is-grid'
              }`}
              data-nodal-interactive="true"
            >
              {node.data.attachments.map((att) => {
                const embedded = att.assetId ? assets[att.assetId] : undefined;
                const posterSrc =
                  (embedded && embedded.mimeType.startsWith('image/')
                    ? embedded.dataUrl
                    : undefined) ||
                  att.thumbnailUrl ||
                  (att.url && !isDirectVideoUrl(att.url) ? att.url : '');
                const dur = formatDuration(att.durationSec);

                if (att.kind === 'video') {
                  const directVideoSrc =
                    (att.url && isDirectVideoUrl(att.url) ? att.url : undefined) ||
                    (embedded && embedded.mimeType.startsWith('video/')
                      ? embedded.dataUrl
                      : undefined);

                  if (directVideoSrc) {
                    return (
                      <div key={att.id} className="nodal-post-media-item is-video">
                        <video
                          className="nodal-post-video"
                          src={directVideoSrc}
                          poster={posterSrc || undefined}
                          controls
                          preload="metadata"
                        />
                      </div>
                    );
                  }
                  return (
                    <button
                      key={att.id}
                      type="button"
                      className="nodal-post-media-item is-video-poster"
                      title="Watch video on original platform"
                      onClick={() =>
                        void openExternalUrl(att.url || node.data.url)
                      }
                    >
                      {posterSrc && (
                        <img
                          decoding="async"
                          className="nodal-post-media-img"
                          src={posterSrc}
                          alt={att.alt || 'Video preview'}
                          draggable={false}
                        />
                      )}
                      <span className="nodal-video-play-circle" aria-hidden="true">
                        <Play size={15} fill="currentColor" />
                      </span>
                      <span className="nodal-post-video-footer">
                        <span className="nodal-video-watch-badge">Watch ↗</span>
                        {dur && <span className="nodal-video-duration">{dur}</span>}
                      </span>
                    </button>
                  );
                }

                const imageSrc = resolveAttachmentSrc(att, assets, true);
                return (
                  <button
                    key={att.id}
                    type="button"
                    className="nodal-post-media-item"
                    title="Inspect full image in Lightbox"
                    onClick={() => openImageLightbox(att)}
                  >
                    {imageSrc && (
                      <img
                        decoding="async"
                        className="nodal-post-media-img"
                        src={imageSrc}
                        alt={att.alt || 'Post attachment'}
                        draggable={false}
                      />
                    )}
                    <span className="nodal-post-zoom-chip" aria-hidden="true">
                      <Maximize2 size={11} />
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Personal Reference Note */}
          <input
            className="nodal-link-note-input"
            value={noteDraft}
            placeholder="Personal reference note..."
            disabled={node.locked}
            aria-label="Post reference note"
            onChange={(e) => setNoteDraft(e.target.value)}
            onBlur={commitNote}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
          />

          {/* Footer: Tags + Attach Media */}
          <div className="nodal-post-footer">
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
                  aria-label="Add post tag"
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

            {!node.locked && (
              <button
                type="button"
                className="nodal-attach-media-btn"
                title="Attach extra reference image"
                onClick={() => fileInputRef.current?.click()}
              >
                <ImagePlus size={13} strokeWidth={1.7} aria-hidden="true" />
                <span>Media</span>
              </button>
            )}
          </div>
        </>
      ) : (
        <span className="nodal-text-placeholder" style={{ fontSize: 11.5 }}>
          Paste an X/Twitter post, ArtStation artwork, or YouTube link above to convert it into text and media.
        </span>
      )}
    </NodeCard>
  );
};
