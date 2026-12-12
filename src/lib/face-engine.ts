// Page-side face engine API. All heavy work (model download, decoding, tiled SCRFD-10G detection
// and ArcFace R50 embedding, see face-pipeline.ts) runs in a background worker (face-worker.ts), so the page stays smooth.
// Import this module dynamically from event handlers only — never at SSR module scope.
import type { Box } from "./matching";
import { MODEL_VERSION } from "./matching";

export { MODEL_VERSION };
export type Progress = (msg: string) => void;
export type DetectedFace = { box: Box; descriptor: number[]; score: number; quality: number };

type Reply = { id: number; progress?: string; result?: unknown; error?: string };
type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; onProgress?: Progress | undefined };

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, Pending>();

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./face-worker.ts", import.meta.url), { type: "module", name: "face-engine" });
    worker.onmessage = (ev: MessageEvent<Reply>) => {
      const { id, progress, result, error } = ev.data;
      const p = pending.get(id);
      if (!p) return;
      if (progress !== undefined) return void p.onProgress?.(progress);
      pending.delete(id);
      if (error !== undefined) p.reject(new Error(error));
      else p.resolve(result);
    };
    worker.onerror = (ev) => {
      // A crashed worker fails every waiting job; the next call starts a fresh one.
      const err = new Error(ev.message || "The face engine stopped unexpectedly.");
      for (const p of pending.values()) p.reject(err);
      pending.clear();
      worker?.terminate();
      worker = null;
    };
  }
  return worker;
}

function call<T>(type: string, data: { blob?: Blob; minConfidence?: number } = {}, onProgress?: Progress): Promise<T> {
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject, onProgress });
    getWorker().postMessage({ id, type, ...data });
  });
}

let warming: Promise<unknown> | null = null;
/** Starts downloading and compiling the models in the background. Safe to call repeatedly. */
export function loadEngine(onProgress?: Progress): Promise<unknown> {
  if (!warming) warming = call("warm", {}, onProgress).catch((e) => { warming = null; throw e; });
  return warming;
}

/** Detects and embeds every face in a classroom photo. */
export function detectFaces(src: Blob, minConfidence = 0.45, onProgress?: Progress): Promise<DetectedFace[]> {
  return call<DetectedFace[]>("detect", { blob: src, minConfidence }, onProgress);
}

/** Validates a reference photo (exactly one clear, front-facing face) and embeds it. */
export function extractReference(
  src: Blob,
  onProgress?: Progress,
): Promise<{ ok: true; descriptor: number[] } | { ok: false; reason: string }> {
  return call("reference", { blob: src }, onProgress);
}

/** Frees the models' memory (hundreds of MB). Phones call this when leaving the camera pages so
 *  the browser isn't killed in the background; models reload from the device cache next time. */
export function disposeEngine() {
  if (!worker || pending.size > 0) return;
  worker.terminate();
  worker = null;
  warming = null;
}

/** "webgpu/webgpu", "wasm/wasm", … — which hardware the models run on. */
export function engineBackend(): Promise<string> {
  return call<string>("backend");
}
