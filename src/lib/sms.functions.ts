// Automatic absence SMS to parents. Runs on the server so the SMS password/key never reaches a
// browser. It reads and writes with the teacher's own login, so database rules apply: a teacher
// can only message parents of students absent in their own sessions (admins: any session).
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { absenceSms, indianMobile, sendFast2Sms, sendSmsGate, type SmsResult } from "./sms";

type Provider = { name: "phone" | "fast2sms"; send: (number: string, text: string) => Promise<SmsResult> };

function provider(): Provider | null {
  const user = process.env["SMSGATE_USERNAME"]?.trim();
  const pass = process.env["SMSGATE_PASSWORD"]?.trim();
  if (user && pass) {
    const baseUrl = process.env["SMSGATE_URL"]?.trim();
    return { name: "phone", send: (n, t) => sendSmsGate({ username: user, password: pass, ...(baseUrl ? { baseUrl } : {}) }, n, t) };
  }
  const key = process.env["FAST2SMS_API_KEY"]?.trim();
  if (key) return { name: "fast2sms", send: (n, t) => sendFast2Sms(key, n, t) };
  return null;
}

export const getSmsStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async () => {
    const p = provider();
    return { configured: !!p, provider: p?.name ?? null };
  });

const label = (c: { class_name: string; section: string; academic_year?: string } | null) =>
  c ? [c.class_name, c.section && `Sec ${c.section}`, c.academic_year].filter(Boolean).join(" - ") : "";

export const sendAbsenceSms = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ sessionId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const p = provider();
    if (!p) return { ok: false as const, message: "Automatic SMS is not set up yet.", sent: 0, failed: 0 };
    const db = context.supabase;

    const { data: session, error: sErr } = await db.from("attendance_sessions")
      .select("id, subject, attendance_date, status, classes(class_name, section, academic_year)").eq("id", data.sessionId).single();
    if (sErr || !session) return { ok: false as const, message: "Session not found.", sent: 0, failed: 0 };
    if (session.status !== "confirmed") return { ok: false as const, message: "Save the attendance first.", sent: 0, failed: 0 };

    const { data: candidates } = await db.from("attendance_records")
      .select("id, students(full_name, parent_phone)")
      .eq("session_id", data.sessionId).eq("attendance_status", "absent").is("parent_notified_at", null);
    const withPhone = (candidates ?? []).filter((r) => r.students?.parent_phone);
    if (withPhone.length === 0) return { ok: true as const, message: "No parents left to message.", sent: 0, failed: 0 };

    // Claim the rows first, so a second tap (or another device) can never send twice.
    const { data: claimed, error: cErr } = await db.from("attendance_records")
      .update({ parent_notified_at: new Date().toISOString(), parent_notify_note: "Sending SMS…" })
      .in("id", withPhone.map((r) => r.id)).is("parent_notified_at", null).select("id");
    if (cErr) return { ok: false as const, message: "You can only send messages for your own sessions.", sent: 0, failed: 0 };
    const claimedIds = new Set((claimed ?? []).map((r) => r.id));
    const jobs = withPhone.filter((r) => claimedIds.has(r.id));

    const className = label(session.classes as { class_name: string; section: string; academic_year?: string } | null);
    let sent = 0, failed = 0;
    let firstError = "";
    // A few at a time: the phone app queues them, and Fast2SMS handles small bursts fine.
    for (let i = 0; i < jobs.length; i += 3) {
      await Promise.all(jobs.slice(i, i + 3).map(async (r) => {
        const number = indianMobile(r.students!.parent_phone);
        const result: SmsResult = number
          ? await p.send(number, absenceSms({ student: r.students!.full_name, subject: session.subject, className, date: session.attendance_date }))
          : { ok: false, error: "Not a valid Indian mobile number." };
        if (result.ok) sent++; else { failed++; firstError ||= result.error; }
        await db.from("attendance_records").update(result.ok
          ? { parent_notify_note: p.name === "phone" ? "SMS sent from your phone" : "SMS sent" }
          : { parent_notified_at: null, parent_notify_note: `SMS failed: ${result.error}`.slice(0, 300) }).eq("id", r.id);
      }));
    }
    return {
      ok: failed === 0,
      message: failed === 0 ? `SMS sent to ${sent} parent${sent === 1 ? "" : "s"}.` : `${sent} sent, ${failed} failed: ${firstError}`,
      sent, failed,
    };
  });

/** Admin only: sends one test SMS to a number the admin types, to check the setup works. */
export const sendTestSms = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ phone: z.string().min(10).max(20) }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: roles } = await context.supabase.from("user_roles").select("role").eq("user_id", context.userId);
    if (!(roles ?? []).some((r) => r.role === "admin")) return { ok: false, message: "Only an administrator can send a test SMS." };
    const p = provider();
    if (!p) return { ok: false, message: "Automatic SMS is not set up yet." };
    const number = indianMobile(data.phone);
    if (!number) return { ok: false, message: "Enter a valid 10-digit Indian mobile number." };
    const r = await p.send(number, "ClassLens test message: automatic absence SMS is working.");
    return r.ok ? { ok: true, message: `Test SMS sent to ${number}.` } : { ok: false, message: r.error };
  });
