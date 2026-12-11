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
