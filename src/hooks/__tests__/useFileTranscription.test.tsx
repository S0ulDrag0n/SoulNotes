// Vitest globals are available - no explicit imports needed
import { renderHook, act } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  isSupported: vi.fn(() => true),
  decode: vi.fn(async () => new Int16Array(100)),
  chunks: vi.fn(),
}));

vi.mock('@/lib/stt/file-transcription', () => ({
  isSupportedAudioFile: mocks.isSupported,
  MAX_FILE_BYTES: 100 * 1024 * 1024,
  FILE_SAMPLE_RATE: 16000,
  decodeAudioFileToPcm16: mocks.decode,
  transcribePcm16Chunks: mocks.chunks,
}));

// eslint-disable-next-line import/first
import { useFileTranscription } from '../useFileTranscription';

const opts = { baseUrl: 'http://audio.test:10109', model: 'm', language: 'en' };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isSupported.mockReturnValue(true);
  mocks.decode.mockResolvedValue(new Int16Array(100));
});

describe('useFileTranscription', () => {
  it('decodes, transcribes chunks, and returns source-tagged messages', async () => {
    mocks.chunks.mockImplementation(async (_pcm, options) => {
      options.onProgress?.(1, 2);
      return [
        { text: ' first line ', startSeconds: 0 },
        { text: 'second line', startSeconds: 25 },
      ];
    });
    const { result } = renderHook(() => useFileTranscription());

    let messages: Awaited<ReturnType<typeof result.current.transcribe>> = null;
    await act(async () => {
      messages = await result.current.transcribe(
        new File(['x'], 'meeting.mp3', { type: 'audio/mpeg' }),
        opts,
      );
    });

    expect(mocks.decode).toHaveBeenCalledTimes(1);
    expect(mocks.chunks).toHaveBeenCalledWith(
      expect.any(Int16Array),
      expect.objectContaining({ baseUrl: opts.baseUrl, model: opts.model, language: 'en' }),
    );
    expect(messages).toHaveLength(2);
    expect(messages![0].text).toBe('first line');
    expect(messages![0].source).toBe('file');
    expect(messages![1].timestamp.getTime()).toBeGreaterThan(messages![0].timestamp.getTime());
    expect(result.current.isTranscribing).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.progress).toBeNull();
  });

  it('imports a VTT/SRT transcript without decoding or calling STT', async () => {
    const { result } = renderHook(() => useFileTranscription());
    const file = new File(
      ['WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nAda: Hello there\n'],
      'call.vtt',
      { type: 'text/vtt' },
    );

    let messages: Awaited<ReturnType<typeof result.current.transcribe>> = null;
    await act(async () => {
      messages = await result.current.transcribe(file, opts);
    });

    expect(mocks.decode).not.toHaveBeenCalled();
    expect(mocks.chunks).not.toHaveBeenCalled();
    expect(messages).toHaveLength(1);
    expect(messages![0]).toMatchObject({
      text: 'Hello there',
      source: 'file',
      speakerName: 'Ada',
    });

    const empty = new File(['not a subtitle'], 'empty.srt', { type: 'application/x-subrip' });
    await act(async () => {
      messages = await result.current.transcribe(empty, opts);
    });
    expect(messages).toBeNull();
    expect(result.current.error).toMatch(/No transcript cues/i);
  });

  it('surfaces unsupported files and empty transcripts via error state', async () => {
    const { result } = renderHook(() => useFileTranscription());
    mocks.isSupported.mockReturnValue(false);
    let messages: unknown = 'unset';
    await act(async () => {
      messages = await result.current.transcribe(
        new File(['x'], 'notes.pdf', { type: 'application/pdf' }),
        opts,
      );
    });
    expect(messages).toBeNull();
    expect(result.current.error).toMatch(/Unsupported file type/i);

    mocks.isSupported.mockReturnValue(true);
    mocks.chunks.mockResolvedValue([{ text: '   ', startSeconds: 0 }]);
    await act(async () => {
      messages = await result.current.transcribe(
        new File(['x'], 'silence.wav', { type: 'audio/wav' }),
        opts,
      );
    });
    expect(messages).toBeNull();
    expect(result.current.error).toMatch(/No speech/i);

    act(() => result.current.clearError());
    expect(result.current.error).toBeNull();
  });
});
