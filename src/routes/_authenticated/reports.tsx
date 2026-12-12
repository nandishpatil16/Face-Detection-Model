import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Download, FileSpreadsheet, Loader2, Printer } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useClasses, classLabel } from "@/hooks/use-session";
import { EmptyState, StatCard } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { downloadCsv } from "@/lib/csv";
import { buildReport, isoDate, niceDate, parseDate, periodLabel, periodRange, shiftAnchor, type Period, type ReportRecord } from "@/lib/report";
import { cn } from "@/lib/utils";
import { useAppSettings } from "@/hooks/use-settings";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export const Route = createFileRoute("/_authenticated/reports")({
  head: () => ({ meta: [{ title: "Reports — ClassLens" }] }),
  component: Reports,
});

const periods: { value: Period; label: string }[] = [
  { value: "day", label: "Day" }, { value: "week", label: "Week" }, { value: "month", label: "Month" }, { value: "custom", label: "From – to" },
];

function Pct({ value, min }: { value: number; min: number }) {
  const low = value < min;
  return (
    <div className="flex items-center justify-end gap-2">
      <div className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-muted sm:block">
        <div className={cn("h-full", low ? "bg-destructive" : "bg-success")} style={{ width: `${Math.min(100, value)}%` }} />
      </div>
      <span className={cn("tabular w-12 text-right text-sm font-semibold", low && "text-destructive")}>{value.toFixed(1)}%</span>
    </div>
  );
}

function Reports() {
  const { data: classes = [] } = useClasses();
  const { data: settings } = useAppSettings();
  const LOW_ATTENDANCE = settings?.min_attendance ?? 75;
  const today = isoDate(new Date());
  const [period, setPeriod] = useState<Period>("month");
  const [anchor, setAnchor] = useState(today);
  const [custom, setCustom] = useState(() => periodRange("month", today));
  const [classId, setClassId] = useState("all");
  const [subject, setSubject] = useState("all");
  const [student, setStudent] = useState("");
  const [exporting, setExporting] = useState(false);
  const [onlyLow, setOnlyLow] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);

  const range = period === "custom" ? custom : periodRange(period, anchor);
  const validRange = range.from <= range.to;

  const { data: rows = [], isLoading, isFetching } = useQuery({
    queryKey: ["report", range, classId],
    enabled: validRange,
    queryFn: async () => {
      // Supabase returns at most 1000 rows per request: read page by page.
      const PAGE = 1000;
      const all: ReportRecord[] = [];
      for (let from = 0; ; from += PAGE) {
        let qy = supabase.from("attendance_records")
          .select("id, attendance_status, students(id, full_name, student_id, roll_number), attendance_sessions!inner(id, subject, attendance_date, status, class_id)")
          .eq("attendance_sessions.status", "confirmed")
          .gte("attendance_sessions.attendance_date", range.from)
          .lte("attendance_sessions.attendance_date", range.to);
        if (classId !== "all") qy = qy.eq("attendance_sessions.class_id", classId);
        const { data, error } = await qy.order("id").range(from, from + PAGE - 1);
        if (error) throw error;
        for (const r of data) {
          if (!r.students) continue;
          all.push({
            status: r.attendance_status,
            session: { id: r.attendance_sessions.id, subject: r.attendance_sessions.subject.trim(), date: r.attendance_sessions.attendance_date, classId: r.attendance_sessions.class_id },
            student: { id: r.students.id, name: r.students.full_name, usn: r.students.student_id, roll: r.students.roll_number ?? "" },
          });
        }
        if (data.length < PAGE) break;
      }
      return all;
    },
  });

  const allSubjects = useMemo(() => [...new Set(rows.map((r) => r.session.subject))].sort((a, b) => a.localeCompare(b)), [rows]);
  const subjectFilter = subject !== "all" && allSubjects.includes(subject) ? subject : "all";
  const report = useMemo(() => {
    const q = student.trim().toLowerCase();
    return buildReport(rows.filter((r) =>
      (subjectFilter === "all" || r.session.subject === subjectFilter) &&
      (!q || `${r.student.name} ${r.student.usn} ${r.student.roll}`.toLowerCase().includes(q))), LOW_ATTENDANCE);
  }, [rows, subjectFilter, student, LOW_ATTENDANCE]);

  const shown = onlyLow ? report.students.filter((s) => s.pct < LOW_ATTENDANCE) : report.students;
  const detail = detailId ? report.students.find((s) => s.id === detailId) ?? null : null;
  const classOf = (id: string) => { const c = classes.find((x) => x.id === id); return c ? classLabel(c) : ""; };
  const className = classId === "all" ? "All classes" : classOf(classId);
  const periodText = periodLabel(period, range);
  const subjectText = subjectFilter === "all" ? "All subjects" : subjectFilter;
  const fileBase = `Attendance ${className} ${range.from === range.to ? range.from : `${range.from} to ${range.to}`}`.replace(/[\\/:*?"<>|·]+/g, "-").replace(/\s+/g, " ");
  const hasData = report.students.length > 0;

  async function downloadExcel() {
    setExporting(true);
    try {
      const { downloadReportXlsx } = await import("@/lib/report-xlsx");
      await downloadReportXlsx({ ...report, students: shown }, { title: "Attendance Report", institution: settings?.institution_name ?? "", className, periodText, subject: subjectText, classOf, allClasses: classId === "all" }, `${fileBase}.xlsx`);
      toast.success("Excel report downloaded.");
    } catch (e) {
      toast.error(`Could not create the Excel file${e instanceof Error ? ` (${e.message})` : ""}.`);
    } finally {
      setExporting(false);
    }
  }

  function downloadSummaryCsv() {
    downloadCsv(`${fileBase}.csv`, [
      ["Roll No", "USN", "Student name", ...(classId === "all" ? ["Class"] : []), ...report.subjects.map((s) => `${s} (attended/held)`), "Attended", "Missed", "Total", "Attendance %"],
      ...shown.map((s) => [s.roll, s.usn, s.name, ...(classId === "all" ? [classOf(s.classId)] : []),
        ...report.subjects.map((sub) => (s.bySubject[sub] ? `${s.bySubject[sub]!.present}/${s.bySubject[sub]!.total}` : "")),
        s.present, s.total - s.present, s.total, `${s.pct.toFixed(1)}%`]),
    ]);
  }

  return (
    <>
      {/* Print-only letterhead */}
      <div className="print-only mb-4 hidden border-b pb-3">
        {settings?.institution_name && <p className="text-sm font-semibold uppercase tracking-wide">{settings.institution_name}</p>}
        {settings?.institution_address && <p className="text-xs">{settings.institution_address}</p>}
        <h1 className="mt-1 text-xl font-bold">Attendance Report</h1>
        <p className="text-sm">{className} · {subjectText} · {periodText}</p>
      </div>

      <div className="no-print mb-6 flex flex-col gap-3 border-b pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold md:text-2xl">Attendance reports</h1>
          <p className="mt-1 text-sm text-muted-foreground">{className} · {subjectText} · {periodText}</p>
        </div>
        <div className="grid grid-cols-3 gap-2 sm:flex">
          <Button className="px-2 sm:px-4" onClick={downloadExcel} disabled={!hasData || exporting}>
            {exporting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <FileSpreadsheet className="mr-1.5 h-4 w-4 sm:mr-2" />}<span className="sm:hidden">Excel</span><span className="hidden sm:inline">Download Excel</span>
          </Button>
          <Button variant="outline" className="px-2 sm:px-4" onClick={downloadSummaryCsv} disabled={!hasData}><Download className="mr-2 h-4 w-4" />CSV</Button>
          <Button variant="outline" className="px-2 sm:px-4" onClick={() => window.print()} disabled={!hasData}><Printer className="mr-1.5 h-4 w-4 sm:mr-2" />PDF<span className="hidden sm:inline">&nbsp;/ Print</span></Button>
        </div>
      </div>

      {/* Filters */}
      <section className="no-print mb-6 rounded-lg border bg-card">
        <div className="flex flex-col gap-3 border-b p-3 sm:flex-row sm:items-center sm:justify-between">
          <Tabs value={period} onValueChange={(p) => setPeriod(p as Period)}>
            <TabsList className="grid w-full grid-cols-4 sm:w-auto">
              {periods.map((p) => <TabsTrigger key={p.value} value={p.value}>{p.label}</TabsTrigger>)}
            </TabsList>
          </Tabs>
          {period !== "custom" ? (
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="icon" aria-label="Previous" onClick={() => setAnchor(shiftAnchor(period, anchor, -1))}><ChevronLeft className="h-4 w-4" /></Button>
              {period === "month"
                ? <Input type="month" aria-label="Month" className="w-44" value={anchor.slice(0, 7)} onChange={(e) => e.target.value && setAnchor(`${e.target.value}-01`)} />
                : <Input type="date" aria-label={period === "week" ? "Any day in the week" : "Date"} className="w-44" value={anchor} onChange={(e) => e.target.value && setAnchor(e.target.value)} />}
              <Button variant="ghost" size="icon" aria-label="Next" onClick={() => setAnchor(shiftAnchor(period, anchor, 1))}><ChevronRight className="h-4 w-4" /></Button>
              <Button variant="outline" size="sm" className="ml-1" onClick={() => setAnchor(today)}>Today</Button>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1"><Label htmlFor="from" className="text-xs">From</Label><Input id="from" type="date" value={custom.from} onChange={(e) => e.target.value && setCustom({ ...custom, from: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="to" className="text-xs">To</Label><Input id="to" type="date" value={custom.to} onChange={(e) => e.target.value && setCustom({ ...custom, to: e.target.value })} /></div>
            </div>
          )}
        </div>
        <div className="grid gap-3 p-3 sm:grid-cols-3">
          <div className="space-y-1.5"><Label>Class & section</Label>
            <Select value={classId} onValueChange={setClassId}><SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All classes</SelectItem>{classes.map((c) => <SelectItem key={c.id} value={c.id}>{classLabel(c)}</SelectItem>)}</SelectContent>
            </Select></div>
          <div className="space-y-1.5"><Label>Subject</Label>
            <Select value={subjectFilter} onValueChange={setSubject}><SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All subjects</SelectItem>{allSubjects.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
            </Select></div>
          <div className="space-y-1.5"><Label htmlFor="stu">Student</Label><Input id="stu" value={student} onChange={(e) => setStudent(e.target.value)} placeholder="Name, USN or roll" /></div>
        </div>
        {!validRange && <p className="border-t px-3 py-2 text-sm text-destructive">The “From” date must be on or before the “To” date.</p>}
      </section>

      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatCard label="Classes held" value={report.sessions.length} hint={`${report.subjects.length} subject${report.subjects.length === 1 ? "" : "s"}`} />
        <StatCard label="Students" value={report.students.length} />
        <StatCard label="Average attendance" tone={report.average >= LOW_ATTENDANCE ? "success" : "warning"} value={hasData ? `${report.average.toFixed(1)}%` : "–"} />
        <StatCard label={`Below ${LOW_ATTENDANCE}%`} tone="destructive" value={report.below} hint="students" />
      </div>

      {isLoading || (isFetching && !hasData) ? (
        <p className="flex items-center text-sm text-muted-foreground"><Loader2 className="mr-2 h-4 w-4 animate-spin" />Loading report…</p>
      ) : !hasData ? (
        <EmptyState title="No confirmed attendance for this selection" body="Pick another date, week or class — only sessions you have confirmed and saved are counted." />
      ) : (
        <Tabs defaultValue="students">
          <div className="no-print mb-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <TabsList className="grid w-full grid-cols-4 sm:inline-flex sm:w-auto">
              <TabsTrigger value="students">Students</TabsTrigger>
              <TabsTrigger value="subjects">Subjects</TabsTrigger>
              <TabsTrigger value="register">Register</TabsTrigger>
              <TabsTrigger value="days">Day-wise</TabsTrigger>
            </TabsList>
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={onlyLow} onCheckedChange={setOnlyLow} />
              Only students below {LOW_ATTENDANCE}% <span className="text-muted-foreground">({report.below})</span>
            </label>
          </div>

          <TabsContent value="students">
            <div className="overflow-x-auto rounded-lg border bg-card">
              <Table>
                <TableHeader><TableRow>
                  <TableHead className="w-14">Roll</TableHead><TableHead>Student</TableHead>
                  {classId === "all" && <TableHead className="hidden lg:table-cell">Class</TableHead>}
                  {report.subjects.map((s) => <TableHead key={s} className="hidden whitespace-nowrap text-center md:table-cell">{s}</TableHead>)}
                  <TableHead className="text-center">Attended</TableHead><TableHead className="text-right">Attendance</TableHead>
                </TableRow></TableHeader>
                <TableBody>
                  {shown.map((s) => (
                    <TableRow key={s.id} onClick={() => setDetailId(s.id)} className={cn("cursor-pointer", s.pct < LOW_ATTENDANCE && "bg-destructive/5")}>
                      <TableCell className="tabular">{s.roll || "—"}</TableCell>
                      <TableCell><p className="font-medium leading-tight">{s.name}</p><p className="text-xs text-muted-foreground">{s.usn}</p></TableCell>
                      {classId === "all" && <TableCell className="hidden lg:table-cell">{classOf(s.classId)}</TableCell>}
                      {report.subjects.map((sub) => {
                        const b = s.bySubject[sub];
                        return <TableCell key={sub} className={cn("tabular hidden text-center md:table-cell", b && (b.present / b.total) * 100 < LOW_ATTENDANCE && "text-destructive")}>{b ? `${b.present}/${b.total}` : "—"}</TableCell>;
                      })}
                      <TableCell className="tabular text-center">{s.present}/{s.total}</TableCell>
                      <TableCell><Pct min={LOW_ATTENDANCE} value={s.pct} /></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {shown.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">No student is below {LOW_ATTENDANCE}% in this selection.</p>}
            <p className="mt-2 text-xs text-muted-foreground">Rows in red are below {LOW_ATTENDANCE}%. Subject columns show classes attended / held. Tap a student for details.</p>
          </TabsContent>

          <TabsContent value="subjects">
            <div className="overflow-x-auto rounded-lg border bg-card">
              <Table>
                <TableHeader><TableRow><TableHead>Subject</TableHead><TableHead className="text-center">Classes held</TableHead>
                  <TableHead className="text-center">Below {LOW_ATTENDANCE}%</TableHead><TableHead className="text-right">Average</TableHead></TableRow></TableHeader>
                <TableBody>
                  {report.subjectRows.map((r) => (
                    <TableRow key={r.subject}><TableCell className="font-medium">{r.subject}</TableCell><TableCell className="tabular text-center">{r.held}</TableCell>
                      <TableCell className={cn("tabular text-center", r.below > 0 && "text-destructive")}>{r.below}</TableCell><TableCell><Pct min={LOW_ATTENDANCE} value={r.pct} /></TableCell></TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </TabsContent>

<TabsContent value="register">
            <div className="relative overflow-x-auto rounded-lg border bg-card">
              <table className="w-max min-w-full border-separate border-spacing-0 text-sm">
                <thead>
                  <tr>
                    <th scope="col" className="sticky left-0 z-20 w-40 min-w-40 max-w-40 border-b border-r bg-muted px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground sm:w-56 sm:min-w-56 sm:max-w-56">Student</th>
                    {report.sessions.map((x) => {
                      const d = parseDate(x.date);
                      return (
                        <th key={x.id} scope="col" title={`${niceDate(x.date)} · ${x.subject}`} className="w-16 min-w-16 max-w-16 border-b border-r bg-muted px-1 py-1.5 text-center align-top font-normal">
                          <span className="block text-sm font-semibold leading-tight">{d.getDate()}</span>
                          <span className="block text-[10px] uppercase leading-tight text-muted-foreground">{d.toLocaleDateString("en-IN", { month: "short" })}</span>
                          <span className="mt-0.5 block truncate text-[10px] leading-tight text-muted-foreground">{x.subject}</span>
                        </th>
                      );
                    })}
                    <th scope="col" className="border-b bg-muted px-3 py-2 text-center text-xs font-semibold uppercase tracking-wide text-muted-foreground">Total</th>
                    <th scope="col" className="border-b bg-muted px-3 py-2 text-right text-xs font-semibold uppercase tracking-wide text-muted-foreground">%</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((s, ri) => {
                    const last = ri === shown.length - 1;
                    const low = s.pct < LOW_ATTENDANCE;
                    return (
                      <tr key={s.id} className="group">
                        <th scope="row" className={cn("sticky left-0 z-10 w-40 min-w-40 max-w-40 border-r bg-card px-3 py-2 text-left font-normal shadow-[4px_0_6px_-4px_rgb(0_0_0/0.15)] group-hover:bg-muted sm:w-56 sm:min-w-56 sm:max-w-56", !last && "border-b")}>
                          <button type="button" onClick={() => setDetailId(s.id)} className="block max-w-full truncate text-left font-medium hover:underline">{s.name}</button>
                          <span className="block truncate text-xs text-muted-foreground">{[s.roll && `Roll ${s.roll}`, s.usn].filter(Boolean).join(" · ")}</span>
                        </th>
                        {report.sessions.map((x) => {
                          const st = s.bySession[x.id];
                          return (
                            <td key={x.id} className={cn("border-r text-center group-hover:bg-muted/50", !last && "border-b")}>
                              {st === "present" ? <span className="inline-grid h-6 w-6 place-items-center rounded bg-success/15 text-xs font-bold text-success" aria-label="Present">P</span>
                                : st === "absent" ? <span className="inline-grid h-6 w-6 place-items-center rounded bg-destructive/15 text-xs font-bold text-destructive" aria-label="Absent">A</span>
                                : st ? <span className="text-xs font-semibold text-warning-foreground" aria-label="Not marked">?</span>
                                : <span className="text-xs text-muted-foreground/60" aria-label="Not on roll">–</span>}
                            </td>
                          );
                        })}
                        <td className={cn("tabular whitespace-nowrap px-3 text-center text-xs text-muted-foreground group-hover:bg-muted/50", !last && "border-b")}>{s.present}/{s.total}</td>
                        <td className={cn("tabular px-3 text-right font-semibold group-hover:bg-muted/50", !last && "border-b", low && "text-destructive")}>{s.pct.toFixed(0)}%</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span className="flex items-center gap-1.5"><span className="inline-grid h-4 w-4 place-items-center rounded bg-success/15 text-[10px] font-bold text-success">P</span>Present</span>
              <span className="flex items-center gap-1.5"><span className="inline-grid h-4 w-4 place-items-center rounded bg-destructive/15 text-[10px] font-bold text-destructive">A</span>Absent</span>
              <span className="flex items-center gap-1.5"><span className="w-4 text-center">–</span>Not on the roll that day</span>
              {report.sessions.length > 3 && <span className="sm:hidden">Swipe the table sideways to see every class →</span>}
            </div>
          </TabsContent>
          <TabsContent value="days">
            <div className="overflow-x-auto rounded-lg border bg-card">
              <Table>
                <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Subject</TableHead>{classId === "all" && <TableHead className="hidden md:table-cell">Class</TableHead>}
                  <TableHead className="text-center">Present</TableHead><TableHead className="text-center">Absent</TableHead><TableHead className="text-right">Attendance</TableHead></TableRow></TableHeader>
                <TableBody>
                  {report.sessions.map((x) => (
                    <TableRow key={x.id}>
                      <TableCell className="whitespace-nowrap">{niceDate(x.date)}</TableCell><TableCell className="font-medium">{x.subject}</TableCell>
                      {classId === "all" && <TableCell className="hidden md:table-cell">{classOf(x.classId)}</TableCell>}
                      <TableCell className="tabular text-center">{x.present}</TableCell><TableCell className="tabular text-center">{x.total - x.present}</TableCell>
                      <TableCell><Pct min={LOW_ATTENDANCE} value={x.total ? (x.present / x.total) * 100 : 0} /></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </TabsContent>
        </Tabs>
      )}
      <Dialog open={!!detail} onOpenChange={(o) => { if (!o) setDetailId(null); }}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          {detail && (() => {
            const missed = report.sessions.filter((x) => detail.bySession[x.id] === "absent");
            const needed = Math.max(0, Math.ceil((LOW_ATTENDANCE * detail.total - 100 * detail.present) / (100 - LOW_ATTENDANCE)));
            return (
              <>
                <DialogHeader>
                  <DialogTitle>{detail.name}</DialogTitle>
                  <DialogDescription>{[detail.roll && `Roll ${detail.roll}`, detail.usn, classOf(detail.classId)].filter(Boolean).join(" · ")} — {periodText}</DialogDescription>
                </DialogHeader>
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-md border p-2"><p className={cn("tabular text-xl font-semibold", detail.pct < LOW_ATTENDANCE && "text-destructive")}>{detail.pct.toFixed(1)}%</p><p className="text-xs text-muted-foreground">Attendance</p></div>
                  <div className="rounded-md border p-2"><p className="tabular text-xl font-semibold">{detail.present}/{detail.total}</p><p className="text-xs text-muted-foreground">Attended</p></div>
                  <div className="rounded-md border p-2"><p className="tabular text-xl font-semibold">{detail.total - detail.present}</p><p className="text-xs text-muted-foreground">Missed</p></div>
                </div>
                {detail.pct < LOW_ATTENDANCE && LOW_ATTENDANCE < 100 && (
                  <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm">
                    Below {LOW_ATTENDANCE}%. Needs to attend the next <strong>{needed}</strong> class{needed === 1 ? "" : "es"} in a row to reach {LOW_ATTENDANCE}%.
                  </p>
                )}
                <div>
                  <p className="mb-1.5 text-sm font-medium">By subject</p>
                  <ul className="divide-y rounded-md border">
                    {Object.entries(detail.bySubject).sort(([a], [b]) => a.localeCompare(b)).map(([sub, b]) => (
                      <li key={sub} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                        <span className="truncate">{sub}</span>
                        <span className="tabular shrink-0 text-muted-foreground">{b.present}/{b.total}</span>
                        <Pct min={LOW_ATTENDANCE} value={(b.present / b.total) * 100} />
                      </li>
                    ))}
                  </ul>
                </div>
                <div>
                  <p className="mb-1.5 text-sm font-medium">Classes missed ({missed.length})</p>
                  {missed.length ? (
                    <ul className="divide-y rounded-md border">
                      {missed.map((x) => <li key={x.id} className="flex justify-between gap-3 px-3 py-2 text-sm"><span>{niceDate(x.date)}</span><span className="truncate text-muted-foreground">{x.subject}</span></li>)}
                    </ul>
                  ) : <p className="text-sm text-muted-foreground">None — full attendance.</p>}
                </div>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>
    </>
  );
}