// Page-side face engine API. All heavy work (model download, decoding, tiled SCRFD-10G detection
// and ArcFace R50 embedding, see face-pipeline.ts) runs in a background worker (face-worker.ts), so the page stays smooth.
// Import this module dynamically from event handlers only — never at SSR module scope.
import type { Box } from "./matching";
import { MODEL_VERSION } from "./matching";

export { MODEL_VERSION };
export type Progress = (msg: string) => void;
export type DetectedFace = { box: Box; descriptor: number[]; score: number; quality: number };

type Reply = { id: number; progress?: string; result?: unknown; error?: string; restart?: boolean };
type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; onProgress?: Progress | undefined };

/** The engine reports every step; this long without a word means it was killed or is stuck. */
const SILENCE_MS = 60_000;
// Set while a photo is analysed. Still set on the next visit = the browser closed the page
// half-way (usually out of memory), so the engine then runs in its low-memory mode.
const RUNNING_KEY = "cl-engine-running";
const SAFE_KEY = "cl-engine-safe";
const SAFE_FOR_MS = 24 * 60 * 60 * 1000;
const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string | null) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* storage blocked */ } },
};

class EngineStopped extends Error {}

let worker: Worker | null = null;
let nextId = 1;
let lastWord = 0;
let watchdog: ReturnType<typeof setInterval> | null = null;
const pending = new Map<number, Pending>();
let safe = false;
let started = false;

function stop(reason: string) {
  const err = new EngineStopped(reason);
  worker?.terminate();
  worker = null;
  warming = null;
  if (watchdog) clearInterval(watchdog);
  watchdog = null;
  const waiting = [...pending.values()];
  pending.clear();
  for (const p of waiting) p.reject(err);
}

function getWorker(): Worker {
  if (!started) {
    started = true;
    if (store.get(RUNNING_KEY)) { store.set(RUNNING_KEY, null); store.set(SAFE_KEY, String(Date.now())); }
    safe = Date.now() - Number(store.get(SAFE_KEY) ?? 0) < SAFE_FOR_MS;
  }
  if (!worker) {
    worker = new Worker(new URL("./face-worker.ts", import.meta.url), { type: "module", name: "face-engine" });
    worker.onmessage = (ev: MessageEvent<Reply>) => {
      lastWord = Date.now();
      const { id, progress, result, error, restart } = ev.data;
      // Jobs run one at a time, so a waiting job shows what it is waiting for (the first download).
      if (progress !== undefined) { for (const q of pending.values()) q.onProgress?.(progress); return; }
      if (restart) return stop(error ?? "The face engine could not start.");
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      if (error !== undefined) p.reject(new Error(error));
      else p.resolve(result);
    };
    // A crashed worker fails every waiting job; the next call starts a fresh one.
    worker.onerror = (ev) => stop(ev.message || "The face engine stopped unexpectedly.");
    watchdog = setInterval(() => {
      if (pending.size && Date.now() - lastWord > SILENCE_MS) stop("The face engine stopped responding.");
    }, 5000);
  }
  return worker;
}

function call<T>(type: string, data: { blob?: Blob; minConfidence?: number } = {}, onProgress?: Progress): Promise<T> {
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    const w = getWorker();
    if (!pending.size) lastWord = Date.now();
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject, onProgress });
    w.postMessage({ id, type, safe, ...data });
  });
}

/** Analyses a photo; if the engine dies on the way, starts it again in low-memory mode and retries once. */
async function analyse<T>(type: string, data: { blob: Blob; minConfidence?: number }, onProgress?: Progress): Promise<T> {
  getWorker(); // reads the crash marker of the last visit before it is set again
  store.set(RUNNING_KEY, "1");
  try {
    try { return await call<T>(type, data, onProgress); }
    catch (e) {
      if (!(e instanceof EngineStopped)) throw e;
      console.warn("[face] restarting in low-memory mode:", e.message);
      onProgress?.("Trying again with less memory");
      safe = true;
      return await call<T>(type, data, onProgress);
    }
  } finally { store.set(RUNNING_KEY, null); }
}
// Leaving the page on purpose is not a crash.
if (typeof window !== "undefined") window.addEventListener("pagehide", () => { if (started) store.set(RUNNING_KEY, null); });

let warming: Promise<unknown> | null = null;
/** Starts downloading and compiling the models in the background. Safe to call repeatedly. */
export function loadEngine(onProgress?: Progress): Promise<unknown> {
  if (!warming) warming = call("warm", {}, onProgress).catch((e) => { warming = null; throw e; });
  return warming;
}

/** Saves the models on a phone ahead of time, without using memory for them yet. */
export function prefetchModels(): Promise<unknown> {
  return call("prefetch");
}

/** Detects and embeds every face in a classroom photo. */
export function detectFaces(src: Blob, minConfidence = 0.45, onProgress?: Progress): Promise<DetectedFace[]> {
  return analyse<DetectedFace[]>("detect", { blob: src, minConfidence }, onProgress);
}

/** Validates a reference photo (exactly one clear, front-facing face) and embeds it. */
export function extractReference(
  src: Blob,
  onProgress?: Progress,
): Promise<{ ok: true; descriptor: number[] } | { ok: false; reason: string }> {
  return analyse("reference", { blob: src }, onProgress);
}

/** Frees the models' memory. Phones call this when leaving the camera pages so the browser isn't
 *  killed in the background; models reload from the device's storage next time. */
export function disposeEngine() {
  if (!worker || pending.size > 0) return;
  stop("closed");
}
