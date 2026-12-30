// Side drawer for the Transcribe page's secondary tools (Session History,
// Speaker Labels). It overlays the page from the right, so those tools no
// longer add height to the page itself.

import { useEffect, useRef, type ReactNode } from 'react';
import { XIcon } from '@/components/icons';

export interface WorkspaceDrawerProps {
  readonly open: boolean;
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

export function WorkspaceDrawer({ open, title, onClose, children }: WorkspaceDrawerProps) {
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    // Focus moves into the dialog; Escape and the backdrop both dismiss it,
    // and the page behind it does not scroll while it is open.
    closeButtonRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="sn-drawer-backdrop" onClick={onClose} data-testid="drawer-backdrop">
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="sn-drawer"
        data-testid="workspace-drawer"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--sn-border)] px-5 py-4">
          <h2 className="sn-h2">{title}</h2>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            className="sn-btn sn-btn-ghost sn-btn-icon"
            aria-label="Close"
          >
            <XIcon size={18} />
          </button>
        </header>
        <div className="sn-drawer-body">{children}</div>
      </aside>
    </div>
  );
}
