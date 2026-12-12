import { useLive } from '../../../live/LiveSession';
import React, { useEffect, useRef, useState } from 'react';
import { Image as ImageIcon, Maximize2, Upload } from 'lucide-react';
import type {
  ImageNode as ImageNodeModel,
  NodalAssetMap,
  PortSide,
  ViewportState,
} from '../../../types/nodal';
import type { LightboxImage } from '../CanvasWorkspace';
import { generateCanvasId } from '../../../state/canvasStore';
import type { AiActiveNodeHighlight } from '../../../state/aiChoreographer';
import { NodeCard } from './NodeCard';

export interface ImageNodeProps {
  node: ImageNodeModel;
  viewport: ViewportState;
  assets: NodalAssetMap;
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
    patch: Partial<ImageNodeModel['data']>,
    recordHistory?: boolean,
    newAssets?: NodalAssetMap,
  ) => void;
  onOpenLightbox: (image: LightboxImage) => void;
}

export function readImageFileAsAsset(file: File): Promise<{
  assetId: string;
  mimeType: string;
  dataUrl: string;
  naturalWidth?: number;
  naturalHeight?: number;
  fileName: string;
}> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUrl) {
        reject(new Error('Empty image data.'));
        return;
      }
      const assetId = generateCanvasId('asset');
      const mimeType = file.type || 'image/png';
      const img = new window.Image();
      img.onload = () => {
        resolve({
          assetId,
          mimeType,
          dataUrl,
          naturalWidth: img.naturalWidth || undefined,
          naturalHeight: img.naturalHeight || undefined,
          fileName: file.name,
        });
      };
      img.onerror = () => {
        resolve({
          assetId,
          mimeType,
          dataUrl,
          fileName: file.name,
        });
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

export const ImageNode: React.FC<ImageNodeProps> = ({
  node,
  viewport,
  assets,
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
  onOpenLightbox,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const live = !!useLive()?.room;
  const [captionDraft, setCaptionDraft] = useState(node.data.caption);
  const [dropActive, setDropActive] = useState(false);

  useEffect(() => {
    setCaptionDraft(node.data.caption);
  }, [node.data.caption]);

  const asset = node.data.assetId ? assets[node.data.assetId] : undefined;

  const handleFile = async (file: File | undefined) => {
    if (!file || !file.type.startsWith('image/')) return;
    try {
      const parsed = await readImageFileAsAsset(file);
      const nextTitle =
        !node.data.title || node.data.title === 'Image Reference'
          ? parsed.fileName
          : node.data.title;
      onUpdateData(
        node.id,
        {
          title: nextTitle,
          assetId: parsed.assetId,
          naturalWidth: parsed.naturalWidth,
          naturalHeight: parsed.naturalHeight,
        },
        true,
        {
          [parsed.assetId]: {
            mimeType: parsed.mimeType,
            dataUrl: parsed.dataUrl,
          },
        },
      );
    } catch {
      // Ignore unreadable drops gracefully
    }
  };

  const commitCaption = () => {
    if (!live && captionDraft !== node.data.caption) {
      onUpdateData(node.id, { caption: captionDraft }, true);
    }
  };

  const dimsLabel =
    node.data.naturalWidth && node.data.naturalHeight
      ? `${node.data.naturalWidth}×${node.data.naturalHeight}`
      : asset
        ? 'Embedded in .nodal'
        : 'Empty';

  return (
    <NodeCard
      node={node}
      viewport={viewport}
      title={node.data.title || 'Image Reference'}
      onTitleChange={(nextTitle) => onUpdateData(node.id, { title: nextTitle }, true)}
      headerRight={<span className="nodal-node-pill">image</span>}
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
          void handleFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      <div
        className={`nodal-image-frame ${dropActive ? 'is-drop-active' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setDropActive(true);
        }}
        onDragLeave={(e) => {
          e.stopPropagation();
          setDropActive(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setDropActive(false);
          const file = e.dataTransfer.files?.[0];
          void handleFile(file);
        }}
      >
        {asset ? (
          <>
            <img
              decoding="async"
              className="nodal-image-el"
              src={asset.dataUrl}
              alt={node.data.title || 'Reference image'}
              style={{ objectFit: node.data.fit ?? 'contain' }}
              draggable={false}
            />
            <div className="nodal-image-actions">
              <button
                type="button"
                className="nodal-image-overlay-btn"
                title="Inspect in Lightbox"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenLightbox({
                    src: asset.dataUrl,
                    title: node.data.title || 'Image Reference',
                    caption: node.data.caption || undefined,
                    naturalWidth: node.data.naturalWidth,
                    naturalHeight: node.data.naturalHeight,
                  });
                }}
              >
                <Maximize2 size={12} />
                Zoom
              </button>
              {!node.locked && (
                <button
                  type="button"
                  className="nodal-image-overlay-btn"
                  title="Replace image"
                  onClick={(e) => {
                    e.stopPropagation();
                    fileInputRef.current?.click();
                  }}
                >
                  <Upload size={12} />
                </button>
              )}
            </div>
          </>
        ) : (
          <div className="nodal-image-dropzone">
            <ImageIcon size={24} strokeWidth={1.5} />
            <span style={{ fontSize: 11.5 }}>Drop PNG/SVG or paste with Ctrl+V</span>
            <button
              type="button"
              className="nodal-image-upload-btn"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={12} />
              Upload Image
            </button>
          </div>
        )}
      </div>

      <div className="nodal-image-footer">
        <input
          className="nodal-image-caption-input"
          value={live ? node.data.caption : captionDraft}
          placeholder="Add caption..."
          disabled={node.locked}
          aria-label="Image caption"
          onChange={(e) => live
            ? onUpdateData(node.id, { caption: e.target.value }, false)
            : setCaptionDraft(e.target.value)}
          onBlur={commitCaption}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
        />
        <span className="nodal-image-meta">{dimsLabel}</span>
      </div>
    </NodeCard>
  );
};
