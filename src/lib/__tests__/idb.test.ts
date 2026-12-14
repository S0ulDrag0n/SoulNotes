// Vitest globals are available - no explicit imports needed
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { openDatabase } from '../idb';

// ---------------------------------------------------------------------------
// The shared open sequence behind all three app databases (vocabulary,
// gamification, learning-profile each used to carry this code inline).
// Small surface, load-bearing for everyone: open-new, re-open-existing
// (upgrade callback NOT re-run), and upgrade creates-then-keeps stores.
// ---------------------------------------------------------------------------

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

describe('openDatabase', () => {
  it('creates stores through the upgrade callback and resolves a usable db', async () => {
    const upgrades: string[] = [];
    const db = await openDatabase('test-app', 1, (d) => {
      upgrades.push('v1');
      d.createObjectStore('things', { keyPath: 'id' });
    });

    expect(upgrades).toEqual(['v1']);
    expect(Array.from(db.objectStoreNames)).toEqual(['things']);

    // The connection actually works.
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('things', 'readwrite');
      tx.objectStore('things').put({ id: 'a' });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });

  it('re-opening at the same version keeps data and skips the upgrade', async () => {
    const first = await openDatabase('test-app', 1, (d) => {
      d.createObjectStore('things', { keyPath: 'id' });
    });
    await new Promise<void>((resolve, reject) => {
      const tx = first.transaction('things', 'readwrite');
      tx.objectStore('things').put({ id: 'kept' });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    first.close();

    let upgradeRan = false;
    const again = await openDatabase('test-app', 1, () => {
      upgradeRan = true;
    });
    expect(upgradeRan).toBe(false);

    const row = await new Promise<unknown>((resolve, reject) => {
      const tx = again.transaction('things', 'readonly');
      const req = tx.objectStore('things').get('kept');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    expect(row).toMatchObject({ id: 'kept' });
    again.close();
  });

  it('bumping the version re-runs the upgrade with existing stores intact', async () => {
    const v1 = await openDatabase('test-app', 1, (d) => {
      d.createObjectStore('things', { keyPath: 'id' });
    });
    v1.close();

    const v2 = await openDatabase('test-app', 2, (d) => {
      if (!d.objectStoreNames.contains('more')) d.createObjectStore('more', { keyPath: 'id' });
    });
    expect(Array.from(v2.objectStoreNames).sort()).toEqual(['more', 'things']);
    v2.close();
  });
});
