// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen, fireEvent } from '@testing-library/react';
import { WorkspaceDrawer } from '../WorkspaceDrawer';

describe('WorkspaceDrawer', () => {
  it('renders nothing while closed and a labelled modal dialog while open', () => {
    const { rerender } = render(
      <WorkspaceDrawer open={false} title="Session History" onClose={vi.fn()}>
        <p>drawer content</p>
      </WorkspaceDrawer>,
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    rerender(
      <WorkspaceDrawer open={true} title="Session History" onClose={vi.fn()}>
        <p>drawer content</p>
      </WorkspaceDrawer>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Session History' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByText('drawer content')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
    // Mounted directly under <body>: inside the page it would be painted below
    // the app header, whose theme toggle then covered the Close button on phones.
    expect(screen.getByTestId('drawer-backdrop').parentElement).toBe(document.body);
  });

  it('closes from the close button, the backdrop and Escape, but not from a click inside', () => {
    const onClose = vi.fn();
    render(
      <WorkspaceDrawer open={true} title="Speakers" onClose={onClose}>
        <button type="button">inside</button>
      </WorkspaceDrawer>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'inside' }));
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByTestId('drawer-backdrop'));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('stops the page scrolling only while open', () => {
    const previous = document.body.style.overflow;
    const { unmount } = render(
      <WorkspaceDrawer open={true} title="Session History" onClose={vi.fn()}>
        <p>content</p>
      </WorkspaceDrawer>,
    );
    expect(document.body.style.overflow).toBe('hidden');
    unmount();
    expect(document.body.style.overflow).toBe(previous);
  });
});
