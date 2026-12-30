// Vitest globals are available - no explicit imports needed
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { __resetVoiceprintDBForTests, getVoiceprintDB, type StoredVoiceprint } from '../voiceprint-db';

function voice(over: Partial<StoredVoiceprint> = {}): StoredVoiceprint {
  return {
    id: 'v1',
    name: null,
    embedding: [1, 0, 0],
    samples: 1,
    createdAt: '2026-12-30T10:00:00.000Z',
    updatedAt: '2026-12-30T10:00:00.000Z',
    ...over,
  };
}

describe('voiceprint-db', () => {
  beforeEach(() => {
    __resetVoiceprintDBForTests();
    globalThis.indexedDB = new IDBFactory();
  });

  it('stores, updates and deletes voiceprints', async () => {
    const db = await getVoiceprintDB();
    await db.put(voice());
    await db.put(voice({ id: 'v2', name: 'Alice' }));

    const rows = await db.getAll();
    expect(rows.map((row) => row.id).sort()).toEqual(['v1', 'v2']);

    await db.put(voice({ id: 'v1', samples: 3, embedding: [0.9, 0.1, 0] }));
    expect((await db.getAll()).find((row) => row.id === 'v1')).toMatchObject({ samples: 3 });

    await db.delete('v2');
    expect((await db.getAll()).map((row) => row.id)).toEqual(['v1']);
  });
});
