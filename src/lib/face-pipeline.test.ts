import { describe, expect, it } from "vitest";
import { classTiles, dropNested, embedFaces, faceQuality, faceRegion, findFaces, plausibleFace, referenceEmbedding, type FaceEngine } from "./face-pipeline";
import { hungarian, matchClass } from "./matching";

describe("classTiles", () => {
  it("adds no tiles for a photo the whole-photo pass already covers", () => {
    expect(classTiles(1280, 960)).toEqual([]);
  });
  it("covers a 12 MP photo completely with overlapping tiles", () => {
    const W = 4000, H = 3000, tiles = classTiles(W, H);
    expect(tiles.length).toBeGreaterThan(4);
    for (const [x, y] of [[0, 0], [W - 1, H - 1], [2000, 1500], [3999, 0], [0, 2999]] as const) {
      expect(tiles.some((t) => x >= t.x && x < t.x + t.w && y >= t.y && y < t.y + t.h)).toBe(true);
    }
    // neighbouring tiles overlap by at least 192 px so no small face is cut in both
    const xs = [...new Set(tiles.map((t) => t.x))].sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i++) expect(xs[i - 1]! + 1280 - xs[i]!).toBeGreaterThanOrEqual(192);
  });
});

describe("faceQuality", () => {
  it("rises with face size and confidence", () => {
    expect(faceQuality(5, 0.9)).toBe(0);
    expect(faceQuality(20, 0.9)).toBeGreaterThan(0.3);
    expect(faceQuality(60, 0.9)).toBe(1);
    expect(faceQuality(60, 0.4)).toBeLessThan(faceQuality(60, 0.9));
  });
});

describe("hungarian", () => {
  it("finds the best overall assignment, not the greedy one", () => {
    // greedy would give row0->col0 (0.9) and row1->col1 (0.1) = 1.0; optimal is 0.8 + 0.85 = 1.65
    expect(hungarian([[0.9, 0.8], [0.85, 0.1]])).toEqual([1, 0]);
  });
  it("handles more faces than students and vice versa", () => {
    expect(hungarian([[0.5], [0.9], [0.1]])).toEqual([-1, 0, -1]);
    expect(hungarian([[0.2, 0.7, 0.4]])).toEqual([1]);
  });
});

const unit = (k: number, n = 8) => Array.from({ length: n }, (_, i) => (i === k ? 1 : 0));
const mix = (a: number[], b: number[], t: number) => { const v = a.map((x, i) => x * (1 - t) + b[i]! * t); const n = Math.hypot(...v); return v.map((x) => x / n); };
const box = { x: 0, y: 0, w: 0.1, h: 0.1 };

describe("matchClass", () => {
  const gallery = new Map([["a", [unit(0)]], ["b", [unit(1)]], ["c", [unit(2)]]]);
  it("matches clear faces and leaves strangers unknown", () => {
    const r = matchClass([{ box, descriptor: unit(0) }, { box, descriptor: unit(1) }, { box, descriptor: unit(5) }], gallery);
    expect(r.map((f) => [f.student_id, f.state])).toEqual([["a", "matched"], ["b", "matched"], [null, "unknown"]]);
  });
  it("never gives one student to two faces", () => {
    const r = matchClass([{ box, descriptor: unit(0) }, { box, descriptor: mix(unit(0), unit(6), 0.2) }], gallery);
    expect(r.filter((f) => f.student_id === "a")).toHaveLength(1);
  });
  it("sends a face that looks like two students to review instead of guessing", () => {
    const r = matchClass([{ box, descriptor: mix(unit(0), unit(1), 0.5), quality: 0.2 }], gallery);
    expect(r[0]!.state).toBe("uncertain");
  });
});

describe("dedupeByCentre", () => {
  it("keeps one box when two passes box the same face differently", async () => {
    const { dedupeByCentre } = await import("./face-pipeline");
    const a = { x1: 100, y1: 100, x2: 130, y2: 136, score: 0.8, kps: [] };
    const b = { x1: 96, y1: 98, x2: 138, y2: 146, score: 0.7, kps: [] };
    const far = { x1: 160, y1: 100, x2: 190, y2: 136, score: 0.6, kps: [] };
    expect(dedupeByCentre([b, a, far])).toEqual([a, far]);
  });
});

describe("plausibleFace", () => {
  // left eye, right eye, nose, left mouth, right mouth (an upright face)
  const upright = [40, 50, 70, 50, 55, 65, 44, 80, 66, 80];
  it("accepts a real face layout upright and lying sideways", async () => {
    const { plausibleFace } = await import("./face-pipeline");
    expect(plausibleFace(upright)).toBe(true);
    const sideways = upright.map((v, i) => (i % 2 === 0 ? upright[i + 1]! : -upright[i - 1]!)); // rotate 90°
    expect(plausibleFace(sideways)).toBe(true);
  });
  it("rejects collapsed or scrambled landmarks", async () => {
    const { plausibleFace } = await import("./face-pipeline");
    expect(plausibleFace([40, 50, 70, 50, 55, 20, 44, 80, 66, 80])).toBe(false); // nose above the eyes
    expect(plausibleFace([40, 50, 70, 50, 55, 65, 20, 80, 90, 80])).toBe(false); // mouth far wider than the eyes
  });
});

describe("isJunkUnknown", () => {
  it("hides low-confidence and tiny unidentified boxes, never identified ones", async () => {
    const { isJunkUnknown } = await import("./matching");
    expect(isJunkUnknown({ state: "unknown" }, 0.59, 0.7)).toBe(true); // cartoon poster
    expect(isJunkUnknown({ state: "unknown" }, 0.7, 0.03)).toBe(true); // tiny and unsure
    expect(isJunkUnknown({ state: "unknown" }, 0.8, 0.05)).toBe(false); // a back-row student who was not recognised stays visible
    expect(isJunkUnknown({ state: "unknown" }, 0.65, 0.6)).toBe(false); // a clear face turned sideways stays visible
    expect(isJunkUnknown({ state: "unknown" }, 0.9, 0.9)).toBe(false); // a real, unenrolled person
    expect(isJunkUnknown({ state: "matched" }, 0.5, 0.05)).toBe(false);
    expect(isJunkUnknown({ state: "uncertain" }, 0.5, 0.05)).toBe(false);
  });
});

// A stand-in detector with the real model's limits: it only sees faces between 10 and 480 px of its input.
function fakeEngine(faces: { x: number; y: number; h: number; score?: number; kps?: (f: { x: number; y: number; h: number }) => number[] }[]) {
  const sizes: number[] = [];
  const front = (f: { x: number; y: number; h: number }) => [f.x - f.h * 0.2, f.y - f.h * 0.12, f.x + f.h * 0.2, f.y - f.h * 0.12, f.x, f.y + f.h * 0.08, f.x - f.h * 0.16, f.y + f.h * 0.26, f.x + f.h * 0.16, f.y + f.h * 0.26];
  const engine: FaceEngine = {
    async detectRegion(_img, r, size, threshold) {
      sizes.push(size);
      const k = size / Math.max(r.w, r.h);
      return faces.filter((f) => f.h * k >= 10 && f.h * k <= 480 && (f.score ?? 0.9) >= threshold && f.x > r.x && f.x < r.x + r.w && f.y > r.y && f.y < r.y + r.h)
        .map((f) => ({ x1: f.x - f.h * 0.38, y1: f.y - f.h / 2, x2: f.x + f.h * 0.38, y2: f.y + f.h / 2, score: f.score ?? 0.9, kps: (f.kps ?? front)(f) }));
    },
    async embedBatch(input) { return new Float32Array((input.length / (3 * 112 * 112)) * 512).fill(1); },
  };
  return { engine, sizes };
}
const photo = (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(0) });

describe("findFaces at every distance", () => {
  it("finds near faces at any size, up to one that fills the photo", async () => {
    for (const share of [0.1, 0.25, 0.4, 0.55, 0.7, 0.85, 1]) {
      const { engine } = fakeEngine([{ x: 1500, y: 2000, h: 4000 * share }]);
      expect(await findFaces(engine, photo(3000, 4000), 0.45), `face is ${share * 100}% of the photo`).toHaveLength(1);
    }
  });
  it("finds the front row and the back row in one photo", async () => {
    const { engine } = fakeEngine([{ x: 800, y: 2000, h: 1500 }, { x: 2200, y: 900, h: 150 }, { x: 3000, y: 500, h: 40 }, { x: 3500, y: 480, h: 28 }]);
    expect(await findFaces(engine, photo(4096, 3072), 0.45)).toHaveLength(4);
  });
  it("skips the distant-face search for a close-up, which keeps it fast on a phone", async () => {
    const near = fakeEngine([{ x: 1200, y: 1500, h: 1200 }, { x: 2900, y: 1500, h: 1200 }]);
    await findFaces(near.engine, photo(4096, 3072), 0.45);
    expect(near.sizes).toEqual([1280, 640, 320]);
    const room = fakeEngine([{ x: 1200, y: 1500, h: 900 }, { x: 2900, y: 700, h: 120 }]);
    await findFaces(room.engine, photo(4096, 3072), 0.45);
    expect(room.sizes.length).toBeGreaterThan(3);
  });
  it("keeps a student who is turned sideways", async () => {
    // Side view: both eyes nearly on top of each other.
    const side = (f: { x: number; y: number; h: number }) => [f.x - f.h * 0.3, f.y - f.h * 0.12, f.x - f.h * 0.26, f.y - f.h * 0.12, f.x - f.h * 0.36, f.y + f.h * 0.08, f.x - f.h * 0.28, f.y + f.h * 0.26, f.x - f.h * 0.25, f.y + f.h * 0.26];
    expect(plausibleFace(side({ x: 1500, y: 1500, h: 800 }))).toBe(false);
    const { engine } = fakeEngine([{ x: 1500, y: 1500, h: 800, score: 0.7, kps: side }]);
    expect(await findFaces(engine, photo(4096, 3072), 0.45)).toHaveLength(1);
  });
});

describe("slow devices", () => {
  it("covers the photo with fewer, larger tiles when the search would take too long", async () => {
    const room = [{ x: 1200, y: 1500, h: 900 }, { x: 2900, y: 700, h: 120 }, { x: 3700, y: 400, h: 60 }];
    const fast = fakeEngine(room), slow = fakeEngine(room);
    const detect = slow.engine.detectRegion;
    slow.engine.searchBudgetMs = 20;
    slow.engine.detectRegion = async (...a) => { await new Promise((r) => setTimeout(r, 15)); return detect(...a); };
    expect(await findFaces(fast.engine, photo(4096, 3072), 0.45)).toHaveLength(3);
    expect(await findFaces(slow.engine, photo(4096, 3072), 0.45)).toHaveLength(3);
    expect(slow.sizes.length).toBeLessThan(fast.sizes.length / 2);
  });
});

describe("embedFaces", () => {
  // A textured photo, and an "engine" whose embedding is a fingerprint of the pixels it is given.
  const W = 640, H = 480, data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) for (let c = 0; c < 4; c++) data[i * 4 + c] = 127 + 120 * Math.sin((i % W) * 0.11 * (c + 1) + Math.floor(i / W) * 0.07);
  const img = { width: W, height: H, data };
  const kps = (x: number, y: number, e: number, tilt = 0) => [-0.5, 0, 0.5, 0, 0, 0.55, -0.4, 1.1, 0.4, 1.1].map((v, i, a) => i % 2 ? y + e * (v + tilt * a[i - 1]!) : x + e * (v - tilt * a[i + 1]!));
  let runs = 0;
  const base: FaceEngine = {
    async detectRegion() { return []; },
    async embedBatch(input) {
      runs++;
      const n = input.length / 37632, out = new Float32Array(n * 512);
      for (let i = 0; i < input.length; i++) out[Math.floor(i / 37632) * 512 + (((i % 37632) * 7) % 509)]! += input[i]!;
      return out;
    },
  };
  const crop: FaceEngine["crop"] = (r) => {
    const d = new Uint8ClampedArray(r.w * r.h * 4);
    for (let y = 0; y < r.h; y++) d.set(data.subarray(((r.y + y) * W + r.x) * 4, ((r.y + y) * W + r.x + r.w) * 4), y * r.w * 4);
    return { width: r.w, height: r.h, data: d };
  };
  const list = [kps(300, 200, 40), kps(20, 30, 60), kps(600, 440, 90, 0.4), kps(320, 240, 12), kps(320, 100, 200, -0.3)];

  it("gives the same result from a small crop as from the whole photo, also at the edges", async () => {
    const whole = await embedFaces(base, img, list), cropped = await embedFaces({ ...base, crop, facesPerBatch: 2 }, img, list);
    whole.forEach((v, i) => expect(v.reduce((s, x, j) => s + x * cropped[i]![j]!, 0), `face ${i}`).toBeGreaterThan(0.99999));
  });
  it("never reads outside the photo", () => {
    for (const k of list) { const r = faceRegion(k, W, H); expect(r.x >= 0 && r.y >= 0 && r.w > 0 && r.h > 0 && r.x + r.w <= W && r.y + r.h <= H).toBe(true); }
  });
  it("still reads every face once when there is no time for the second reading", async () => {
    runs = 0;
    const out = await embedFaces({ ...base, facesPerBatch: 1, mirrorBudgetMs: -1 }, img, list);
    expect(runs).toBe(list.length);
    expect(out.every((v) => Math.abs(v.reduce((s, x) => s + x * x, 0) - 1) < 1e-5)).toBe(true);
  });
});

describe("dropNested", () => {
  const box = (x: number, y: number, h: number, score: number) => ({ x1: x - h / 2, y1: y - h / 2, x2: x + h / 2, y2: y + h / 2, score, kps: [] as number[] });
  it("drops a false alarm on part of a near face", () => {
    const face = box(500, 500, 600, 0.75);
    expect(dropNested([face, box(420, 430, 80, 0.8)])).toEqual([face]);
  });
  it("drops a large false box that covers several real faces", () => {
    const faces = [box(300, 300, 80, 0.85), box(500, 320, 80, 0.8), box(420, 600, 80, 0.9)];
    expect(dropNested([box(420, 420, 700, 0.5), ...faces])).toEqual(faces);
  });
});

describe("referenceEmbedding", () => {
  it("accepts an enrolment selfie where the face fills the photo", async () => {
    const { engine } = fakeEngine([{ x: 600, y: 800, h: 1500 }]);
    expect((await referenceEmbedding(engine, photo(1200, 1600))).ok).toBe(true);
  });
});
