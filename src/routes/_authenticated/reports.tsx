import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, Printer } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useClasses, classLabel } from "@/hooks/use-session";
import { PageHeader, EmptyState } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { downloadCsv } from "@/lib/csv";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/reports")({
  head: () => ({ meta: [{ title: "Reports — RollCall" }] }),
  component: Reports,
});

// Local calendar date (toISOString is UTC and gives the wrong day early in the morning in India).
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const statusText: Record<string, string> = { present: "Present", absent: "Absent", needs_review: "Needs review" };
function rangeFor(p: string) {
  const end = new Date();
  const start = new Date();
  if (p === "weekly") start.setDate(end.getDate() - 6);
  if (p === "monthly") start.setDate(1);
  return { from: iso(start), to: iso(end) };
}

function Reports() {
  const { data: classes = [] } = useClasses();
  const [period, setPeriod] = useState("monthly");
  const [range, setRange] = useState(rangeFor("monthly"));
  const [classId, setClassId] = useState("all");
  const [subject, setSubject] = useState("");
  const [student, setStudent] = useState("");

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["report", range, classId],
    queryFn: async () => {
      // Supabase returns at most 1000 rows per request: read page by page so big classes and
      // long ranges are never silently cut short.
      const PAGE = 1000;
      const all = [];
      for (let from = 0; ; from += PAGE) {
        let qy = supabase.from("attendance_records")
          .select("id, attendance_status, students(id, full_name, student_id, roll_number), attendance_sessions!inner(id, subject, attendance_date, status, class_id)")
          .eq("attendance_sessions.status", "confirmed")
          .gte("attendance_sessions.attendance_date", range.from)
          .lte("attendance_sessions.attendance_date", range.to);
        if (classId !== "all") qy = qy.eq("attendance_sessions.class_id", classId);
        const { data, error } = await qy.order("id").range(from, from + PAGE - 1);
        if (error) throw error;
        all.push(...data);
        if (data.length < PAGE) break;
      }
      return all;
    },
  });

  const filtered = rows.filter((r) =>
    (!subject || r.attendance_sessions.subject.toLowerCase().includes(subject.toLowerCase())) &&
    (!student || `${r.students?.full_name} ${r.students?.student_id}`.toLowerCase().includes(student.toLowerCase())));

  const perStudent = useMemo(() => {
    const m = new Map<string, { name: string; sid: string; roll: string; present: number; total: number }>();
    for (const r of filtered) {
      if (!r.students) continue;
      const e = m.get(r.students.id) ?? { name: r.students.full_name, sid: r.students.student_id, roll: r.students.roll_number ?? "", present: 0, total: 0 };
      e.total++;
      if (r.attendance_status === "present") e.present++;
      m.set(r.students.id, e);
    }
    return [...m.values()].sort((a, b) => a.roll.localeCompare(b.roll, undefined, { numeric: true }) || a.name.localeCompare(b.name));
  }, [filtered]);
  const sessions = new Set(filtered.map((r) => r.attendance_sessions.id)).size;
  const classNameById = Object.fromEntries(classes.map((c) => [c.id, classLabel(c)]));

  return (
    <>
      <PageHeader title="Attendance reports" description={`Confirmed sessions only · ${range.from} to ${range.to}`}
        actions={<>
          <Button variant="outline" disabled={!perStudent.length} onClick={() => downloadCsv(`attendance-summary-${range.from}-to-${range.to}.csv`, [
            ["Roll", "Student ID", "Name", "Present", "Absent", "Sessions", "Percentage"],
            ...perStudent.map((s) => [s.roll, s.sid, s.name, s.present, s.total - s.present, s.total, ((s.present / s.total) * 100).toFixed(1) + "%"]),
          ])}><Download className="mr-2 h-4 w-4" />Summary (Excel)</Button>
          <Button variant="outline" disabled={!filtered.length} onClick={() => downloadCsv(`attendance-records-${range.from}-to-${range.to}.csv`, [
            ["Date", "Class", "Subject", "Roll", "Student ID", "Name", "Status"],
            ...[...filtered].sort((a, b) => a.attendance_sessions.attendance_date.localeCompare(b.attendance_sessions.attendance_date) ||
              a.attendance_sessions.subject.localeCompare(b.attendance_sessions.subject) ||
              (a.students?.roll_number ?? "").localeCompare(b.students?.roll_number ?? "", undefined, { numeric: true }))
              .map((r) => [r.attendance_sessions.attendance_date, classNameById[r.attendance_sessions.class_id] ?? "", r.attendance_sessions.subject,
                r.students?.roll_number, r.students?.student_id, r.students?.full_name, statusText[r.attendance_status] ?? r.attendance_status]),
          ])}><Download className="mr-2 h-4 w-4" />All records (Excel)</Button>
          <Button variant="outline" onClick={() => window.print()}><Printer className="mr-2 h-4 w-4" />Print</Button>
        </>} />

      <div className="no-print mb-6 space-y-4 rounded-xl border bg-card p-4">
        <Tabs value={period} onValueChange={(p) => { setPeriod(p); if (p !== "custom") setRange(rangeFor(p)); }}>
          <TabsList><TabsTrigger value="daily">Daily</TabsTrigger><TabsTrigger value="weekly">Weekly</TabsTrigger>
            <TabsTrigger value="monthly">Monthly</TabsTrigger><TabsTrigger value="custom">Custom</TabsTrigger></TabsList>
        </Tabs>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="space-y-1.5"><Label>From</Label><Input type="date" value={range.from} onChange={(e) => { setPeriod("custom"); setRange({ ...range, from: e.target.value }); }} /></div>
          <div className="space-y-1.5"><Label>To</Label><Input type="date" value={range.to} onChange={(e) => { setPeriod("custom"); setRange({ ...range, to: e.target.value }); }} /></div>
          <div className="space-y-1.5"><Label>Class & section</Label>
            <Select value={classId} onValueChange={setClassId}><SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All classes</SelectItem>{classes.map((c) => <SelectItem key={c.id} value={c.id}>{classLabel(c)}</SelectItem>)}</SelectContent>
            </Select></div>
          <div className="space-y-1.5"><Label>Subject</Label><Input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Any" /></div>
          <div className="space-y-1.5"><Label>Student</Label><Input value={student} onChange={(e) => setStudent(e.target.value)} placeholder="Name or ID" /></div>
        </div>
      </div>

      <p className="mb-3 text-sm text-muted-foreground">{sessions} session(s), {perStudent.length} student(s)</p>
      {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : perStudent.length === 0 ? (
        <EmptyState title="No confirmed attendance in this range" body="Confirm a session or widen the filters." />
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <Table>
            <TableHeader><TableRow><TableHead>Roll</TableHead><TableHead>Name</TableHead><TableHead>Student ID</TableHead>
              <TableHead className="text-right">Present</TableHead><TableHead className="text-right">Sessions</TableHead><TableHead className="w-48">Attendance</TableHead></TableRow></TableHeader>
            <TableBody>
              {perStudent.map((s) => {
                const pct = (s.present / s.total) * 100;
                return (
                  <TableRow key={s.sid}>
                    <TableCell>{s.roll || "—"}</TableCell><TableCell className="font-medium">{s.name}</TableCell><TableCell>{s.sid}</TableCell>
                    <TableCell className="text-right">{s.present}</TableCell><TableCell className="text-right">{s.total}</TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                          <div className={cn("h-full", pct >= 75 ? "bg-success" : "bg-warning")} style={{ width: `${pct}%` }} />
                        </div>
                        <span className="w-12 text-right text-xs font-medium">{pct.toFixed(0)}%</span>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </>
  );
}
