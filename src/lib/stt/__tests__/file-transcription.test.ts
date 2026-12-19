// Vitest globals are available - no explicit imports needed
import {
  audioBufferToPcm16,
  decodeAudioFileToPcm16,
  isSupportedAudioFile,
  segmentPcm16,
  transcribePcm16Chunks,
} from '../file-transcription';
import { setTranscriptTransport, type SttBatchRequest } from '../transport';
import { __resetSttRequestQueueForTests } from '../request-queue';

function pcmOf(values: number[]): Int16Array {
  return Int16Array.from(values);
}

describe('file transcription helpers', () => {
  afterEach(() => {
    setTranscriptTransport(null);
    __resetSttRequestQueueForTests();
  });

  it('accepts audio/video MIME types and known extensions', () => {
    expect(isSupportedAudioFile({ name: 'meeting.m4a', type: '' })).toBe(true);
    expect(isSupportedAudioFile({ name: 'clip.MP4', type: '' })).toBe(true);
    expect(isSupportedAudioFile({ name: 'x', type: 'audio/wav' })).toBe(true);
    expect(isSupportedAudioFile({ name: 'x', type: 'video/webm' })).toBe(true);
    expect(isSupportedAudioFile({ name: 'notes.pdf', type: 'application/pdf' })).toBe(false);
    expect(isSupportedAudioFile({ name: 'photo.png', type: 'image/png' })).toBe(false);
  });

  it('rejects audio longer than the 30-minute cap after decoding', async () => {
    const fake = {
      sampleRate: 16000,
      numberOfChannels: 1,
      length: 30 * 60 * 16000 + 1,
      getChannelData: () => new Float32Array(0),
    };
    await expect(
      decodeAudioFileToPcm16(new Blob(['x']), async () => fake),
    ).rejects.toThrow(/too long/i);
  });

  it('mixes stereo to mono and resamples to 16kHz PCM16', () => {
    const left = new Float32Array(4800).fill(0.5);
    const right = new Float32Array(4800).fill(-0.5);
    const buffer = {
      sampleRate: 48000,
      numberOfChannels: 2,
      length: 4800,
      getChannelData: (channel: number) => (channel === 0 ? left : right),
    };
    const pcm = audioBufferToPcm16(buffer, 16000);
    expect(pcm.length).toBe(1600);
    expect(pcm.every((v) => v === 0)).toBe(true);
  });

  it('keeps short audio as a single segment and splits long audio at a quiet pause', () => {
    expect(segmentPcm16(new Int16Array(0))).toEqual([]);
    const short = pcmOf(Array.from({ length: 1600 }, () => 1000));
    const one = segmentPcm16(short, 16000);
    expect(one).toHaveLength(1);
    expect(one[0].startSeconds).toBe(0);
    expect(one[0].pcm).toHaveLength(1600);

    // 3s @ 1kHz; loud everywhere except a quiet pause around 1.7s–1.9s.
    const long = new Int16Array(3000).fill(5000);
    for (let i = 1700; i < 1900; i++) long[i] = 0;
    const chunks = segmentPcm16(long, 1000, 2, 1, 0.5);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    const firstEnd = chunks[0].pcm.length;
    expect(firstEnd).toBeGreaterThanOrEqual(1690);
    expect(firstEnd).toBeLessThanOrEqual(1900);
    expect(chunks[0].pcm.length + chunks[1].pcm.length).toBe(3000);
    expect(chunks[1].startSeconds).toBeCloseTo(firstEnd / 1000, 5);
  });

  it('transcribes chunks through the batch transport with progress', async () => {
    const calls: SttBatchRequest[] = [];
    setTranscriptTransport(async (req) => {
      calls.push(req);
      return new Response(JSON.stringify({ text: ` part ${calls.length} ` }), { status: 200 });
    });

    const pcm = new Int16Array(1600).fill(1000);
    const progress: Array<[number, number]> = [];
    const chunks = await transcribePcm16Chunks(pcm, {
      baseUrl: 'http://audio.test:10109',
      model: 'nemotron-asr-stream',
      language: 'zh',
      chunkSeconds: 0.05,
      onProgress: (done, total) => progress.push([done, total]),
    });

    expect(calls).toHaveLength(2);
    expect(calls[0].language).toBe('zh-CN');
    expect(calls[0].model).toBe('nemotron-asr-stream');
    expect(calls[0].wav.type).toBe('audio/wav');
    expect(calls[0].wav.size).toBeGreaterThan(44);
    expect(chunks.map((c) => c.text)).toEqual(['part 1', 'part 2']);
    expect(chunks[1].startSeconds).toBeGreaterThan(0);
    expect(progress).toEqual([[1, 2], [2, 2]]);
  });

  it('retries once without language on a language-rejection 500', async () => {
    const languages: Array<string | undefined> = [];
    setTranscriptTransport(async (req) => {
      languages.push(req.language);
      if (req.language) {
        return new Response('unsupported language prompt', { status: 500 });
      }
      return new Response(JSON.stringify({ text: 'auto detected' }), { status: 200 });
    });

    const chunks = await transcribePcm16Chunks(new Int16Array(1600).fill(500), {
      baseUrl: 'http://audio.test:10109',
      model: 'm',
      language: 'xx-YY',
    });
    expect(languages).toEqual(['xx-YY', undefined]);
    expect(chunks[0].text).toBe('auto detected');
  });

  it('surfaces busy and auth errors clearly', async () => {
    setTranscriptTransport(async () =>
      new Response(JSON.stringify({ error: { code: 'server_busy' } }), { status: 503 }),
    );
    await expect(
      transcribePcm16Chunks(new Int16Array(1600).fill(500), {
        baseUrl: 'http://audio.test:10109',
        model: 'm',
      }),
    ).rejects.toThrow(/busy/i);

    setTranscriptTransport(async () => new Response('nope', { status: 401 }));
    await expect(
      transcribePcm16Chunks(new Int16Array(1600).fill(500), {
        baseUrl: 'http://audio.test:10109',
        model: 'm',
      }),
    ).rejects.toThrow(/AUTH_REQUIRED/);
  });
});
