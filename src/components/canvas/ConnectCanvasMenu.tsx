import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronDown,
  Copy,
  Settings2,
  Sparkles,
  Square,
  Upload,
} from 'lucide-react';
import type {
  AiCanvasLink,
  McpClientInfo,
  PinCanvasResult,
} from '../../types/nodal';
import type { CanvasToastPayload } from './CanvasWorkspace';

export interface ConnectCanvasMenuProps {
  canvasPath: string;
  canvasRelPath?: string | null;
  mcpClients: McpClientInfo[];
  pinnedLinks: AiCanvasLink[];
  aiActive: boolean;
  aiClientName?: string;
  hasNodes: boolean;
  onPinCanvas?: (clientId: string) => Promise<PinCanvasResult | null | void>;
  onOpenMcpSettings?: () => void;
  onWatchAiArrange: (clientId: string, clientName: string) => void;
  onStopAi: () => void;
  onNotify?: (toast: CanvasToastPayload) => void;
}

export const ConnectCanvasMenu: React.FC<ConnectCanvasMenuProps> = ({
  canvasPath,
  canvasRelPath,
  mcpClients,
  pinnedLinks,
  aiActive,
  aiClientName,
  hasNodes,
  onPinCanvas,
  onOpenMcpSettings,
  onWatchAiArrange,
  onStopAi,
  onNotify,
}) => {
  const [open, setOpen] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const [sendingClientId, setSendingClientId] = useState<string | null>(null);
  const [justSentIds, setJustSentIds] = useState<Set<string>>(() => new Set());
  const rootRef = useRef<HTMLDivElement>(null);

  const connectedClients = mcpClients.filter((c) => c.connected);
  const pinnedForThisCanvas = pinnedLinks.filter(
    (link) => link.canvasPath === canvasPath,
  );
  const pinnedClientIdSet = new Set(pinnedForThisCanvas.map((l) => l.clientId));

  // Preferred AI client for local "Watch AI Arrange Canvas"
  const preferredClient =
    connectedClients.find((c) => pinnedClientIdSet.has(c.id)) ??
    connectedClients[0] ?? {
      id: 'antigravity',
      name: 'Antigravity',
    };

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('pointerdown', handleOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('pointerdown', handleOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  const displayPath = canvasRelPath || canvasPath;

  const handleCopyPath = async () => {
    try {
      await navigator.clipboard.writeText(canvasPath);
      setCopiedPath(true);
      onNotify?.({
        title: 'Canvas path copied',
        description: displayPath,
        variant: 'info',
      });
      window.setTimeout(() => setCopiedPath(false), 1500);
    } catch {
      onNotify?.({ title: 'Could not copy path', variant: 'warning' });
    }
  };

  const handleSendToClient = async (client: McpClientInfo) => {
    if (!onPinCanvas) return;
    setSendingClientId(client.id);
    try {
      const result = await onPinCanvas(client.id);
      if (result && result.handoffPrompt) {
        try {
          await navigator.clipboard.writeText(result.handoffPrompt);
        } catch {
          // Clipboard may be restricted in headless contexts
        }
      }
      setJustSentIds((prev) => new Set(prev).add(client.id));
      window.setTimeout(() => {
        setJustSentIds((prev) => {
          const next = new Set(prev);
          next.delete(client.id);
          return next;
        });
      }, 2400);
    } catch {
      onNotify?.({
        title: `Could not pin canvas to ${client.name}`,
        variant: 'error',
      });
    } finally {
      setSendingClientId(null);
    }
  };

  const hasPinnedOrConnected =
    aiActive || pinnedForThisCanvas.length > 0 || connectedClients.length > 0;

  return (
    <div
      ref={rootRef}
      className="nodal-connect-canvas-anchor"
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className={[
          'nodal-connect-canvas-btn',
          open ? 'is-open' : '',
          aiActive ? 'is-ai-active' : '',
          pinnedForThisCanvas.length > 0 ? 'is-pinned' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        data-cursor="pointer"
        data-testid="connect-canvas-trigger"
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Pin this exact .nodal canvas to a connected AI via MCP"
        onClick={() => setOpen((v) => !v)}
      >
        <span
          className={[
            'nodal-connect-dot',
            aiActive
              ? 'is-working'
              : hasPinnedOrConnected
                ? 'is-ready'
                : 'is-idle',
          ].join(' ')}
          aria-hidden="true"
        />
        <span>
          {aiActive && aiClientName
            ? `${aiClientName} Live`
            : 'Connect Canvas'}
        </span>
        <ChevronDown
          size={13}
          className={`nodal-connect-chevron ${open ? 'is-open' : ''}`}
        />
      </button>

      {open && (
        <div
          className="nodal-connect-popover"
          role="dialog"
          aria-label="Connect Canvas to AI"
          data-testid="connect-canvas-popover"
        >
          {/* Current Canvas Exact Path */}
          <div className="nodal-connect-section">
            <div className="nodal-connect-section-header">
              <span>Current .nodal Canvas</span>
              {pinnedForThisCanvas.length > 0 && (
                <span className="nodal-connect-pinned-count">
                  Pinned to {pinnedForThisCanvas.length}
                </span>
              )}
            </div>
            <div className="nodal-connect-path-row">
              <span className="nodal-connect-path-text" title={canvasPath}>
                {displayPath}
              </span>
              <button
                type="button"
                className="nodal-node-icon-btn"
                data-cursor="pointer"
                title="Copy exact canvas path"
                aria-label="Copy canvas path"
                onClick={() => void handleCopyPath()}
              >
                {copiedPath ? (
                  <Check size={12} color="var(--status-saved)" />
                ) : (
                  <Copy size={12} />
                )}
              </button>
            </div>
          </div>

          <div className="nodal-connect-divider" />

          {/* Connected AI Clients List */}
          <div className="nodal-connect-section">
            <div className="nodal-connect-section-header">
              <span>Connected AI Clients</span>
              <span className="nodal-connect-count-mono">
                {connectedClients.length} ready
              </span>
            </div>

            {connectedClients.length === 0 ? (
              <div className="nodal-connect-empty">
                <p className="nodal-connect-empty-copy">
                  No AI clients connected yet. Connect Antigravity, Cursor,
                  Claude, or Codex in one click.
                </p>
                {onOpenMcpSettings && (
                  <button
                    type="button"
                    className="nodal-connect-settings-cta"
                    data-cursor="pointer"
                    onClick={() => {
                      setOpen(false);
                      onOpenMcpSettings();
                    }}
                  >
                    <span>Connect AI in Settings</span>
                    <ArrowRight size={12} />
                  </button>
                )}
              </div>
            ) : (
              <div className="nodal-connect-client-list">
                {connectedClients.map((client) => {
                  const isPinnedHere = pinnedClientIdSet.has(client.id);
                  const justSent = justSentIds.has(client.id);
                  const isSending = sendingClientId === client.id;
                  return (
                    <div
                      key={client.id}
                      className={`nodal-connect-client-row ${
                        isPinnedHere ? 'is-pinned' : ''
                      }`}
                    >
                      <div className="nodal-connect-client-info">
                        <span
                          className={`nodal-connect-client-dot ${
                            isPinnedHere ? 'is-pinned' : ''
                          }`}
                          aria-hidden="true"
                        />
                        <span className="nodal-connect-client-name">
                          {client.name}
                        </span>
                        {isPinnedHere && (
                          <span className="nodal-connect-client-badge">
                            Pinned
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        className={`nodal-connect-send-btn ${
                          justSent ? 'is-sent' : ''
                        }`}
                        data-cursor="pointer"
                        data-testid={`connect-send-${client.id}`}
                        disabled={isSending}
                        title={`Send exact canvas path to ${client.name} MCP`}
                        onClick={() => void handleSendToClient(client)}
                      >
                        {justSent ? (
                          <>
                            <Check size={11} />
                            <span>Sent</span>
                          </>
                        ) : (
                          <>
                            <Upload size={11} />
                            <span>{isSending ? '…' : 'Send'}</span>
                          </>
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="nodal-connect-divider" />

          {/* Live AI Choreography Footer */}
          <div className="nodal-connect-footer">
            {aiActive ? (
              <button
                type="button"
                className="nodal-connect-arrange-btn is-stop"
                data-cursor="pointer"
                onClick={() => {
                  onStopAi();
                  setOpen(false);
                }}
              >
                <Square size={11} fill="currentColor" />
                <span>Stop AI Choreography</span>
              </button>
            ) : (
              <button
                type="button"
                className="nodal-connect-arrange-btn"
                data-cursor="pointer"
                data-testid="watch-ai-arrange-btn"
                disabled={!hasNodes}
                title={
                  hasNodes
                    ? 'Watch AI smoothly arrange cards and draw connectors live (undoable with Ctrl+Z)'
                    : 'Add at least one card first'
                }
                onClick={() => {
                  setOpen(false);
                  onWatchAiArrange(preferredClient.id, preferredClient.name);
                }}
              >
                <Sparkles size={12} />
                <span>Watch AI Arrange Canvas</span>
              </button>
            )}

            {onOpenMcpSettings && (
              <button
                type="button"
                className="nodal-connect-manage-link"
                data-cursor="pointer"
                title="Open MCP Servers Settings"
                onClick={() => {
                  setOpen(false);
                  onOpenMcpSettings();
                }}
              >
                <Settings2 size={12} />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
