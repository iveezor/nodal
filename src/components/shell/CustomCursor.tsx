import { useEffect, useRef } from 'react';

export type NodalCursorState =
  | 'default'
  | 'pointer'
  | 'grab'
  | 'grabbing'
  | 'text'
  | 'resize';

export interface CustomCursorProps {
  aiActive?: boolean;
}

const VALID_STATES = new Set<NodalCursorState>([
  'default',
  'pointer',
  'grab',
  'grabbing',
  'text',
  'resize',
]);

function isTextInputElement(el: HTMLElement): boolean {
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName === 'INPUT') {
    const type = (el as HTMLInputElement).type.toLowerCase();
    return (
      type === 'text' ||
      type === 'search' ||
      type === 'url' ||
      type === 'email' ||
      type === 'password' ||
      type === 'number' ||
      type === ''
    );
  }
  return false;
}

function resolveCursorState(target: EventTarget | null): NodalCursorState {
  if (!(target instanceof Element)) return 'default';

  const explicitEl = target.closest<HTMLElement>('[data-cursor]');
  if (explicitEl) {
    const val = explicitEl.dataset.cursor as NodalCursorState | undefined;
    if (val && VALID_STATES.has(val)) return val;
  }

  if (target instanceof HTMLElement && isTextInputElement(target)) {
    return 'text';
  }
  const editableAncestor = target.closest<HTMLElement>(
    'input, textarea, [contenteditable="true"]',
  );
  if (editableAncestor && isTextInputElement(editableAncestor)) {
    return 'text';
  }

  if (
    target.closest(
      'button, a, [role="button"], [role="tab"], [role="option"], [role="switch"], select, summary, label[for], .nodal-tree-row',
    )
  ) {
    return 'pointer';
  }

  const canvasRoot = target.closest('.nodal-canvas-root');
  if (canvasRoot) {
    if (canvasRoot.classList.contains('is-panning')) return 'grabbing';
    if (target.closest('.nodal-resize-handle')) return 'resize';
    return 'grab';
  }

  return 'default';
}

/**
 * Zero-lag custom architectural Nodal cursor.
 * Tracks pointer directly via DOM style transforms (0 React re-renders per move)
 * and morphs smoothly into an orbiting Google Energy ring when AI is active.
 */
export function CustomCursor({ aiActive = false }: CustomCursorProps) {
  const layerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    document.documentElement.dataset.aiActive = aiActive ? 'true' : 'false';
    if (layerRef.current) {
      layerRef.current.dataset.aiActive = aiActive ? 'true' : 'false';
    }
  }, [aiActive]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const isTouchOnlyCoarse =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches &&
      !window.matchMedia('(any-pointer: fine)').matches;

    const root = document.documentElement;
    let enabled = !isTouchOnlyCoarse;
    if (enabled) {
      root.classList.add('nodal-custom-cursor');
    }

    let lastState: NodalCursorState = 'default';

    const updateFromPointer = (clientX: number, clientY: number, target: EventTarget | null) => {
      const el = layerRef.current;
      if (!el || !enabled) return;

      el.style.transform = `translate3d(${clientX}px, ${clientY}px, 0)`;
      if (el.dataset.visible !== 'true') {
        el.dataset.visible = 'true';
      }

      const nextState = resolveCursorState(target);
      if (nextState !== lastState) {
        lastState = nextState;
        el.dataset.state = nextState;
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        enabled = false;
        root.classList.remove('nodal-custom-cursor');
        if (layerRef.current) layerRef.current.dataset.visible = 'false';
        return;
      }
      if (!enabled) {
        enabled = true;
        root.classList.add('nodal-custom-cursor');
      }
      updateFromPointer(e.clientX, e.clientY, e.target);
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      if (!enabled) {
        enabled = true;
        root.classList.add('nodal-custom-cursor');
      }
      if (!layerRef.current) return;
      layerRef.current.dataset.pressed = 'true';
      updateFromPointer(e.clientX, e.clientY, e.target);
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!layerRef.current) return;
      layerRef.current.dataset.pressed = 'false';
      if (enabled && e.pointerType !== 'touch') {
        updateFromPointer(e.clientX, e.clientY, e.target);
      }
    };

    const onMouseLeave = () => {
      if (layerRef.current) {
        layerRef.current.dataset.visible = 'false';
        layerRef.current.dataset.pressed = 'false';
      }
    };

    const onBlur = () => {
      if (layerRef.current) {
        layerRef.current.dataset.visible = 'false';
        layerRef.current.dataset.pressed = 'false';
      }
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', onPointerDown, { passive: true });
    window.addEventListener('pointerup', onPointerUp, { passive: true });
    document.addEventListener('mouseleave', onMouseLeave);
    window.addEventListener('blur', onBlur);

    return () => {
      root.classList.remove('nodal-custom-cursor');
      delete root.dataset.aiActive;
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerUp);
      document.removeEventListener('mouseleave', onMouseLeave);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  return (
    <div
      ref={layerRef}
      className="nodal-cursor-layer"
      data-testid="nodal-custom-cursor"
      data-state="default"
      data-pressed="false"
      data-visible="false"
      data-ai-active={aiActive ? 'true' : 'false'}
      aria-hidden="true"
    >
      {/* Orbiting Breathing Google Energy Halo when AI is working */}
      <div className="nodal-cursor-ai-halo">
        <div className="nodal-cursor-ai-ring" />
        <div className="nodal-cursor-ai-orbit-arm">
          <span className="nodal-cursor-ai-spark" />
        </div>
      </div>

      {/* Default: Sculpted geometric arrow */}
      <div className="nodal-cursor-glyph nodal-cursor-glyph--default">
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
          <path
            d="M3.2 2.4L15.6 10.1L10.3 11.4L7.7 16.4L3.2 2.4Z"
            fill="var(--cursor-fill)"
            stroke="var(--cursor-rim)"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
        </svg>
      </div>

      {/* Pointer: Precision dot + expanding concentric ring */}
      <div className="nodal-cursor-glyph nodal-cursor-glyph--pointer">
        <span className="nodal-cursor-pointer-ring" />
        <span className="nodal-cursor-pointer-dot" />
      </div>

      {/* Grab / Grabbing: Clean 4-tick spatial pan reticle */}
      <div className="nodal-cursor-glyph nodal-cursor-glyph--grab">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
          <circle
            cx="12"
            cy="12"
            r="3"
            fill="var(--cursor-fill)"
            stroke="var(--cursor-rim)"
            strokeWidth="1.2"
          />
          <path
            d="M12 3.2V6.6M12 17.4V20.8M3.2 12H6.6M17.4 12H20.8"
            stroke="var(--cursor-fill)"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      </div>

      {/* Text: Minimal hairline I-beam */}
      <div className="nodal-cursor-glyph nodal-cursor-glyph--text">
        <svg width="12" height="20" viewBox="0 0 12 20" fill="none">
          <path
            d="M3.5 2.5H8.5M3.5 17.5H8.5M6 2.5V17.5"
            stroke="var(--cursor-fill)"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      </div>

      {/* Resize: Clean diagonal dual-chevron */}
      <div className="nodal-cursor-glyph nodal-cursor-glyph--resize">
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
          <path
            d="M4.5 9V4.5H9M15.5 11V15.5H11M5 5L15 15"
            stroke="var(--cursor-fill)"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>
    </div>
  );
}
