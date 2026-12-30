/** Just enough of IndexedDB to run tracks.ts under node. */
export function createFakeIndexedDb() {
  const storeMap = new Map<string, unknown>();

  const makeReq = () => {
    const req: {
      result?: unknown;
      error?: unknown;
      onsuccess: null | (() => void);
      onerror: null | (() => void);
    } = {
      onsuccess: null,
      onerror: null,
    };
    return req;
  };

  const fakeDb = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => ({ createIndex: () => {} }),
    close: () => {},
    transaction: (_name: string, _mode: string) => {
      const tx: {
        oncomplete: null | (() => void);
        onerror: null | (() => void);
        onabort: null | (() => void);
        error?: unknown;
        objectStore: () => unknown;
      } = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        objectStore: () => ({
          getAll: () => {
            const req = makeReq();
            queueMicrotask(() => {
              req.result = Array.from(storeMap.values());
              req.onsuccess?.();
            });
            return req;
          },
          put: (rec: { id: string }) => {
            storeMap.set(rec.id, rec);
          },
          delete: (id: string) => {
            storeMap.delete(id);
          },
        }),
      };
      queueMicrotask(() => {
        tx.oncomplete?.();
      });
      return tx;
    },
  };

  return {
    storeMap,
    indexedDB: {
      open: () => {
        const req: {
          result?: unknown;
          onsuccess: null | (() => void);
          onerror: null | (() => void);
          onupgradeneeded: null | (() => void);
          onblocked: null | (() => void);
        } = {
          onsuccess: null,
          onerror: null,
          onupgradeneeded: null,
          onblocked: null,
        };
        queueMicrotask(() => {
          req.result = fakeDb;
          req.onsuccess?.();
        });
        return req;
      },
    },
  };
}
