// Vitest globals are available - no explicit imports needed
import { renderHook, act } from '@testing-library/react';
import { usePronunciationPractice } from '../usePronunciationPractice';

// ---------------------------------------------------------------------------
// usePronunciationPractice is the pronunciation drill page's engine: word
// queue navigation, TTS playback plumbing, the MediaRecorder capture
// lifecycle, attempt scoring (>= 80 marks the word mastered), and the
// end-of-session fold that feeds pronunciation issues into the learning
// profile. Untested until 2026-12-14. analyzePronunciation is deliberately
// random INSIDE the hook (70 + rand*30), so Math.random is pinned to make
// scores deterministic: 0.5 -> 85 (mastered), 0.1 -> 73 (issue recorded).
// ---------------------------------------------------------------------------

if (typeof globalThis.crypto?.randomUUID !== 'function') {
  let n = 0;
  (globalThis as { crypto: unknown }).crypto = {
    randomUUID: () => `test-uuid-${++n}`,
  };
}

const h = vi.hoisted(() => ({
  generateAudio: vi.fn(),
  playAudio: vi.fn(),
  recordPronunciationIssue: vi.fn(),
  createPracticeSession: vi.fn(),
  endPracticeSession: vi.fn(),
  recordPronunciationAttempt: vi.fn(),
  recordPronunciationSession: vi.fn(),
}));

vi.mock('../useTTS', () => ({
  useTTS: () => ({ generateAudio: h.generateAudio, playAudio: h.playAudio }),
}));

vi.mock('@/lib/learning-profile-service', () => ({
  getLearningProfileService: async () => ({
    recordPronunciationIssue: (...args: unknown[]) => h.recordPronunciationIssue(...args),
    createPracticeSession: (...args: unknown[]) => h.createPracticeSession(...args),
    endPracticeSession: (...args: unknown[]) => h.endPracticeSession(...args),
  }),
}));

vi.mock('@/lib/gamification-actions', () => ({
  recordPronunciationAttempt: (...args: unknown[]) => h.recordPronunciationAttempt(...args),
  recordPronunciationSession: (...args: unknown[]) => h.recordPronunciationSession(...args),
}));

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  stream: MediaStream;
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  started = false;

  constructor(stream: MediaStream) {
    this.stream = stream;
    FakeMediaRecorder.instances.push(this);
  }
  start() {
    this.started = true;
  }
  stop() {
    this.ondataavailable?.({ data: new Blob(['fake-audio'], { type: 'audio/webm' }) });
    this.onstop?.();
  }
}

function setMicAccess(allowed: boolean) {
  // setup.ts defines mediaDevices non-configurable, but its getUserMedia
  // slot is a plain property — patch that instead of the whole object.
  const gum = allowed
    ? vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] })
    : vi.fn().mockRejectedValue(new Error('denied'));
  (navigator.mediaDevices as unknown as Record<string, unknown>).getUserMedia = gum;
}

async function recordOneAttempt(scoreRandom: number) {
  // analyzePronunciation draws Math.random INSIDE the recorder's onstop
  // handler, so the score knob must be set before stopRecording runs.
  vi.spyOn(Math, 'random').mockReturnValue(scoreRandom);
  await act(async () => {
    await result!.result.current.startRecording();
  });
  await act(async () => {
    await result!.result.current.stopRecording();
  });
}

let result: ReturnType<typeof renderHook<() => ReturnType<typeof usePronunciationPractice>>> | undefined;
let createURLSpy: ReturnType<typeof vi.fn>;

function rendered() {
  const r = renderHook(() => usePronunciationPractice());
  result = r;
  return r;
}

beforeEach(() => {
  vi.clearAllMocks();
  FakeMediaRecorder.instances.length = 0;
  setMicAccess(true);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  h.generateAudio.mockResolvedValue('audio-bytes');
  h.playAudio.mockResolvedValue(undefined);
  h.recordPronunciationIssue.mockResolvedValue(undefined);
  h.createPracticeSession.mockResolvedValue({ id: 'practice-1' });
  h.endPracticeSession.mockResolvedValue(undefined);
  h.recordPronunciationAttempt.mockResolvedValue({ xp: 28, level: 2, leveledUp: false, streak: 1 });
  h.recordPronunciationSession.mockResolvedValue(undefined);

  createURLSpy = vi.fn(() => 'blob:recording');
  (URL as unknown as Record<string, unknown>).createObjectURL = createURLSpy;
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
});

afterEach(() => {
  delete (URL as unknown as Record<string, unknown>).createObjectURL;
  vi.unstubAllGlobals();
  vi.restoreAllMocks(); // also restores Math.random
});

describe('usePronunciationPractice', () => {
  it('startSession builds the word queue and selects the first word', async () => {
    const { result } = rendered();

    await act(async () => {
      await result.current.startSession('es', ['uno', 'dos', 'tres']);
    });

    expect(result.current.session).toMatchObject({ language: 'es', overallScore: 0 });
    expect(result.current.session!.words.map(w => w.word)).toEqual(['uno', 'dos', 'tres']);
    expect(result.current.currentWord).toMatchObject({ word: 'uno', attempts: [], mastered: false });
  });

  it('next/previous navigate the queue and clamp at both ends', async () => {
    const { result } = rendered();
    await act(async () => {
      await result.current.startSession('es', ['uno', 'dos', 'tres']);
    });

    act(() => result.current.nextWord());
    expect(result.current.currentWord!.word).toBe('dos');
    act(() => result.current.previousWord());
    act(() => result.current.previousWord()); // clamp at 0
    expect(result.current.currentWord!.word).toBe('uno');
    act(() => {
      result.current.nextWord();
      result.current.nextWord();
      result.current.nextWord(); // clamp at last
    });
    expect(result.current.currentWord!.word).toBe('tres');
  });

  it('playWord pipes TTS output straight into the player', async () => {
    const { result } = rendered();
    await act(async () => {
      await result.current.startSession('es', ['manzana']);
    });

    await act(async () => {
      await result.current.playWord();
    });

    expect(h.generateAudio).toHaveBeenCalledWith('manzana', 'es');
    expect(h.playAudio).toHaveBeenCalledWith('audio-bytes');
    expect(result.current.isPlaying).toBe(false);
  });

  it('a silent TTS failure skips playback without wedging isPlaying', async () => {
    const { result } = rendered();
    await act(async () => {
      await result.current.startSession('es', ['manzana']);
    });
    h.generateAudio.mockResolvedValue(null);

    await act(async () => {
      await result.current.playWord();
    });

    expect(h.playAudio).not.toHaveBeenCalled();
    expect(result.current.isPlaying).toBe(false);
  });

  it('a denied microphone sets the error and leaves nothing to stop', async () => {
    setMicAccess(false);
    const { result } = rendered();
    await act(async () => {
      await result.current.startSession('es', ['manzana']);
    });

    await act(async () => {
      await result.current.startRecording();
    });

    expect(result.current.error).toBe('Failed to access microphone');
    expect(result.current.isRecording).toBe(false);
    await expect(result.current.stopRecording()).rejects.toThrow('Not recording');
  });

  it('a strong take (>= 80) lands as a mastered attempt on both the word and the session', async () => {
    const { result } = rendered();
    await act(async () => {
      await result.current.startSession('es', ['manzana']);
    });

    vi.spyOn(Math, 'random').mockReturnValue(0.5); // -> 70 + floor(0.5*30) = 85
    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.isRecording).toBe(true);
    expect(FakeMediaRecorder.instances[0].started).toBe(true);

    let score!: number;
    await act(async () => {
      const attempt = await result.current.stopRecording();
      score = attempt.score;
    });

    expect(score).toBe(85);
    expect(result.current.currentWord).toMatchObject({ attempts: [{ score: 85 }], mastered: true });
    expect(result.current.session!.words[0].mastered).toBe(true);
    expect(result.current.isRecording).toBe(false);
    expect(result.current.isAnalyzing).toBe(false);
    expect(createURLSpy).toHaveBeenCalled(); // replay URL made from the blob
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(h.recordPronunciationAttempt).toHaveBeenCalledWith({ score: 85, language: 'es' });
    expect(result.current.xpEarned).toBe(28);
  });

  it('a weak take (< 80) is not mastered and its issues flow into the learning profile at endSession', async () => {
    const { result } = rendered();
    await act(async () => {
      await result.current.startSession('es', ['perro']);
    });

    await recordOneAttempt(0.1); // -> 70 + floor(0.1*30) = 73, one issue

    expect(result.current.currentWord).toMatchObject({ mastered: false });

    let overall!: number;
    act(() => {
      overall = result.current.endSession().overallScore;
    });
    expect(overall).toBe(73);

    // Fire-and-forget profile update: the issue's expected sound + word.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(h.recordPronunciationIssue).toHaveBeenCalledWith('es', 'expected sound', 'perro');
    expect(h.createPracticeSession).toHaveBeenCalledWith('es', 'pronunciation_focus', []);
    expect(h.endPracticeSession).toHaveBeenCalledWith(
      'practice-1',
      [expect.objectContaining({ item: 'perro', type: 'pronunciation', correct: false })],
    );
    expect(h.recordPronunciationSession).toHaveBeenCalledWith({
      minutes: expect.any(Number),
      language: 'es',
    });
    expect(result.current.session).toBeNull();
  });

  it('endSession averages every attempt across words and clears the session', async () => {
    const { result } = rendered();
    await act(async () => {
      await result.current.startSession('es', ['a', 'b']);
    });

    // Word a: score 85 (r=0.5). Word b: score 73 (r=0.1).
    await recordOneAttempt(0.5);
    act(() => result.current.nextWord());
    await recordOneAttempt(0.1);

    let overall!: number;
    act(() => {
      overall = result.current.endSession().overallScore;
    });
    expect(overall).toBe(79); // (85 + 73) / 2
    expect(result.current.session).toBeNull();
    expect(result.current.currentWord).toBeNull();
  });

  it('ending with no session throws; an empty session scores 0', async () => {
    const { result } = rendered();
    expect(() => result.current.endSession()).toThrow('No active session');

    await act(async () => {
      await result.current.startSession('es', ['x']);
    });
    let overall!: number;
    act(() => {
      overall = result.current.endSession().overallScore;
    });
    expect(overall).toBe(0); // no attempts
  });

  it('playWordSlow currently plays at normal rate (documented placeholder behavior)', async () => {
    const { result } = rendered();
    await act(async () => {
      await result.current.startSession('es', ['manzana']);
    });

    await act(async () => {
      await result.current.playWordSlow();
    });

    expect(h.generateAudio).toHaveBeenCalledWith('manzana', 'es');
    expect(h.playAudio).toHaveBeenCalledWith('audio-bytes');
  });
});
