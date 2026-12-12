import { APP_VERSION, type AppUpdates } from './useAppUpdates';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  FolderOpen,
  HardDrive,
  Moon,
  RefreshCw,
  Settings,
  Sparkles,
  Sun,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import { mcpGetManualConfig } from '../../lib/ipc';
import { useWorkspace, type SettingsTab } from '../../state/workspaceStore';
import type {
  McpClientInfo,
  McpImageMaxDim,
  McpManualConfig,
  McpTokenMode,
} from '../../types/nodal';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function categoryLabel(category: McpClientInfo['category']): string {
  switch (category) {
    case 'ide':
      return 'IDE';
    case 'desktop':
      return 'Desktop';
    case 'cli':
      return 'CLI';
    case 'local-llm':
      return 'Local LLM';
  }
}

function SwitchToggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`nodal-switch${checked ? ' nodal-switch--on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span className="nodal-switch-thumb" />
    </button>
  );
}

export function SettingsModal({ updates }: { updates: AppUpdates }) {
  const {
    settingsOpen,
    settingsTab,
    setSettingsOpen,
    setSettingsTab,
    theme,
    setTheme,
    breathingVisuals,
    setBreathingVisuals,
    tree,
    isTauri,
    defaultGridVisible,
    defaultSnapEnabled,
    setDefaultGridVisible,
    setDefaultSnapEnabled,
    changeWorkspaceRoot,
    importNodalFileToWorkspace,
    openNodalFileFromDisk,
    mcpOverview,
    mcpLoading,
    refreshMcpOverview,
    connectMcpClient,
    disconnectMcpClient,
    connectAllMcpClients,
    updateMcpSettings,
    pushToast,
  } = useWorkspace();

  const [manualConfig, setManualConfig] = useState<McpManualConfig | null>(null);
  const [inspectOpen, setInspectOpen] = useState(false);
  const [busyClientId, setBusyClientId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!settingsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setSettingsOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setSettingsOpen, settingsOpen]);

  useEffect(() => {
    if (!settingsOpen || settingsTab !== 'mcp') return;
    void refreshMcpOverview();
    void mcpGetManualConfig()
      .then((cfg) => setManualConfig(cfg))
      .catch(() => {});
  }, [refreshMcpOverview, settingsOpen, settingsTab]);

  const connectedCount = useMemo(
    () => mcpOverview?.clients.filter((c) => c.connected).length ?? 0,
    [mcpOverview?.clients],
  );

  const detectedClients = useMemo(
    () => mcpOverview?.clients.filter((c) => c.detected) ?? [],
    [mcpOverview?.clients],
  );

  const otherClients = useMemo(
    () => mcpOverview?.clients.filter((c) => !c.detected) ?? [],
    [mcpOverview?.clients],
  );

  if (!settingsOpen) return null;

  const handleToggleClient = async (client: McpClientInfo) => {
    setBusyClientId(client.id);
    try {
      if (client.connected) {
        await disconnectMcpClient(client.id);
      } else {
        await connectMcpClient(client.id);
      }
    } finally {
      setBusyClientId(null);
    }
  };

  const handleCopyText = async (key: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      pushToast({ title: `Copied ${label}`, variant: 'success' });
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      pushToast({ title: 'Copy failed', variant: 'error' });
    }
  };

  const navItems: Array<{
    id: SettingsTab;
    label: string;
    icon: ReactNode;
    badge?: number;
  }> = [
    { id: 'appearance', label: 'Appearance', icon: <Sparkles size={14} /> },
    {
      id: 'mcp',
      label: 'MCP Servers',
      icon: <Cpu size={14} />,
      badge: connectedCount > 0 ? connectedCount : undefined,
    },
    { id: 'workspace', label: 'Workspace', icon: <HardDrive size={14} /> },
    ...(isTauri ? [{
      id: 'updates' as const, label: 'Updates', icon: <RefreshCw size={14} />,
      badge: updates.available ? 1 : undefined,
    }] : []),
  ];

  const renderClientRow = (client: McpClientInfo) => {
    const isBusy = busyClientId === client.id;
    return (
      <div
        key={client.id}
        className={`nodal-mcp-client-row${
          client.connected ? ' nodal-mcp-client-row--connected' : ''
        }`}
      >
        <div className="nodal-mcp-client-info">
          <div className="nodal-mcp-client-head">
            <span className="nodal-mcp-client-name">{client.name}</span>
            <span className="nodal-mcp-cat-pill">{categoryLabel(client.category)}</span>
            {client.connected && (
              <span className="nodal-mcp-status-pill">
                <span className="nodal-mcp-status-dot" />
                <span>Connected</span>
              </span>
            )}
          </div>
          <div className="nodal-mcp-client-path" title={client.configPath}>
            {client.statusNote ? `${client.statusNote} • ` : ''}
            {client.configPath}
          </div>
        </div>

        <button
          type="button"
          disabled={isBusy}
          className={`nodal-mcp-connect-btn ${
            client.connected
              ? 'nodal-mcp-connect-btn--disconnect'
              : 'nodal-mcp-connect-btn--connect'
          }`}
          onClick={() => void handleToggleClient(client)}
        >
          {isBusy ? 'Working…' : client.connected ? 'Disconnect' : 'Connect'}
        </button>
      </div>
    );
  };

  return (
    <div
      className="nodal-modal-backdrop nodal-modal-backdrop--centered"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setSettingsOpen(false);
      }}
    >
      <div
        className="nodal-settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
      >
        <div className="nodal-dialog-header">
          <h2 className="nodal-dialog-title">
            <Settings size={16} />
            <span>Settings</span>
          </h2>
          <button
            type="button"
            className="nodal-icon-btn"
            onClick={() => setSettingsOpen(false)}
            aria-label="Close settings"
          >
            <X size={16} />
          </button>
        </div>

        <div className="nodal-settings-layout">
          {/* Left Nav Rail: Appearance -> MCP Servers -> Workspace */}
          <nav className="nodal-settings-rail" aria-label="Settings sections">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`nodal-settings-nav-btn${
                  settingsTab === item.id ? ' nodal-settings-nav-btn--active' : ''
                }`}
                aria-current={settingsTab === item.id ? 'page' : undefined}
                onClick={() => setSettingsTab(item.id)}
              >
                <span className="nodal-settings-nav-left">
                  {item.icon}
                  <span>{item.label}</span>
                </span>
                {item.badge !== undefined && (
                  <span className="nodal-settings-nav-badge">{item.badge}</span>
                )}
              </button>
            ))}
          </nav>

          {/* Right Content Pane */}
          <div className="nodal-settings-pane">
            {settingsTab === 'updates' && isTauri && (
              <div className="nodal-setting-block nodal-tab-transition" key="updates">
                <span className="nodal-section-overline">Desktop updates</span>
                <div className="nodal-setting-row">
                  <div>
                    <div className="nodal-setting-label">Nodal {APP_VERSION}</div>
                    <div className="nodal-setting-desc" role="status">
                      {updates.status === 'checking' ? 'Checking GitHub for updates…' :
                        updates.status === 'access' ? 'Private releases need repository access. Sign in with GitHub CLI for automatic checks, or open GitHub in your browser.' :
                        updates.status === 'offline' ? 'Could not reach GitHub. Check your connection and try again.' :
                        updates.available ? `Version ${updates.available} is ready to download.` :
                        updates.status === 'complete' ? 'No newer installer is available for this device.' :
                        'Check for a newer installer for this device.'}
                    </div>
                  </div>
                  <button type="button" className="nodal-btn-ghost" disabled={updates.status === 'checking'}
                    onClick={() => void updates.check()}>Check now</button>
                </div>
                <div className="nodal-setting-row">
                  <div>
                    <div className="nodal-setting-label">Check automatically</div>
                    <div className="nodal-setting-desc">Check at startup and hourly. You choose when to install.</div>
                  </div>
                  <SwitchToggle label="Check automatically" checked={updates.enabled} onChange={updates.setAutomatic} />
                </div>
                <div className="nodal-setting-row">
                  <div>
                    <div className="nodal-setting-label">GitHub Releases</div>
                    <div className="nodal-setting-desc">Download the installer for your system. Save your work and quit Nodal before installing.</div>
                  </div>
                  <button type="button" className={updates.available ? 'nodal-btn-pill-primary' : 'nodal-btn-ghost'}
                    onClick={() => void updates.openReleases()}>
                    {updates.available ? `Get v${updates.available} ↗` : 'View releases ↗'}
                  </button>
                </div>
              </div>
            )}

            {settingsTab === 'appearance' && (
              <div key="appearance" className="nodal-tab-transition" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div className="nodal-setting-block">
                  <span className="nodal-section-overline">Appearance</span>
                  <div className="nodal-setting-row">
                    <div>
                      <div className="nodal-setting-label">Color Theme</div>
                      <div className="nodal-setting-desc">
                        Calm monochrome surfaces inspired by Google AI Studio.
                      </div>
                    </div>
                    <div
                      className="nodal-theme-segmented"
                      style={{ width: 156, flex: 'none' }}
                    >
                      <button
                        type="button"
                        className={`nodal-theme-seg-btn${
                          theme === 'light' ? ' nodal-theme-seg-btn--active' : ''
                        }`}
                        onClick={() => setTheme('light')}
                      >
                        <Sun size={12} />
                        <span>Light</span>
                      </button>
                      <button
                        type="button"
                        className={`nodal-theme-seg-btn${
                          theme === 'dark' ? ' nodal-theme-seg-btn--active' : ''
                        }`}
                        onClick={() => setTheme('dark')}
                      >
                        <Moon size={12} />
                        <span>Dark</span>
                      </button>
                    </div>
                  </div>

                  <div className="nodal-setting-row">
                    <div>
                      <div className="nodal-setting-label">Kinetic &amp; Breathing Visuals</div>
                      <div className="nodal-setting-desc">
                        Monochrome kinetic Home geometry and living AI breathing accents.
                      </div>
                    </div>
                    <SwitchToggle
                      checked={breathingVisuals}
                      onChange={setBreathingVisuals}
                      label="Breathing Ambient Visuals"
                    />
                  </div>
                </div>

                <div className="nodal-setting-block">
                  <span className="nodal-section-overline">Canvas Defaults</span>
                  <div className="nodal-setting-row">
                    <div>
                      <div className="nodal-setting-label">Show Dot Grid by Default</div>
                      <div className="nodal-setting-desc">
                        Display the adaptive dot grid on new spatial canvases.
                      </div>
                    </div>
                    <SwitchToggle
                      checked={defaultGridVisible}
                      onChange={setDefaultGridVisible}
                      label="Show Dot Grid by Default"
                    />
                  </div>

                  <div className="nodal-setting-row">
                    <div>
                      <div className="nodal-setting-label">Snap Nodes to Grid</div>
                      <div className="nodal-setting-desc">
                        Align moved and resized cards cleanly to the 24px spatial grid.
                      </div>
                    </div>
                    <SwitchToggle
                      checked={defaultSnapEnabled}
                      onChange={setDefaultSnapEnabled}
                      label="Snap Nodes to Grid"
                    />
                  </div>
                </div>
              </div>
            )}

            {settingsTab === 'mcp' && (
              <div key="mcp" className="nodal-tab-transition" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                {/* Top Hero Strip */}
                <div className="nodal-mcp-hero">
                  <div className="nodal-mcp-hero-top">
                    <div style={{ flex: 1, minWidth: 220 }}>
                      <div className="nodal-setting-label" style={{ fontSize: 13.5 }}>
                        Connect Your AI Tools via Native Rust MCP
                      </div>
                      <div className="nodal-setting-desc" style={{ marginTop: 4 }}>
                        Your AI can start with a compact outline of the canvas, then request
                        the cards and images it needs.
                      </div>
                    </div>
                    <div className="nodal-mcp-hero-actions">
                      <button
                        type="button"
                        className="nodal-btn-ghost"
                        disabled={mcpLoading}
                        onClick={() => void refreshMcpOverview()}
                      >
                        <RefreshCw size={13} className={mcpLoading ? 'nodal-spin' : ''} />
                        <span>Scan Computer</span>
                      </button>
                      <button
                        type="button"
                        className="nodal-btn-pill-primary nodal-btn-pill-primary--sm"
                        disabled={mcpLoading}
                        onClick={() => void connectAllMcpClients()}
                      >
                        <Zap size={13} />
                        <span>Connect All Detected</span>
                      </button>
                    </div>
                  </div>

                  {/* Live Token Efficiency Telemetry Banner */}
                  {mcpOverview && (
                    <div className="nodal-mcp-savings-banner">
                      <div className="nodal-mcp-savings-metric">
                        <span className="nodal-mcp-savings-pct">
                          ~{mcpOverview.estimatedSavingsPct}% fewer bytes
                        </span>
                        <span className="nodal-mcp-savings-sub">vs raw JSON</span>
                      </div>
                      <span className="nodal-mcp-savings-sub">
                        {formatBytes(mcpOverview.rawBytesEstimate)} raw →{' '}
                        {formatBytes(mcpOverview.compactBytesEstimate)} compact
                      </span>
                    </div>
                  )}
                </div>

                {/* Detected AI Clients */}
                <div className="nodal-setting-block">
                  <span className="nodal-section-overline">
                    Detected AI Clients ({detectedClients.length})
                  </span>
                  <div className="nodal-mcp-client-list">
                    {detectedClients.length > 0 ? (
                      detectedClients.map(renderClientRow)
                    ) : (
                      <div className="nodal-setting-row">
                        <span className="nodal-setting-desc">
                          No installed AI client configs detected yet — click Scan Computer or
                          connect any client below.
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                {otherClients.length > 0 && (
                  <div className="nodal-setting-block">
                    <span className="nodal-section-overline">
                      Available Integrations ({otherClients.length})
                    </span>
                    <div className="nodal-mcp-client-list">
                      {otherClients.map(renderClientRow)}
                    </div>
                  </div>
                )}

                {/* Token Efficiency & Permissions Controls */}
                {mcpOverview && (
                  <div className="nodal-setting-block">
                    <span className="nodal-section-overline">
                      Token Efficiency &amp; Permissions
                    </span>

                    <div className="nodal-setting-row">
                      <div>
                        <div className="nodal-setting-label">Wire Token Mode</div>
                        <div className="nodal-setting-desc">
                          Controls how densely Nodal summarizes nodes and graphs for AI context.
                        </div>
                      </div>
                      <div
                        className="nodal-theme-segmented nodal-theme-segmented--triple"
                        style={{ width: 248, flex: 'none' }}
                      >
                        {(
                          [
                            ['ultra-compact', 'Ultra-Compact'],
                            ['balanced', 'Balanced'],
                            ['full', 'Full'],
                          ] as Array<[McpTokenMode, string]>
                        ).map(([mode, label]) => (
                          <button
                            key={mode}
                            type="button"
                            className={`nodal-theme-seg-btn${
                              mcpOverview.settings.tokenMode === mode
                                ? ' nodal-theme-seg-btn--active'
                                : ''
                            }`}
                            onClick={() =>
                              void updateMcpSettings({
                                ...mcpOverview.settings,
                                tokenMode: mode,
                              })
                            }
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="nodal-setting-row">
                      <div>
                        <div className="nodal-setting-label">Image Vision Resolution</div>
                        <div className="nodal-setting-desc">
                          Downscales images sent via MCP to keep vision token usage lean.
                        </div>
                      </div>
                      <div
                        className="nodal-theme-segmented nodal-theme-segmented--triple"
                        style={{ width: 196, flex: 'none' }}
                      >
                        {([512, 768, 1024] as McpImageMaxDim[]).map((dim) => (
                          <button
                            key={dim}
                            type="button"
                            className={`nodal-theme-seg-btn${
                              mcpOverview.settings.imageMaxDim === dim
                                ? ' nodal-theme-seg-btn--active'
                                : ''
                            }`}
                            onClick={() =>
                              void updateMcpSettings({
                                ...mcpOverview.settings,
                                imageMaxDim: dim,
                              })
                            }
                          >
                            {dim}px
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="nodal-setting-row">
                      <div>
                        <div className="nodal-setting-label">Read Canvases &amp; Graph</div>
                        <div className="nodal-setting-desc">
                          Allow connected AI to search and outline `.nodal` canvases.
                        </div>
                      </div>
                      <SwitchToggle
                        checked={mcpOverview.settings.allowReadCanvases}
                        label="Read Canvases & Graph"
                        onChange={(v) =>
                          void updateMcpSettings({
                            ...mcpOverview.settings,
                            allowReadCanvases: v,
                          })
                        }
                      />
                    </div>

                    <div className="nodal-setting-row">
                      <div>
                        <div className="nodal-setting-label">Read Embedded Images</div>
                        <div className="nodal-setting-desc">
                          Allow AI to request downscaled artwork &amp; icon reference images.
                        </div>
                      </div>
                      <SwitchToggle
                        checked={mcpOverview.settings.allowReadImages}
                        label="Read Embedded Images"
                        onChange={(v) =>
                          void updateMcpSettings({
                            ...mcpOverview.settings,
                            allowReadImages: v,
                          })
                        }
                      />
                    </div>

                    <div className="nodal-setting-row">
                      <div>
                        <div className="nodal-setting-label">Allow AI Write-Back</div>
                        <div className="nodal-setting-desc">
                          Permit AI to append summarized note cards via `nodal_write_note`.
                        </div>
                      </div>
                      <SwitchToggle
                        checked={mcpOverview.settings.allowWriteBack}
                        label="Allow AI Write-Back"
                        onChange={(v) =>
                          void updateMcpSettings({
                            ...mcpOverview.settings,
                            allowWriteBack: v,
                          })
                        }
                      />
                    </div>
                  </div>
                )}

                {/* Collapsible Compact MCP Output Preview + Manual Config Copy */}
                {mcpOverview && (
                  <div className="nodal-setting-block">
                    <button
                      type="button"
                      className="nodal-mcp-disclosure-btn"
                      aria-expanded={inspectOpen}
                      onClick={() => setInspectOpen((prev) => !prev)}
                    >
                      <span>Inspect Compact MCP Output &amp; Manual Config</span>
                      {inspectOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    </button>

                    {inspectOpen && (
                      <div
                        className="nodal-tab-transition"
                        style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
                      >
                        <pre className="nodal-mcp-code-box">
                          {mcpOverview.sampleIndexPreview}
                        </pre>

                        {manualConfig && (
                          <div className="nodal-mcp-copy-bar">
                            <button
                              type="button"
                              className="nodal-btn-ghost"
                              onClick={() =>
                                void handleCopyText(
                                  'json',
                                  manualConfig.jsonSnippet,
                                  'MCP JSON config',
                                )
                              }
                            >
                              {copiedKey === 'json' ? <Check size={13} /> : <Copy size={13} />}
                              <span>Copy JSON Config</span>
                            </button>
                            <button
                              type="button"
                              className="nodal-btn-ghost"
                              onClick={() =>
                                void handleCopyText(
                                  'toml',
                                  manualConfig.tomlSnippet,
                                  'Codex TOML config',
                                )
                              }
                            >
                              {copiedKey === 'toml' ? <Check size={13} /> : <Copy size={13} />}
                              <span>Copy TOML (Codex)</span>
                            </button>
                            <button
                              type="button"
                              className="nodal-btn-ghost"
                              onClick={() =>
                                void handleCopyText(
                                  'cli',
                                  manualConfig.cliCommand,
                                  'MCP CLI command',
                                )
                              }
                            >
                              {copiedKey === 'cli' ? <Check size={13} /> : <Copy size={13} />}
                              <span>Copy CLI</span>
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {settingsTab === 'workspace' && (
              <div key="workspace" className="nodal-tab-transition" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div className="nodal-setting-block">
                  <span className="nodal-section-overline">Local Storage</span>
                  <div
                    className="nodal-setting-row"
                    style={{ flexDirection: 'column', alignItems: 'stretch' }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 12,
                      }}
                    >
                      <div>
                        <div className="nodal-setting-label">Workspace Root Directory</div>
                        <div className="nodal-setting-desc">
                          {isTauri
                            ? 'All folders and portable .nodal canvases live directly on your disk.'
                            : 'Running in browser preview mode backed by local IndexedDB.'}
                        </div>
                      </div>
                      {isTauri && (
                        <button
                          type="button"
                          className="nodal-btn-ghost"
                          onClick={() => void changeWorkspaceRoot()}
                        >
                          <FolderOpen size={13} />
                          <span>Change Folder</span>
                        </button>
                      )}
                    </div>
                    <div className="nodal-path-box">
                      {tree?.rootPath ?? 'Nodal Workspace'}
                    </div>
                  </div>

                  <div className="nodal-setting-row">
                    <div>
                      <div className="nodal-setting-label">Import or Open `.nodal` Files</div>
                      <div className="nodal-setting-desc">
                        Open any `.nodal` file from disk or copy it into your active workspace.
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="nodal-btn-ghost"
                        onClick={() => {
                          setSettingsOpen(false);
                          void openNodalFileFromDisk();
                        }}
                      >
                        <FolderOpen size={13} />
                        <span>Open…</span>
                      </button>
                      <button
                        type="button"
                        className="nodal-btn-ghost"
                        onClick={() => {
                          setSettingsOpen(false);
                          void importNodalFileToWorkspace('');
                        }}
                      >
                        <Upload size={13} />
                        <span>Import…</span>
                      </button>
                    </div>
                  </div>
                </div>

                <div className="nodal-setting-block">
                  <span className="nodal-section-overline">Portable .nodal Format</span>
                  <div className="nodal-setting-row">
                    <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                      <HardDrive
                        size={16}
                        style={{ color: 'var(--accent)', marginTop: 2, flexShrink: 0 }}
                      />
                      <div>
                        <div className="nodal-setting-label">
                          Self-Contained Binary Package (v0.1)
                        </div>
                        <div className="nodal-setting-desc">
                          Every <span className="nodal-inline-code-pill">.nodal</span> file bundles
                          your canvas layout, creator profiles, posts, notes, embedded images, and
                          an IEEE CRC32 checksum so you can double-click canvases across Linux,
                          Windows, and macOS.
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
