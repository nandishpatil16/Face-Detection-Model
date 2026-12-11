/// <reference lib="webworker" />
// Face engine worker: everything heavy (model download, image decoding, SCRFD-10G detection and
// ArcFace R50 embedding) runs here, off the page's main thread, so the UI never freezes.
// Talks to src/lib/face-engine.ts through postMessage.
import { arcfaceInput, decodeScrfd, detectorInputFromSquare, fuseEmbeddings, nms, type Detection, type RGBA } from "./face-core";

declare const self: DedicatedWorkerGlobalScope;

const HF = "https://huggingface.co/deepghs/insightface/resolve/main/buffalo_l";
const DET_URL = `${HF}/det_10g.onnx`; // ~17 MB
const REC_URL = `${HF}/w600k_r50.onnx`; // ~174 MB, cached after first use
const ORT_VERSION = "1.31.1"; // keep in step with package.json
const CACHE = "rollcall-models-v2";
const REF_SIZE = 640; // reference photos: one clear face
const CLASS_SIZE = 1280; // classroom photos: one high-resolution pass finds small back-row faces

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

async function decode(blob: Blob) {
  try { return await createImageBitmap(blob, { imageOrientation: "from-image" }); } catch { /* retry plain */ }
  try { return await createImageBitmap(blob); }
  catch { throw new Error("This photo couldn't be read on this device. Try again, or upload a JPG/PNG copy."); }
}

function pixels(bmp: ImageBitmap): RGBA {
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0);
  const { data, width, height } = ctx.getImageData(0, 0, bmp.width, bmp.height);
  return { data, width, height };
}

async function detect(e: Engine, bmp: ImageBitmap, size: number, threshold: number): Promise<Detection[]> {
  // Let the GPU-backed canvas do the high-quality resize, then pad to a square.
  const scale = size / Math.max(bmp.width, bmp.height);
  const c = new OffscreenCanvas(size, size);
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.fillStyle = "#000"; ctx.fillRect(0, 0, size, size);
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bmp, 0, 0, Math.round(bmp.width * scale), Math.round(bmp.height * scale));
  const input = detectorInputFromSquare(ctx.getImageData(0, 0, size, size).data, size);
  const out = await e.det.run({ [e.det.inputNames[0]!]: new e.ort.Tensor("float32", input, [1, 3, size, size]) });
  const arrays = e.det.outputNames.map((n) => out[n]!.data as Float32Array);
  const dets = decodeScrfd(arrays, size, scale, { x: 0, y: 0, w: bmp.width, h: bmp.height }, threshold);
  for (const n of e.det.outputNames) out[n]!.dispose?.();
  return nms(dets, 0.4);
}

async function embed(e: Engine, img: RGBA, kps: number[], flip: boolean): Promise<number[]> {
  const both = arcfaceInput(img, kps, flip);
  const plane = 3 * 112 * 112;
  const cat = new Float32Array((flip ? 2 : 1) * 512);
  for (let k = 0; k < (flip ? 2 : 1); k++) {
    const t = new e.ort.Tensor("float32", both.slice(k * plane, (k + 1) * plane), [1, 3, 112, 112]);
    const out = await e.rec.run({ [e.rec.inputNames[0]!]: t });
    const o = out[e.rec.outputNames[0]!]!;
    cat.set(o.data as Float32Array, k * 512);
    o.dispose?.();
  }
  return fuseEmbeddings(cat);
}

async function detectFaces(blob: Blob, minConfidence: number) {
  const e = await loadEngine();
  const bmp = await decode(blob);
  progress("Finding faces");
  const size = Math.max(bmp.width, bmp.height) <= REF_SIZE ? REF_SIZE : CLASS_SIZE;
  const dets = (await detect(e, bmp, size, minConfidence))
    .filter((d) => Math.hypot(d.kps[2]! - d.kps[0]!, d.kps[3]! - d.kps[1]!) >= 8) // too tiny to identify
    .slice(0, 150);
  const img = pixels(bmp);
  const W = bmp.width, H = bmp.height;
  bmp.close();
  const faces = [];
  for (let i = 0; i < dets.length; i++) {
    progress(`Reading faces ${i + 1} of ${dets.length}`);
    const d = dets[i]!;
    const x1 = Math.max(0, d.x1), y1 = Math.max(0, d.y1), x2 = Math.min(W, d.x2), y2 = Math.min(H, d.y2);
    faces.push({ box: { x: x1 / W, y: y1 / H, w: (x2 - x1) / W, h: (y2 - y1) / H }, score: d.score, descriptor: await embed(e, img, d.kps, false) });
  }
  return faces;
}

async function extractReference(blob: Blob) {
  const e = await loadEngine();
  const bmp = await decode(blob);
  progress("Checking face");
  const dets = await detect(e, bmp, REF_SIZE, 0.5);
  if (dets.length === 0) { bmp.close(); return { ok: false, reason: "No face found. Use a clear, front-facing photo." }; }
  dets.sort((a, b) => (b.x2 - b.x1) * (b.y2 - b.y1) - (a.x2 - a.x1) * (a.y2 - a.y1));
  const main = dets[0]!;
  const mainW = main.x2 - main.x1;
  const others = dets.slice(1).filter((d) => d.x2 - d.x1 > mainW * 0.5);
  if (others.length) { bmp.close(); return { ok: false, reason: `Found ${others.length + 1} faces — use a photo with only this student.` }; }
  if (main.score < 0.6) { bmp.close(); return { ok: false, reason: "Face is unclear. Use a sharper, front-facing photo." }; }
  if (Math.min(mainW, main.y2 - main.y1) < 60) { bmp.close(); return { ok: false, reason: "Face is too small. Move closer or crop the photo." }; }
  const [lx, , rx, , nx] = main.kps as [number, number, number, number, number];
  const yaw = (nx - lx) / ((rx - lx) || 1);
  if (yaw < 0.15 || yaw > 0.85) { bmp.close(); return { ok: false, reason: "Face is turned away. Use a front-facing photo." }; }
  const img = pixels(bmp);
  bmp.close();
  return { ok: true, descriptor: await embed(e, img, main.kps, true) };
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
