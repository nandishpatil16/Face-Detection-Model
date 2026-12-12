/// <reference lib="webworker" />
// Face engine worker: everything heavy (model download, image decoding, SCRFD-10G detection and
// ArcFace R50 embedding) runs here, off the page's main thread, so the UI never freezes.
// Talks to src/lib/face-engine.ts through postMessage.
import { decodeScrfd, detectorInputFromSquare, type RGBA } from "./face-core";
import { CLASS_MAX_SIDE, detectClassFaces, referenceEmbedding, type FaceEngine } from "./face-pipeline";

declare const self: DedicatedWorkerGlobalScope;

const HF = "https://huggingface.co/deepghs/insightface/resolve/main/buffalo_l";
const DET_URL = `${HF}/det_10g.onnx`; // ~17 MB
const REC_URL = `${HF}/w600k_r50.onnx`; // ~174 MB, cached after first use
const ORT_VERSION = "1.31.1"; // keep in step with package.json
const CACHE = "rollcall-models-v2";
const REF_SIZE = 640; // detector warm-up size

type Ort = typeof import("onnxruntime-web");
type Session = import("onnxruntime-web").InferenceSession;
type Tensor = import("onnxruntime-web").Tensor;
type Model = { run: (feeds: Record<string, Tensor>) => Promise<Record<string, Tensor>>; inputNames: readonly string[]; outputNames: readonly string[]; backend: string };
type Engine = { ort: Ort; det: Model; rec: Model };

let progressId = 0;
const progress = (msg: string) => self.postMessage({ id: progressId, progress: msg });

async function fetchModel(url: string, label: string): Promise<Uint8Array> {
  let cache: Cache | null = null;
  try { cache = await caches.open(CACHE); } catch { /* no Cache API */ }
  const hit = await cache?.match(url);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Could not download the ${label} model. Check your internet connection.`);
  const total = Number(res.headers.get("content-length")) || 0;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let got = 0, last = -1;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    const pct = total ? Math.floor((got / total) * 100) : -1;
    if (pct !== last && pct % 5 === 0) { last = pct; progress(`Downloading ${label} model ${pct}% (one-time)`); }
  }
  const buf = new Uint8Array(got);
  let o = 0;
  for (const c of chunks) { buf.set(c, o); o += c.length; }
  try { await cache?.put(url, new Response(buf, { headers: { "content-type": "application/octet-stream" } })); } catch { /* storage full */ }
  return buf;
}

async function createModel(ort: Ort, bytes: Uint8Array, warmShape: number[]): Promise<Model> {
  const opts = { graphOptimizationLevel: "all" as const };
  const wasm = () => ort.InferenceSession.create(bytes, { ...opts, executionProviders: ["wasm"] });
  let session: Session | null = null;
  let backend = "wasm";
  if ("gpu" in navigator && navigator.gpu) {
    try {
      const s = await ort.InferenceSession.create(bytes, { ...opts, executionProviders: ["webgpu"] });
      await s.run({ [s.inputNames[0]!]: new ort.Tensor("float32", new Float32Array(warmShape.reduce((a, b) => a * b, 1)), warmShape) });
      session = s; backend = "webgpu";
    } catch (e) { console.warn("[face] WebGPU not usable, using CPU", e); }
  }
  if (!session) session = await wasm();
  const model: Model = {
    inputNames: session.inputNames, outputNames: session.outputNames, backend,
    async run(feeds) {
      try { return await session!.run(feeds); }
      catch (e) {
        if (model.backend !== "webgpu") throw e;
        console.warn("[face] WebGPU run failed, switching to CPU", e);
        session = await wasm(); model.backend = "wasm";
        return session.run(feeds);
      }
    },
  };
  return model;
}

let engine: Promise<Engine> | null = null;
function loadEngine(): Promise<Engine> {
  if (!engine) {
    engine = (async () => {
      const ort = (await import("onnxruntime-web/webgpu")) as unknown as Ort;
      ort.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
      // Leave a core free for the page itself.
      // Leave cores free for the page itself: on phones using every core makes scrolling and taps stutter.
      const mobile = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
      const cores = navigator.hardwareConcurrency || 2;
      ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(mobile ? 4 : 8, cores - (mobile ? 2 : 1))) : 1;
      ort.env.logLevel = "error";
      const [detBytes, recBytes] = await Promise.all([fetchModel(DET_URL, "face detection"), fetchModel(REC_URL, "face recognition")]);
      progress("Starting face engine");
      const det = await createModel(ort, detBytes, [1, 3, REF_SIZE, REF_SIZE]);
      const rec = await createModel(ort, recBytes, [1, 3, 112, 112]);
      return { ort, det, rec };
    })().catch((e) => { engine = null; throw e; });
  }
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

function pixels(bmp: ImageBitmap): RGBA {
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0);
  const { data, width, height } = ctx.getImageData(0, 0, bmp.width, bmp.height);
  return { data, width, height };
}

/** Adapts the ONNX models to the shared pipeline. Resizing uses the (GPU-backed) canvas. */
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

async function detectFaces(blob: Blob, minConfidence: number) {
  const e = await loadEngine();
  const bmp = await decode(blob, CLASS_MAX_SIDE);
  try {
    const img = pixels(bmp);
    return await detectClassFaces(pipelineEngine(e, bmp), img, minConfidence, progress);
  } finally { bmp.close(); }
}

async function extractReference(blob: Blob) {
  const e = await loadEngine();
  const bmp = await decode(blob, 1600);
  progress("Checking face");
  try { return await referenceEmbedding(pipelineEngine(e, bmp), pixels(bmp)); }
  finally { bmp.close(); }
}

// One job at a time keeps memory low and progress messages in order.
let queue: Promise<unknown> = Promise.resolve();
self.onmessage = (ev: MessageEvent<{ id: number; type: "warm" | "detect" | "reference" | "backend"; blob?: Blob; minConfidence?: number }>) => {
  const { id, type, blob, minConfidence } = ev.data;
  queue = queue.then(async () => {
    progressId = id;
    try {
      let result: unknown;
      if (type === "warm") { await loadEngine(); result = true; }
      else if (type === "backend") { const e = await loadEngine(); result = `${e.det.backend}/${e.rec.backend}`; }
      else if (type === "detect") result = await detectFaces(blob!, minConfidence ?? 0.45);
      else result = await extractReference(blob!);
      self.postMessage({ id, result });
    } catch (e) {
      self.postMessage({ id, error: e instanceof Error ? e.message : String(e) });
    }
  });
};
