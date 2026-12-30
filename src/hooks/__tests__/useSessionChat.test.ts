// Vitest globals are available - no explicit imports needed
import { renderHook, act, waitFor } from '@testing-library/react';
import type { TranscriptSessionRecord } from '@/types/session';

const mocks = vi.hoisted(() => ({ chat: vi.fn() }));
vi.mock('@/lib/platform', () => ({
  getPlatform: () => ({ sessionChat: { chat: mocks.chat } }),
}));

// eslint-disable-next-line import/first
import { useSessionChat } from '../useSessionChat';

function session(id: string, title: string, transcript: string): TranscriptSessionRecord {
  return {
    id,
    title,
    kind: 'live',
    createdAt: '2026-12-19T10:00:00.000Z',
    updatedAt: '2026-12-19T10:05:00.000Z',
    sourceLanguage: 'en',
    targetLanguage: 'en',
    transcript,
    transcriptMessages: [{ id: `${id}-m1`, text: transcript, timestamp: '2026-12-19T10:00:01.000Z' }],
    translation: '',
    translationMessages: [],
    summary: '',
  };
}

const sessions = [
  session('s1', 'Launch plan', 'We set the launch date to March.'),
  session('s2', 'Lunch chat', 'We talked about sandwiches.'),
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.chat.mockResolvedValue('The launch date is March [1].');
});

describe('useSessionChat', () => {
  it('retrieves matching sessions, sends context + history, and records sources', async () => {
    const { result } = renderHook(() => useSessionChat(sessions));

    await act(async () => {
      await result.current.send('When is the launch date?');
    });

    expect(mocks.chat).toHaveBeenCalledWith(
      expect.objectContaining({
        question: 'When is the launch date?',
        context: expect.stringContaining('Launch plan'),
        history: [],
      }),
    );
    expect(mocks.chat.mock.calls[0][0].context).not.toContain('Lunch chat');
    expect(result.current.messages).toHaveLength(2);
    expect(result.current.messages[0]).toMatchObject({ role: 'user', content: 'When is the launch date?' });
    expect(result.current.messages[1]).toMatchObject({
      role: 'assistant',
      content: 'The launch date is March [1].',
      sources: [{ index: 1, sessionId: 's1', title: 'Launch plan' }],
    });
    expect(result.current.isSending).toBe(false);

    // A follow-up carries the previous turn as history.
    await act(async () => {
      await result.current.send('What about sandwiches?');
    });
    const secondRequest = mocks.chat.mock.calls[1][0];
    expect(secondRequest.history).toEqual([
      { role: 'user', content: 'When is the launch date?' },
      { role: 'assistant', content: 'The launch date is March [1].' },
    ]);
  });

  it('answers locally without calling the LLM when no session matches', async () => {
    const { result } = renderHook(() => useSessionChat(sessions));
    await act(async () => {
      await result.current.send('zebra');
    });
    expect(mocks.chat).not.toHaveBeenCalled();
    expect(result.current.messages[1].content).toMatch(/No saved sessions matched/i);

    const { result: empty } = renderHook(() => useSessionChat([]));
    await act(async () => {
      await empty.current.send('hello');
    });
    expect(empty.current.messages[1].content).toMatch(/No saved sessions yet/i);
  });

  it('surfaces model failures and can reset the conversation', async () => {
    mocks.chat.mockRejectedValueOnce(new Error('model missing'));
    const { result } = renderHook(() => useSessionChat(sessions));
    await act(async () => {
      await result.current.send('launch date');
    });
    await waitFor(() => expect(result.current.error).toBe('model missing'));
    expect(result.current.isSending).toBe(false);

    act(() => result.current.reset());
    expect(result.current.messages).toEqual([]);
    expect(result.current.error).toBeNull();
  });
});
