// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen, fireEvent } from '@testing-library/react';
import { LevelUpModal } from '../LevelUpModal';

// ---------------------------------------------------------------------------
// LevelUpModal (flashcards level-up celebration) — first suite.
// ---------------------------------------------------------------------------

describe('LevelUpModal', () => {
  it('renders nothing when closed', () => {
    const { container } = render(
      <LevelUpModal isOpen={false} onClose={vi.fn()} level={3} levelName="Learner" />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the new level and level name, and Continue closes it', () => {
    const onClose = vi.fn();
    render(<LevelUpModal isOpen onClose={onClose} level={4} levelName="Student" />);

    expect(screen.getByText('Level Up!')).toBeInTheDocument();
    expect(screen.getByText('4')).toBeInTheDocument();
    expect(screen.getByText('Student')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
