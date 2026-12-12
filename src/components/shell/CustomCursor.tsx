import { memo } from 'react';
import type { ThemeMode } from '../../state/workspaceStore';

interface CustomCursorProps {
  theme: ThemeMode;
  aiActive: boolean;
}

// Keep the original artwork in logical units. The hotspot scales with the
// glyph, including when the larger AI ring needs padding around the arrow.
const SCALE = 2;

function cursorRules(theme: ThemeMode, aiActive: boolean) {
  const dark = theme === 'dark';
  const ink = dark ? '#f1f3f4' : '#1f1f1f';
  const rim = dark ? '#131314' : '#ffffff';
  const blue = dark ? '#8ab4f8' : '#1a73e8';

  function cursor(width: number, height: number, x: number, y: number, glyph: string) {
    const w = aiActive ? 32 : width;
    const h = aiActive ? 32 : height;
    const dx = (w - width) / 2;
    const dy = (h - height) / 2;
    const ring = aiActive
      ? `<circle cx="16" cy="16" r="14" stroke="${blue}" stroke-width="1.25" stroke-dasharray="58 30" stroke-dashoffset="16"/>
         <circle cx="16" cy="2" r="1.6" fill="${blue}"/>`
      : '';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w * SCALE}" height="${h * SCALE}"
      viewBox="0 0 ${w} ${h}" fill="none" stroke-linecap="round" stroke-linejoin="round">
      ${ring}<g transform="translate(${dx} ${dy})">${glyph}</g></svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${Math.round((x + dx) * SCALE)} ${Math.round((y + dy) * SCALE)}`;
  }

  const lines = (path: string, stroke: number) =>
    `<path d="${path}" stroke="${rim}" stroke-width="${stroke + 1.1}"/>
     <path d="${path}" stroke="${ink}" stroke-width="${stroke}"/>`;
  const target = (radius: number) => cursor(22, 22, 11, 11,
    `<circle cx="11" cy="11" r="${radius}" stroke="${blue}" stroke-width="1.25" fill="${blue}" fill-opacity=".08"/>
     <circle cx="11" cy="11" r="2.5" fill="${ink}" stroke="${rim}" stroke-width=".85"/>`);
  const pan = (scale: number) => cursor(24, 24, 12, 12,
    `<g transform="translate(12 12) scale(${scale})">
      <circle r="3" fill="${ink}" stroke="${rim}" stroke-width="1.2"/>
      ${lines('M0 -8.8V-5.4M0 5.4V8.8M-8.8 0H-5.4M5.4 0H8.8', 1.6)}
    </g>`);
  const arrow = cursor(20, 20, 3.2, 2.4,
    `<path d="M3.2 2.4L15.6 10.1L10.3 11.4L7.7 16.4Z" fill="${ink}" stroke="${rim}" stroke-width="1.35"/>`);
  const text = cursor(12, 20, 6, 10, lines('M3.5 2.5H8.5M3.5 17.5H8.5M6 2.5V17.5', 1.5));
  const resize = cursor(20, 20, 10, 10, lines('M4.5 9V4.5H9M15.5 11V15.5H11M5 5L15 15', 1.6));

  return `:root {
    --cursor-default: ${arrow}, default;
    --cursor-pointer: ${target(10.3)}, pointer;
    --cursor-pressed: ${target(8)}, pointer;
    --cursor-grab: ${pan(1)}, grab;
    --cursor-grabbing: ${pan(.8)}, grabbing;
    --cursor-text: ${text}, text;
    --cursor-resize: ${resize}, nwse-resize;
  }`;
}

// The platform moves the actual pointer independently of the webview's frame
// rate. No mouse listeners, animation loop or overlay are needed for tracking.
export const CustomCursor = memo(function CustomCursor({ theme, aiActive }: CustomCursorProps) {
  return <style>{cursorRules(theme, aiActive)}</style>;
});
