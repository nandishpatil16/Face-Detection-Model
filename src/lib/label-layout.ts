// Places name labels next to face boxes so that no two labels overlap.
// Everything is in rendered pixels of the photo.
export type Box = { x: number; y: number; w: number; h: number };
export type Placed = Box & { index: number };

const hit = (a: Box, b: Box, gap = 2) =>
  a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/**
 * faces: face boxes in px. sizes: each label's width/height in px.
 * Tries above the face, below it, then further up/down, then sideways; picks the first
 * spot that collides with no placed label. Faces are processed left to right, top to bottom.
 */
export function layoutLabels(faces: Box[], sizes: { w: number; h: number }[], W: number, H: number): Placed[] {
  const order = faces.map((_, i) => i).sort((a, b) => faces[a]!.y - faces[b]!.y || faces[a]!.x - faces[b]!.x);
  const placed: Placed[] = [];
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  for (const i of order) {
    const f = faces[i]!;
    const { w, h } = sizes[i]!;
    const cx = f.x + f.w / 2 - w / 2;
    const cands: { x: number; y: number }[] = [];
    for (let k = 0; k < 6; k++) {
      cands.push({ x: cx, y: f.y - h - 2 - k * (h + 2) });       // above, stacking upward
      cands.push({ x: cx, y: f.y + f.h + 2 + k * (h + 2) });     // below, stacking downward
    }
    cands.push({ x: f.x + f.w + 2, y: f.y }, { x: f.x - w - 2, y: f.y });
    let best: Placed | null = null, fallback: Placed | null = null;
    for (const c of cands) {
      const r: Placed = { x: clamp(c.x, 0, Math.max(0, W - w)), y: clamp(c.y, 0, Math.max(0, H - h)), w, h, index: i };
      if (placed.some((p) => hit(p, r))) continue;
      // Prefer a spot that also leaves every face uncovered; otherwise accept covering a face.
      if (!faces.some((fb) => hit(fb, r, 0))) { best = r; break; }
      fallback ??= r;
    }
    best ??= fallback;
    placed.push(best ?? { x: clamp(cx, 0, Math.max(0, W - w)), y: clamp(f.y - h - 2, 0, Math.max(0, H - h)), w, h, index: i });
  }
  return placed.sort((a, b) => a.index - b.index);
}
