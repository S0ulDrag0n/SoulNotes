// Vitest globals are available - no explicit imports needed
import {
  __resetLanguageSeedForTests,
  isLanguageSeedLocked,
  lockLanguageSeed,
} from '../language-seed';

beforeEach(() => {
  __resetLanguageSeedForTests();
});

describe('language seed lock', () => {
  it('starts unlocked and stays locked once a session is restored', () => {
    expect(isLanguageSeedLocked()).toBe(false);
    lockLanguageSeed();
    expect(isLanguageSeedLocked()).toBe(true);
    lockLanguageSeed();
    expect(isLanguageSeedLocked()).toBe(true);
  });

  it('can be reset for tests', () => {
    lockLanguageSeed();
    __resetLanguageSeedForTests();
    expect(isLanguageSeedLocked()).toBe(false);
  });
});
