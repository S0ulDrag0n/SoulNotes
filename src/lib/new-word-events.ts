/**
 * New-word event funnel (2026-12-14 audit).
 *
 * `addNewWordXP` existed in useGamification but NO production code ever
 * called it, so the words_100/500/1000 achievements and
 * userProgress.totalWordsLearned could never move. Vocabulary adds happen
 * inside useVocabulary (per-page hook instances), while the XP/achievement
 * engine lives in useGamification — this emitter is the seam between them.
 *
 * Several useGamification instances can be mounted at once (each page/panel
 * has its own), so listeners CLAIM events: the first listener that returns
 * true consumes the event and the award fires exactly once app-wide.
 */

export type NewWordListener = (language: string) => boolean;

const listeners = new Set<NewWordListener>();

export function subscribeNewWord(listener: NewWordListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function announceNewWord(language: string): void {
  for (const listener of Array.from(listeners)) {
    try {
      if (listener(language)) return; // claimed
    } catch (error) {
      console.error('New-word listener failed:', error);
    }
  }
}
