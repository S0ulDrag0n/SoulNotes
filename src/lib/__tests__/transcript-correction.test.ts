// Vitest globals are available - no explicit imports needed
import {
  applyTranscriptCorrections,
  buildTranscriptCorrectionPrompt,
  parseTranscriptCorrectionResponse,
  sanitizeCorrectionLines,
} from '../transcript-correction';

const lines = [
  { id: 'm1', text: 'i went too the store' },
  { id: 'm2', text: 'All good.' },
];

describe('transcript-correction helpers', () => {
  it('sanitizes input lines, dropping malformed and duplicate entries', () => {
    expect(
      sanitizeCorrectionLines([
        { id: ' m1 ', text: ' hello ' },
        { id: 'm1', text: 'duplicate' },
        { id: '', text: 'no id' },
        { id: 'm2', text: '   ' },
        null,
        { id: 3, text: 'bad id' },
      ]),
    ).toEqual([{ id: 'm1', text: 'hello' }]);
    expect(sanitizeCorrectionLines('nope')).toEqual([]);
  });

  it('builds a conservative JSON-only prompt with the language label and lines', () => {
    const prompt = buildTranscriptCorrectionPrompt(lines, 'zh-CN');
    expect(prompt).toContain('Simplified Chinese');
    expect(prompt).toContain('"corrections"');
    expect(prompt).toContain('i went too the store');
    expect(prompt).toContain('Do not summarize');
    expect(prompt).toContain('Never change the id');
  });

  it('parses valid JSON, tolerates fences/prose, and drops invalid or unchanged edits', () => {
    const reply = '```json\n' + JSON.stringify({
      corrections: [
        { id: 'm1', text: 'I went to the store.' },
        { id: 'm1', text: 'I went to the store!' },
        { id: 'm2', text: 'All good.' },
        { id: 'unknown', text: 'Nope' },
        { id: 'm2', text: '   ' },
      ],
    }) + '\n```';
    expect(parseTranscriptCorrectionResponse(reply, lines)).toEqual([
      { id: 'm1', original: 'i went too the store', corrected: 'I went to the store.' },
    ]);

    expect(
      parseTranscriptCorrectionResponse('Sure! {"corrections":[{"id":"m1","corrected":"I went to the store."}]}', lines),
    ).toEqual([
      { id: 'm1', original: 'i went too the store', corrected: 'I went to the store.' },
    ]);
    expect(parseTranscriptCorrectionResponse('not json', lines)).toEqual([]);
    expect(parseTranscriptCorrectionResponse('{"corrections":"x"}', lines)).toEqual([]);
  });

  it('applies corrections by message id and returns the same array when nothing changes', () => {
    const messages = [
      { id: 'm1', text: 'i went too the store', timestamp: new Date(), speakerName: 'Ada' },
      { id: 'm2', text: 'All good.', timestamp: new Date() },
    ];
    const next = applyTranscriptCorrections(messages, [
      { id: 'm1', original: 'i went too the store', corrected: 'I went to the store.' },
    ]);
    expect(next).not.toBe(messages);
    expect(next[0]).toMatchObject({ text: 'I went to the store.', speakerName: 'Ada' });
    expect(next[1]).toBe(messages[1]);
    expect(applyTranscriptCorrections(messages, [])).toBe(messages);
  });
});
