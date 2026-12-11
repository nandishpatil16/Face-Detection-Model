// Browser-only face pipeline, entirely on InsightFace models via onnxruntime-web:
//   1. SCRFD-10G (det_10g) finds every face and its 5 landmarks, on the full photo plus
//      overlapping tiles so small back-row faces are found.
//   2. Each face is aligned to the ArcFace template and embedded with ArcFace ResNet-50
//      (w600k_r50, trained on WebFace600K) into a 512-d L2-normalised vector.
// Uses WebGPU when available, otherwise multi-threaded WASM (single-threaded if the page is not
// cross-origin isolated). Import this module dynamically from event handlers only — never at SSR scope.
import type { Box } from "./matching";
import { MODEL_VERSION } from "./matching";
import {
  arcfaceInput, decodeScrfd, detectorInput, fuseEmbeddings, nms, tileRegions,
  type Detection, type RGBA,
} from "./face-core";

export { MODEL_VERSION };

const HF = "https://huggingface.co/deepghs/insightface/resolve/main/buffalo_l";
const DET_URL = `${HF}/det_10g.onnx`; // ~17 MB
const REC_URL = `${HF}/w600k_r50.onnx`; // ~174 MB, cached after first use
const ORT_VERSION = "1.31.1"; // keep in step with package.json
const DET_SIZE = 640;

type Ort = typeof import("onnxruntime-web");
type Session = import("onnxruntime-web").InferenceSession;
type Model = {
  run: (feeds: Record<string, import("onnxruntime-web").Tensor>) => Promise<Record<string, import("onnxruntime-web").Tensor>>;
  inputNames: readonly string[];
  outputNames: readonly string[];
  backend: string;
};
type Engine = { ort: Ort; det: Model; rec: Model; backend: string };

/**
 * Opens a model on WebGPU when the device has it, checks it with a warm-up run, and falls back to
 * WASM (CPU) if WebGPU is missing, cannot run an operator, or fails later.
 */
async function createModel(ort: Ort, bytes: Uint8Array, shape: number[]): Promise<Model> {
  const wasm = () => ort.InferenceSession.create(bytes, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
  let session: Session | null = null;
  let backend = "wasm";
  if (typeof navigator !== "undefined" && "gpu" in navigator) {
    try {
      const s = await ort.InferenceSession.create(bytes, { executionProviders: ["webgpu"], graphOptimizationLevel: "all" });
      const n = shape.reduce((a, b) => a * b, 1);
      await s.run({ [s.inputNames[0]!]: new ort.Tensor("float32", new Float32Array(n), shape) });
      session = s; backend = "webgpu";
    } catch (e) { console.warn("WebGPU not usable for this model, using WASM", e); }
  }
  if (!session) session = await wasm();
  const model: Model = {
    inputNames: session.inputNames,
    outputNames: session.outputNames,
    backend,
    async run(feeds) {
      try { return await session!.run(feeds); }
      catch (e) {
        if (model.backend !== "webgpu") throw e;
        console.warn("WebGPU run failed, switching to WASM", e);
        session = await wasm(); model.backend = "wasm";
        return session.run(feeds);
      }
    },
  };
  return model;
}

let engine: Promise<Engine> | null = null;
export type Progress = (msg: string) => void;

async function fetchModel(url: string, label: string, onProgress?: Progress): Promise<Uint8Array> {
  let cache: Cache | null = null;
  try { cache = await caches.open("rollcall-models-v2"); } catch { /* no Cache API (private mode) */ }
  const hit = await cache?.match(url);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Could not download the ${label} model. Check your connection.`);
  const total = Number(res.headers.get("content-length")) || 0;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let got = 0, lastPct = -1;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    const pct = total ? Math.floor((got / total) * 100) : -1;
    if (pct !== lastPct && pct % 5 === 0) { lastPct = pct; onProgress?.(`Downloading ${label} model ${pct}% (one-time)`); }
  }
  const buf = new Uint8Array(got);
  let o = 0;
  for (const c of chunks) { buf.set(c, o); o += c.length; }
  try { await cache?.put(url, new Response(buf, { headers: { "content-type": "application/octet-stream" } })); } catch { /* quota */ }
  return buf;
}

export function loadEngine(onProgress?: Progress): Promise<Engine> {
  if (!engine) {
    engine = (async () => {
      const ort = (await import("onnxruntime-web/webgpu")) as unknown as Ort;
      ort.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
      ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(8, navigator.hardwareConcurrency || 1) : 1;
      ort.env.logLevel = "error";
      const [detBytes, recBytes] = await Promise.all([
        fetchModel(DET_URL, "face detection", onProgress),
        fetchModel(REC_URL, "face recognition", onProgress),
      ]);
      onProgress?.("Starting face engine");
      const det = await createModel(ort, detBytes, [1, 3, DET_SIZE, DET_SIZE]);
      const rec = await createModel(ort, recBytes, [1, 3, 112, 112]);
      return { ort, det, rec, get backend() { return `${det.backend}/${rec.backend}`; } };
    })().catch((e) => { engine = null; throw e; });
  }
  return engine;
}

async function toRGBA(src: Blob): Promise<RGBA> {
  const bmp = await createImageBitmap(src, { imageOrientation: "from-image" } as ImageBitmapOptions);
  const c = document.createElement("canvas");
  c.width = bmp.width; c.height = bmp.height;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);
  c.width = c.height = 0;
  return { data, width, height };
}

const yieldToUI = () => new Promise((r) => setTimeout(r, 0));

async function runDetector(e: Engine, img: RGBA, threshold: number, tiles: boolean, onProgress?: Progress) {
  const regions = tiles ? tileRegions(img.width, img.height, DET_SIZE) : [{ x: 0, y: 0, w: img.width, h: img.height }];
  const all: Detection[] = [];
  for (let i = 0; i < regions.length; i++) {
    if (regions.length > 1) onProgress?.(`Finding faces (${i + 1}/${regions.length})`);
    const r = regions[i]!;
    const { tensor, scale } = detectorInput(img, r, DET_SIZE);
    const out = await e.det.run({ [e.det.inputNames[0]!]: new e.ort.Tensor("float32", tensor, [1, 3, DET_SIZE, DET_SIZE]) });
    const arrays = e.det.outputNames.map((n) => out[n]!.data as Float32Array);
    all.push(...decodeScrfd(arrays, DET_SIZE, scale, r, threshold));
    for (const n of e.det.outputNames) out[n]!.dispose?.();
    await yieldToUI();
  }
  return nms(all, 0.4);
}

async function runEmbed(e: Engine, img: RGBA, kps: number[], flip: boolean): Promise<number[]> {
  // The model has a fixed batch of 1, so the mirrored copy runs as a second pass.
  const both = arcfaceInput(img, kps, flip);
  const plane = 3 * 112 * 112;
  const outs: Float32Array[] = [];
  for (let k = 0; k < (flip ? 2 : 1); k++) {
    const t = new e.ort.Tensor("float32", both.subarray(k * plane, (k + 1) * plane), [1, 3, 112, 112]);
    const out = await e.rec.run({ [e.rec.inputNames[0]!]: t });
    const o = out[e.rec.outputNames[0]!]!;
    outs.push(new Float32Array(o.data as Float32Array));
    o.dispose?.();
  }
  const cat = new Float32Array(outs.length * 512);
  outs.forEach((o, i) => cat.set(o, i * 512));
  return fuseEmbeddings(cat);
}

export type DetectedFace = { box: Box; descriptor: number[]; score: number };

/**
 * Detect and embed every face in a classroom photo. Runs on the full image plus overlapping
 * tiles so small faces in back rows are not lost, then merges duplicates.
 */
export async function detectFaces(src: Blob, minConfidence = 0.45, onProgress?: Progress): Promise<DetectedFace[]> {
  const e = await loadEngine(onProgress);
  const img = await toRGBA(src);
  const dets = (await runDetector(e, img, minConfidence, true, onProgress))
    // Faces under ~8 px between the eyes carry too little identity information to be useful.
    .filter((d) => Math.hypot(d.kps[2]! - d.kps[0]!, d.kps[3]! - d.kps[1]!) >= 8)
    .slice(0, 150);
  const out: DetectedFace[] = [];
  for (let i = 0; i < dets.length; i++) {
    onProgress?.(`Reading faces (${i + 1}/${dets.length})`);
    const d = dets[i]!;
    const W = img.width, H = img.height;
    const x1 = Math.max(0, d.x1), y1 = Math.max(0, d.y1), x2 = Math.min(W, d.x2), y2 = Math.min(H, d.y2);
    out.push({
      box: { x: x1 / W, y: y1 / H, w: (x2 - x1) / W, h: (y2 - y1) / H },
      score: d.score,
      // Flip test-time augmentation on fewer faces, where the extra pass is cheap.
      descriptor: await runEmbed(e, img, d.kps, dets.length <= 40),
    });
    if (i % 2 === 1) await yieldToUI();
  }
  return out;
}

/** Validates a reference photo: exactly one clear, large-enough face, then embeds it (with flip TTA). */
export async function extractReference(
  src: Blob,
  onProgress?: Progress,
): Promise<{ ok: true; descriptor: number[] } | { ok: false; reason: string }> {
  const e = await loadEngine(onProgress);
  const img = await toRGBA(src);
  const dets = await runDetector(e, img, 0.5, false);
  if (dets.length === 0) return { ok: false, reason: "No face found. Use a clear, front-facing photo." };
  // Ignore tiny background faces; complain only if two faces are similarly prominent.
  dets.sort((a, b) => (b.x2 - b.x1) * (b.y2 - b.y1) - (a.x2 - a.x1) * (a.y2 - a.y1));
  const main = dets[0]!;
  const mainW = main.x2 - main.x1;
  const others = dets.slice(1).filter((d) => d.x2 - d.x1 > mainW * 0.5);
  if (others.length) return { ok: false, reason: `Found ${others.length + 1} faces — use a photo with only this student.` };
  if (main.score < 0.6) return { ok: false, reason: "Face is unclear. Use a sharper, front-facing photo." };
  if (Math.min(mainW, main.y2 - main.y1) < 60) return { ok: false, reason: "Face is too small. Move closer or crop the photo." };
  // Reject strongly turned heads: the nose should sit between the eyes.
  const [lx, , rx, , nx] = main.kps as [number, number, number, number, number];
  const yaw = (nx - lx) / ((rx - lx) || 1);
  if (yaw < 0.15 || yaw > 0.85) return { ok: false, reason: "Face is turned away. Use a front-facing photo." };
  return { ok: true, descriptor: await runEmbed(e, img, main.kps, true) };
}

export async function engineBackend() {
  return (await loadEngine()).backend;
}
