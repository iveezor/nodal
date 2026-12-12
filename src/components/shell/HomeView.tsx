import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Code2,
  Cpu,
  LayoutGrid,
  Link2,
  Plus,
  PlusSquare,
  Upload,
} from 'lucide-react';
import { useWorkspace } from '../../state/workspaceStore';
import type { CanvasTemplateId, RecentFileEntry, WorkspaceNode } from '../../types/nodal';
import { NodalFileIcon } from './NodalLogo';

function countCanvasFiles(nodes: WorkspaceNode[]): number {
  let count = 0;
  for (const node of nodes) {
    if (node.kind === 'file') {
      count += 1;
    } else if (node.children) {
      count += countCanvasFiles(node.children);
    }
  }
  return count;
}

function formatRelativeTime(iso: string): string {
  const date = new Date(iso);
  const diffMs = Date.now() - date.getTime();
  if (Number.isNaN(diffMs) || diffMs < 0) return 'Just now';
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function CanvasMiniPreview({ entry, index }: { entry: RecentFileEntry; index: number }) {
  const variant = index % 3;

  if (variant === 0) {
    return (
      <svg
        width="100%"
        height="100%"
        viewBox="0 0 264 100"
        fill="none"
        aria-hidden="true"
        style={{ maxWidth: 264 }}
      >
        <rect
          x="8"
          y="6"
          width="156"
          height="88"
          rx="9"
          fill="var(--tint-blue-bg)"
          stroke="var(--tint-blue-border)"
          strokeDasharray="3 3"
        />
        <rect
          x="16"
          y="14"
          width="74"
          height="42"
          rx="6"
          fill="var(--bg-surface)"
          stroke="var(--border-default)"
        />
        <rect x="22" y="21" width="38" height="4" rx="2" fill="var(--accent)" />
        <rect x="22" y="29" width="56" height="3" rx="1.5" fill="var(--border-strong)" />
        <rect x="22" y="36" width="44" height="3" rx="1.5" fill="var(--border-default)" />
        <rect
          x="104"
          y="14"
          width="52"
          height="42"
          rx="6"
          fill="var(--bg-surface)"
          stroke="var(--border-default)"
        />
        <rect x="110" y="21" width="18" height="22" rx="4" fill="var(--accent-soft)" />
        <rect
          x="132"
          y="21"
          width="18"
          height="22"
          rx="4"
          fill="var(--tint-amber-bg)"
          stroke="var(--tint-amber-border)"
        />
        <rect
          x="16"
          y="64"
          width="74"
          height="22"
          rx="5"
          fill="var(--bg-surface)"
          stroke="var(--border-default)"
        />
        <circle cx="27" cy="75" r="4" fill="var(--text-primary)" />
        <circle cx="39" cy="75" r="4" fill="var(--accent)" />
        <circle cx="51" cy="75" r="4" fill="var(--tint-teal-dot)" />
        <circle cx="63" cy="75" r="4" fill="var(--tint-amber-dot)" />
        <circle cx="75" cy="75" r="4" fill="var(--tint-rose-dot)" />
        <rect
          x="182"
          y="10"
          width="72"
          height="46"
          rx="6"
          fill="var(--bg-surface)"
          stroke="var(--border-default)"
        />
        <rect x="188" y="18" width="34" height="4" rx="2" fill="var(--tint-violet-dot)" />
        <rect x="188" y="28" width="54" height="3" rx="1.5" fill="var(--border-strong)" />
        <rect x="188" y="35" width="46" height="3" rx="1.5" fill="var(--border-default)" />
        <rect
          x="182"
          y="64"
          width="72"
          height="26"
          rx="6"
          fill="var(--bg-surface)"
          stroke="var(--border-default)"
        />
        <rect x="188" y="72" width="40" height="3" rx="1.5" fill="var(--border-strong)" />
        <rect x="188" y="79" width="52" height="3" rx="1.5" fill="var(--border-default)" />
        <path
          d="M90 35C97 35 97 35 104 35"
          stroke="var(--accent)"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
        <path
          d="M156 35C169 35 169 32 182 32"
          stroke="var(--edge-stroke)"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  if (variant === 1) {
    return (
      <svg
        width="100%"
        height="100%"
        viewBox="0 0 264 100"
        fill="none"
        aria-hidden="true"
        style={{ maxWidth: 264 }}
      >
        <rect
          x="14"
          y="12"
          width="94"
          height="76"
          rx="7"
          fill="var(--bg-surface)"
          stroke="var(--border-default)"
        />
        <circle cx="28" cy="26" r="7" fill="var(--accent-soft)" stroke="var(--accent)" />
        <rect x="40" y="22" width="46" height="4" rx="2" fill="var(--text-tertiary)" />
        <rect x="40" y="29" width="32" height="2.5" rx="1.25" fill="var(--border-default)" />
        <rect x="22" y="42" width="18" height="18" rx="3.5" fill="var(--tint-blue-bg)" stroke="var(--tint-blue-border)" />
        <rect x="43" y="42" width="18" height="18" rx="3.5" fill="var(--tint-teal-bg)" stroke="var(--tint-teal-border)" />
        <rect x="64" y="42" width="18" height="18" rx="3.5" fill="var(--tint-amber-bg)" stroke="var(--tint-amber-border)" />
        <rect x="85" y="42" width="16" height="18" rx="3.5" fill="var(--bg-surface-2)" />
        <rect x="22" y="68" width="78" height="12" rx="4" fill="var(--bg-surface-2)" />

        <rect
          x="130"
          y="16"
          width="118"
          height="68"
          rx="7"
          fill="var(--bg-surface)"
          stroke="var(--border-default)"
        />
        <rect x="138" y="24" width="44" height="4" rx="2" fill="var(--tint-teal-dot)" />
        <rect x="138" y="34" width="48" height="36" rx="5" fill="var(--bg-surface-2)" />
        <rect x="192" y="34" width="48" height="36" rx="5" fill="var(--tint-blue-bg)" stroke="var(--tint-blue-border)" />
        <path
          d="M108 50H130"
          stroke="var(--accent)"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  return (
    <svg
      width="100%"
      height="100%"
      viewBox="0 0 264 100"
      fill="none"
      aria-hidden="true"
      style={{ maxWidth: 264 }}
    >
      <rect
        x="18"
        y="26"
        width="64"
        height="48"
        rx="6"
        fill="var(--bg-surface)"
        stroke="var(--border-default)"
      />
      <rect x="26" y="36" width="38" height="4" rx="2" fill="var(--tint-amber-dot)" />
      <rect x="26" y="46" width="48" height="3" rx="1.5" fill="var(--border-default)" />
      <rect x="26" y="53" width="36" height="3" rx="1.5" fill="var(--border-default)" />

      <rect
        x="100"
        y="16"
        width="64"
        height="68"
        rx="7"
        fill="var(--bg-surface)"
        stroke="var(--accent)"
        strokeWidth="1.3"
      />
      <rect x="108" y="26" width="42" height="4" rx="2" fill="var(--accent)" />
      <rect x="108" y="37" width="48" height="18" rx="4" fill="var(--bg-surface-2)" />
      <rect x="108" y="61" width="38" height="3" rx="1.5" fill="var(--border-strong)" />
      <rect x="108" y="68" width="28" height="3" rx="1.5" fill="var(--border-default)" />

      <rect
        x="182"
        y="26"
        width="64"
        height="48"
        rx="6"
        fill="var(--bg-surface)"
        stroke="var(--border-default)"
      />
      <rect x="190" y="36" width="40" height="4" rx="2" fill="var(--tint-teal-dot)" />
      <rect x="190" y="46" width="46" height="3" rx="1.5" fill="var(--border-default)" />
      <rect x="190" y="53" width="34" height="3" rx="1.5" fill="var(--border-default)" />

      <path d="M82 50H100" stroke="var(--accent)" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M164 50H182" stroke="var(--accent)" strokeWidth="1.3" strokeLinecap="round" />
      {entry.nodeCount === 0 && (
        <text
          x="132"
          y="94"
          textAnchor="middle"
          fill="var(--text-tertiary)"
          fontSize="9"
          fontFamily="var(--font-mono)"
        >
          Empty Canvas
        </text>
      )}
    </svg>
  );
}

const TEMPLATES: Array<{
  id: CanvasTemplateId;
  label: string;
  defaultName: string;
  icon: 'blank' | 'ui' | 'research';
}> = [
  { id: 'blank', label: 'Blank Canvas', defaultName: 'Untitled Canvas', icon: 'blank' },
  { id: 'ui-inspiration', label: 'UI & Icon Board', defaultName: 'UI & Icon Inspiration', icon: 'ui' },
  { id: 'roblox-research', label: 'Roblox Research', defaultName: 'Roblox Research Board', icon: 'research' },
];

export function HomeView() {
  const {
    tree,
    homeSectionFocus,
    mcpOverview,
    openCanvasByPath,
    createNewCanvas,
    quickImportUrlFromHome,
    importNodalFileToWorkspace,
    importDroppedNodalFile,
    openSettings,
  } = useWorkspace();

  const [selectedFolder, setSelectedFolder] = useState<string>('All');
  const [quickUrl, setQuickUrl] = useState('');
  const [importingUrl, setImportingUrl] = useState(false);
  const recentSectionRef = useRef<HTMLElement>(null);
  const quickInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (homeSectionFocus === 'recent' && recentSectionRef.current) {
      recentSectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [homeSectionFocus]);

  const totalCanvases = useMemo(
    () => countCanvasFiles(tree?.entries ?? []),
    [tree?.entries],
  );

  const connectedMcpCount = useMemo(
    () => mcpOverview?.clients.filter((c) => c.connected).length ?? 0,
    [mcpOverview?.clients],
  );

  const folderFilterOptions = useMemo(() => {
    const names = new Set<string>();
    for (const node of tree?.entries ?? []) {
      if (node.kind === 'folder') {
        names.add(node.name);
      }
    }
    return ['All', ...Array.from(names)];
  }, [tree?.entries]);

  const recentFiles = useMemo(() => {
    const all = tree?.recentFiles ?? [];
    if (selectedFolder === 'All') return all;
    return all.filter((item) => {
      const topFolder = item.relPath?.split('/')[0] ?? item.folderLabel.split(' / ')[0];
      return topFolder === selectedFolder;
    });
  }, [selectedFolder, tree?.recentFiles]);

  const handleDropNodal = (e: React.DragEvent) => {
    const files = Array.from(e.dataTransfer.files ?? []);
    const nodalFile = files.find((f) => f.name.toLowerCase().endsWith('.nodal'));
    if (!nodalFile) return;
    e.preventDefault();
    void importDroppedNodalFile(nodalFile);
  };

  const handleQuickPasteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = quickUrl.trim();
    if (!trimmed || importingUrl) return;
    setImportingUrl(true);
    try {
      await quickImportUrlFromHome(trimmed);
      setQuickUrl('');
    } finally {
      setImportingUrl(false);
    }
  };

  return (
    <div
      className="nodal-home-scroll nodal-page-transition"
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer.types).includes('Files')) {
          e.preventDefault();
        }
      }}
      onDrop={handleDropNodal}
    >
      {/* Google Energy Monochrome Kinetic Abstract Background */}
      <div className="nodal-home-kinetic" data-testid="nodal-home-kinetic" aria-hidden="true">
        <div className="nodal-home-dot-field" />

        {/* Architectural Orbital Rings */}
        <div className="nodal-kinetic-ring nodal-kinetic-ring--1" />
        <div className="nodal-kinetic-ring nodal-kinetic-ring--2" />
        <div className="nodal-kinetic-ring nodal-kinetic-ring--3" />

        {/* Floating Minimalist Squircle Frames */}
        <div className="nodal-kinetic-squircle nodal-kinetic-squircle--1" />
        <div className="nodal-kinetic-squircle nodal-kinetic-squircle--2" />
        <div className="nodal-kinetic-squircle nodal-kinetic-squircle--3" />
        <div className="nodal-kinetic-squircle nodal-kinetic-squircle--4" />

        {/* Drifting Rounded Spatial Pills */}
        <div className="nodal-kinetic-pill nodal-kinetic-pill--1" />
        <div className="nodal-kinetic-pill nodal-kinetic-pill--2" />
        <div className="nodal-kinetic-pill nodal-kinetic-pill--3" />

        {/* Delicate Monochrome Bezier Ribbons & Minimalist Spatial Arcs */}
        <svg
          className="nodal-kinetic-svg"
          viewBox="0 0 1440 900"
          preserveAspectRatio="xMidYMid slice"
          fill="none"
        >
          <path
            d="M-80 220 C 220 120, 380 390, 680 260 S 1160 110, 1520 280"
            stroke="var(--kinetic-stroke)"
            strokeWidth="1.2"
          />
          <path
            d="M-60 660 C 240 520, 480 760, 820 620 S 1220 480, 1520 640"
            stroke="var(--kinetic-stroke-soft)"
            strokeWidth="1.1"
            strokeDasharray="6 8"
          />
          <path
            d="M180 -40 C 260 220, 110 420, 290 660 S 420 840, 360 960"
            stroke="var(--kinetic-stroke-soft)"
            strokeWidth="1"
          />
          <path
            d="M1260 -40 C 1170 210, 1340 430, 1180 680 S 1060 850, 1120 960"
            stroke="var(--kinetic-stroke-soft)"
            strokeWidth="1"
          />
          {/* Minimal monochrome orbital anchor rings */}
          <circle cx="232" cy="212" r="5" stroke="var(--kinetic-stroke)" strokeWidth="1.2" />
          <circle cx="1194" cy="218" r="6" stroke="var(--kinetic-stroke)" strokeWidth="1.2" />
          <circle cx="290" cy="660" r="4.5" stroke="var(--kinetic-stroke)" strokeWidth="1.2" />
          <circle cx="1180" cy="680" r="5.5" stroke="var(--kinetic-stroke)" strokeWidth="1.2" />
        </svg>

        {/* Soft center readability mask so headline & cards pop cleanly */}
        <div className="nodal-home-readability-mask" />
      </div>

      <div className="nodal-home-container">
        {/* Centered Simplified Hero */}
        <section className="nodal-home-hero--v2">
          <div className="nodal-home-status-row">
            <span className="nodal-eyebrow-pill">
              <span className="nodal-eyebrow-dot" />
              <span>
                {totalCanvases} {totalCanvases === 1 ? 'local .nodal canvas' : 'local .nodal canvases'}
              </span>
            </span>

            <button
              type="button"
              className="nodal-eyebrow-pill nodal-eyebrow-pill--clickable"
              onClick={() => openSettings('mcp')}
              title="Open MCP Servers settings"
            >
              <span
                className={`nodal-eyebrow-dot${
                  connectedMcpCount > 0 ? ' nodal-eyebrow-dot--connected' : ''
                }`}
              />
              <span>
                {connectedMcpCount > 0
                  ? `MCP • ${connectedMcpCount} AI connected`
                  : 'Connect AI via MCP'}
              </span>
            </button>
          </div>

          <h1 className="nodal-home-title">Your visual space for references &amp; AI</h1>
          <p className="nodal-home-subtitle">
            Paste X creators, ArtStation artworks, and notes onto infinite{' '}
            <span className="nodal-inline-code-pill">.nodal</span> canvases.
          </p>

          {/* Interactive Hero Quick-Paste Bar + Primary Actions */}
          <div className="nodal-quick-paste-bar">
            <form className="nodal-quick-paste-form" onSubmit={(e) => void handleQuickPasteSubmit(e)}>
              <Link2 size={15} style={{ color: 'var(--text-tertiary)', flexShrink: 0 }} />
              <input
                ref={quickInputRef}
                type="text"
                className="nodal-quick-paste-input"
                value={quickUrl}
                onChange={(e) => setQuickUrl(e.target.value)}
                placeholder="Paste an X account, tweet, or ArtStation link to start..."
                aria-label="Paste an X account, tweet, or ArtStation link"
                disabled={importingUrl}
              />
              {quickUrl.trim().length > 0 && (
                <button
                  type="submit"
                  className="nodal-quick-paste-submit"
                  disabled={importingUrl}
                >
                  <span>{importingUrl ? 'Opening…' : 'Open'}</span>
                  <ArrowRight size={13} />
                </button>
              )}
            </form>

            <div className="nodal-home-hero-actions">
              <button
                type="button"
                className="nodal-btn-pill-primary nodal-breathe-cta"
                onClick={() => void createNewCanvas('', 'Untitled Canvas', 'blank')}
              >
                <Plus size={15} />
                <span>New Canvas</span>
              </button>
              <button
                type="button"
                className="nodal-btn-pill-outline"
                onClick={() => void importNodalFileToWorkspace('')}
              >
                <Upload size={14} />
                <span>Import</span>
              </button>
            </div>
          </div>

          {/* 3 Ultra-Scannable Visual Flow Pills */}
          <div className="nodal-flow-strip" aria-label="Quick workflow">
            <button
              type="button"
              className="nodal-flow-pill nodal-flow-pill--interactive"
              onClick={() => quickInputRef.current?.focus()}
            >
              <span className="nodal-flow-step-num">1</span>
              <span>Paste X &amp; ArtStation</span>
            </button>
            <ArrowRight size={13} className="nodal-flow-arrow" aria-hidden="true" />
            <button
              type="button"
              className="nodal-flow-pill nodal-flow-pill--interactive"
              onClick={() => {
                const first = tree?.recentFiles?.[0];
                if (first) {
                  void openCanvasByPath(first.absPath);
                } else {
                  void createNewCanvas('', 'Untitled Canvas', 'blank');
                }
              }}
            >
              <span className="nodal-flow-step-num">2</span>
              <span>Organize on canvas</span>
            </button>
            <ArrowRight size={13} className="nodal-flow-arrow" aria-hidden="true" />
            <button
              type="button"
              className="nodal-flow-pill nodal-flow-pill--interactive"
              onClick={() => openSettings('mcp')}
            >
              <span className="nodal-flow-step-num">3</span>
              <Cpu size={13} />
              <span>Connect AI via MCP</span>
            </button>
          </div>
        </section>

        {/* Your Canvases */}
        <section className="nodal-home-section" ref={recentSectionRef}>
          <div className="nodal-home-section-head">
            <div className="nodal-home-section-title-group">
              <h2 className="nodal-home-section-title">Your Canvases</h2>
              <span className="nodal-count-badge">{recentFiles.length}</span>
            </div>

            {folderFilterOptions.length > 1 && (
              <div className="nodal-filter-pills" role="tablist" aria-label="Filter by folder">
                {folderFilterOptions.map((folderName) => (
                  <button
                    key={folderName}
                    type="button"
                    role="tab"
                    aria-selected={selectedFolder === folderName}
                    className={`nodal-filter-pill${
                      selectedFolder === folderName ? ' nodal-filter-pill--active' : ''
                    }`}
                    onClick={() => setSelectedFolder(folderName)}
                  >
                    {folderName}
                  </button>
                ))}
              </div>
            )}
          </div>

          {recentFiles.length > 0 ? (
            <div className="nodal-recent-grid">
              {recentFiles.map((entry, idx) => (
                <button
                  key={entry.absPath}
                  type="button"
                  className="nodal-canvas-card"
                  onClick={() => void openCanvasByPath(entry.absPath)}
                >
                  <div className="nodal-canvas-card-preview">
                    <CanvasMiniPreview entry={entry} index={idx} />
                  </div>

                  <div className="nodal-canvas-card-body">
                    <div className="nodal-canvas-card-head">
                      <span className="nodal-canvas-card-title" title={entry.name}>
                        <NodalFileIcon size={14} active />
                        <span>{entry.name}</span>
                      </span>
                      <span className="nodal-node-count-pill">
                        {entry.nodeCount} {entry.nodeCount === 1 ? 'node' : 'nodes'}
                      </span>
                    </div>

                    <div className="nodal-canvas-card-meta-row">
                      <span className="nodal-canvas-card-folder">{entry.folderLabel}</span>
                      <span className="nodal-card-time">
                        {formatRelativeTime(entry.updatedAt)}
                      </span>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          ) : (
            <div
              className="nodal-setting-row"
              style={{ justifyContent: 'center', padding: '28px 16px' }}
            >
              <span className="nodal-setting-desc">
                No canvases here yet. Create a new canvas or paste a reference link above.
              </span>
            </div>
          )}
        </section>

        {/* Quiet Single-Line Template Pills */}
        <section className="nodal-template-strip" aria-label="Starter templates">
          <span className="nodal-template-strip-label">Start from a template</span>
          <div className="nodal-template-pills">
            {TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                className="nodal-template-pill"
                onClick={() => void createNewCanvas('', tpl.defaultName, tpl.id)}
              >
                {tpl.icon === 'blank' ? (
                  <PlusSquare size={14} />
                ) : tpl.icon === 'ui' ? (
                  <LayoutGrid size={14} />
                ) : (
                  <Code2 size={14} />
                )}
                <span>{tpl.label}</span>
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
