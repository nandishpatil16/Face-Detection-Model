import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ChevronRight, Download, X } from "lucide-react";
import { useInstall } from "@/hooks/use-install";
import { supabase } from "@/integrations/supabase/client";
import { classLabel, useMe } from "@/hooks/use-session";
import { PageHeader, EmptyState, StatCard } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

export const Route = createFileRoute("/_authenticated/dashboard")({
  head: () => ({ meta: [{ title: "Overview — RollCall" }] }),
  component: Dashboard,
});

function Dashboard() {
  const { data: me } = useMe();
  const { data, isLoading } = useQuery({
    queryKey: ["dashboard"],
    queryFn: async () => {
      const [{ count: students }, { count: classes }, { data: sessions }] = await Promise.all([
        supabase.from("students").select("id", { count: "exact", head: true }),
        supabase.from("classes").select("id", { count: "exact", head: true }),
        supabase.from("attendance_sessions").select("*, classes(class_name, section), attendance_records(attendance_status)")
          .order("attendance_date", { ascending: false }).order("created_at", { ascending: false }).limit(12),
      ]);
      const recent = (sessions ?? []).map((s) => {
        const c = { present: 0, absent: 0, needs_review: 0 };
        s.attendance_records.forEach((r) => c[r.attendance_status]++);
        return { ...s, c, total: s.attendance_records.length };
      });
      const latest = recent[0];
      return { students: students ?? 0, classes: classes ?? 0, recent, latest, drafts: recent.filter((s) => s.status === "draft").length };
    },
  });

  const latest = data?.latest;
  const setupNeeded = !isLoading && (data?.classes === 0 || data?.students === 0);

  return (
    <>
      <PageHeader title="Overview" description={me?.email ? `Signed in as ${me.email}` : undefined} />
      <InstallCard />

      {setupNeeded && (
        <div className="mb-6 rounded-lg border bg-card p-5">
          <h2 className="text-sm font-semibold">Finish setting up</h2>
          <ol className="mt-3 grid gap-3 text-sm sm:grid-cols-3">
            <SetupStep n={1} done={!!data?.classes} label="Create a class" to="/classes" />
            <SetupStep n={2} done={!!data?.students} label="Add students & reference photos" to="/students" />
            <SetupStep n={3} done={false} label="Take the first attendance" to="/attendance/new" />
          </ol>
        </div>
      )}

      <div className="mb-8 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <StatCard label="Enrolled students" value={isLoading ? "–" : data?.students} />
        <StatCard label="Present" tone="success" value={latest ? latest.c.present : "–"} hint="Latest session" />
        <StatCard label="Absent" tone="destructive" value={latest ? latest.c.absent : "–"} hint="Latest session" />
        <StatCard label="Needs review" tone="warning" value={latest ? latest.c.needs_review : "–"} hint="Latest session" />
        <StatCard label="Faces detected" value={latest?.faces_detected ?? "–"} hint="Latest session" />
      </div>

      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold">Recent sessions {data?.drafts ? <span className="ml-2 font-normal text-muted-foreground">· {data.drafts} awaiting confirmation</span> : null}</h2>
        <Link to="/reports" className="shrink-0 whitespace-nowrap text-sm text-primary hover:underline">All reports</Link>
      </div>
      {!isLoading && !data?.recent.length ? (
        <EmptyState title="No attendance taken yet" body="Sessions you create will appear here."
          action={<Button asChild size="sm"><Link to="/attendance/new">Take attendance</Link></Button>} />
      ) : (
        <div className="overflow-hidden rounded-lg border bg-card">
          <div className="hidden grid-cols-[1fr_140px_220px_110px_20px] gap-4 border-b bg-muted/50 px-4 py-2 text-xs font-medium text-muted-foreground md:grid">
            <span>Session</span><span>Date</span><span>Result</span><span>Status</span><span />
          </div>
          {data?.recent.map((s) => (
            <Link key={s.id} to="/sessions/$id" params={{ id: s.id }}
              className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 border-b px-4 py-3 text-sm last:border-0 hover:bg-muted/40 md:grid-cols-[1fr_140px_220px_110px_20px]">
              <div className="min-w-0"><p className="truncate font-medium">{s.subject}</p><p className="truncate text-xs text-muted-foreground">{s.classes ? classLabel(s.classes) : ""}</p></div>
              <span className="tabular text-muted-foreground md:order-none">{s.attendance_date}</span>
              <span className="tabular col-span-2 text-xs text-muted-foreground md:col-span-1">
                {s.c.present}/{s.total} present{s.c.needs_review ? ` · ${s.c.needs_review} to review` : ""}
              </span>
              <span className="hidden md:block"><Badge variant={s.status === "confirmed" ? "default" : "outline"}>{s.status === "confirmed" ? "Confirmed" : "Draft"}</Badge></span>
              <ChevronRight className="hidden h-4 w-4 text-muted-foreground md:block" />
            </Link>
          ))}
        </div>
      )}
    </>
  );
}

function SetupStep({ n, done, label, to }: { n: number; done: boolean; label: string; to: string }) {
  return (
    <li>
      <Link to={to} className="flex items-center gap-3 rounded-md border px-3 py-2.5 hover:bg-muted/50">
        <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs font-semibold ${done ? "bg-success text-success-foreground" : "bg-muted text-muted-foreground"}`}>{done ? "✓" : n}</span>
        <span className={done ? "text-muted-foreground line-through" : ""}>{label}</span>
      </Link>
    </li>
  );
}

function InstallCard() {
  const app = useInstall();
  const [hidden, setHidden] = useState(() => typeof localStorage !== "undefined" && localStorage.getItem("rc-install-dismissed") === "1");
  if (hidden || !(app.canPrompt || app.iosHint)) return null;
  const dismiss = () => { localStorage.setItem("rc-install-dismissed", "1"); setHidden(true); };
  return (
    <div className="mb-6 flex items-start gap-3 rounded-lg border bg-card p-4">
      <img src="/icon-192.png" alt="" className="h-10 w-10 shrink-0 rounded-lg" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">Install RollCall</p>
        <p className="text-xs text-muted-foreground">
          {app.canPrompt ? "Add it to your home screen — opens full-screen like a normal app."
            : "On iPhone: tap Share, then “Add to Home Screen”."}
        </p>
        {app.canPrompt && <Button size="sm" className="mt-2" onClick={() => app.install()}><Download className="mr-2 h-4 w-4" />Install app</Button>}
      </div>
      <button type="button" aria-label="Dismiss" onClick={dismiss} className="text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
    </div>
  );
}