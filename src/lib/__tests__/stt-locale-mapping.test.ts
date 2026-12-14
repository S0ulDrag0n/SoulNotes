// ---------------------------------------------------------------------------
// toSttLocale — conversation practice language → audio.cpp STT prompt code
// ---------------------------------------------------------------------------
// Every accepted/rejected value here was measured probe-by-probe against the
// live nemotron_asr server with `node scripts/stt-live-smoke.mjs --direct`
// on 2026-12-14. The failure mode for a wrong shape is SILENT: HTTP 200 with
// an empty transcript — the capture panel stays blank and nothing errors —
// so this table is the only net keeping the two code shapes apart.
// ---------------------------------------------------------------------------
import { describe, expect, it } from 'vitest';
import { toSttLocale } from '../constants';

describe('toSttLocale', () => {
  // Measured PASS on the live server with matching speech.
  it.each([
    ['en', 'en'],
    ['es', 'es'], // bare Spanish passes; es-ES measures DEAD
    ['it', 'it'],
    ['fr', 'fr-FR'], // bare fr measures DEAD
    ['pt', 'pt-BR'], // measured PASS with Portuguese speech
    ['zh', 'zh-CN'], // bare zh measures DEAD (the capture dropdown bug all over again)
    ['de', 'de-DE'], // BOTH de and de-DE measure dead on this server build —
    // the mapping keeps the intent documented and is the
    // right answer the moment the server table is upgraded
    ['ja', 'ja-JP'],
    ['ko', 'ko-KR'],
    ['ar', 'ar-SA'],
  ])('%s → %s', (code, expected) => {
    expect(toSttLocale(code)).toBe(expected);
  });

  it('passes through already-regional codes', () => {
    expect(toSttLocale('zh-TW')).toBe('zh-TW');
    expect(toSttLocale('en-GB')).toBe('en-GB');
  });

  it('is case-insensitive', () => {
    expect(toSttLocale('ZH')).toBe('zh-CN');
    expect(toSttLocale('Fr')).toBe('fr-FR');
  });

  it('falls back to server auto-detect (empty) for unknown codes', () => {
    // An unknown pin would silently kill the mic; '' lets the server guess.
    expect(toSttLocale('xx')).toBe('');
    expect(toSttLocale('')).toBe('');
  });
});
