import { useEffect } from 'react';
import { Keyboard, X } from 'lucide-react';
import { useWorkspace } from '../../state/workspaceStore';

const SHORTCUT_GROUPS = [
  {
    title: 'Canvas Navigation',
    items: [
      { label: 'Pan canvas', keys: ['Middle-Drag'] },
      { label: 'Pan without a middle button', keys: ['Space', 'Left-Drag'] },
      { label: 'Zoom toward cursor', keys: ['Scroll'] },
      { label: 'Fit all nodes to view', keys: ['F'] },
      { label: 'Reset zoom to 100%', keys: ['Ctrl', '0'] },
    ],
  },
  {
    title: 'Nodes & Editing',
    items: [
      { label: 'Open Add Node menu', keys: ['Right-Click'] },
      { label: 'Add Node at cursor', keys: ['Shift', 'A'] },
      { label: 'Box select on empty space', keys: ['Left-Drag'] },
      { label: 'Add to selection', keys: ['Shift', 'Left-Drag'] },
      { label: 'Smart paste (Image / URL)', keys: ['Ctrl', 'V'] },
      { label: 'Duplicate selected', keys: ['Ctrl', 'D'] },
      { label: 'Delete selected', keys: ['Del'] },
    ],
  },
  {
    title: 'Workspace & Shell',
    items: [
      { label: 'Command Palette', keys: ['Ctrl', 'K'] },
      { label: 'Toggle Sidebar', keys: ['Ctrl', 'B'] },
      { label: 'Save .nodal file', keys: ['Ctrl', 'S'] },
      { label: 'Toggle Fullscreen', keys: ['F11'] },
      { label: 'Keyboard Shortcuts', keys: ['?'] },
    ],
  },
  {
    title: 'Add Menu Quick Keys',
    items: [
      { label: 'Creator Account (X / ArtStation)', keys: ['A'] },
      { label: 'Social / Art Post', keys: ['S'] },
      { label: 'Text / Image / Link', keys: ['T', 'I', 'L'] },
      { label: 'Checklist / Code', keys: ['C', 'K'] },
      { label: 'Color Palette / Group', keys: ['P', 'G'] },
    ],
  },
];

export function ShortcutsModal() {
  const { shortcutsOpen, setShortcutsOpen } = useWorkspace();

  useEffect(() => {
    if (!shortcutsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setShortcutsOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setShortcutsOpen, shortcutsOpen]);

  if (!shortcutsOpen) return null;

  return (
    <div
      className="nodal-modal-backdrop nodal-modal-backdrop--centered"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setShortcutsOpen(false);
      }}
    >
      <div
        className="nodal-dialog"
        style={{ width: 600 }}
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard Shortcuts"
      >
        <div className="nodal-dialog-header">
          <h2 className="nodal-dialog-title">
            <Keyboard size={16} />
            <span>Keyboard Shortcuts</span>
          </h2>
          <button
            type="button"
            className="nodal-icon-btn"
            onClick={() => setShortcutsOpen(false)}
            aria-label="Close shortcuts"
          >
            <X size={16} />
          </button>
        </div>

        <div className="nodal-dialog-body">
          <div className="nodal-shortcuts-grid">
            {SHORTCUT_GROUPS.map((group) => (
              <div key={group.title} className="nodal-shortcut-section">
                <span className="nodal-section-overline" style={{ marginBottom: 4 }}>
                  {group.title}
                </span>
                {group.items.map((item) => (
                  <div key={item.label} className="nodal-shortcut-row">
                    <span>{item.label}</span>
                    <span className="nodal-kbd-group">
                      {item.keys.map((key) => (
                        <kbd key={key}>{key}</kbd>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
