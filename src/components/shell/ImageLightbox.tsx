import { useEffect, useState } from 'react';
import { Download, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useWorkspace } from '../../state/workspaceStore';

export function ImageLightbox() {
  const { lightboxImage, closeLightbox } = useWorkspace();
  const [scale, setScale] = useState(1);

  useEffect(() => {
    if (lightboxImage) {
      setScale(1);
    }
  }, [lightboxImage]);

  useEffect(() => {
    if (!lightboxImage) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeLightbox();
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        setScale((s) => Math.min(4, Number((s + 0.25).toFixed(2))));
      } else if (e.key === '-') {
        e.preventDefault();
        setScale((s) => Math.max(0.5, Number((s - 0.25).toFixed(2))));
      } else if (e.key === '0') {
        e.preventDefault();
        setScale(1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closeLightbox, lightboxImage]);

  if (!lightboxImage) return null;

  const handleDownload = () => {
    const link = document.createElement('a');
    link.href = lightboxImage.src;
    const safeName = (lightboxImage.title || 'reference-image')
      .replace(/[^a-z0-9-_]+/gi, '-')
      .replace(/^-+|-+$/g, '');
    link.download = `${safeName || 'nodal-image'}.png`;
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  return (
    <div
      className="nodal-lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Image preview: ${lightboxImage.title}`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeLightbox();
      }}
      onWheel={(e) => {
        e.preventDefault();
        const delta = e.deltaY < 0 ? 0.15 : -0.15;
        setScale((s) => Math.min(4, Math.max(0.5, Number((s + delta).toFixed(2)))));
      }}
    >
      <div className="nodal-lightbox-topbar">
        <div className="nodal-lightbox-meta">
          <span className="nodal-lightbox-title">{lightboxImage.title || 'Reference Image'}</span>
          {lightboxImage.naturalWidth && lightboxImage.naturalHeight && (
            <span className="nodal-lightbox-dims">
              {lightboxImage.naturalWidth} × {lightboxImage.naturalHeight}
            </span>
          )}
        </div>

        <div className="nodal-lightbox-controls">
          <button
            type="button"
            className="nodal-lightbox-btn"
            onClick={() => setScale((s) => Math.max(0.5, Number((s - 0.25).toFixed(2))))}
            title="Zoom out (-)"
            aria-label="Zoom out"
          >
            <ZoomOut size={14} />
          </button>
          <button
            type="button"
            className="nodal-lightbox-btn"
            onClick={() => setScale(1)}
            title="Reset zoom (0)"
          >
            {Math.round(scale * 100)}%
          </button>
          <button
            type="button"
            className="nodal-lightbox-btn"
            onClick={() => setScale((s) => Math.min(4, Number((s + 0.25).toFixed(2))))}
            title="Zoom in (+)"
            aria-label="Zoom in"
          >
            <ZoomIn size={14} />
          </button>
          <button
            type="button"
            className="nodal-lightbox-btn"
            onClick={() => setScale(1)}
            title="Reset view"
            aria-label="Reset view"
          >
            <RotateCcw size={13} />
          </button>
          <button
            type="button"
            className="nodal-lightbox-btn"
            onClick={handleDownload}
            title="Download image"
            aria-label="Download image"
          >
            <Download size={14} />
          </button>
          <button
            type="button"
            className="nodal-lightbox-btn"
            onClick={closeLightbox}
            title="Close (Esc)"
            aria-label="Close lightbox"
          >
            <X size={15} />
          </button>
        </div>
      </div>

      <div
        className="nodal-lightbox-stage"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) closeLightbox();
        }}
      >
        <img
          src={lightboxImage.src}
          alt={lightboxImage.title || 'Reference artwork'}
          className="nodal-lightbox-img"
          style={{ transform: `scale(${scale})` }}
          draggable={false}
        />
      </div>

      {lightboxImage.caption && (
        <div className="nodal-lightbox-caption">{lightboxImage.caption}</div>
      )}
    </div>
  );
}
