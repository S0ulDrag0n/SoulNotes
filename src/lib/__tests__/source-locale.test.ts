/**
 * Guards for the Source-Language locale seam (2026-12-13 incident).
 *
 * The Capture dropdown used to feed `zh-simplified`/`zh-traditional` into
 * the store-locale expansion and the capture hook. The audio.cpp server
 * rejects both with 500 "unsupported language prompt" (measured live), and
 * a config-seeded raw `zh-CN` matched NO <option>, so the dropdown displayed
 * "English" while capture streamed with zh-CN — the user could not see OR
 * fix the mismatch. Now the store keeps (zh, variant), the dropdown speaks
 * server locales (zh-CN/zh-TW), and toSourceLocale/fromSourceLocale are the
 * only translators between the two worlds.
 */
import { describe, it, expect } from 'vitest';
import { toSourceLocale, fromSourceLocale, toTargetForm, selectionTranslationPair, CHINESE_VARIANTS } from '../constants';

describe('toSourceLocale (store → wire)', () => {
  it('maps Chinese to the locales the STT server accepts', () => {
    expect(toSourceLocale('zh', CHINESE_VARIANTS.SIMPLIFIED)).toBe('zh-CN');
    expect(toSourceLocale('zh', CHINESE_VARIANTS.TRADITIONAL)).toBe('zh-TW');
  });

  it('passes non-Chinese codes through untouched', () => {
    for (const lang of ['en', 'es', 'fr', 'de', 'it', 'pt', 'ja', 'ko', 'ar']) {
      expect(toSourceLocale(lang, CHINESE_VARIANTS.SIMPLIFIED)).toBe(lang);
    }
  });

  it('never emits the server-rejected internal forms on the wire', () => {
    // The exact regression: these strings must never reach the STT server.
    const storeLanguages = ['zh', 'en', 'es', 'fr', 'de', 'it', 'pt', 'ja', 'ko', 'ar'];
    for (const lang of storeLanguages) {
      for (const variant of Object.values(CHINESE_VARIANTS)) {
        const wire = toSourceLocale(lang, variant);
        expect(wire).not.toMatch(/simplified|traditional/i);
        expect(wire).not.toBe('zh'); // bare 'zh' is a 500 on the server
      }
    }
  });
});

describe('fromSourceLocale (config/env → store)', () => {
  it('normalizes Chinese locales to the (zh, variant) pair', () => {
    expect(fromSourceLocale('zh-CN')).toEqual({ language: 'zh', chineseVariant: 'simplified' });
    expect(fromSourceLocale('zh-SG')).toEqual({ language: 'zh', chineseVariant: 'simplified' });
    expect(fromSourceLocale('zh-Hans')).toEqual({ language: 'zh', chineseVariant: 'simplified' });
    expect(fromSourceLocale('zh-TW')).toEqual({ language: 'zh', chineseVariant: 'traditional' });
    expect(fromSourceLocale('zh-HK')).toEqual({ language: 'zh', chineseVariant: 'traditional' });
    expect(fromSourceLocale('zh-Hant')).toEqual({ language: 'zh', chineseVariant: 'traditional' });
  });

  it('handles bare zh and non-Chinese codes without a variant change', () => {
    expect(fromSourceLocale('zh')).toEqual({ language: 'zh' });
    expect(fromSourceLocale('en')).toEqual({ language: 'en' });
    expect(fromSourceLocale('  ja ')).toEqual({ language: 'ja' });
  });

  it('round-trips: config locale → store → wire is the canonical locale', () => {
    const seed = fromSourceLocale('zh-CN');
    expect(toSourceLocale(seed.language, seed.chineseVariant ?? '')).toBe('zh-CN');
    const seedTw = fromSourceLocale('zh-TW');
    expect(toSourceLocale(seedTw.language, seedTw.chineseVariant ?? '')).toBe('zh-TW');
  });
});

describe('toTargetForm (capture locale → translation-target form)', () => {
  // page.tsx compares capture language vs translation target to decide
  // whether there is anything to translate. Raw comparison treated
  // 'zh-CN' vs 'zh-simplified' as different and fired a pointless
  // Chinese→Chinese LLM request (2026-12-13).
  it('maps Chinese locales onto the Translation panel target codes', () => {
    expect(toTargetForm('zh-CN')).toBe('zh-simplified');
    expect(toTargetForm('zh-TW')).toBe('zh-traditional');
  });

  it('passes every other code through so same-language comparison works', () => {
    for (const lang of ['en', 'es', 'fr', 'de', 'it', 'pt', 'ja', 'ko', 'ar']) {
      expect(toTargetForm(lang)).toBe(lang);
    }
  });

  it('same-language pairs compare EQUAL after normalization', () => {
    // Capture locale | Translation panel target → must be "no translation".
    expect(toSourceLocale('zh', CHINESE_VARIANTS.SIMPLIFIED)).toBe('zh-CN');
    expect(toTargetForm(toSourceLocale('zh', CHINESE_VARIANTS.SIMPLIFIED))).toBe('zh-simplified');
    expect(toTargetForm(toSourceLocale('zh', CHINESE_VARIANTS.TRADITIONAL))).toBe('zh-traditional');
    expect(toTargetForm(toSourceLocale('en', ''))).toBe('en');
    // And a real pair still compares DIFFERENT:
    expect(toTargetForm('zh-CN')).not.toBe('en');
    expect(toTargetForm('en')).not.toBe('zh-simplified');
  });
});

describe('selectionTranslationPair (select-text popup direction)', () => {
  // The Translation panel shows text ALREADY in the target language, so
  // selecting it must translate the other way (the bug this pins: Spanish
  // selections were sent through a "from English to Spanish" prompt and
  // came back as Spanish echoes).
  it('keeps the direction for transcript/conversation selections', () => {
    expect(selectionTranslationPair('transcript', 'en', 'es')).toEqual({ from: 'en', to: 'es' });
    expect(selectionTranslationPair('conversation', 'en', 'es')).toEqual({ from: 'en', to: 'es' });
  });

  it('flips the direction for translation-panel selections', () => {
    expect(selectionTranslationPair('translation', 'en', 'es')).toEqual({ from: 'es', to: 'en' });
    expect(selectionTranslationPair('translation', 'zh-CN', 'en')).toEqual({ from: 'en', to: 'zh-CN' });
  });
});
