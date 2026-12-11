// Keeps the class photo on the phone (IndexedDB) from the moment it is taken until attendance
// is created, so a page reload — Android closing the tab in the background, or the app updating
// itself — never loses it.
const DB = "rollcall";
const STORE = "pending";
const KEY = "class-photo";
const MAX_AGE = 6 * 60 * 60 * 1000; // a photo older than 6 hours is not offered back

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = fn(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally { db.close(); }
}

type Saved = { blob: Blob; name: string; type: string; at: number };

export async function savePendingPhoto(file: File) {
  try {
    // Store the bytes themselves (a File handle from the camera may not survive a reload).
    const blob = new Blob([await file.arrayBuffer()], { type: file.type || "image/jpeg" });
    await run("readwrite", (s) => s.put({ blob, name: file.name, type: blob.type, at: Date.now() } satisfies Saved, KEY));
  } catch { /* private mode or storage full: the photo still works, it just isn't kept */ }
}

export async function loadPendingPhoto(): Promise<File | null> {
  try {
    const v = (await run("readonly", (s) => s.get(KEY))) as Saved | undefined;
    if (!v || !v.blob?.size || Date.now() - v.at > MAX_AGE) return null;
    return new File([v.blob], v.name || "class-photo.jpg", { type: v.type || "image/jpeg" });
  } catch { return null; }
}

export async function clearPendingPhoto() {
  try { await run("readwrite", (s) => s.delete(KEY)); } catch { /* ignore */ }
}
