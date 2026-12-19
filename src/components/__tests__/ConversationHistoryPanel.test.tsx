// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen, fireEvent } from '@testing-library/react';
import { ConversationHistoryPanel } from '../ConversationHistoryPanel';
import type { SavedConversationSessionRecord } from '@/types/session';

function convo(over: Partial<SavedConversationSessionRecord> = {}): SavedConversationSessionRecord {
  return {
    id: 'c1',
    title: 'Ordering coffee',
    language: 'es',
    scenario: 'travel_restaurant',
    difficulty: 'beginner',
    startedAt: '2026-12-19T09:00:00.000Z',
    endedAt: '2026-12-19T09:05:00.000Z',
    messages: [
      { id: 'm1', role: 'user', content: 'Un café por favor', timestamp: '2026-12-19T09:00:10.000Z' },
      {
        id: 'm2',
        role: 'assistant',
        content: 'Claro que sí',
        timestamp: '2026-12-19T09:00:20.000Z',
        corrections: [
          { type: 'grammar', original: 'un', corrected: 'una', explanation: 'gender', severity: 'minor' },
        ],
      },
    ],
    analytics: {
      totalMessages: 2,
      userMessages: 1,
      averageResponseLength: 10,
      correctionsCount: 1,
      vocabularyIntroduced: 1,
      fluencyScore: 88,
      grammarAccuracy: 90,
      vocabularyDiversity: 85,
    },
    ...over,
  };
}

describe('ConversationHistoryPanel', () => {
  it('opens, expands a conversation, shows messages/corrections, and deletes', () => {
    const onDelete = vi.fn();
    render(
      <ConversationHistoryPanel sessions={[convo()]} onDelete={onDelete} onClearAll={vi.fn()} />,
    );

    const toggle = screen.getByRole('button', { name: /Conversation History/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(screen.getByText('Ordering coffee')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Ordering coffee/i }));
    expect(screen.getByText('Un café por favor')).toBeInTheDocument();
    expect(screen.getByText('Claro que sí')).toBeInTheDocument();
    expect(screen.getByText(/gender/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Delete/i }));
    expect(onDelete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Confirm delete/i }));
    expect(onDelete).toHaveBeenCalledWith('c1');
  });

  it('filters by query and confirms clear all', () => {
    const onClearAll = vi.fn();
    render(
      <ConversationHistoryPanel
        sessions={[
          convo(),
          convo({ id: 'c2', title: 'Job interview', messages: [{ id: 'm3', role: 'user', content: 'My strengths', timestamp: '2026-12-19T10:00:00.000Z' }] }),
        ]}
        onClearAll={onClearAll}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Conversation History/i }));

    fireEvent.change(screen.getByLabelText('Search conversation history'), {
      target: { value: 'strengths' },
    });
    expect(screen.getByText('Job interview')).toBeInTheDocument();
    expect(screen.queryByText('Ordering coffee')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Clear all/i }));
    expect(onClearAll).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Confirm clear all/i }));
    expect(onClearAll).toHaveBeenCalledTimes(1);
  });

  it('shows empty state', () => {
    render(<ConversationHistoryPanel sessions={[]} />);
    fireEvent.click(screen.getByRole('button', { name: /Conversation History/i }));
    expect(screen.getByText(/No conversation sessions yet/i)).toBeInTheDocument();
  });
});
