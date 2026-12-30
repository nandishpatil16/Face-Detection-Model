// Attendance session steps that need the server: the database lets only a session's own teacher
// (or an administrator) change it, and class photos can't be overwritten from the browser.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { syncRoster } from "./roster";

/**
 * There is one session per class, subject and date. When a colleague (or the same teacher with
 * another account) started it and never saved it, the signed-in teacher can continue it.
 * Saved attendance is never handed over.
 */
export const claimDraft = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ sessionId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: staff } = await context.supabase.rpc("is_staff", { _user_id: context.userId });
    if (!staff) throw new Error("Not authorized");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: row, error } = await supabaseAdmin.from("attendance_sessions")
      .update({ teacher_id: context.userId }).eq("id", data.sessionId).eq("status", "draft").select("id, class_id").maybeSingle();
    if (error || !row) return { ok: false, message: "This attendance was saved by another account, so it can't be changed here." };
    await syncRoster(supabaseAdmin, row.id, row.class_id);
    return { ok: true, message: "You can now continue this attendance." };
  });

/** Points the session to its newly uploaded photo and removes the photo it replaces. */
export const attachPhoto = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ sessionId: z.string().uuid(), path: z.string().max(120) }).parse(d))
  .handler(async ({ data, context }) => {
    if (!data.path.startsWith(data.sessionId)) return { ok: false, message: "Wrong photo for this session." };
    const { data: before } = await context.supabase.from("attendance_sessions").select("photo_path").eq("id", data.sessionId).single();
    // Runs with the teacher's own rights: only the session's teacher or an administrator succeeds.
    const { data: row, error } = await context.supabase.from("attendance_sessions")
      .update({ photo_path: data.path }).eq("id", data.sessionId).select("id").maybeSingle();
    if (error || !row) return { ok: false, message: error?.message ?? "This session belongs to another account." };
    if (before?.photo_path && before.photo_path !== data.path) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      await supabaseAdmin.storage.from("class-photos").remove([before.photo_path]);
    }
    return { ok: true, message: "" };
  });
