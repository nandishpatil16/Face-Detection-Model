import { describe, expect, it } from "vitest";
import { layoutLabels, type Box } from "./label-layout";

const overlap = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe("layoutLabels", () => {
  it("keeps labels of faces sitting side by side from overlapping", () => {
    // Three faces close together, as in a group photo, with long labels.
    const faces = [{ x: 200, y: 200, w: 30, h: 30 }, { x: 240, y: 205, w: 30, h: 30 }, { x: 280, y: 200, w: 30, h: 30 }];
    const sizes = faces.map(() => ({ w: 140, h: 16 }));
    const out = layoutLabels(faces, sizes, 600, 450);
    for (let a = 0; a < out.length; a++) for (let b = a + 1; b < out.length; b++) expect(overlap(out[a]!, out[b]!)).toBe(false);
    out.forEach((p) => { expect(p.x).toBeGreaterThanOrEqual(0); expect(p.x + p.w).toBeLessThanOrEqual(600); expect(p.y).toBeGreaterThanOrEqual(0); });
  });
  it("puts a lone label right above its face and inside the photo", () => {
    const [p] = layoutLabels([{ x: 0, y: 5, w: 20, h: 20 }], [{ w: 80, h: 16 }], 300, 200);
    expect(p!.x).toBe(0);
    expect(p!.y).toBeGreaterThanOrEqual(0);
    expect(p!.index).toBe(0);
  });
});

describe("layoutLabels and faces", () => {
  it("does not cover another face when there is room elsewhere", () => {
    const faces = [{ x: 100, y: 100, w: 30, h: 30 }, { x: 140, y: 80, w: 30, h: 30 }, { x: 180, y: 100, w: 30, h: 30 }];
    const out = layoutLabels(faces, faces.map(() => ({ w: 110, h: 16 })), 600, 450);
    out.forEach((p) => faces.forEach((f) => expect(overlap(p, f)).toBe(false)));
  });
});
