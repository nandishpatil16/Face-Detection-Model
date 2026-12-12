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

// Face descriptors of an attendance session, kept on this device until the teacher confirms it.
// After confirmation, the faces the teacher verified become extra references for those students
// (see learnFromSession), so recognition adapts to how each student looks in real class photos.
type StoredFace = { box: { x: number; y: number; w: number; h: number }; descriptor: Float32Array; quality: number };
const FACES_MAX_AGE = 14 * 24 * 60 * 60 * 1000;

export async function saveSessionFaces(sessionId: string, faces: { box: StoredFace["box"]; descriptor: number[]; quality: number }[]) {
  try {
    const data: StoredFace[] = faces.map((f) => ({ box: f.box, descriptor: Float32Array.from(f.descriptor), quality: f.quality }));
    await run("readwrite", (s) => s.put({ at: Date.now(), faces: data }, `faces:${sessionId}`));
  } catch { /* storage unavailable: learning is skipped */ }
}

export async function loadSessionFaces(sessionId: string): Promise<{ box: StoredFace["box"]; descriptor: number[]; quality: number }[] | null> {
  try {
    const v = (await run("readonly", (s) => s.get(`faces:${sessionId}`))) as { at: number; faces: StoredFace[] } | undefined;
    if (!v || Date.now() - v.at > FACES_MAX_AGE) return null;
    return v.faces.map((f) => ({ box: f.box, descriptor: Array.from(f.descriptor), quality: f.quality }));
  } catch { return null; }
}

export async function clearSessionFaces(sessionId: string) {
  try { await run("readwrite", (s) => s.delete(`faces:${sessionId}`)); } catch { /* ignore */ }
}
