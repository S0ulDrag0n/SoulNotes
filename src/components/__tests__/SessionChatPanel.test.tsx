// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen, fireEvent } from '@testing-library/react';
import { SessionChatPanel } from '../SessionChatPanel';

describe('SessionChatPanel', () => {
  it('submits a question and renders messages with clickable sources', () => {
    const onSend = vi.fn();
    const onOpenSession = vi.fn();
    const { rerender, props } = (() => {
      const base = {
        messages: [] as React.ComponentProps<typeof SessionChatPanel>['messages'],
        isSending: false,
        error: null,
        onSend,
        onReset: vi.fn(),
        onOpenSession,
      };
      const rendered = render(<SessionChatPanel {...base} />);
      return { ...rendered, props: base };
    })();

    fireEvent.change(screen.getByLabelText('Ask about saved sessions'), {
      target: { value: ' launch date? ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onSend).toHaveBeenCalledWith('launch date?');

    rerender(
      <SessionChatPanel
        {...props}
        messages={[
          { id: 'u1', role: 'user', content: 'launch date?' },
          {
            id: 'a1',
            role: 'assistant',
            content: 'It moved to March [1].',
            sources: [{ index: 1, sessionId: 's1', title: 'Launch plan' }],
          },
        ]}
      />,
    );
    expect(screen.getByTestId('chat-message-user')).toHaveTextContent('launch date?');
    expect(screen.getByTestId('chat-message-assistant')).toHaveTextContent('It moved to March [1].');
    fireEvent.click(screen.getByRole('button', { name: /\[1\] Launch plan/ }));
    expect(onOpenSession).toHaveBeenCalledWith('s1');
  });

  it('shows progress, errors, and calls reset from New chat', () => {
    const onReset = vi.fn();
    render(
      <SessionChatPanel
        messages={[{ id: 'u1', role: 'user', content: 'hi' }]}
        isSending={true}
        error="model missing"
        onSend={vi.fn()}
        onReset={onReset}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Searching sessions');
    expect(screen.getByRole('alert')).toHaveTextContent('model missing');
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(onReset).toHaveBeenCalledTimes(1);
  });
});
