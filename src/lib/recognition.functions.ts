// Face recognition server side. Faces are detected and turned into 512-d ArcFace embeddings
// in the teacher's browser (src/lib/face-engine.ts). Stored templates never leave the
// server: matching against them happens here.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { syncRoster } from "./roster";
import { DEFAULT_THRESHOLD, SAME_FACE, LEARNED_VERSION, LEARN_RULES, MODEL_VERSION, isJunkUnknown, matchClass, proposeStatuses, similarity } from "./matching";

const descriptor = z.array(z.number().finite()).length(512);
const box = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });

async function assertStaff(supabase: any, userId: string) {
  const { data } = await supabase.rpc("is_staff", { _user_id: userId });
  if (!data) throw new Error("Not authorized");
}

export const getRecognitionStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async () => ({
    configured: true,
    threshold: Number(process.env["ARCFACE_THRESHOLD"] ?? DEFAULT_THRESHOLD),
  }));

export const enrollFace = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ studentId: z.string().uuid(), descriptor, modelVersion: z.string().max(60) }).parse(d))
  .handler(async ({ data, context }) => {
    await assertStaff(context.supabase, context.userId);
    const { data: student } = await context.supabase
      .from("students").select("id, class_id, biometric_consent").eq("id", data.studentId).single();
    if (!student) return { ok: false, message: "Student not found." };
    if (!student.biometric_consent) return { ok: false, message: "Consent not recorded for this student." };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { count } = await supabaseAdmin.from("face_embeddings").select("id", { count: "exact", head: true }).eq("student_id", data.studentId).eq("model_version", MODEL_VERSION);
    if ((count ?? 0) >= 5) return { ok: false, message: "Already has 5 reference faces. Remove them to re-enrol." };
    const { error } = await supabaseAdmin.from("face_embeddings").insert({
      student_id: data.studentId, embedding: data.descriptor, model_version: MODEL_VERSION,
    });
    if (error) return { ok: false, message: "Could not save face template." };
    // The same person saved twice makes both entries tie, so neither is marked automatically.
    let sameFaceAs: string | null = null;
    if (student.class_id) {
      const { data: mates } = await context.supabase.from("students").select("id, full_name").eq("class_id", student.class_id).neq("id", student.id);
      if (mates?.length) {
        const { data: embs } = await supabaseAdmin.from("face_embeddings").select("student_id, embedding").in("student_id", mates.map((m) => m.id)).eq("model_version", MODEL_VERSION);
        let best = SAME_FACE;
        for (const e of embs ?? []) { const s = similarity(data.descriptor, e.embedding); if (s >= best) { best = s; sameFaceAs = mates.find((m) => m.id === e.student_id)?.full_name ?? null; } }
      }
    }
    return { ok: true, message: sameFaceAs ? `Saved, but this face looks the same as ${sameFaceAs}.` : "Reference face saved.", sameFaceAs };
  });

export const getEmbeddingCounts = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertStaff(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data } = await supabaseAdmin.from("face_embeddings").select("student_id").eq("model_version", MODEL_VERSION);
    const counts: Record<string, number> = {};
    for (const r of data ?? []) counts[r.student_id] = (counts[r.student_id] ?? 0) + 1;
    return counts;
  });

export const deleteEmbeddings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ studentId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertStaff(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await supabaseAdmin.from("face_embeddings").delete().eq("student_id", data.studentId);
    return { ok: true };
  });

export const matchClassFaces = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({ sessionId: z.string().uuid(), faces: z.array(z.object({ box, descriptor, quality: z.number().min(0).max(1).optional(), score: z.number().min(0).max(1).optional() })).max(200) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    // Independent lookups run together instead of one after another.
    const [, { data: session }] = await Promise.all([
      assertStaff(context.supabase, context.userId),
      context.supabase.from("attendance_sessions").select("id, class_id, status").eq("id", data.sessionId).single(),
    ]);
    if (!session || session.status !== "draft") return { ok: false, message: "Session not found or already confirmed.", matched: 0 };

    await syncRoster(context.supabase, session.id, session.class_id);
    const { data: students } = await context.supabase.from("students").select("id, biometric_consent").eq("class_id", session.class_id);
    const consented = (students ?? []).filter((s) => s.biometric_consent).map((s) => s.id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const gallery = new Map<string, number[][]>();
    if (consented.length) {
      const { data: embs } = await supabaseAdmin.from("face_embeddings").select("student_id, embedding").in("student_id", consented).in("model_version", [MODEL_VERSION, LEARNED_VERSION]);
      for (const e of embs ?? []) gallery.set(e.student_id, [...(gallery.get(e.student_id) ?? []), e.embedding]);
    }

    // Whole-class assignment with quality-aware, margin-checked acceptance (see matching.ts).
    const all = matchClass(data.faces, gallery);
    // Leave out boxes that are almost certainly not students (posters, pictures, textures).
    const keep = all.map((f, i) => (isJunkUnknown(f, data.faces[i]!.score, data.faces[i]!.quality) ? -1 : i)).filter((i) => i >= 0);
    const faces = keep.map((i) => all[i]!);
    const proposed = proposeStatuses((students ?? []).map((s) => s.id), faces);

    // Proposed absences stay unverified: the teacher must explicitly confirm each one
    // on the review screen before the session can be saved. Confident present matches
    // are still shown for review but count as verified proposals.
    // All writes go out together (one round-trip of latency instead of one per student).
    const writes: PromiseLike<{ error: unknown }>[] = [
      context.supabase.from("attendance_sessions")
        .update({ faces: faces as never, faces_detected: faces.length, recognition_used: true }).eq("id", session.id),
    ];
    for (const [student_id, p] of Object.entries(proposed)) {
      writes.push(context.supabase.from("attendance_records")
        .update({
          attendance_status: p.status,
          match_similarity: p.similarity,
          verification_status: p.status === "present" ? "verified" : "unverified",
          verified_by: p.status === "present" ? context.userId : null,
          verified_at: p.status === "present" ? new Date().toISOString() : null,
        })
        .eq("session_id", session.id).eq("student_id", student_id));
    }
    const failed = (await Promise.all(writes)).filter((r) => r.error).length;
    if (failed) return { ok: false, matched: 0, message: `Could not save ${failed} recognition result(s). Please try again.` };
    const matched = faces.filter((f) => f.state === "matched").length;
    return { ok: true, matched, enrolled: gallery.size, students: students?.length ?? 0, keep, message: `${faces.length} faces found, ${matched} matched.` };
  });

/**
 * Self-learning: after a session is confirmed, faces the teacher verified become extra references
 * for those students ("learned" templates, at most LEARN_RULES.perStudent each, newest kept).
 * Real class photos differ from the enrolment photo (distance, angle, light), so each confirmed
 * session makes the next recognition of that class more accurate.
 */
export const learnFromSession = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({ sessionId: z.string().uuid(), faces: z.array(z.object({ studentId: z.string().uuid(), descriptor, quality: z.number().min(0).max(1) })).max(200) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertStaff(context.supabase, context.userId);
    const { data: session } = await context.supabase.from("attendance_sessions").select("id, class_id, status").eq("id", data.sessionId).single();
    if (!session || session.status !== "confirmed") return { ok: false, learned: 0 };
    const { data: records } = await context.supabase.from("attendance_records")
      .select("student_id, attendance_status, students(biometric_consent)").eq("session_id", session.id);
    const presentConsented = new Set((records ?? [])
      .filter((r) => r.attendance_status === "present" && (r.students as { biometric_consent?: boolean } | null)?.biometric_consent)
      .map((r) => r.student_id));
    const candidates = data.faces.filter((f) => presentConsented.has(f.studentId) && f.quality >= LEARN_RULES.minQuality);
    if (!candidates.length) return { ok: true, learned: 0 };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const ids = [...new Set(candidates.map((f) => f.studentId))];
    const { data: embs } = await supabaseAdmin.from("face_embeddings")
      .select("id, student_id, embedding, model_version, created_at").in("student_id", ids).in("model_version", [MODEL_VERSION, LEARNED_VERSION]);
    let learned = 0;
    for (const f of candidates) {
      const mine = (embs ?? []).filter((e) => e.student_id === f.studentId);
      const refs = mine.filter((e) => e.model_version === MODEL_VERSION);
      // No face photo yet: the match can only come from the teacher naming this face, so a clear
      // one becomes the student's first reference and they are recognised from now on.
      if (!refs.length) {
        if (f.quality < LEARN_RULES.firstRefQuality) continue;
        const { error } = await supabaseAdmin.from("face_embeddings").insert({ student_id: f.studentId, embedding: f.descriptor, model_version: MODEL_VERSION });
        if (!error) learned++;
        continue;
      }
      // Safety: the face must still resemble the student's own enrolment photos.
      if (Math.max(...refs.map((e) => similarity(f.descriptor, e.embedding))) < LEARN_RULES.minRefSimilarity) continue;
      const { error } = await supabaseAdmin.from("face_embeddings").insert({ student_id: f.studentId, embedding: f.descriptor, model_version: LEARNED_VERSION });
      if (error) continue;
      learned++;
      const old = mine.filter((e) => e.model_version === LEARNED_VERSION).sort((x, y) => x.created_at.localeCompare(y.created_at));
      const excess = old.length + 1 - LEARN_RULES.perStudent;
      if (excess > 0) await supabaseAdmin.from("face_embeddings").delete().in("id", old.slice(0, excess).map((e) => e.id));
    }
    return { ok: true, learned };
  });
