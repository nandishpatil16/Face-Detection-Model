// ClassLens face pipeline: how a classroom photo becomes a list of faces with identity
// descriptors. Engine-agnostic (the browser worker and the Node benchmark plug in their own
// ONNX runtimes), so what is measured is exactly what ships.
//
// 1. Whole-photo pass (finds near faces at any size).
// 2. Full-detail tiles over the photo (finds distant back-row faces that a whole-photo pass
//    shrinks below what the detector can see — "slicing aided" detection).
// 3. Landmark refinement: each small face is re-detected in an enlarged crop, so its eyes, nose
//    and mouth are located precisely; alignment errors are the main cause of mis-identifying
//    small faces.
// 4. Embedding with test-time augmentation (original + mirrored), plus a quality score.
import { ARC_SIZE, arcfaceInput, nms, type Detection, type Region, type RGBA } from "./face-core";

export interface FaceEngine {
  /** Runs the detector on `r` (scaled to fit a size x size square) and returns full-image detections. */
  detectRegion(img: RGBA, r: Region, size: number, threshold: number): Promise<Detection[]>;
  /** Runs the recogniser on n stacked 3x112x112 inputs; returns n x 512 raw embeddings. */
  embedBatch(input: Float32Array): Promise<Float32Array>;
}

export type ClassFace = {
  box: { x: number; y: number; w: number; h: number }; // fractions of the image
  score: number;
  descriptor: number[];
  /** 0..1: how much detail the face has (size, sharpness of detection). Used by matching. */
  quality: number;
};

export const CLASS_MAX_SIDE = 4096; // analyse phone photos at (almost) full resolution
const GLOBAL_SIZE = 1280;
const TILE = 1280; // tile size in source pixels, run at 1:1 scale
const TILE_OVERLAP = 192; // larger than any face the tiles are responsible for
const REFINE_BELOW = 24; // eye distance (px) under which landmarks are refined
const MIN_EYE = 6; // below this there is too little detail to identify anyone
// Full-detail tiles see wall textures, posters and clothing up close; they must be more certain.
const TILE_MIN_SCORE = 0.45;
const EMBED_BATCH = 16;
const PLANE = 3 * ARC_SIZE * ARC_SIZE;

export type Progress = (msg: string) => void;
const eyeDist = (d: Detection) => Math.hypot(d.kps[2]! - d.kps[0]!, d.kps[3]! - d.kps[1]!);

/** Overlapping tiles covering the image, each TILE x TILE source pixels. */
export function classTiles(W: number, H: number, tile = TILE, overlap = TILE_OVERLAP): Region[] {
  if (Math.max(W, H) <= GLOBAL_SIZE * 1.15) return [];
  const starts = (len: number) => {
    if (len <= tile) return [0];
    const n = Math.ceil((len - overlap) / (tile - overlap));
    return Array.from({ length: n }, (_, i) => Math.round((i * (len - tile)) / (n - 1)));
  };
  const out: Region[] = [];
  for (const y of starts(H)) for (const x of starts(W)) out.push({ x, y, w: Math.min(tile, W), h: Math.min(tile, H) });
  return out;
}

/** A detection cut by a tile's inner edge is only partial; its neighbour tile sees it whole. */
function touchesInnerEdge(d: Detection, r: Region, W: number, H: number) {
  const m = 2;
  return (d.x1 <= r.x + m && r.x > 0) || (d.y1 <= r.y + m && r.y > 0)
    || (d.x2 >= r.x + r.w - m && r.x + r.w < W) || (d.y2 >= r.y + r.h - m && r.y + r.h < H);
}

export async function findFaces(engine: FaceEngine, img: RGBA, threshold: number, onProgress?: Progress): Promise<Detection[]> {
  const W = img.width, H = img.height;
  const all: Detection[] = [];
  onProgress?.("Finding faces");
  all.push(...(await engine.detectRegion(img, { x: 0, y: 0, w: W, h: H }, GLOBAL_SIZE, threshold)));
  const tiles = classTiles(W, H);
  for (let i = 0; i < tiles.length; i++) {
    onProgress?.(`Scanning for distant faces ${i + 1} of ${tiles.length}`);
    const r = tiles[i]!;
    for (const d of await engine.detectRegion(img, r, TILE, Math.max(threshold, TILE_MIN_SCORE))) if (!touchesInnerEdge(d, r, W, H)) all.push(d);
  }
  return dedupeByCentre(nms(all, 0.4)).filter((d) => eyeDist(d) >= MIN_EYE && plausibleFace(d.kps));
}

/**
 * Do the 5 landmarks form a real face layout? Works at any rotation (a student lying down or
 * tilting their head): measured along the eyes→mouth axis. Rejects texture false alarms, whose
 * landmarks come out collapsed or scrambled.
 */
export function plausibleFace(kps: number[]): boolean {
  if (kps.length < 10) return true;
  const [lx, ly, rx, ry, nx, ny, mlx, mly, mrx, mry] = kps as [number, number, number, number, number, number, number, number, number, number];
  const ex = (lx + rx) / 2, ey = (ly + ry) / 2, mx = (mlx + mrx) / 2, my = (mly + mry) / 2;
  const eyes = Math.hypot(rx - lx, ry - ly), axis = Math.hypot(mx - ex, my - ey), mouth = Math.hypot(mrx - mlx, mry - mly);
  if (eyes < 1e-6 || axis < 1e-6) return false;
  const ratio = eyes / axis;
  if (ratio < 0.45 || ratio > 2.4) return false;
  // nose lies between the eyes and the mouth along the face axis
  const t = ((nx - ex) * (mx - ex) + (ny - ey) * (my - ey)) / (axis * axis);
  if (t < 0.1 || t > 1.0) return false;
  // mouth corners are about as far apart as the eyes
  const m = mouth / eyes;
  return m > 0.35 && m < 1.5;
}

/** The whole-photo pass and a tile can box the same face slightly differently; keep one. */
export function dedupeByCentre(dets: Detection[]): Detection[] {
  const keep: Detection[] = [];
  for (const d of [...dets].sort((a, b) => b.score - a.score)) {
    const cx = (d.x1 + d.x2) / 2, cy = (d.y1 + d.y2) / 2, w = d.x2 - d.x1;
    const dup = keep.some((k) => {
      const kw = k.x2 - k.x1;
      return Math.hypot((k.x1 + k.x2) / 2 - cx, (k.y1 + k.y2) / 2 - cy) < Math.min(w, kw) * 0.5;
    });
    if (!dup) keep.push(d);
  }
  return keep;
}

/** Re-detects a small face in an enlarged crop around it for precise landmarks. */
async function refine(engine: FaceEngine, img: RGBA, d: Detection): Promise<Detection> {
  const cx = (d.x1 + d.x2) / 2, cy = (d.y1 + d.y2) / 2;
  const side = Math.max(d.x2 - d.x1, d.y2 - d.y1) * 3;
  const x = Math.max(0, cx - side / 2), y = Math.max(0, cy - side / 2);
  const r = { x, y, w: Math.min(side, img.width - x), h: Math.min(side, img.height - y) };
  if (r.w < 8 || r.h < 8) return d;
  const found = await engine.detectRegion(img, r, 256, 0.3);
  let best: Detection | null = null, bd = Infinity;
  for (const f of found) {
    const dd = Math.hypot((f.x1 + f.x2) / 2 - cx, (f.y1 + f.y2) / 2 - cy);
    if (dd < (d.x2 - d.x1) * 0.5 && dd < bd) { bd = dd; best = f; }
  }
  // Keep the original box (consistent with the rest), take the refined landmarks.
  return best ? { ...d, kps: best.kps, score: Math.max(d.score, best.score) } : d;
}

/** Embeds faces in batches; each face is embedded as original + mirror and the two are fused. */
export async function embedFaces(engine: FaceEngine, img: RGBA, kpsList: number[][], onProgress?: Progress): Promise<number[][]> {
  const out: number[][] = [];
  for (let s = 0; s < kpsList.length; s += EMBED_BATCH) {
    onProgress?.(`Reading faces ${Math.min(s + EMBED_BATCH, kpsList.length)} of ${kpsList.length}`);
    const chunk = kpsList.slice(s, s + EMBED_BATCH);
    const input = new Float32Array(chunk.length * 2 * PLANE);
    chunk.forEach((k, i) => input.set(arcfaceInput(img, k, true), i * 2 * PLANE));
    const raw = await engine.embedBatch(input);
    for (let i = 0; i < chunk.length; i++) {
      const v = new Array<number>(512).fill(0);
      for (let j = 0; j < 512; j++) v[j] = raw[(i * 2) * 512 + j]! + raw[(i * 2 + 1) * 512 + j]!;
      let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1;
      out.push(v.map((x) => x / n));
    }
  }
  return out;
}

/** Face detail on a 0..1 scale: eye distance of ~6 px is 0, ~36 px and above is 1, scaled by detector confidence. */
export function faceQuality(eye: number, score: number) {
  const size = Math.min(1, Math.max(0, (eye - MIN_EYE) / 30));
  return Math.round(size * Math.min(1, score / 0.8) * 1000) / 1000;
}

export async function detectClassFaces(engine: FaceEngine, img: RGBA, minConfidence = 0.45, onProgress?: Progress): Promise<ClassFace[]> {
  const dets = (await findFaces(engine, img, minConfidence, onProgress)).slice(0, 200);
  const small = dets.filter((d) => eyeDist(d) < REFINE_BELOW).length;
  let k = 0;
  const refined: Detection[] = [];
  for (const d of dets) {
    if (eyeDist(d) < REFINE_BELOW) { onProgress?.(`Sharpening distant faces ${++k} of ${small}`); refined.push(await refine(engine, img, d)); }
    else refined.push(d);
  }
  const descriptors = await embedFaces(engine, img, refined.map((d) => d.kps), onProgress);
  const W = img.width, H = img.height;
  return refined.map((d, i) => {
    const x1 = Math.max(0, d.x1), y1 = Math.max(0, d.y1), x2 = Math.min(W, d.x2), y2 = Math.min(H, d.y2);
    return { box: { x: x1 / W, y: y1 / H, w: (x2 - x1) / W, h: (y2 - y1) / H }, score: d.score, descriptor: descriptors[i]!, quality: faceQuality(eyeDist(d), d.score) };
  });
}

/** Validates a reference photo (exactly one clear, front-facing face) and embeds it. */
export async function referenceEmbedding(engine: FaceEngine, img: RGBA): Promise<{ ok: true; descriptor: number[] } | { ok: false; reason: string }> {
  const dets = nms(await engine.detectRegion(img, { x: 0, y: 0, w: img.width, h: img.height }, 640, 0.5), 0.4);
  if (dets.length === 0) return { ok: false, reason: "No face found. Use a clear, front-facing photo." };
  dets.sort((a, b) => (b.x2 - b.x1) * (b.y2 - b.y1) - (a.x2 - a.x1) * (a.y2 - a.y1));
  const main = dets[0]!;
  const mainW = main.x2 - main.x1;
  const others = dets.slice(1).filter((d) => d.x2 - d.x1 > mainW * 0.5);
  if (others.length) return { ok: false, reason: `Found ${others.length + 1} faces — use a photo with only this student.` };
  if (main.score < 0.6) return { ok: false, reason: "Face is unclear. Use a sharper, front-facing photo." };
  if (Math.min(mainW, main.y2 - main.y1) < 60) return { ok: false, reason: "Face is too small. Move closer or crop the photo." };
  const [lx, , rx, , nx] = main.kps as [number, number, number, number, number];
  const yaw = (nx - lx) / ((rx - lx) || 1);
  if (yaw < 0.15 || yaw > 0.85) return { ok: false, reason: "Face is turned away. Use a front-facing photo." };
  const [descriptor] = await embedFaces(engine, img, [main.kps]);
  return { ok: true, descriptor: descriptor! };
}
