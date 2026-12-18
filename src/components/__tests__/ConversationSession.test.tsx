// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { ConversationSession } from '../ConversationSession';
import type { ConversationSession as ConversationSessionType, ConversationMessage } from '@/types/conversation';
import type { LanguageDeck } from '@/types/vocabulary';

// ---------------------------------------------------------------------------
// ConversationSession is the conversation page's live chat surface. Its mic
// button used to be an icon-only circle with a hover-only tooltip ("I don't
// know what the mic button is for" — 2026-12-18 operator feedback), so these
// tests pin the LABELED voice control + always-visible state hint, plus the
// message/send/end-session plumbing that had no coverage at all.
// SelectableText is stubbed (it has its own suite); everything else real.
// ---------------------------------------------------------------------------

vi.mock('@/components/SelectableText', () => ({
  SelectableText: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const userMessage: ConversationMessage = {
  id: 'm1',
  role: 'user',
  content: '你好，今天过得怎么样？',
  timestamp: new Date('2026-01-01T10:00:00Z'),
};

const assistantMessage: ConversationMessage = {
  id: 'm2',
  role: 'assistant',
  content: '我很好，谢谢！',
  timestamp: new Date('2026-01-01T10:00:05Z'),
  corrections: [
    {
      type: 'grammar',
      original: '你吃饭吗',
      corrected: '你吃饭了吗？',
      explanation: 'Use 了 for completed actions.',
      severity: 'minor',
    },
  ],
  vocabulary: [
    { word: '不错', translation: 'not bad', context: '今天天气不错', isKnown: false },
  ],
};

function sessionFixture(messages: ConversationMessage[] = []): ConversationSessionType {
  return {
    id: 'session-1',
    language: 'zh',
    scenario: 'casual_chat',
    difficulty: 'beginner',
    startedAt: new Date('2026-01-01T10:00:00Z'),
    endedAt: null,
    messages,
    analytics: {
      totalMessages: messages.length,
      userMessages: 0,
      averageResponseLength: 0,
      correctionsCount: 0,
      vocabularyIntroduced: 0,
      fluencyScore: 0,
      grammarAccuracy: 0,
      vocabularyDiversity: 0,
    },
  };
}

type Props = React.ComponentProps<typeof ConversationSession>;

function deckFixture(over: Partial<LanguageDeck> = {}): LanguageDeck {
  return {
    id: 'deck-1',
    language: 'ja',
    name: 'Japanese',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    stats: { totalWords: 3, wordsLearned: 0, dueToday: 0 },
    ...over,
  };
}

function renderSession(overrides: Partial<Props> = {}) {
  const props: Props = {
    session: sessionFixture(),
    isRecording: false,
    isProcessing: false,
    isSpeaking: false,
    decks: [deckFixture()],
    currentDeck: deckFixture(),
    onSelectDeck: vi.fn(),
    onCreateDeck: vi.fn(async (language: string, name: string) =>
      deckFixture({ id: `deck-${name}`, language, name, stats: { totalWords: 0, wordsLearned: 0, dueToday: 0 } })
    ),
    sourceLanguage: 'zh',
    targetLanguage: 'en',
    onStartRecording: vi.fn().mockResolvedValue(undefined),
    onStopRecording: vi.fn().mockResolvedValue(undefined),
    onSendMessage: vi.fn().mockResolvedValue(undefined),
    onEndSession: vi.fn(),
    onSaveVocabulary: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  const view = render(<ConversationSession {...props} />);
  return { ...view, props };
}

beforeEach(() => {
  vi.clearAllMocks();
  // jsdom doesn't implement scrollIntoView (called on the message tail).
  Element.prototype.scrollIntoView = vi.fn();
});

describe('ConversationSession', () => {
  describe('mic voice control (intuitiveness fix)', () => {
    it('idle: a labeled "Speak" button starts recording and the hint explains the flow', () => {
      const { props } = renderSession();

      const mic = screen.getByRole('button', { name: 'Start recording your reply' });
      expect(mic).toHaveTextContent('Speak');
      expect(mic).toHaveAttribute('aria-pressed', 'false');
      expect(mic).toBeEnabled();

      fireEvent.click(mic);
      expect(props.onStartRecording).toHaveBeenCalledTimes(1);
      expect(props.onStopRecording).not.toHaveBeenCalled();

      expect(
        screen.getByRole('status')
      ).toHaveTextContent('Tap Speak and say your reply, then tap Stop & send. Or type below and press Enter.');
    });

    it('recording: the button flips to "Stop & send", is aria-pressed, and the hint says recording', () => {
      const { props } = renderSession({ isRecording: true });

      const mic = screen.getByRole('button', { name: 'Stop recording and send your reply' });
      expect(mic).toHaveTextContent('Stop & send');
      expect(mic).toHaveAttribute('aria-pressed', 'true');

      fireEvent.click(mic);
      expect(props.onStopRecording).toHaveBeenCalledTimes(1);
      expect(props.onStartRecording).not.toHaveBeenCalled();

      const status = screen.getByRole('status');
      expect(status).toHaveTextContent('Recording… speak now, then tap Stop & send.');
      expect(status.className).toContain('sn-status-rec');
    });

    it('processing: mic is disabled and the hint explains why', () => {
      renderSession({ isProcessing: true });

      expect(screen.getByRole('button', { name: 'Start recording your reply' })).toBeDisabled();
      expect(screen.getByRole('status')).toHaveTextContent('AI is thinking…');
    });

    it('speaking: mic is disabled until the AI finishes, and the hint says so', () => {
      renderSession({ isSpeaking: true });

      expect(screen.getByRole('button', { name: 'Start recording your reply' })).toBeDisabled();
      expect(screen.getByRole('status')).toHaveTextContent(
        'The AI is speaking… the mic unlocks when it finishes.'
      );
    });

    it('empty-state copy points at the Speak button', () => {
      renderSession();
      expect(screen.getByText('Tap 🎤 Speak to answer by voice, or type a message below')).toBeInTheDocument();
    });
  });

  describe('session info', () => {
    it('shows the scenario name, language and difficulty; End Session calls back', () => {
      const { props } = renderSession();

      expect(screen.getByText('Casual Chat')).toBeInTheDocument();
      expect(screen.getByText('ZH • beginner')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'End Session' }));
      expect(props.onEndSession).toHaveBeenCalledTimes(1);
    });
  });

  describe('messages', () => {
    it('renders bubbles with corrections and vocabulary chips wired to onSaveVocabulary', () => {
      const { props } = renderSession({
        session: sessionFixture([userMessage, assistantMessage]),
      });

      expect(screen.getByText('你好，今天过得怎么样？')).toBeInTheDocument();
      expect(screen.getByText('我很好，谢谢！')).toBeInTheDocument();

      // Correction rendering: original struck through, corrected emphasized.
      expect(screen.getByText('你吃饭吗')).toBeInTheDocument();
      expect(screen.getByText('你吃饭了吗？')).toBeInTheDocument();
      expect(screen.getByText('Use 了 for completed actions.')).toBeInTheDocument();

      // Vocabulary chip saves with its word/translation/context.
      fireEvent.click(screen.getByRole('button', { name: '不错 - not bad +' }));
      expect(props.onSaveVocabulary).toHaveBeenCalledWith('不错', 'not bad', '今天天气不错');
    });

    it('shows the in-thread thinking indicator while processing', () => {
      renderSession({ isProcessing: true, session: sessionFixture([userMessage]) });
      expect(screen.getByText('AI is thinking...')).toBeInTheDocument();
    });

    it('shows the speaking indicator while the AI talks', () => {
      renderSession({ isSpeaking: true, session: sessionFixture([userMessage]) });
      expect(screen.getByText('🔊 Speaking...')).toBeInTheDocument();
    });
  });

  describe('text input', () => {
    it('Send is disabled until there is text; clicking Send sends and clears the field', () => {
      const { props } = renderSession();
      const input = screen.getByPlaceholderText('Type your message...') as HTMLInputElement;
      const send = screen.getByRole('button', { name: 'Send' });

      expect(send).toBeDisabled();
      fireEvent.change(input, { target: { value: '你好' } });
      expect(send).toBeEnabled();

      fireEvent.click(send);
      expect(props.onSendMessage).toHaveBeenCalledWith('你好');
      expect(input.value).toBe('');
    });

    it('Enter sends; Shift+Enter does not', () => {
      const { props } = renderSession();
      const input = screen.getByPlaceholderText('Type your message...');

      fireEvent.change(input, { target: { value: 'hello' } });
      fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
      expect(props.onSendMessage).not.toHaveBeenCalled();

      fireEvent.keyDown(input, { key: 'Enter' });
      expect(props.onSendMessage).toHaveBeenCalledWith('hello');
    });

    it('the text field is disabled while the AI is thinking or speaking', () => {
      const { rerender, props } = renderSession({ isProcessing: true });
      expect(screen.getByPlaceholderText('Type your message...')).toBeDisabled();

      rerender(<ConversationSession {...props} isProcessing={false} isSpeaking={true} />);
      expect(screen.getByPlaceholderText('Type your message...')).toBeDisabled();
    });

    it('whitespace-only input never sends', () => {
      const { props } = renderSession();
      const input = screen.getByPlaceholderText('Type your message...');

      fireEvent.change(input, { target: { value: '   ' } });
      expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(props.onSendMessage).not.toHaveBeenCalled();
    });
  });

  describe('deck picker for vocabulary chips', () => {
    it('shows the current deck next to "Save new words to"', () => {
      renderSession();

      expect(screen.getByText('Save new words to:')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Japanese/ })).toHaveTextContent('(3 words)');
    });

    it('no deck selected: the picker says Select Deck, open lists decks, pick calls onSelectDeck', () => {
      const other = deckFixture({ id: 'deck-2', language: 'ja', name: 'Business Japanese' });
      const { props } = renderSession({ decks: [deckFixture(), other], currentDeck: null });

      const trigger = screen.getByRole('button', { name: /Select Deck/ });
      expect(trigger).toHaveTextContent('(0 words)');

      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole('button', { name: /Business Japanese/ }));

      expect(props.onSelectDeck).toHaveBeenCalledWith(other);
      // Dropdown closes after the pick.
      expect(screen.queryByRole('button', { name: /Business Japanese/ })).not.toBeInTheDocument();
    });

    it('"New Deck" creates a deck and selects it', async () => {
      const { props } = renderSession({ decks: [], currentDeck: null });

      fireEvent.click(screen.getByRole('button', { name: /Select Deck/ }));
      expect(screen.getByText('No decks yet. Create one to get started.')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: '+ New Deck' }));
      // The selector's labels aren't bound with htmlFor — address the select by role.
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'ja' } });
      fireEvent.change(screen.getByPlaceholderText('e.g., Spanish Basics'), {
        target: { value: 'JLPT N5' },
      });

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Create' }));
      });

      expect(props.onCreateDeck).toHaveBeenCalledWith('ja', 'JLPT N5');
      expect(props.onSelectDeck).toHaveBeenCalledWith(
        expect.objectContaining({ language: 'ja', name: 'JLPT N5' })
      );
    });
  });

  describe('live transcript caption', () => {
    it('shows the live caption while recording and hides the empty-state hint', () => {
      renderSession({ isRecording: true, liveTranscript: 'こんにちは' });

      const caption = screen.getByTestId('live-transcript');
      expect(caption).toHaveTextContent('こんにちは');
      expect(caption).toHaveTextContent('Listening…');
      expect(
        screen.queryByText('Tap 🎤 Speak to answer by voice, or type a message below')
      ).not.toBeInTheDocument();
    });

    it('shows "Sending…" once recording stopped but the text is not yet submitted', () => {
      renderSession({ isRecording: false, isProcessing: true, liveTranscript: '你好' });

      const caption = screen.getByTestId('live-transcript');
      expect(caption).toHaveTextContent('你好');
      expect(caption).toHaveTextContent('Sending…');
      expect(caption).not.toHaveTextContent('Listening…');
    });

    it('renders no caption without live text', () => {
      renderSession({ liveTranscript: '' });
      expect(screen.queryByTestId('live-transcript')).not.toBeInTheDocument();
    });

    it('coexists with earlier thread messages', () => {
      renderSession({
        isRecording: true,
        liveTranscript: '元気ですか',
        session: sessionFixture([userMessage, assistantMessage]),
      });

      expect(screen.getByText('你好，今天过得怎么样？')).toBeInTheDocument();
      expect(screen.getByTestId('live-transcript')).toHaveTextContent('元気ですか');
    });
  });
});
