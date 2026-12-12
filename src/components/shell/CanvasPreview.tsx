import { memo, useEffect, useRef, useState } from 'react';
import { computeEdgeBezier, getNodesBounds, getPortPosition } from '../../lib/canvasMath';
import type { PreviewGraph, PreviewNode } from '../../lib/canvasPreview';
import { previewCanvas } from '../../lib/ipc';
import type { RecentFileEntry } from '../../types/nodal';

// Bound both decoding concurrency and thumbnail retention. A single in-flight
// promise per file also deduplicates React Strict Mode and folder changes.
const previews = new Map<string, Promise<PreviewGraph>>();
const queue: (() => void)[] = [];
let busy = 0;

function requestPreview(key: string, path: string) {
  const cached = previews.get(key);
  if (cached) return cached;
  const task = new Promise<PreviewGraph>((resolve, reject) => {
    const run = () => {
      busy++;
      previewCanvas(path).then(resolve, reject).finally(() => {
        busy--;
        queue.shift()?.();
      });
    };
    if (busy < 2) run();
    else queue.push(run);
  });
  if (previews.size >= 12) previews.delete(previews.keys().next().value!);
  previews.set(key, task);
  task.catch(() => { if (previews.get(key) === task) previews.delete(key); });
  return task;
}

function Card({ node, images, unit }: { node: PreviewNode; images: PreviewGraph['images']; unit: number }) {
  const { width, height, type, title, colors, checks, body, media } = node;
  const tone = node.accent || 'default';
  const accent = 'var(--tint-' + tone + '-dot)';
  const border = 'var(--tint-' + tone + '-border)';
  const group = type === 'group';
  const pad = Math.min(13, height * 0.08, width * 0.05);
  const header = Math.min(43, width * 0.17, height * 0.29);
  const font = header * 0.53;
  const innerW = width - 2 * pad;
  const innerH = height - header - pad;
  const mediaW = innerW / Math.max(1, media.length);
  const lineH = Math.min(25, innerH / Math.max(3, checks.length));

  return (
    <g transform={`translate(${node.x} ${node.y})`}>
      <rect width={width} height={height} rx={pad * 1.3}
        fill={group ? 'var(--tint-' + tone + '-bg)' : 'var(--bg-surface)'}
        stroke={border} strokeWidth={unit} strokeDasharray={group ? `${unit * 3} ${unit * 2}` : undefined} />
      <circle cx={pad + font * 0.26} cy={header / 2} r={font * 0.27} fill={accent} />
      <text x={pad + font * 0.95} y={header * 0.69} fontSize={font} fontWeight="600" fill="var(--text-primary)">
        {title.slice(0, Math.max(1, Math.floor((innerW - font) / (font * .68))))}
      </text>
      <svg x={pad} y={header} width={innerW} height={innerH} overflow="hidden">
        {media.map((id, i) => (
          <image key={i} x={i * mediaW} width={mediaW} height={innerH} href={images[id]}
            preserveAspectRatio={node.cover || media.length > 1 ? 'xMidYMid slice' : 'xMidYMid meet'} />
        ))}
        {colors.map((color, i) => (
          <rect key={i} x={i * innerW / colors.length} width={innerW / colors.length * 0.92}
            y={innerH * .07} height={innerH * .74} rx={pad * .5}
            fill={/^#[0-9a-f]{3,8}$/i.test(color) ? color : 'var(--border-default)'} />
        ))}
        {checks.map((checked, i) => (
          <g key={i} transform={`translate(0 ${i * lineH + 3})`}>
            <rect width={lineH * .58} height={lineH * .58} rx="3" stroke="var(--accent)"
              strokeWidth="2" fill={checked ? 'var(--accent)' : 'none'} />
            <rect x={lineH} y={lineH * .18} width={innerW * .72} height={lineH * .25}
              rx="3" fill="var(--text-tertiary)" opacity={checked ? .35 : .7} />
          </g>
        ))}
        {!media.length && body.match(/[^\n]{1,32}/g)?.slice(0, 6).map((line, i) => (
          <rect key={i} y={i * lineH + 5} rx="4" height={lineH * .36} width={innerW * Math.min(.97, line.length / 34)}
            fill={type === 'code' && i % 2 === 0 ? 'var(--syn-keyword)' : 'var(--text-tertiary)'} opacity=".62" />
        ))}
      </svg>
    </g>
  );
}

const Diagram = memo(function Diagram({ graph }: { graph: PreviewGraph }) {
  const nodes = graph.nodes.filter(n => n.width > 0 && n.height > 0);
  const bounds = getNodesBounds(nodes);
  if (!bounds) return null;
  const byId = new Map(nodes.map(n => [n.id, n]));
  const unit = Math.max(bounds.width / 254, bounds.height / 110);
  const pad = unit * 11;
  const view = [bounds.x - pad, bounds.y - pad, bounds.width + 2 * pad, bounds.height + 2 * pad];
  nodes.sort((a, b) => a.zIndex - b.zIndex);
  return (
    <svg width="100%" height="100%" viewBox={view.join(' ')} focusable="false">
      {nodes.filter(n => n.type === 'group').map(n => <Card key={n.id} node={n} images={graph.images} unit={unit} />)}
      {graph.edges.map(edge => {
        const from = byId.get(edge.fromNodeId);
        const to = byId.get(edge.toNodeId);
        if (!from || !to) return null;
        const curve = computeEdgeBezier(
          getPortPosition(from, edge.fromSide), edge.fromSide, getPortPosition(to, edge.toSide), edge.toSide,
        );
        return <path key={edge.id} d={curve.path} stroke="var(--edge-stroke)" fill="none"
          strokeWidth={unit * 1.2} strokeDasharray={edge.style === 'dashed' ? `${unit * 3} ${unit * 2}` : undefined} />;
      })}
      {nodes.filter(n => n.type !== 'group').map(n => <Card key={n.id} node={n} images={graph.images} unit={unit} />)}
    </svg>
  );
});

export function CanvasPreview({ entry }: { entry: RecentFileEntry }) {
  const host = useRef<HTMLSpanElement>(null);
  const { absPath, updatedAt, nodeCount } = entry;
  const key = JSON.stringify([absPath, updatedAt, nodeCount]);
  const [result, setResult] = useState<{ key: string; graph: PreviewGraph | null }>();
  useEffect(() => {
    let active = true;
    let observer: IntersectionObserver | undefined;
    function load() {
      observer?.disconnect();
      requestPreview(key, absPath).then(
        graph => { if (active) setResult({ key, graph }); },
        () => { if (active) setResult({ key, graph: null }); },
      );
    }
    if (typeof IntersectionObserver !== 'undefined' && host.current) {
      observer = new IntersectionObserver(entries => {
        if (entries.some(e => e.isIntersecting)) load();
      }, { rootMargin: '96px' });
      observer.observe(host.current);
    } else load();
    return () => {
      active = false;
      observer?.disconnect();
    };
  }, [key, absPath]);
  const graph = result?.key === key ? result.graph : undefined;
  return (
    <span ref={host} aria-hidden="true" style={{
      display: 'flex', alignItems: 'center', justifyContent: 'center', width: '100%', height: '100%',
      fontSize: 12, color: 'var(--text-tertiary)', pointerEvents: 'none',
    }}>
      {graph === null ? 'Preview unavailable' : graph && (graph.nodes.length
        ? <Diagram graph={graph} /> : 'Empty canvas')}
    </span>
  );
}
