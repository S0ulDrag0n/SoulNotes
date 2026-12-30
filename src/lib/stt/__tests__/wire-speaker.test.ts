// Vitest globals are available - no explicit imports needed
import { parseOpenAIRealtimeMessage } from '../wire';

const COMPLETED = 'conversation.item.input_audio_transcription.completed';

describe('wire speaker tag', () => {
  it('carries a well-formed speaker tag on a final', () => {
    const decoded = parseOpenAIRealtimeMessage(
      JSON.stringify({
        type: COMPLETED,
        item_id: 'acpp-1',
        transcript: 'hello',
        speaker: { id: 'voice-1', score: 0.91, uncertain: false },
      }),
    );
    expect(decoded?.transcript).toMatchObject({
      text: 'hello',
      isFinal: true,
      serverItemId: 'acpp-1',
      speaker: { id: 'voice-1', score: 0.91, uncertain: false },
    });
  });

  it('treats a malformed speaker tag as absent', () => {
    const decode = (speaker: unknown) =>
      parseOpenAIRealtimeMessage(JSON.stringify({ type: COMPLETED, transcript: 'x', speaker }))
        ?.transcript?.speaker;

    expect(decode(undefined)).toBeUndefined();
    expect(decode({ id: '', score: 0.9 })).toBeUndefined();
    expect(decode({ id: 'v1', score: 'high' })).toBeUndefined();
    expect(decode('voice-1')).toBeUndefined();
    expect(decode({ id: 'v1', score: 0.7, uncertain: true })).toEqual({ id: 'v1', score: 0.7, uncertain: true });
  });
});
