// After attendance is saved: tell the parents of every absent student.
//  - Automatic SMS (when set up on the server — free through the teacher's own Android phone).
//  - Or one tap per parent: WhatsApp / SMS opens on the teacher's phone with the message written.
// The app remembers who was notified so nobody gets two messages.
import { forwardRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Loader2, Zap } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { getSmsStatus, sendAbsenceSms } from "@/lib/sms.functions";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { BellRing, CheckCircle2, MessageCircle, MessageSquareText, Send } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { absenceMessage, smsLink, whatsappLink } from "@/lib/phone";

export type AlertRecord = {
  id: string;
  student_id: string;
  parent_notified_at: string | null;
  parent_notify_note: string;
  students: { full_name: string; roll_number: string; parent_phone: string } | null;
};

type Props = { sessionId: string; subject: string; className: string; date: string; absent: AlertRecord[] };

const AUTO_KEY = "rc-auto-sms";
/** Whether this device sends absence SMS automatically when attendance is saved (default: yes). */
export const autoSmsEnabled = () => typeof localStorage === "undefined" || localStorage.getItem(AUTO_KEY) !== "off";

export function useSmsStatus() {
  const status = useServerFn(getSmsStatus);
  return useQuery({ queryKey: ["sms-status"], queryFn: () => status(), staleTime: 10 * 60_000 });
}

/** Sends the absence SMS for a saved session and reports the result as a toast. */
export function useSendAbsenceSms(sessionId: string) {
  const send = useServerFn(sendAbsenceSms);
  const qc = useQueryClient();
  return async () => {
    try {
      const r = await send({ data: { sessionId } });
      if (r.sent || r.failed) (r.ok ? toast.success : toast.warning)(r.message, { duration: 8000 });
      else if (!r.ok) toast.error(r.message);
      return r;
    } catch {
      toast.error("Could not send the SMS. Check your internet connection and try again.");
      return null;
    } finally {
      qc.invalidateQueries({ queryKey: ["session", sessionId] });
    }
  };
}

export const ParentAlerts = forwardRef<HTMLElement, Props>(function ParentAlerts({ sessionId, subject, className, date, absent }, ref) {
  const qc = useQueryClient();
  const { data: sms } = useSmsStatus();
  const sendAll = useSendAbsenceSms(sessionId);
  const [sending, setSending] = useState(false);
  const [auto, setAuto] = useState(autoSmsEnabled);
  const withPhone = absent.filter((r) => r.students?.parent_phone);
  const pending = withPhone.filter((r) => !r.parent_notified_at);
  const missing = absent.length - withPhone.length;

  function open(r: AlertRecord, via: "whatsapp" | "sms") {
    const phone = r.students?.parent_phone ?? "";
    const text = absenceMessage({ student: r.students?.full_name ?? "Your ward", subject, className, date });
    const url = via === "whatsapp" ? whatsappLink(phone, text) : smsLink(phone, text);
    if (!url) return void toast.error("This parent's number looks wrong. Fix it on the Students page.");
    if (via === "whatsapp") window.open(url, "_blank", "noopener");
    else window.location.href = url;
    // Remember it (best effort: the teacher still presses Send in WhatsApp / Messages).
    supabase.from("attendance_records").update({ parent_notified_at: new Date().toISOString(), parent_notify_note: via === "whatsapp" ? "WhatsApp opened" : "SMS app opened" }).eq("id", r.id)
      .then(({ error }) => { if (!error) qc.invalidateQueries({ queryKey: ["session", sessionId] }); });
  }

  if (absent.length === 0) return null;
  return (
    <section ref={ref} className="no-print mb-6 overflow-hidden rounded-lg border bg-card">
      <div className="flex flex-col gap-3 border-b px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-md bg-destructive/10 text-destructive"><BellRing className="h-4 w-4" /></span>
          <div>
            <h2 className="font-semibold leading-tight">Parent alerts</h2>
            <p className="text-sm text-muted-foreground">
              {absent.length} absent · {withPhone.length - pending.length} notified · {pending.length} to send
              {missing > 0 && <> · <span className="text-warning-foreground">{missing} without a parent number</span></>}
            </p>
          </div>
        </div>
        {pending.length > 0 && (sms?.configured ? (
          <Button disabled={sending} className="w-full sm:w-auto"
            onClick={async () => { setSending(true); await sendAll(); setSending(false); }}>
            {sending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}Send SMS to all ({pending.length})
          </Button>
        ) : (
          <Button onClick={() => open(pending[0]!, "whatsapp")} className="w-full sm:w-auto">
            <Send className="mr-2 h-4 w-4" />Notify next on WhatsApp ({pending.length})
          </Button>
        ))}
      </div>
      {sms && (
        <div className="flex items-center gap-3 border-b bg-muted/30 px-4 py-2 text-xs text-muted-foreground">
          <Zap className="h-3.5 w-3.5 shrink-0" />
          {sms.configured ? (
            <label className="flex flex-1 items-center justify-between gap-3">
              <span>Send SMS automatically when attendance is saved{sms.provider === "phone" ? " (free, from your phone)" : ""}</span>
              <Switch checked={auto} onCheckedChange={(v) => { setAuto(v); localStorage.setItem(AUTO_KEY, v ? "on" : "off"); }} />
            </label>
          ) : (
            <span>Automatic SMS is not set up — messages open in WhatsApp / SMS for you to send. Free setup: see “Automatic SMS” in the README.</span>
          )}
        </div>
      )}
      <ul className="divide-y">
        {absent.map((r) => {
          const phone = r.students?.parent_phone;
          return (
            <li key={r.id} className="flex flex-col gap-2 px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{r.students?.full_name}{r.students?.roll_number && <span className="font-normal text-muted-foreground"> · Roll {r.students.roll_number}</span>}</p>
                <p className="text-xs text-muted-foreground">
                  {phone ? <>Parent: {phone}</> : <>No parent number — <Link to="/students" className="underline">add it on Students</Link></>}
                  {r.parent_notified_at && <span className="ml-2 inline-flex items-center text-success"><CheckCircle2 className="mr-1 h-3.5 w-3.5" />{r.parent_notify_note || "Notified"} · {new Date(r.parent_notified_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>}
                  {!r.parent_notified_at && r.parent_notify_note && <span className="ml-2 text-destructive">{r.parent_notify_note}</span>}
                </p>
              </div>
              {phone && (
                <div className="flex shrink-0 gap-2">
                  <Button size="sm" variant={r.parent_notified_at ? "ghost" : "outline"} onClick={() => open(r, "whatsapp")}><MessageCircle className="mr-1.5 h-4 w-4" />WhatsApp</Button>
                  <Button size="sm" variant={r.parent_notified_at ? "ghost" : "outline"} onClick={() => open(r, "sms")}><MessageSquareText className="mr-1.5 h-4 w-4" />SMS</Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
});
