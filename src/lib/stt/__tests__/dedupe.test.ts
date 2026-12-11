// ---------------------------------------------------------------------------
// Transcript echo suppression (dedupe) tests — live-QA regressions
// ---------------------------------------------------------------------------
// The legacy deployed realtime server echoed one finalized segment 4× (live
// jq drill 2026-11-29: duplicates within ~260ms of each other) while a legit
// repeat of the same sentence arrived 6.3s apart with distinct items. These
// tests pin both behaviors — the synthesized `acpp-<n>` item ids from the
// batch adapter ride the same key.
// ---------------------------------------------------------------------------
import { describe, it, expect } from 'vitest';
import {
  createTranscriptDeduper,
  DEFAULT_TRANSCRIPT_ECHO_WINDOW_MS,
} from '../dedupe';

describe('transcript deduper — server-item-id key', () => {
  it('drops a re-delivered final with the same item id', () => {
    const deduper = createTranscriptDeduper();
    const first = { text: '車に乗って帰って行った', isFinal: true, serverItemId: 'item_a' };
    const echo = { ...first };
    expect(deduper.accept(first, 1000)).toBe(true);
    expect(deduper.accept(echo, 1057)).toBe(false);
    expect(deduper.accept(echo, 1198)).toBe(false);
    expect(deduper.accept(echo, 1300)).toBe(false);
  });

  it('drops the same-id echo regardless of a changed text payload', () => {
    const deduper = createTranscriptDeduper();
    expect(deduper.accept({ text: 'hello', isFinal: true, serverItemId: 'item_a' }, 100)).toBe(true);
    expect(deduper.accept({ text: 'hello world', isFinal: true, serverItemId: 'item_a' }, 150)).toBe(false);
  });

  it('keeps legit repeated identical utterances with distinct item ids', () => {
    const deduper = createTranscriptDeduper();
    // Real drill: identical text 6.3s apart, two plays, distinct segments.
    expect(deduper.accept({ text: 'Soul Notes QA Drill.', isFinal: true, serverItemId: 'item_1' }, 1000)).toBe(true);
    expect(deduper.accept({ text: 'Soul Notes QA Drill.', isFinal: true, serverItemId: 'item_2' }, 7300)).toBe(true);
    expect(deduper.accept({ text: 'Soul Notes QA Drill.', isFinal: true, serverItemId: 'item_3' }, 8000)).toBe(true);
  });

  it('treats same-text under a different item id as a distinct utterance (ids are authoritative)', () => {
    const deduper = createTranscriptDeduper();
    expect(deduper.accept({ text: 'yes.', isFinal: true, serverItemId: 'item_a' }, 1000)).toBe(true);
    // Rapid legit repeat with its own server item id: keep it. The card's
    // contract — legit identical utterances carry distinct ids — outweighs
    // the speculative "echo with a re-minted id" shape.
    expect(deduper.accept({ text: 'yes.', isFinal: true, serverItemId: 'item_b' }, 1100)).toBe(true);
  });

  it('tracks ids with FIFO eviction past the cap', () => {
    const deduper = createTranscriptDeduper({ maxTrackedItemIds: 128 });
    for (let i = 0; i < 129; i++) {
      expect(deduper.accept({ text: `seg ${i}`, isFinal: true, serverItemId: `item_${i}` }, i)).toBe(true);
    }
    // The 129th id evicted the oldest, so item_0's echo would now slip through…
    expect(deduper.accept({ text: 'seg 0', isFinal: true, serverItemId: 'item_0' }, 999)).toBe(true);
    // …while recent ids still suppress.
    expect(deduper.accept({ text: 'seg 127', isFinal: true, serverItemId: 'item_127' }, 1000)).toBe(false);
    expect(deduper.accept({ text: 'seg 128', isFinal: true, serverItemId: 'item_128' }, 1000)).toBe(false);
  });
});

describe('transcript deduper — same-text signature fallback (id-less deliveries)', () => {
  it('suppresses an identical final re-delivered inside the echo window', () => {
    const deduper = createTranscriptDeduper();
    expect(deduper.accept({ text: '  hello there  ', isFinal: true }, 1000)).toBe(true);
    expect(deduper.accept({ text: 'hello there', isFinal: true }, 1200)).toBe(false);
    expect(deduper.accept({ text: 'hello there', isFinal: true }, 1999)).toBe(false);
  });

  it('accepts an identical final again after the window lapses', () => {
    const deduper = createTranscriptDeduper();
    expect(deduper.accept({ text: 'hello', isFinal: true }, 1000)).toBe(true);
    // One full second later (default window 1000ms): a fresh utterance.
    expect(deduper.accept({ text: 'hello', isFinal: true }, 1000 + DEFAULT_TRANSCRIPT_ECHO_WINDOW_MS)).toBe(true);
  });

  it('matches the trimmed text (leading/trailing whitespace differences are echoes)', () => {
    const deduper = createTranscriptDeduper();
    expect(deduper.accept({ text: 'note to self', isFinal: true }, 1000)).toBe(true);
    expect(deduper.accept({ text: '   note to self   ', isFinal: true }, 1400)).toBe(false);
    // Internal whitespace differences are distinct signatures (conservative).
    expect(deduper.accept({ text: 'note  to self', isFinal: true }, 1500)).toBe(true);
  });

  it('treats different text inside the window as new utterances', () => {
    const deduper = createTranscriptDeduper();
    expect(deduper.accept({ text: 'one', isFinal: true }, 1000)).toBe(true);
    expect(deduper.accept({ text: 'two', isFinal: true }, 1050)).toBe(true);
  });

  it('remembers a sliding window of signatures and evicts the oldest', () => {
    const deduper = createTranscriptDeduper({ maxTrackedSignatures: 4, signatureWindowMs: 5000 });
    expect(deduper.accept({ text: 'e1', isFinal: true }, 100)).toBe(true);
    expect(deduper.accept({ text: 'e2', isFinal: true }, 110)).toBe(true);
    expect(deduper.accept({ text: 'e3', isFinal: true }, 120)).toBe(true);
    expect(deduper.accept({ text: 'e4', isFinal: true }, 130)).toBe(true);
    expect(deduper.accept({ text: 'e5', isFinal: true }, 140)).toBe(true);
    // e1 was evicted…
    expect(deduper.accept({ text: 'e1', isFinal: true }, 150)).toBe(true);
    // …but e5 survived.
    expect(deduper.accept({ text: 'e5', isFinal: true }, 160)).toBe(false);
  });
});

describe('transcript deduper — pass-through and lifecycle', () => {
  it('never suppresses streaming partials', () => {
    const deduper = createTranscriptDeduper();
    expect(deduper.accept({ text: 'par', isFinal: false, serverItemId: 'item_a' }, 100)).toBe(true);
    expect(deduper.accept({ text: 'par', isFinal: false, serverItemId: 'item_a' }, 100)).toBe(true);
    expect(deduper.accept({ text: 'par', isFinal: false }, 100)).toBe(true);
  });

  it('treats blank text as a new utterance (append path filters it anyway)', () => {
    const deduper = createTranscriptDeduper({ signatureWindowMs: 10_000 });
    expect(deduper.accept({ text: '   ', isFinal: true }, 100)).toBe(true);
    expect(deduper.accept({ text: '   ', isFinal: true }, 110)).toBe(true);
  });

  it('reset clears both id history and signatures', () => {
    const deduper = createTranscriptDeduper();
    expect(deduper.accept({ text: 'same', isFinal: true, serverItemId: 'item_a' }, 100)).toBe(true);
    deduper.reset();
    // Fresh wire session: the same id minted by the new session is legit.
    expect(deduper.accept({ text: 'same', isFinal: true, serverItemId: 'item_a' }, 200)).toBe(true);
    expect(deduper.accept({ text: 'again', isFinal: true }, 200)).toBe(true);
    expect(deduper.accept({ text: 'again', isFinal: true }, 210)).toBe(false);
  });
});
