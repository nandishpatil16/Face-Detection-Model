import { describe, expect, it } from "vitest";
import { classTiles, faceQuality } from "./face-pipeline";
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
    expect(isJunkUnknown({ state: "unknown" }, 0.82, 0.03)).toBe(true); // tiny photo on the wall
    expect(isJunkUnknown({ state: "unknown" }, 0.9, 0.9)).toBe(false); // a real, unenrolled person
    expect(isJunkUnknown({ state: "matched" }, 0.5, 0.05)).toBe(false);
    expect(isJunkUnknown({ state: "uncertain" }, 0.5, 0.05)).toBe(false);
  });
});
