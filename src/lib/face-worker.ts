/// <reference lib="webworker" />
/// <reference types="vite/client" />
// Face engine worker: everything heavy (model download, image decoding, SCRFD-10G detection and
// ArcFace R50 embedding) runs here, off the page's main thread, so the UI never freezes.
// Talks to src/lib/face-engine.ts through postMessage.
//
// Both models are compact 8-bit copies (49 MB together, served by this site) and run on the
// processor on every device. They give the same face templates as the full-size models (191 MB),
// start several times faster and need far less memory, and they avoid graphics chips, which can
// run out of memory or miscalculate on some devices and make everyone "Unknown".
import ortWasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import ortMjsUrl from "onnxruntime-web/ort-wasm-simd-threaded.mjs?url";
import { decodeScrfd, detectorInputFromSquare, type RGBA } from "./face-core";
import { DownloadError, downloadModel, downloadWhole, type PartStore } from "./model-download";
import { CLASS_MAX_SIDE, detectClassFaces, referenceEmbedding, type FaceEngine } from "./face-pipeline";

declare const self: DedicatedWorkerGlobalScope;

type ModelFile = { url: string; bytes: number; label: string };
// File names must change whenever the contents do: they are cached for a year.
const DETECTOR: ModelFile = { url: "/models/scrfd-10g-int8.onnx", bytes: 4_562_080, label: "face detection" };
const RECOGNISER: ModelFile = { url: "/models/arcface-r50-int8.onnx", bytes: 43_970_226, label: "face recognition" };
const CACHE = "classlens-models-v3";
const OLD_CACHES = ["rollcall-models", "rollcall-models-v1", "rollcall-models-v2"]; // the full-size models
/** After a crash the photo is analysed smaller, on fewer threads, to stay within the memory. */
const SAFE_MAX_SIDE = 2560;
/** Time allowed for the distant-face search before it switches to fewer, larger tiles. */
const SEARCH_BUDGET_MS = 15_000;
const SAFE_BUDGET_MS = 8_000;

type Ort = typeof import("onnxruntime-web");
type Session = import("onnxruntime-web").InferenceSession;
type Engine = { ort: Ort; det: Session; rec: Session };

const mobile = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
let safe = false;

let progressId = 0;
const progress = (msg: string) => self.postMessage({ id: progressId, progress: msg });

/** Finished pieces are kept in the browser's own storage, so a model is downloaded only once. */
async function pieceStore(): Promise<PartStore | null> {
  try {
    const cache = await caches.open(CACHE);
    return {
      get: async (key) => (await cache.match(key))?.arrayBuffer() ?? null,
      put: (key, data) => cache.put(key, new Response(data as BlobPart, { headers: { "content-type": "application/octet-stream" } })),
    };
  } catch { return null; } // storage blocked: download each time
}

async function fetchModel(file: ModelFile): Promise<Uint8Array> {
  const store = await pieceStore();
  // Devices that already downloaded the file in one go keep using it.
  const whole = await store?.get(file.url).catch(() => null);
  if (whole?.byteLength === file.bytes) return new Uint8Array(whole);
  return downloadModel({ ...file, store, onProgress: progress });
}

const runtime = () => downloadWhole({ url: ortWasmUrl, label: "face engine", onProgress: progress });

async function startEngine(): Promise<Engine> {
  const ort = (await import("onnxruntime-web/wasm")) as unknown as Ort;
  const abs = (u: string) => new URL(u, self.location.origin).href;
  ort.env.wasm.wasmPaths = { mjs: abs(ortMjsUrl), wasm: abs(ortWasmUrl) };
  // Leave cores free for the page itself: on phones using every core makes scrolling and taps stutter.
  const cores = navigator.hardwareConcurrency || 2;
  ort.env.wasm.numThreads = !self.crossOriginIsolated ? 1 : safe ? 2 : Math.max(1, Math.min(mobile ? 4 : 8, cores - (mobile ? 2 : 1)));
  ort.env.logLevel = "error";
  const make = async (f: ModelFile) => ort.InferenceSession.create(await fetchModel(f), { graphOptimizationLevel: "all", executionProviders: ["wasm"] });
  ort.env.wasm.wasmBinary = await runtime(); // fetched here so that a dropped connection is retried
  const det = await make(DETECTOR);
  const rec = await make(RECOGNISER);
  delete (ort.env.wasm as { wasmBinary?: unknown }).wasmBinary; // frees 15 MB
  for (const name of OLD_CACHES) void caches.delete(name).catch(() => {}); // frees about 190 MB
  return { ort, det, rec };
}

let engine: Promise<Engine> | null = null;
/** The engine could not start for another reason than the download: only a new worker can try again. */
let broken = false;
function loadEngine(): Promise<Engine> {
  if (!engine) engine = startEngine().catch((e) => { engine = null; broken = !(e instanceof DownloadError); throw e; });
  return engine;
}

async function decode(blob: Blob, maxSide: number) {
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(blob, { imageOrientation: "from-image" }); }
  catch {
    try { bmp = await createImageBitmap(blob); }
    catch { throw new Error("This photo couldn't be read on this device. Try again, or upload a JPG/PNG copy."); }
  }
  const long = Math.max(bmp.width, bmp.height);
  if (long <= maxSide) return bmp;
  const k = maxSide / long;
  const small = await createImageBitmap(bmp, { resizeWidth: Math.round(bmp.width * k), resizeHeight: Math.round(bmp.height * k), resizeQuality: "high" });
  bmp.close();
  return small;
}

/** Adapts the ONNX models to the shared pipeline. Resizing uses the canvas. */
function pipelineEngine(e: Engine, src: ImageBitmap): FaceEngine {
  const canvases = new Map<number, OffscreenCanvasRenderingContext2D>();
  const square = (size: number) => {
    let ctx = canvases.get(size);
    if (!ctx) {
      ctx = new OffscreenCanvas(size, size).getContext("2d", { willReadFrequently: true })!;
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
      canvases.set(size, ctx);
    }
    return ctx;
  };
  return {
    facesPerBatch: 4,
    mirrorBudgetMs: safe ? 3_000 : 8_000,
    searchBudgetMs: safe ? SAFE_BUDGET_MS : SEARCH_BUDGET_MS,
    // Only the pixels around one face are read, never the whole photo (50 MB at full size).
    crop(r) {
      const ctx = new OffscreenCanvas(r.w, r.h).getContext("2d", { willReadFrequently: true })!;
      ctx.drawImage(src, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
      return ctx.getImageData(0, 0, r.w, r.h);
    },
    async detectRegion(_img, r, size, threshold) {
      const scale = size / Math.max(r.w, r.h);
      const ctx = square(size);
      ctx.fillStyle = "#000"; ctx.fillRect(0, 0, size, size);
      ctx.drawImage(src, r.x, r.y, r.w, r.h, 0, 0, Math.round(r.w * scale), Math.round(r.h * scale));
      const input = detectorInputFromSquare(ctx.getImageData(0, 0, size, size).data, size);
      const out = await e.det.run({ [e.det.inputNames[0]!]: new e.ort.Tensor("float32", input, [1, 3, size, size]) });
      const arrays = e.det.outputNames.map((n) => out[n]!.data as Float32Array);
      const dets = decodeScrfd(arrays, size, scale, r, threshold);
      for (const n of e.det.outputNames) out[n]!.dispose?.();
      return dets;
    },
    async embedBatch(input) {
      const n = input.length / (3 * 112 * 112);
      const out = await e.rec.run({ [e.rec.inputNames[0]!]: new e.ort.Tensor("float32", input, [n, 3, 112, 112]) });
      const o = out[e.rec.outputNames[0]!]!;
      const data = new Float32Array(o.data as Float32Array);
      o.dispose?.();
      return data;
    },
  };
}

const NO_PIXELS = new Uint8ClampedArray(0); // the pipeline reads pixels through crop()
const sizeOf = (b: ImageBitmap): RGBA => ({ data: NO_PIXELS, width: b.width, height: b.height });

async function detectFaces(blob: Blob, minConfidence: number) {
  const e = await loadEngine();
  progress("Reading photo");
  const bmp = await decode(blob, safe ? SAFE_MAX_SIDE : CLASS_MAX_SIDE);
  try { return await detectClassFaces(pipelineEngine(e, bmp), sizeOf(bmp), minConfidence, progress); }
  finally { bmp.close(); }
}

async function extractReference(blob: Blob) {
  const e = await loadEngine();
  const bmp = await decode(blob, 1600);
  progress("Checking face");
  try { return await referenceEmbedding(pipelineEngine(e, bmp), sizeOf(bmp)); }
  finally { bmp.close(); }
}

/** Saves the models on the device without starting them (a phone keeps its memory for the camera). */
async function prefetch() {
  if (engine) return;
  await fetchModel(DETECTOR);
  await fetchModel(RECOGNISER);
  await runtime(); // stays in the browser's cache
}

type Job = { id: number; type: "warm" | "detect" | "reference" | "prefetch"; blob?: Blob; minConfidence?: number; safe?: boolean };
// One job at a time keeps memory low and progress messages in order.
let queue: Promise<unknown> = Promise.resolve();
self.onmessage = (ev: MessageEvent<Job>) => {
  const { id, type, blob, minConfidence } = ev.data;
  if (!engine) safe = ev.data.safe ?? safe;
  queue = queue.then(async () => {
    progressId = id;
    try {
      let result: unknown;
      if (type === "warm") { await loadEngine(); result = true; }
      else if (type === "prefetch") { await prefetch(); result = true; }
      else if (type === "detect") result = await detectFaces(blob!, minConfidence ?? 0.45);
      else result = await extractReference(blob!);
      self.postMessage({ id, result });
    } catch (e) {
      self.postMessage({ id, error: e instanceof Error ? e.message : String(e), restart: broken });
    }
  });
};
