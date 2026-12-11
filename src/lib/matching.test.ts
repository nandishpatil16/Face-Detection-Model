import { describe, expect, it } from "vitest";
import { assignFaces, bestMatch, classify, proposeStatuses, resolveFaces } from "./matching";

const box = { x: 0, y: 0, w: 0.1, h: 0.1 };

describe("face matching rules", () => {
  it("labels a face below the threshold as unknown", () => {
    expect(classify(0.49, 0.5)).toBe("unknown");
  });

  it("labels a face just above the threshold as uncertain", () => {
    expect(classify(0.52, 0.5)).toBe("uncertain");
  });

  it("counts one student only once per session", () => {
    const faces = resolveFaces(
      [
        { box, student_id: "a", similarity: 0.8 },
        { box, student_id: "a", similarity: 0.9 },
      ],
      0.6,
    );
    expect(faces.filter((f) => f.student_id === "a")).toHaveLength(1);
    expect(faces[0].duplicate).toBe(true);
  });

  it("proposes absent for an enrolled student with no matching face", () => {
    const result = proposeStatuses(["a", "b"], resolveFaces([{ box, student_id: "a", similarity: 0.9 }], 0.6));
    expect(result.a.status).toBe("present");
    expect(result.b.status).toBe("absent");
  });

  it("sends uncertain matches to review instead of present", () => {
    const result = proposeStatuses(["a"], resolveFaces([{ box, student_id: "a", similarity: 0.61 }], 0.6));
    expect(result.a.status).toBe("needs_review");
  });
});

describe("descriptor matching", () => {
  it("picks the closest enrolled student", () => {
    const gallery = new Map([["a", [[1, 0]]], ["b", [[0, 1]]]]);
    expect(bestMatch([0.9, 0.1], gallery).student_id).toBe("a");
  });
  it("returns no student when nobody is enrolled", () => {
    expect(bestMatch([1, 0], new Map()).student_id).toBeNull();
  });
  it("scores an identical face template as 1", () => {
    expect(bestMatch([0.6, 0.8], new Map([["a", [[0.6, 0.8]]]])).similarity).toBeCloseTo(1);
  });
});

describe("whole-photo assignment", () => {
  const gallery = new Map([["a", [[1, 0, 0]]], ["b", [[0.8, 0.6, 0]]], ["c", [[0, 0, 1]]]]);
  it("gives each student to their best face and lets the other face take its next choice", () => {
    // Face 0 is very like a; face 1 is like a and b, but a is already taken by face 0.
    const r = assignFaces([[1, 0, 0], [0.95, 0.31, 0]], gallery);
    expect(r[0]!.student_id).toBe("a");
    expect(r[1]!.student_id).toBe("b");
  });
  it("never assigns one student twice", () => {
    const r = assignFaces([[1, 0, 0], [1, 0, 0], [1, 0, 0], [1, 0, 0]], gallery);
    const ids = r.map((x) => x.student_id).filter(Boolean);
    expect(new Set(ids).size).toBe(ids.length);
    expect(r[3]!.student_id).toBeNull();
  });
  it("returns no student for an empty gallery", () => {
    expect(assignFaces([[1, 0, 0]], new Map())[0]).toEqual({ student_id: null, similarity: null });
  });
});
