// ---------------------------------------------------------------------------
// Shared IndexedDB open sequence. The three DB modules (vocabulary,
// gamification, learning-profile) each carried a byte-identical Promise
// wrapper around indexedDB.open (2026-12-14 DRY pass) — a fourth DB would
// have copy-pasted it again. Behavior is exactly what it was: onerror
// rejects with the request error, onupgradeneeded hands the connection to
// the module's own store-creation callback, onsuccess resolves with the db.
// ---------------------------------------------------------------------------

export function openDatabase(
  name: string,
  version: number,
  upgrade: (db: IDBDatabase) => void
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, version);

    request.onerror = () => reject(request.error);

    request.onupgradeneeded = (event) => {
      upgrade((event.target as IDBOpenDBRequest).result);
    };

    request.onsuccess = (event) => {
      resolve((event.target as IDBOpenDBRequest).result);
    };
  });
}
