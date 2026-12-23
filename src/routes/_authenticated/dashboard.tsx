import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle, ArrowDownRight, ArrowRight, ArrowUpRight, BarChart3, Camera, CheckCircle2, ChevronRight, ClipboardList,
  Download, FileSpreadsheet, Minus, Users, X,
} from "lucide-react";
import { useInstall } from "@/hooks/use-install";
import { supabase } from "@/integrations/supabase/client";
import { classLabel, useMe } from "@/hooks/use-session";
import { useAppSettings } from "@/hooks/use-settings";
import { LogoMark } from "@/components/Logo";
import { EmptyState } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { isoDate, niceDate, parseDate } from "@/lib/report";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/dashboard")({
  head: () => ({ meta: [{ title: "Overview — ClassLens" }] }),
  component: Dashboard,
});

type Sess = {
  id: string; subject: string; attendance_date: string; status: string; class_id: string; created_at: string;
  classes: { class_name: string; section: string; academic_year: string } | null;
  attendance_records: { attendance_status: string; student_id: string }[];
};

const pct = (p: number, t: number) => (t ? (p / t) * 100 : null);
const fmtPct = (v: number | null) => (v == null ? "–" : `${v.toFixed(v >= 99.95 || v === 0 ? 0 : 1)}%`);

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

function Dashboard() {
  const { data: me } = useMe();
  const { data: settings } = useAppSettings();
  const min = settings?.min_attendance ?? 75;
  const today = isoDate(new Date());
  const now = new Date();
  const monthStart = isoDate(new Date(now.getFullYear(), now.getMonth(), 1));
  const prevMonthStart = isoDate(new Date(now.getFullYear(), now.getMonth() - 1, 1));
  const trendStart = (() => { const d = new Date(); d.setDate(d.getDate() - 13); return isoDate(d); })();
  const from = trendStart < prevMonthStart ? trendStart : prevMonthStart;

  const { data, isLoading } = useQuery({
    queryKey: ["dashboard", from],
    queryFn: async () => {
      const [{ data: sessions, error }, { data: students }, { count: classCount }] = await Promise.all([
        supabase.from("attendance_sessions")
          .select("id, subject, attendance_date, status, class_id, created_at, classes(class_name, section, academic_year), attendance_records(attendance_status, student_id)")
          .gte("attendance_date", from).order("attendance_date", { ascending: false }).order("created_at", { ascending: false }),
        supabase.from("students").select("id, full_name, roll_number, class_id"),
        supabase.from("classes").select("id", { count: "exact", head: true }),
      ]);
      if (error) throw error;
      return { sessions: (sessions ?? []) as unknown as Sess[], students: students ?? [], classCount: classCount ?? 0 };
    },
  });

  const stats = useMemo(() => {
    const sessions = data?.sessions ?? [];
    const confirmed = sessions.filter((s) => s.status === "confirmed");
    const sum = (list: Sess[]) => {
      let present = 0, total = 0;
      for (const s of list) for (const r of s.attendance_records) { total++; if (r.attendance_status === "present") present++; }
      return { present, total, pct: pct(present, total) };
    };
    const todayS = confirmed.filter((s) => s.attendance_date === today);
    const monthS = confirmed.filter((s) => s.attendance_date >= monthStart);
    const prevS = confirmed.filter((s) => s.attendance_date >= prevMonthStart && s.attendance_date < monthStart);

    // 14-day trend
    const days: { date: string; present: number; total: number; sessions: number; pct: number | null }[] = [];
    for (let i = 13; i >= 0; i--) {
      const d = new Date(); d.setDate(d.getDate() - i);
      const iso = isoDate(d);
      const list = confirmed.filter((s) => s.attendance_date === iso);
      const t = sum(list);
      days.push({ date: iso, present: t.present, total: t.total, sessions: list.length, pct: t.pct });
    }

    // Per class, this month
    const byClass = new Map<string, { label: string; present: number; total: number; sessions: number }>();
    for (const s of monthS) {
      const e = byClass.get(s.class_id) ?? { label: s.classes ? classLabel(s.classes) : "Class", present: 0, total: 0, sessions: 0 };
      e.sessions++;
      for (const r of s.attendance_records) { e.total++; if (r.attendance_status === "present") e.present++; }
      byClass.set(s.class_id, e);
    }
    const classes = [...byClass.values()].map((c) => ({ ...c, pct: pct(c.present, c.total) ?? 0 })).sort((a, b) => a.label.localeCompare(b.label));

    // Students below the minimum, this month
    const perStudent = new Map<string, { present: number; total: number }>();
    for (const s of monthS) for (const r of s.attendance_records) {
      const e = perStudent.get(r.student_id) ?? { present: 0, total: 0 };
      e.total++; if (r.attendance_status === "present") e.present++;
      perStudent.set(r.student_id, e);
    }
    const names = new Map((data?.students ?? []).map((s) => [s.id, s]));
    const atRisk = [...perStudent.entries()]
      .map(([id, v]) => ({ id, ...v, pct: pct(v.present, v.total) ?? 0, name: names.get(id)?.full_name ?? "Student", roll: names.get(id)?.roll_number ?? "" }))
      .filter((s) => s.pct < min).sort((a, b) => a.pct - b.pct);

    return {
      today: { ...sum(todayS), sessions: todayS.length, absent: sum(todayS).total - sum(todayS).present },
      month: sum(monthS), prev: sum(prevS), monthSessions: monthS.length,
      days, classes, atRisk,
      drafts: sessions.filter((s) => s.status === "draft"),
      recent: sessions.slice(0, 8),
    };
  }, [data, today, monthStart, prevMonthStart, min]);

  const students = data?.students.length ?? 0;
  const setupNeeded = !isLoading && (data?.classCount === 0 || students === 0);
  const delta = stats.month.pct != null && stats.prev.pct != null ? stats.month.pct - stats.prev.pct : null;
  const firstName = me?.name?.split(" ").find((w) => !/^(prof|dr|mr|mrs|ms)\.?$/i.test(w));

  return (
    <>
      <div className="mb-6 flex flex-col gap-4 border-b pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-sm text-muted-foreground">{now.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}{settings?.institution_name ? ` · ${settings.institution_name}` : ""}</p>
          <h1 className="mt-1 text-xl font-semibold md:text-2xl">{greeting()}{firstName ? `, ${firstName}` : ""}</h1>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" asChild><Link to="/reports"><FileSpreadsheet className="mr-2 h-4 w-4" />Reports</Link></Button>
          <Button asChild><Link to="/attendance/new"><Camera className="mr-2 h-4 w-4" />Take attendance</Link></Button>
        </div>
      </div>

      <InstallCard />

      {setupNeeded && (
        <div className="mb-6 rounded-lg border bg-card p-5">
          <h2 className="text-sm font-semibold">Finish setting up</h2>
          <ol className="mt-3 grid gap-3 text-sm sm:grid-cols-3">
            <SetupStep n={1} done={!!data?.classCount} label="Create a class" to="/classes" />
            <SetupStep n={2} done={students > 0} label="Add students & reference photos" to="/students" />
            <SetupStep n={3} done={false} label="Take the first attendance" to="/attendance/new" />
          </ol>
        </div>
      )}

      {/* KPIs */}
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Classes taken today" value={isLoading ? "–" : stats.today.sessions}
          hint={stats.today.sessions ? `${stats.today.present} present · ${stats.today.absent} absent` : "No confirmed attendance yet"} icon={ClipboardList} />
        <Kpi label="Today's attendance" value={fmtPct(stats.today.pct)} hint={stats.today.total ? `${stats.today.present} of ${stats.today.total} marks` : "—"} icon={CheckCircle2}
          tone={stats.today.pct == null ? undefined : stats.today.pct >= min ? "good" : "bad"} />
        <Kpi label="This month" value={fmtPct(stats.month.pct)} icon={BarChart3}
          hint={delta == null ? `${stats.monthSessions} classes held` : undefined}
          trend={delta == null ? undefined : delta} />
        <Kpi label={`Below ${min}%`} value={isLoading ? "–" : stats.atRisk.length} hint={`of ${students} students this month`} icon={AlertTriangle}
          tone={stats.atRisk.length ? "bad" : undefined} />
      </div>

      <div className="mb-6 grid gap-6 lg:grid-cols-3">
        <section className="rounded-lg border bg-card lg:col-span-2">
          <div className="flex items-center justify-between border-b px-4 py-3">
            <div><h2 className="font-semibold">Attendance trend</h2><p className="text-xs text-muted-foreground">Last 14 days · confirmed sessions</p></div>
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><span className="h-0 w-4 border-t-2 border-dashed border-muted-foreground/60" />{min}% minimum</span>
          </div>
          <TrendChart days={stats.days} min={min} />
        </section>

        <section className="flex flex-col rounded-lg border bg-card">
          <div className="border-b px-4 py-3"><h2 className="font-semibold">Needs attention</h2><p className="text-xs text-muted-foreground">Unfinished sessions and students below {min}%</p></div>
          <div className="flex-1 divide-y">
            {stats.drafts.slice(0, 3).map((s) => (
              <Link key={s.id} to="/sessions/$id" params={{ id: s.id }} className="flex items-center gap-3 px-4 py-2.5 hover:bg-muted/40">
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-warning/20 text-warning-foreground"><ClipboardList className="h-4 w-4" /></span>
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{s.subject} — not saved</span>
                  <span className="block truncate text-xs text-muted-foreground">{s.classes ? classLabel(s.classes) : ""} · {niceDate(s.attendance_date)}</span></span>
                <ChevronRight className="h-4 w-4 text-muted-foreground" />
              </Link>
            ))}
            {stats.atRisk.slice(0, 5).map((s) => (
              <div key={s.id} className="flex items-center gap-3 px-4 py-2.5">
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-destructive/10 text-xs font-semibold text-destructive">{s.name.slice(0, 1).toUpperCase()}</span>
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{s.name}</span>
                  <span className="block text-xs text-muted-foreground">{s.roll ? `Roll ${s.roll} · ` : ""}{s.present}/{s.total} classes</span></span>
                <span className="tabular text-sm font-semibold text-destructive">{fmtPct(s.pct)}</span>
              </div>
            ))}
            {!stats.drafts.length && !stats.atRisk.length && (
              <div className="flex h-full flex-col items-center justify-center gap-2 px-4 py-10 text-center">
                <CheckCircle2 className="h-6 w-6 text-success" />
                <p className="text-sm font-medium">All clear</p><p className="text-xs text-muted-foreground">No unsaved sessions, and every student is at or above {min}%.</p>
              </div>
            )}
          </div>
          {stats.atRisk.length > 5 && <Link to="/reports" className="flex items-center justify-center gap-1 border-t px-4 py-2.5 text-sm text-primary hover:bg-muted/40">See all {stats.atRisk.length} in Reports<ArrowRight className="h-3.5 w-3.5" /></Link>}
        </section>
      </div>

      <div className="mb-6 grid gap-6 lg:grid-cols-3">
        <section className="rounded-lg border bg-card">
          <div className="border-b px-4 py-3"><h2 className="font-semibold">Classes this month</h2><p className="text-xs text-muted-foreground">Average attendance per class</p></div>
          {stats.classes.length ? (
            <ul className="space-y-3 p-4">
              {stats.classes.map((c) => (
                <li key={c.label}>
                  <div className="mb-1 flex items-baseline justify-between gap-2 text-sm">
                    <span className="truncate font-medium">{c.label}</span>
                    <span className={cn("tabular shrink-0 font-semibold", c.pct < min && "text-destructive")}>{fmtPct(c.pct)}</span>
                  </div>
                  <div className="relative h-2 rounded-full bg-muted" title={`${c.label}: ${fmtPct(c.pct)} — ${c.present}/${c.total} marks, ${c.sessions} classes`}>
                    <div className="h-full rounded-full bg-chart-1" style={{ width: `${c.pct}%` }} />
                    <span className="absolute -top-0.5 h-3 w-px bg-foreground/40" style={{ left: `${min}%` }} aria-hidden />
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">{c.sessions} class{c.sessions === 1 ? "" : "es"} · {c.present}/{c.total} present</p>
                </li>
              ))}
            </ul>
          ) : <p className="px-4 py-10 text-center text-sm text-muted-foreground">No confirmed attendance this month yet.</p>}
        </section>

        <section className="rounded-lg border bg-card lg:col-span-2">
          <div className="flex items-center justify-between border-b px-4 py-3">
            <div><h2 className="font-semibold">Recent sessions</h2><p className="text-xs text-muted-foreground">{stats.drafts.length ? `${stats.drafts.length} not saved yet` : "All saved"}</p></div>
            <Link to="/reports" className="flex items-center gap-1 text-sm text-primary hover:underline">All reports<ArrowRight className="h-3.5 w-3.5" /></Link>
          </div>
          {!isLoading && !stats.recent.length ? (
            <div className="p-4"><EmptyState title="No attendance taken yet" body="Sessions you create will appear here."
              action={<Button asChild size="sm"><Link to="/attendance/new">Take attendance</Link></Button>} /></div>
          ) : (
            <div className="divide-y">
              {stats.recent.map((s) => {
                const total = s.attendance_records.length;
                const present = s.attendance_records.filter((r) => r.attendance_status === "present").length;
                const p = pct(present, total);
                return (
                  <Link key={s.id} to="/sessions/$id" params={{ id: s.id }} className="flex items-center gap-3 px-4 py-3 text-sm hover:bg-muted/40">
                    <div className="hidden w-12 shrink-0 text-center sm:block">
                      <p className="text-[11px] uppercase text-muted-foreground">{parseDate(s.attendance_date).toLocaleDateString("en-IN", { month: "short" })}</p>
                      <p className="text-lg font-semibold leading-none">{parseDate(s.attendance_date).getDate()}</p>
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{s.subject}</p>
                      <p className="truncate text-xs text-muted-foreground">{s.classes ? classLabel(s.classes) : ""}<span className="sm:hidden"> · {niceDate(s.attendance_date)}</span></p>
                    </div>
                    <div className="hidden w-28 shrink-0 md:block">
                      <div className="h-1.5 rounded-full bg-muted"><div className="h-full rounded-full bg-chart-1" style={{ width: `${p ?? 0}%` }} /></div>
                      <p className="tabular mt-1 text-xs text-muted-foreground">{present}/{total} present</p>
                    </div>
                    <Badge variant={s.status === "confirmed" ? "default" : "outline"} className="shrink-0">{s.status === "confirmed" ? "Saved" : "Draft"}</Badge>
                    <ChevronRight className="hidden h-4 w-4 shrink-0 text-muted-foreground sm:block" />
                  </Link>
                );
              })}
            </div>
          )}
        </section>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <QuickLink to="/students" icon={Users} title="Students" body={`${students} enrolled · add photos & parent numbers`} />
        <QuickLink to="/reports" icon={FileSpreadsheet} title="Download attendance" body="Day, week, month or any range — Excel & PDF" />
        <QuickLink to="/classes" icon={ClipboardList} title="Classes" body="Manage classes and sections" />
      </div>
    </>
  );
}

function Kpi({ label, value, hint, icon: Icon, tone, trend }: {
  label: string; value: React.ReactNode; hint?: string | undefined; icon: typeof Users; tone?: "good" | "bad" | undefined; trend?: number | undefined;
}) {
  return (
    <div className="rounded-lg border bg-card p-4">
      <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">{label}<Icon className="h-4 w-4" /></div>
      <p className={cn("tabular mt-2 text-2xl font-semibold", tone === "bad" && "text-destructive")}>{value}</p>
      {trend !== undefined ? (
        <p className={cn("mt-0.5 flex items-center gap-1 text-xs", trend > 0.05 ? "text-success" : trend < -0.05 ? "text-destructive" : "text-muted-foreground")}>
          {trend > 0.05 ? <ArrowUpRight className="h-3.5 w-3.5" /> : trend < -0.05 ? <ArrowDownRight className="h-3.5 w-3.5" /> : <Minus className="h-3.5 w-3.5" />}
          {Math.abs(trend).toFixed(1)} pts vs last month
        </p>
      ) : hint && <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** Daily attendance % for the last 14 days: one series, so no legend; dashed line = minimum. */
function TrendChart({ days, min }: { days: { date: string; present: number; total: number; sessions: number; pct: number | null }[]; min: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [h, setH] = useState(160);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setH(el.clientWidth < 480 ? 112 : 160));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const hasData = days.some((d) => d.pct != null);
  const hd = hover != null ? days[hover] : null;
  const withData = days.filter((d) => d.pct != null);
  const avg = withData.length ? withData.reduce((a, d) => a + d.present, 0) / Math.max(1, withData.reduce((a, d) => a + d.total, 0)) * 100 : null;
  return (
    <div ref={box} className="p-4">
      {avg != null && (
        <p className="mb-3 text-sm text-muted-foreground">
          <span className="tabular text-lg font-semibold text-foreground">{fmtPct(avg)}</span> average over {withData.length} day{withData.length === 1 ? "" : "s"} with classes
        </p>
      )}
      <div className="relative" style={{ height: h + 24 }} onMouseLeave={() => setHover(null)}>
        {/* grid: 0 / 50 / 100 */}
        {[0, 50, 100].map((g) => (
          <div key={g} className="absolute inset-x-8 border-t border-border" style={{ top: h - (g / 100) * h }}>
            <span className="absolute -left-8 -top-2 w-7 text-right text-[10px] text-muted-foreground">{g}%</span>
          </div>
        ))}
        <div className="absolute inset-x-8 border-t-2 border-dashed border-muted-foreground/60" style={{ top: h - (min / 100) * h }} aria-hidden />
        <div className="absolute inset-x-8 top-0 flex items-end gap-[2px]" style={{ height: h }}>
          {days.map((d, i) => (
            <div key={d.date} className="relative flex h-full flex-1 cursor-default items-end justify-center" onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} tabIndex={d.pct == null ? -1 : 0}
              aria-label={d.pct == null ? `${niceDate(d.date)}: no classes` : `${niceDate(d.date)}: ${fmtPct(d.pct)}, ${d.present} of ${d.total} present`}>
              {d.pct != null
                ? <div className={cn("w-full max-w-7 rounded-t transition-opacity", d.pct < min ? "bg-destructive/80" : "bg-chart-1", hover != null && hover !== i && "opacity-50")} style={{ height: Math.max(2, (d.pct / 100) * h) }} />
                : <div className="h-[2px] w-full max-w-7 rounded bg-muted" />}
            </div>
          ))}
        </div>
        <div className="absolute inset-x-8 border-t border-foreground/30" style={{ top: h }} aria-hidden />
        <div className="absolute inset-x-8 flex gap-[2px]" style={{ top: h + 6 }}>
          {days.map((d, i) => (
            <span key={d.date} className={cn("flex-1 text-center text-[10px] text-muted-foreground", i % 2 === 1 && "hidden sm:block")}>
              {parseDate(d.date).getDate()}
            </span>
          ))}
        </div>
        {hd && hd.pct != null && (
          <div className="pointer-events-none absolute z-10 -translate-x-1/2 rounded-md border bg-popover px-2.5 py-1.5 text-xs shadow-md"
            style={{ left: `calc(2rem + (100% - 4rem) * ${(hover! + 0.5) / days.length})`, top: Math.max(0, h - (hd.pct / 100) * h - 52) }}>
            <p className="font-medium">{niceDate(hd.date)}</p>
            <p className="tabular text-muted-foreground">{fmtPct(hd.pct)} · {hd.present}/{hd.total} present · {hd.sessions} class{hd.sessions === 1 ? "" : "es"}</p>
          </div>
        )}
      </div>
      {!hasData && <p className="mt-2 text-center text-sm text-muted-foreground">Saved attendance from the last two weeks will show here.</p>}
    </div>
  );
}

function QuickLink({ to, icon: Icon, title, body }: { to: string; icon: typeof Users; title: string; body: string }) {
  return (
    <Link to={to} className="group flex items-center gap-3 rounded-lg border bg-card p-4 transition-colors hover:bg-muted/40">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-accent text-accent-foreground"><Icon className="h-4 w-4" /></span>
      <span className="min-w-0 flex-1"><span className="block text-sm font-medium">{title}</span><span className="block truncate text-xs text-muted-foreground">{body}</span></span>
      <ChevronRight className="h-4 w-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
    </Link>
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
      <LogoMark className="h-10 w-10" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">Install ClassLens</p>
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
