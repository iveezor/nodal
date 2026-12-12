import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Code2,
  ChevronDown,
  ChevronUp,
  Loader2,
  LayoutGrid,
  Link2,
  Plus,
  Upload,
} from 'lucide-react';
import { isArchived } from '../../lib/workspacePaths';
import { useWorkspace } from '../../state/workspaceStore';
import type { CanvasTemplateId, WorkspaceNode } from '../../types/nodal';
import { CanvasCard } from './CanvasCard';
import './HomeView.css';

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

const GUIDE_KEY = 'nodal-home-guide';
const GUIDE_RETURNS = 3;

// Count returns from a board, not app launches. An explicit choice always wins.
function useQuickGuide(returning: boolean) {
  const [guide, setGuide] = useState(() => {
    let value: string | null = null;
    try {
      value = localStorage.getItem(GUIDE_KEY);
    } catch {
      // The guide is still usable with storage disabled.
    }
    if (value === 'open' || value === 'closed') return value;
    const returns = Number(value) || 0;
    return Math.min(GUIDE_RETURNS, returns + Number(returning));
  });

  useEffect(() => {
    try {
      localStorage.setItem(GUIDE_KEY, String(guide));
    } catch {
      // Keep the current preference in memory for this visit.
    }
  }, [guide]);

  const guideOpen = typeof guide === 'number' ? guide < GUIDE_RETURNS : guide === 'open';
  return { guideOpen, toggleGuide: () => setGuide(guideOpen ? 'closed' : 'open') };
}

const TEMPLATES: Array<{
  id: CanvasTemplateId;
  label: string;
  defaultName: string;
  icon: 'ui' | 'research';
}> = [
  { id: 'ui-inspiration', label: 'UI & Icon Board', defaultName: 'UI & Icon Inspiration', icon: 'ui' },
  { id: 'roblox-research', label: 'Roblox Research', defaultName: 'Roblox Research Board', icon: 'research' },
];

export function HomeView() {
  const {
    tree,
    activeCanvas,
    breathingVisuals,
    homeSectionFocus,
    mcpOverview,
    openCanvasByPath,
    createNewCanvas,
    quickImportUrlFromHome,
    importNodalFileToWorkspace,
    importDroppedNodalFile,
    openSettings,
  } = useWorkspace();

  const { guideOpen, toggleGuide } = useQuickGuide(Boolean(activeCanvas));
  const [folder, setFolder] = useState<string | null>(null);
  const [quickUrl, setQuickUrl] = useState('');
  const [importingUrl, setImportingUrl] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const recentSectionRef = useRef<HTMLElement>(null);
  const quickInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const animate = breathingVisuals && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const behavior = animate ? 'smooth' : 'auto';
    if (homeSectionFocus === 'recent') {
      recentSectionRef.current?.scrollIntoView?.({ behavior, block: 'start' });
    } else {
      scrollRef.current?.scrollTo?.({ top: 0, behavior });
    }
  }, [homeSectionFocus, breathingVisuals]);

  const totalCanvases = useMemo(
    () => countCanvasFiles(tree?.entries ?? []),
    [tree?.entries],
  );

  const connectedClients = mcpOverview?.clients.filter((client) => client.connected) ?? [];
  const folders = (tree?.entries ?? []).filter((node) => node.kind === 'folder');
  const selectedFolder = folders.some((node) => node.name === folder) ? folder : null;
  const recentFiles = useMemo(() => {
    const all = tree?.recentFiles ?? [];
    if (!selectedFolder) return all.filter(item => !isArchived(item.relPath));
    return all.filter((item) => {
      const topFolder = item.relPath?.split('/')[0] ?? item.folderLabel.split(' / ')[0];
      return topFolder === selectedFolder;
    });
  }, [selectedFolder, tree?.recentFiles]);

  const organizeCanvas = () => {
    const first = recentFiles[0];
    if (first) void openCanvasByPath(first.absPath);
    else void createNewCanvas(selectedFolder ?? '', 'Untitled Canvas', 'blank');
  };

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
    } finally {
      setImportingUrl(false);
    }
  };

  return (
    <div
      ref={scrollRef}
      className="nodal-home-scroll nodal-page-transition"
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer.types).includes('Files')) {
          e.preventDefault();
        }
      }}
      onDrop={handleDropNodal}
    >
      <div className="nodal-home-kinetic" data-testid="nodal-home-kinetic" aria-hidden="true">
        <svg
          className="nodal-home-orbits"
          viewBox="0 0 1440 900"
          preserveAspectRatio="xMidYMid slice"
          fill="none"
          stroke="currentColor"
          focusable="false"
        >
          <g transform="translate(720 450)">
            <ellipse rx="880" ry="563" transform="rotate(-26)" opacity=".58" />
            <ellipse rx="906" ry="584" transform="rotate(-26)" opacity=".48" />
            <ellipse rx="978" ry="531" transform="rotate(15)" opacity=".52" />
            <circle r="558" />
            <circle r="514" />
            <circle r="511" strokeWidth="6" pathLength="120" strokeDasharray=".04 .96" />
            <circle r="507" strokeWidth="14" pathLength="12" strokeDasharray=".004 .996" />
            <g transform="rotate(142) translate(558)" stroke="var(--accent)">
              <circle r="11" opacity=".21" />
              <circle r="4" fill="var(--accent)" opacity=".52" />
            </g>
          </g>
        </svg>
        <div className="nodal-home-frame nodal-home-frame--upper" />
        <div className="nodal-home-frame nodal-home-frame--lower" />
        <div className="nodal-home-ring nodal-home-ring--near" />
        <div className="nodal-home-ring nodal-home-ring--far" />
      </div>

      <div className="nodal-home-container" data-guide={guideOpen ? 'open' : 'closed'}>
        <section className="nodal-home-hero" aria-labelledby="home-headline">
          <div className="nodal-home-status-row">
            <span className="nodal-home-status">
              <span className="nodal-eyebrow-dot" />
              {totalCanvases} local {totalCanvases === 1 ? 'canvas' : 'canvases'}
            </span>
            <button
              type="button"
              className="nodal-home-status"
              onClick={() => openSettings('mcp')}
              title={connectedClients.length
                ? `MCP settings · ${connectedClients.map((client) => client.name).join(', ')}`
                : 'Open MCP Servers settings'}
            >
              <span className={`nodal-eyebrow-dot${connectedClients.length ? '' : ' is-idle'}`} />
              {connectedClients.length ? 'MCP connected' : 'Set up MCP'}
            </button>
          </div>

          <h1 id="home-headline" className="nodal-home-title">
            Your visual space{' '}
            <span>for references &amp; AI</span>
          </h1>

          <form className="nodal-quick-paste-form" onSubmit={handleQuickPasteSubmit} aria-busy={importingUrl}>
            <Link2 size={19} aria-hidden="true" />
            <input
              ref={quickInputRef}
              type="text"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              className="nodal-quick-paste-input"
              value={quickUrl}
              onChange={(event) => setQuickUrl(event.target.value)}
              placeholder="Paste an X profile, ArtStation artwork, or any link…"
              aria-label="Paste a reference link"
              disabled={importingUrl}
            />
            <button
              type="submit"
              className="nodal-quick-paste-submit"
              disabled={!quickUrl.trim() || importingUrl}
              title="Create a canvas from this link"
              aria-label={importingUrl ? 'Importing reference' : 'Create canvas from link'}
            >
              {importingUrl ? <Loader2 size={18} className="nodal-spin" /> : <ArrowRight size={20} />}
            </button>
          </form>

          <div className="nodal-home-hero-actions">
            <button
              type="button"
              className="nodal-btn-pill-primary"
              onClick={() => void createNewCanvas('', 'Untitled Canvas', 'blank')}
            >
              <Plus size={17} />
              New Canvas
            </button>
            <button
              type="button"
              className="nodal-btn-pill-outline"
              onClick={() => void importNodalFileToWorkspace('')}
            >
              <Upload size={16} />
              Import .nodal
            </button>
          </div>

          <div className="nodal-home-guide">
            <div id="home-steps" className="nodal-flow-strip" hidden={!guideOpen}>
              <button type="button" onClick={() => quickInputRef.current?.focus()}>
                <span>1</span> Paste a reference
              </button>
              <ArrowRight size={14} aria-hidden="true" />
              <button type="button" onClick={organizeCanvas}>
                <span>2</span> Organize on canvas
              </button>
              <ArrowRight size={14} aria-hidden="true" />
              <button type="button" onClick={() => openSettings('mcp')}>
                <span>3</span> Connect AI via MCP
              </button>
            </div>
            <button
              type="button"
              className="nodal-guide-toggle"
              aria-controls="home-steps"
              aria-expanded={guideOpen}
              aria-label={guideOpen ? 'Hide quick guide' : 'Show quick guide'}
              title={guideOpen ? 'Hide quick guide' : 'Show quick guide'}
              onClick={toggleGuide}
            >
              {guideOpen ? <ChevronUp size={16} /> : <>Quick guide <ChevronDown size={14} /></>}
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

            {folders.length > 0 && (
              <div className="nodal-filter-pills" role="group" aria-label="Filter by folder">
                {[null, ...folders.map((node) => node.name)].map((folderName) => (
                  <button
                    key={folderName ?? ''}
                    type="button"
                    aria-pressed={selectedFolder === folderName}
                    className={`nodal-filter-pill${
                      selectedFolder === folderName ? ' nodal-filter-pill--active' : ''
                    }`}
                    onClick={() => setFolder(folderName)}
                  >
                    {folderName ?? 'All'}
                  </button>
                ))}
              </div>
            )}
          </div>

          {recentFiles.length > 0 ? (
            <div className="nodal-recent-grid">
              {recentFiles.map((entry) => (
                <CanvasCard key={entry.absPath} entry={entry} />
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
                {tpl.icon === 'ui' ? (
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
