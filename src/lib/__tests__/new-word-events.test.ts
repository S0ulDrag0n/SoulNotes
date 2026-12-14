// Vitest globals are available - no explicit imports needed
import { subscribeNewWord, announceNewWord } from '../new-word-events';

describe('new-word-events', () => {
  it('delivers an event to a subscriber with the language', () => {
    const seen: string[] = [];
    const unsubscribe = subscribeNewWord((language) => {
      seen.push(language);
      return true;
    });

    announceNewWord('es');
    unsubscribe();

    expect(seen).toEqual(['es']);
  });

  it('lets the FIRST claimer consume the event (award fires once across mounted hooks)', () => {
    const first: string[] = [];
    const second: string[] = [];

    const unsubscribeFirst = subscribeNewWord((language) => {
      first.push(language);
      return true; // claimed
    });
    const unsubscribeSecond = subscribeNewWord((language) => {
      second.push(language);
      return true;
    });

    announceNewWord('fr');

    expect(first).toEqual(['fr']);
    expect(second).toEqual([]);

    unsubscribeFirst();
    unsubscribeSecond();
  });

  it('falls through to the next listener when an earlier one declines', () => {
    const declined = subscribeNewWord(() => false);
    const claimed: string[] = [];
    const taker = subscribeNewWord((language) => {
      claimed.push(language);
      return true;
    });

    announceNewWord('de');

    expect(claimed).toEqual(['de']);

    declined();
    taker();
  });

  it('a throwing listener neither breaks delivery nor consumes the event', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const bomb = subscribeNewWord(() => {
      throw new Error('listener exploded');
    });
    const claimed: string[] = [];
    const taker = subscribeNewWord((language) => {
      claimed.push(language);
      return true;
    });

    announceNewWord('it');

    expect(claimed).toEqual(['it']);
    expect(spy).toHaveBeenCalled();

    bomb();
    taker();
    spy.mockRestore();
  });

  it('stops delivering after unsubscribe', () => {
    const seen: string[] = [];
    const unsubscribe = subscribeNewWord((language) => {
      seen.push(language);
      return true;
    });

    unsubscribe();
    announceNewWord('ko');

    expect(seen).toEqual([]);
  });
});
