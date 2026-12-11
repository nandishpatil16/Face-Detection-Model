// Face recognition server side. Faces are detected and turned into 512-d ArcFace embeddings
// in the teacher's browser (src/lib/face-engine.ts). Stored templates never leave the
// server: matching against them happens here.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { syncRoster } from "./roster";
import { DEFAULT_THRESHOLD, MODEL_VERSION, assignFaces, proposeStatuses, resolveFaces, type RawFace } from "./matching";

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
      .from("students").select("id, biometric_consent").eq("id", data.studentId).single();
    if (!student) return { ok: false, message: "Student not found." };
    if (!student.biometric_consent) return { ok: false, message: "Consent not recorded for this student." };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { count } = await supabaseAdmin.from("face_embeddings").select("id", { count: "exact", head: true }).eq("student_id", data.studentId).eq("model_version", MODEL_VERSION);
    if ((count ?? 0) >= 5) return { ok: false, message: "Already has 5 reference faces. Remove them to re-enrol." };
    const { error } = await supabaseAdmin.from("face_embeddings").insert({
      student_id: data.studentId, embedding: data.descriptor, model_version: MODEL_VERSION,
    });
    if (error) return { ok: false, message: "Could not save face template." };
    return { ok: true, message: "Reference face saved." };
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
    z.object({ sessionId: z.string().uuid(), faces: z.array(z.object({ box, descriptor })).max(150) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const threshold = Number(process.env["ARCFACE_THRESHOLD"] ?? DEFAULT_THRESHOLD);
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
      const { data: embs } = await supabaseAdmin.from("face_embeddings").select("student_id, embedding").in("student_id", consented).eq("model_version", MODEL_VERSION);
      for (const e of embs ?? []) gallery.set(e.student_id, [...(gallery.get(e.student_id) ?? []), e.embedding]);
    }

    const assigned = assignFaces(data.faces.map((f) => f.descriptor), gallery);
    const raw: RawFace[] = data.faces.map((f, i) => ({ box: f.box, ...assigned[i]! }));
    const faces = resolveFaces(raw, threshold, new Set(gallery.keys()));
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
    return { ok: true, matched, enrolled: gallery.size, message: `${faces.length} faces found, ${matched} matched.` };
  });
