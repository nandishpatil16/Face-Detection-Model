// After attendance is saved: tell the parents of every absent student. Each message opens in the
// teacher's own WhatsApp or SMS app, already written (student, subject, class, date) — no SMS
// account or cost. The app remembers who was notified so nobody gets two messages.
import { forwardRef } from "react";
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
  students: { full_name: string; roll_number: string; parent_phone: string } | null;
};

type Props = { sessionId: string; subject: string; className: string; date: string; absent: AlertRecord[] };

export const ParentAlerts = forwardRef<HTMLElement, Props>(function ParentAlerts({ sessionId, subject, className, date, absent }, ref) {
  const qc = useQueryClient();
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
    supabase.from("attendance_records").update({ parent_notified_at: new Date().toISOString() }).eq("id", r.id)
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
        {pending.length > 0 && (
          <Button onClick={() => open(pending[0]!, "whatsapp")} className="w-full sm:w-auto">
            <Send className="mr-2 h-4 w-4" />Notify next on WhatsApp ({pending.length})
          </Button>
        )}
      </div>
      <ul className="divide-y">
        {absent.map((r) => {
          const phone = r.students?.parent_phone;
          return (
            <li key={r.id} className="flex flex-col gap-2 px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{r.students?.full_name}{r.students?.roll_number && <span className="font-normal text-muted-foreground"> · Roll {r.students.roll_number}</span>}</p>
                <p className="text-xs text-muted-foreground">
                  {phone ? <>Parent: {phone}</> : <>No parent number — <Link to="/students" className="underline">add it on Students</Link></>}
                  {r.parent_notified_at && <span className="ml-2 inline-flex items-center text-success"><CheckCircle2 className="mr-1 h-3.5 w-3.5" />Notified {new Date(r.parent_notified_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>}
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
