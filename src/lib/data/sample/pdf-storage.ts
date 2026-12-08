const STORED_PDF_PREFIX = "stored-pdf://";
const DB_NAME = "inwitness-phase1a-pdfs";
const DB_VERSION = 1;
const STORE_NAME = "documents";

/**
 * Shared in-memory cache of frozen uploaded PDFs. Keeps synchronous/fast access
 * in tests (jsdom/Node where IndexedDB is absent) and within the same browser tab,
 * while IndexedDB persists bytes across reloads and across tabs in real browsers.
 */
const memoryPdfStore = new Map<string, Uint8Array>();

export function isStoredPdfUrl(pdfUrl: string): boolean {
  return pdfUrl.startsWith(STORED_PDF_PREFIX);
}

function openPdfDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPut(key: string, bytes: Uint8Array): Promise<void> {
  const db = await openPdfDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.put(new Uint8Array(bytes), key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

async function idbGet(key: string): Promise<Uint8Array | null> {
  const db = await openPdfDb();
  if (!db) return null;
  return new Promise<Uint8Array | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        const result = req.result;
        db.close();
        if (result instanceof Uint8Array) {
          resolve(new Uint8Array(result));
        } else if (result instanceof ArrayBuffer) {
          resolve(new Uint8Array(result));
        } else {
          resolve(null);
        }
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

async function idbClear(): Promise<void> {
  const db = await openPdfDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

/**
 * Persists frozen PDF bytes behind the sample repository seam and returns a
 * stable `stored-pdf://<id>` reference that survives reloads and new tabs.
 */
export async function saveStoredPdfBytes(
  id: string,
  bytes: Uint8Array,
  persist: boolean
): Promise<string> {
  const pdfUrl = `${STORED_PDF_PREFIX}${id}`;
  const cleanCopy = new Uint8Array(bytes);
  memoryPdfStore.set(pdfUrl, cleanCopy);
  if (persist) {
    await idbPut(pdfUrl, cleanCopy);
  }
  return pdfUrl;
}

/**
 * Loads PDF bytes for either a persisted upload (`stored-pdf://...`) or a
 * bundled static sample PDF (`/samples/...`). Returns null if missing/unreadable.
 */
export async function loadStoredPdfBytes(
  pdfUrl: string
): Promise<Uint8Array | null> {
  if (isStoredPdfUrl(pdfUrl)) {
    const cached = memoryPdfStore.get(pdfUrl);
    if (cached) {
      return new Uint8Array(cached);
    }
    const fromDb = await idbGet(pdfUrl);
    if (fromDb) {
      memoryPdfStore.set(pdfUrl, new Uint8Array(fromDb));
      return fromDb;
    }
    return null;
  }

  if (typeof fetch !== "function") {
    return null;
  }

  try {
    const response = await fetch(pdfUrl);
    if (!response.ok) {
      return null;
    }
    return new Uint8Array(await response.arrayBuffer());
  } catch {
    return null;
  }
}

export async function clearStoredPdfBytes(persist: boolean): Promise<void> {
  memoryPdfStore.clear();
  if (persist) {
    await idbClear();
  }
}
