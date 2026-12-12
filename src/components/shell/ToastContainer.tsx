import { X } from 'lucide-react';
import { useWorkspace } from '../../state/workspaceStore';

export function ToastContainer() {
  const { toasts, dismissToast } = useWorkspace();

  if (toasts.length === 0) return null;

  return (
    <div className="nodal-toast-stack" aria-live="polite" aria-atomic="false">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          role="status"
          className={`nodal-toast nodal-toast--${toast.variant}`}
        >
          <span className="nodal-toast-dot" aria-hidden="true" />
          <div className="nodal-toast-content">
            <div className="nodal-toast-title">{toast.title}</div>
            {toast.description && (
              <div className="nodal-toast-desc">{toast.description}</div>
            )}
          </div>
          <button
            type="button"
            className="nodal-icon-btn nodal-icon-btn--sm"
            onClick={() => dismissToast(toast.id)}
            aria-label="Dismiss notification"
          >
            <X size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}
