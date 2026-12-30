// Pure, testable rules for turning raw recognition-service output into reviewable faces.
// A similarity score is NOT a probability — it is only compared against a configured threshold.

export type Box = { x: number; y: number; w: number; h: number }; // fractions of image size (0..1)

export type RawFace = {
  box: Box;
  student_id: string | null;
  similarity: number | null;
};

export type FaceState = "matched" | "uncertain" | "unknown";

export type ResolvedFace = {
  box: Box;
  student_id: string | null;
  similarity: number | null;
  state: FaceState;
  duplicate?: boolean;
};

export type ProposedStatus = "present" | "absent" | "needs_review";

export const MODEL_VERSION = "arcface-r50-scrfd10g-v2";
// ArcFace R50 cosine similarity. Same person is typically 0.5–0.85, different people stay
// below ~0.2. >= 0.4 is a match, 0.3–0.4 goes to review, below 0.3 is unknown.
export const DEFAULT_THRESHOLD = 0.3;
export const UNCERTAIN_MARGIN = 0.1;

export function classify(similarity: number | null, threshold: number): FaceState {
  if (similarity == null || similarity < threshold) return "unknown";
  if (similarity < threshold + UNCERTAIN_MARGIN) return "uncertain";
  return "matched";
}

/** Classifies each face and guarantees one student is matched to at most one face. */
export function resolveFaces(
  raw: RawFace[],
  threshold: number,
  allowedStudentIds?: Set<string>,
): ResolvedFace[] {
  const faces: ResolvedFace[] = raw.map((f) => {
    const allowed = f.student_id && (!allowedStudentIds || allowedStudentIds.has(f.student_id));
    const state = allowed ? classify(f.similarity, threshold) : "unknown";
    return {
      box: f.box,
      student_id: state === "unknown" ? null : f.student_id,
      similarity: f.similarity,
      state,
    };
  });

  const best = new Map<string, number>();
  faces.forEach((f, i) => {
    if (!f.student_id) return;
    const prev = best.get(f.student_id);
    if (prev === undefined || (f.similarity ?? 0) > (faces[prev].similarity ?? 0)) {
      best.set(f.student_id, i);
    }
  });
  return faces.map((f, i) =>
    f.student_id && best.get(f.student_id) !== i
      ? { ...f, student_id: null, state: "unknown", duplicate: true }
      : f,
  );
}

/**
 * Proposed status per student. Confident matches are proposed "present"; enrolled students
 * with no confident match are proposed "absent" — a proposal only, which the teacher must
 * explicitly confirm before it is saved (handled via verification_status on the record).
 */
export function proposeStatuses(
  studentIds: string[],
  faces: ResolvedFace[],
): Record<string, { status: ProposedStatus; similarity: number | null }> {
  const out: Record<string, { status: ProposedStatus; similarity: number | null }> = {};
  for (const id of studentIds) out[id] = { status: "absent", similarity: null };
  for (const f of faces) {
    if (!f.student_id || !(f.student_id in out)) continue;
    out[f.student_id] = {
      status: f.state === "matched" ? "present" : f.state === "uncertain" ? "needs_review" : "absent",
      similarity: f.similarity,
    };
  }
  return out;
}

/** Cosine similarity between L2-normalised ArcFace embeddings (higher is closer). Not a probability. */
export function similarity(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i]! * b[i]!; na += a[i]! ** 2; nb += b[i]! ** 2; }
  return dot / (Math.sqrt(na * nb) || 1);
}

/** Best enrolled student for one descriptor across all of that student's templates. */
export function bestMatch(
  descriptor: number[],
  gallery: Map<string, number[][]>,
): { student_id: string | null; similarity: number | null } {
  let best: { student_id: string | null; similarity: number | null } = { student_id: null, similarity: null };
  for (const [id, templates] of gallery) {
    for (const t of templates) {
      const s = similarity(descriptor, t);
      if (best.similarity === null || s > best.similarity) best = { student_id: id, similarity: s };
    }
  }
  return best;
}

/**
 * Assigns students to faces for a whole photo at once: every (face, student) pair is ranked by
 * similarity and taken greedily, so each student goes to their single best face and a face that
 * "loses" its first choice can still be matched to its next most similar student. A face whose
 * candidates are all taken keeps its best similarity but no student.
 */
export function assignFaces(
  descriptors: number[][],
  gallery: Map<string, number[][]>,
): { student_id: string | null; similarity: number | null }[] {
  const pairs: { f: number; id: string; s: number }[] = [];
  descriptors.forEach((d, f) => {
    for (const [id, templates] of gallery) {
      let s = -1;
      for (const t of templates) s = Math.max(s, similarity(d, t));
      pairs.push({ f, id, s });
    }
  });
  pairs.sort((a, b) => b.s - a.s);
  const out = descriptors.map(() => ({ student_id: null as string | null, similarity: null as number | null }));
  const faceDone = new Set<number>(), taken = new Set<string>();
  for (const p of pairs) {
    if (out[p.f]!.similarity === null) out[p.f]!.similarity = p.s; // best overall, for display
    if (faceDone.has(p.f) || taken.has(p.id)) continue;
    out[p.f] = { student_id: p.id, similarity: p.s };
    faceDone.add(p.f);
    taken.add(p.id);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Whole-class matching (ClassLens v3)
//
// 1. Every face is scored against every student: the best of the student's reference templates
//    and of their mean template (the mean is steadier for blurry, distant faces).
// 2. Students are assigned to faces with the Hungarian algorithm: the globally best one-to-one
//    assignment, so 70 similar-looking students cannot "steal" each other's faces.
// 3. A match is only auto-accepted when it is both similar enough AND clearly ahead of the next
//    most similar student (margin). Close calls go to the teacher for review instead of guessing.
//    Small, low-detail faces need a larger margin.
// ---------------------------------------------------------------------------------------------

export type ClassFaceInput = { box: Box; descriptor: number[]; quality?: number | null | undefined; score?: number | null | undefined };

/** Templates learned from confirmed class photos are stored under this version tag. */
export const LEARNED_VERSION = `${MODEL_VERSION}:class`;
export const LEARN_RULES = { minQuality: 0.15, minRefSimilarity: 0.2, perStudent: 3, firstRefQuality: 0.4 };
/** Two students whose photos are at least this similar are almost certainly the same person. */
export const SAME_FACE = 0.65;

export const MATCH_RULES = {
  accept: 0.4, // similarity that is a confident match with a small lead
  acceptWithMargin: 0.3, // lower similarity accepted when it clearly beats every other student
  margin: 0.1, // required lead over the runner-up for acceptWithMargin
  review: 0.24, // below this a face is unknown
};

function mean(templates: number[][]): number[] {
  const m = new Array<number>(templates[0]!.length).fill(0);
  for (const t of templates) for (let i = 0; i < t.length; i++) m[i]! += t[i]!;
  let n = 0; for (const x of m) n += x * x; n = Math.sqrt(n) || 1;
  return m.map((x) => x / n);
}

export function scoreMatrix(descriptors: number[][], gallery: Map<string, number[][]>) {
  const ids = [...gallery.keys()];
  const refs = ids.map((id) => {
    const ts = gallery.get(id)!;
    return ts.length > 1 ? [...ts, mean(ts)] : ts;
  });
  const S = descriptors.map((d) => refs.map((ts) => { let s = -1; for (const t of ts) s = Math.max(s, similarity(d, t)); return s; }));
  return { ids, S };
}

/** Hungarian algorithm (maximisation) on an n x m matrix; returns column per row or -1. */
export function hungarian(W: number[][]): number[] {
  const n = W.length, m = n ? W[0]!.length : 0;
  if (!n || !m) return W.map(() => -1);
  const N = Math.max(n, m);
  let max = 0; for (const r of W) for (const v of r) max = Math.max(max, v);
  // Square cost matrix (minimisation), padded with zero-weight dummies.
  const cost = (i: number, j: number) => (i < n && j < m ? max - W[i]![j]! : max);
  const u = new Float64Array(N + 1), v = new Float64Array(N + 1), p = new Int32Array(N + 1), way = new Int32Array(N + 1);
  for (let i = 1; i <= N; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Float64Array(N + 1).fill(Infinity), used = new Uint8Array(N + 1);
    do {
      used[j0] = 1;
      const i0 = p[j0]!;
      let delta = Infinity, j1 = 0;
      for (let j = 1; j <= N; j++) {
        if (used[j]) continue;
        const cur = cost(i0 - 1, j - 1) - u[i0]! - v[j]!;
        if (cur < minv[j]!) { minv[j] = cur; way[j] = j0; }
        if (minv[j]! < delta) { delta = minv[j]!; j1 = j; }
      }
      for (let j = 0; j <= N; j++) {
        if (used[j]) { u[p[j]!]! += delta; v[j]! -= delta; } else minv[j]! -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]!; p[j0] = p[j1]!; j0 = j1; } while (j0);
  }
  const out = new Array<number>(n).fill(-1);
  for (let j = 1; j <= N; j++) if (p[j]! >= 1 && p[j]! <= n && j <= m) out[p[j]! - 1] = j - 1;
  return out;
}

export function matchClass(
  faces: ClassFaceInput[],
  gallery: Map<string, number[][]>,
  rules = MATCH_RULES,
  allowedStudentIds?: Set<string>,
): ResolvedFace[] {
  const allowed = new Map([...gallery].filter(([id]) => !allowedStudentIds || allowedStudentIds.has(id)));
  const { ids, S } = scoreMatrix(faces.map((f) => f.descriptor), allowed);
  // Only pairs that could at least be reviewed take part in the assignment.
  const W = S.map((row) => row.map((s) => (s >= rules.review ? s - rules.review + 1e-3 : 0)));
  const col = hungarian(W);
  return faces.map((f, i) => {
    const row = S[i] ?? [];
    const best = row.length ? Math.max(...row) : null;
    const j = col[i]!;
    if (j < 0 || W[i]![j]! <= 0) return { box: f.box, student_id: null, similarity: best, state: "unknown" as const };
    const s = row[j]!;
    // Lead over the runner-up: other students for this face, and other faces for this student.
    let other = -1;
    row.forEach((x, k) => { if (k !== j) other = Math.max(other, x); });
    S.forEach((r, k) => { if (k !== i) other = Math.max(other, r[j]!); });
    const q = f.quality ?? 1;
    const need = rules.margin * (q < 0.3 ? 1.5 : 1);
    const confident = s >= rules.accept ? s - other >= need * 0.5 : s >= rules.acceptWithMargin && s - other >= need;
    return { box: f.box, student_id: ids[j]!, similarity: s, state: confident ? ("matched" as const) : ("uncertain" as const) };
  });
}

/**
 * An unidentified detection that is probably not a person in the room: a low-confidence box
 * (poster, cartoon, texture) or a tiny, not-very-confident one. Such boxes are left out of the
 * review screen; every identified or possible student is always kept. Deliberately lenient:
 * hiding a real student looks like the app missed them, which is worse than one extra box.
 */
export function isJunkUnknown(f: { state: FaceState }, score: number | null | undefined, quality: number | null | undefined) {
  if (f.state !== "unknown" || score == null) return false;
  return score < 0.6 || ((quality ?? 1) < 0.15 && score < 0.75);
}
