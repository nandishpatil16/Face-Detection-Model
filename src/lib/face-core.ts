// Pure, framework-free face pipeline math shared by the browser engine and tests.
// Detector: InsightFace SCRFD-10G (det_10g). Recogniser: InsightFace ArcFace ResNet-50 (w600k_r50).
// Works on raw RGBA pixels so it is identical in the browser and in Node.

export type RGBA = { data: Uint8ClampedArray | Uint8Array; width: number; height: number };
export type Region = { x: number; y: number; w: number; h: number };
export type Detection = { x1: number; y1: number; x2: number; y2: number; score: number; kps: number[] };

export const ARC_SIZE = 112;
// ArcFace canonical 5-point template for a 112x112 crop (left eye, right eye, nose, left mouth, right mouth).
const TEMPLATE = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
];

function sample(img: RGBA, x: number, y: number, c: number): number {
  const { data, width: W, height: H } = img;
  if (x < 0 || y < 0 || x > W - 1 || y > H - 1) return 0;
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, W - 1), y1 = Math.min(y0 + 1, H - 1);
  const fx = x - x0, fy = y - y0;
  const p = (xx: number, yy: number) => data[(yy * W + xx) * 4 + c]!;
  return (p(x0, y0) * (1 - fx) + p(x1, y0) * fx) * (1 - fy) + (p(x0, y1) * (1 - fx) + p(x1, y1) * fx) * fy;
}

/**
 * SCRFD input: the region is scaled to fit a size x size square (top-left aligned, zero padded),
 * RGB, (px - 127.5) / 128, NCHW.
 */
export function detectorInput(img: RGBA, r: Region, size: number) {
  const scale = size / Math.max(r.w, r.h);
  const out = new Float32Array(3 * size * size);
  const plane = size * size;
  const w = Math.min(size, Math.round(r.w * scale)), h = Math.min(size, Math.round(r.h * scale));
  // Box-filter when shrinking a lot so small faces are not aliased away.
  const step = 1 / scale;
  const taps = step > 2 ? Math.min(4, Math.floor(step)) : 1;
  for (let v = 0; v < h; v++) {
    for (let u = 0; u < w; u++) {
      for (let c = 0; c < 3; c++) {
        let acc = 0;
        for (let ty = 0; ty < taps; ty++) for (let tx = 0; tx < taps; tx++) {
          acc += sample(img, r.x + (u + (tx + 0.5) / taps) * step - 0.5, r.y + (v + (ty + 0.5) / taps) * step - 0.5, c);
        }
        out[c * plane + v * size + u] = (acc / (taps * taps) - 127.5) / 128;
      }
    }
  }
  // Padding must be the normalised value of black pixels, as in InsightFace.
  const pad = (0 - 127.5) / 128;
  for (let c = 0; c < 3; c++) for (let v = 0; v < size; v++) for (let u = 0; u < size; u++) {
    if (u >= w || v >= h) out[c * plane + v * size + u] = pad;
  }
  return { tensor: out, scale };
}

/**
 * Fast SCRFD input from pixels that are already resized and padded to size x size
 * (e.g. drawn onto a canvas): RGB, (px - 127.5) / 128, NCHW.
 */
export function detectorInputFromSquare(px: Uint8ClampedArray, size: number): Float32Array {
  const plane = size * size;
  const out = new Float32Array(3 * plane);
  for (let i = 0, j = 0; i < plane; i++, j += 4) {
    out[i] = (px[j]! - 127.5) / 128;
    out[plane + i] = (px[j + 1]! - 127.5) / 128;
    out[2 * plane + i] = (px[j + 2]! - 127.5) / 128;
  }
  return out;
}

/**
 * Decodes SCRFD's 9 outputs (scores, boxes, keypoints for strides 8/16/32, 2 anchors per cell)
 * into detections in full-image pixel coordinates.
 */
export function decodeScrfd(outputs: Float32Array[], size: number, scale: number, r: Region, threshold: number): Detection[] {
  const strides = [8, 16, 32];
  const dets: Detection[] = [];
  strides.forEach((s, i) => {
    const scores = outputs[i]!, boxes = outputs[i + 3]!, kps = outputs[i + 6]!;
    const fw = Math.ceil(size / s);
    const n = scores.length;
    for (let k = 0; k < n; k++) {
      const score = scores[k]!;
      if (score < threshold) continue;
      const cell = k >> 1;
      const cx = (cell % fw) * s, cy = Math.floor(cell / fw) * s;
      const map = (x: number, y: number) => [r.x + x / scale, r.y + y / scale] as const;
      const [x1, y1] = map(cx - boxes[k * 4]! * s, cy - boxes[k * 4 + 1]! * s);
      const [x2, y2] = map(cx + boxes[k * 4 + 2]! * s, cy + boxes[k * 4 + 3]! * s);
      const pts: number[] = [];
      for (let j = 0; j < 5; j++) pts.push(...map(cx + kps[k * 10 + j * 2]! * s, cy + kps[k * 10 + j * 2 + 1]! * s));
      dets.push({ x1, y1, x2, y2, score, kps: pts });
    }
  });
  return dets;
}

export function iou(a: Detection, b: Detection) {
  const w = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
  const h = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
  const inter = w * h;
  const ua = (a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - inter;
  return ua > 0 ? inter / ua : 0;
}

/** Greedy non-maximum suppression; also drops a box mostly contained in a stronger one. */
export function nms(dets: Detection[], thresh = 0.4): Detection[] {
  const sorted = [...dets].sort((a, b) => b.score - a.score);
  const keep: Detection[] = [];
  for (const d of sorted) {
    const area = (d.x2 - d.x1) * (d.y2 - d.y1);
    const clash = keep.some((k) => {
      if (iou(k, d) > thresh) return true;
      const w = Math.max(0, Math.min(k.x2, d.x2) - Math.max(k.x1, d.x1));
      const h = Math.max(0, Math.min(k.y2, d.y2) - Math.max(k.y1, d.y1));
      return area > 0 && (w * h) / area > 0.75;
    });
    if (!clash) keep.push(d);
  }
  return keep;
}

/** Least-squares similarity transform (Umeyama) mapping the 5 keypoints onto the ArcFace template. */
export function similarityTransform(kps: number[]) {
  let sx = 0, sy = 0, dx = 0, dy = 0;
  for (let i = 0; i < 5; i++) { sx += kps[i * 2]!; sy += kps[i * 2 + 1]!; dx += TEMPLATE[i]![0]!; dy += TEMPLATE[i]![1]!; }
  sx /= 5; sy /= 5; dx /= 5; dy /= 5;
  let num1 = 0, num2 = 0, den = 0;
  for (let i = 0; i < 5; i++) {
    const xs = kps[i * 2]! - sx, ys = kps[i * 2 + 1]! - sy, xd = TEMPLATE[i]![0]! - dx, yd = TEMPLATE[i]![1]! - dy;
    num1 += xs * xd + ys * yd;
    num2 += xs * yd - ys * xd;
    den += xs * xs + ys * ys;
  }
  const a = num1 / (den || 1), b = num2 / (den || 1);
  return { a, b, tx: dx - (a * sx - b * sy), ty: dy - (b * sx + a * sy) };
}

/**
 * Aligned 112x112 ArcFace input (RGB, (px - 127.5) / 127.5, NCHW). With flip=true a horizontally
 * mirrored copy is appended as a second batch item, for test-time augmentation.
 */
export function arcfaceInput(img: RGBA, kps: number[], flip = false) {
  const { a, b, tx, ty } = similarityTransform(kps);
  const det = a * a + b * b || 1;
  const S = ARC_SIZE, plane = S * S;
  const out = new Float32Array((flip ? 2 : 1) * 3 * plane);
  // Supersample when the face is larger than the crop, so detail is averaged, not skipped.
  const zoom = 1 / Math.sqrt(det);
  const taps = zoom > 1.5 ? Math.min(3, Math.round(zoom)) : 1;
  for (let v = 0; v < S; v++) {
    for (let u = 0; u < S; u++) {
      const px = [0, 0, 0];
      for (let j = 0; j < taps; j++) for (let i = 0; i < taps; i++) {
        const uu = u + (i + 0.5) / taps - 0.5 - tx, vv = v + (j + 0.5) / taps - 0.5 - ty;
        const x = (a * uu + b * vv) / det, y = (-b * uu + a * vv) / det;
        for (let c = 0; c < 3; c++) px[c]! += sample(img, x, y, c);
      }
      for (let c = 0; c < 3; c++) {
        const val = (px[c]! / (taps * taps) - 127.5) / 127.5;
        out[c * plane + v * S + u] = val;
        if (flip) out[3 * plane + c * plane + v * S + (S - 1 - u)] = val;
      }
    }
  }
  return out;
}

export function l2normalize(v: ArrayLike<number>): number[] {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i]! * v[i]!;
  n = Math.sqrt(n) || 1;
  return Array.from(v, (x) => x / n);
}

/** Sums the embeddings of a batch (e.g. original + flipped) and L2-normalises the result. */
export function fuseEmbeddings(raw: Float32Array, dim = 512): number[] {
  const sum = new Float32Array(dim);
  for (let i = 0; i < raw.length; i++) sum[i % dim]! += raw[i]!;
  return l2normalize(sum);
}

/** Tiles that cover a large photo so small back-row faces reach a detectable size. */
export function tileRegions(W: number, H: number, detSize: number): Region[] {
  const regions: Region[] = [{ x: 0, y: 0, w: W, h: H }];
  const long = Math.max(W, H);
  if (long <= detSize * 1.25) return regions;
  // Tiles of ~detSize*1.25 px with 25% overlap: faces in them are scaled at most 1.25x down.
  const tile = Math.min(long, Math.round(detSize * 1.25));
  const stepOf = (len: number) => {
    if (len <= tile) return [0];
    const n = Math.ceil((len - tile) / (tile * 0.75)) + 1;
    return Array.from({ length: n }, (_, i) => Math.round((i * (len - tile)) / (n - 1)));
  };
  const tw = Math.min(tile, W), th = Math.min(tile, H);
  for (const y of stepOf(H)) for (const x of stepOf(W)) regions.push({ x, y, w: tw, h: th });
  return regions;
}
