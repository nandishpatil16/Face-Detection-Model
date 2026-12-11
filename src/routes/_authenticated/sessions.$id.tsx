import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { matchClassFaces } from "@/lib/recognition.functions";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, Printer, Download, Loader2, MoreHorizontal, ArrowLeft, Eye, EyeOff, Trash2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { classLabel, useMe } from "@/hooks/use-session";
import { ParentAlerts, autoSmsEnabled, useSendAbsenceSms, useSmsStatus } from "@/components/ParentAlerts";
import { EmptyState, StatCard } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { downloadCsv } from "@/lib/csv";
import { syncRoster } from "@/lib/roster";
import { confirmAction } from "@/components/ConfirmDialog";
import type { ResolvedFace } from "@/lib/matching";

export const Route = createFileRoute("/_authenticated/sessions/$id")({
  head: () => ({ meta: [{ title: "Review attendance — RollCall" }] }),
  component: Review,
});

type Status = "present" | "absent" | "needs_review";
const statusLabel: Record<Status, string> = { present: "Present", absent: "Absent", needs_review: "Needs review" };
type Filter = "all" | Status;

function Review() {
  const { id } = Route.useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: me } = useMe();
  const match = useServerFn(matchClassFaces);
  const [scanning, setScanning] = useState(false);
  const [scanStep, setScanStep] = useState<string | null>(null);
  async function rescan(url: string) {
    setScanning(true);
    try {
      const blob = await (await fetch(url)).blob();
      const { detectFaces } = await import("@/lib/face-engine");
      const found = await detectFaces(blob, undefined, setScanStep);
      const r = await match({ data: { sessionId: id, faces: found.map((f) => ({ box: f.box, descriptor: f.descriptor })) } });
      if (r.ok && "enrolled" in r && r.enrolled === 0) toast.warning(`${found.length} faces found, but no student in this class has a saved face photo yet.`);
      else if (r.ok) toast.success(r.message); else toast.error(r.message);
      qc.invalidateQueries();
    } catch (e) {
      console.error(e);
      toast.error(`Face recognition failed${e instanceof Error && e.message ? ` (${e.message})` : ""}.`);
    } finally { setScanning(false); setScanStep(null); }
  }
  const [selectedFace, setSelectedFace] = useState<number | null>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const alertsRef = useRef<HTMLElement>(null);
  const { data: sms } = useSmsStatus();
  const sendSms = useSendAbsenceSms(id);
  // Tapping a face opens the "Who is this?" picker under the photo — bring it into view.
  useEffect(() => { if (selectedFace !== null) pickerRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }); }, [selectedFace]);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [showLabels, setShowLabels] = useState(true);
  const [saving, setSaving] = useState(false);

  const { data, isLoading, error } = useQuery({
    queryKey: ["session", id],
    queryFn: async () => {
      const { data: s, error } = await supabase.from("attendance_sessions").select("*, classes(*)").eq("id", id).single();
      if (error) throw error;
      // A draft picks up students registered in the class after it was started.
      if (s.status === "draft" && s.class_id) await syncRoster(supabase, id, s.class_id).catch(() => 0);
      const { data: recs } = await supabase.from("attendance_records")
        .select("*, students(id, full_name, student_id, roll_number, biometric_consent, parent_phone)").eq("session_id", id);
      let photoUrl: string | null = null;
      if (s.photo_path) {
        const { data: signed } = await supabase.storage.from("class-photos").createSignedUrl(s.photo_path, 3600);
        photoUrl = signed?.signedUrl ?? null;
      }
      const records = (recs ?? []).sort((a, b) =>
        (a.students?.roll_number ?? "").localeCompare(b.students?.roll_number ?? "", undefined, { numeric: true }) ||
        (a.students?.full_name ?? "").localeCompare(b.students?.full_name ?? ""));
      return { session: s, records, photoUrl, faces: (s.faces as unknown as ResolvedFace[]) ?? [] };
    },
  });

  const nameById = useMemo(() => Object.fromEntries((data?.records ?? []).map((r) => [r.student_id, r.students?.full_name ?? "?"])), [data]);
  const usnById = useMemo(() => Object.fromEntries((data?.records ?? []).map((r) => [r.student_id, r.students?.student_id ?? ""])), [data]);
  const rollById = useMemo(() => Object.fromEntries((data?.records ?? []).map((r) => [r.student_id, r.students?.roll_number ?? ""])), [data]);
  const counts = useMemo(() => {
    const c = { present: 0, absent: 0, needs_review: 0 } as Record<Status, number>;
    data?.records.forEach((r) => c[r.attendance_status as Status]++);
    return c;
  }, [data]);
  // Proposed absences start unverified; the teacher must confirm each one before saving.
  const unconfirmed = useMemo(
    () => (data?.records ?? []).filter((r) => r.verification_status !== "verified").length,
    [data],
  );

  if (isLoading) return <p className="text-sm text-muted-foreground">Loading session…</p>;
  if (error || !data) return <EmptyState title="Session not found" body="It may have been deleted." action={<Button asChild size="sm"><Link to="/dashboard">Back to overview</Link></Button>} />;
  const { session, records, photoUrl, faces } = data;
  const confirmed = session.status === "confirmed";
  const unknownFaces = faces.filter((f) => !f.student_id).length;

  async function setStatus(recordId: string, status: Status) {
    const { data: s } = await supabase.auth.getSession(); const u = { user: s.session?.user ?? null };
    const { error } = await supabase.from("attendance_records").update({
      attendance_status: status,
      verification_status: status === "needs_review" ? "unverified" : "verified",
      verified_by: status === "needs_review" ? null : u.user!.id,
      verified_at: status === "needs_review" ? null : new Date().toISOString(),
    }).eq("id", recordId);
    if (error) return void toast.error(error.message);
    qc.invalidateQueries({ queryKey: ["session", id] });
  }

  async function bulk(status: "present" | "absent") {
    const targets = records.filter((r) => r.attendance_status === "needs_review");
    if (!targets.length) return void toast.info("No students need review.");
    if (!(await confirmAction({ title: `Mark ${targets.length} student(s) as ${statusLabel[status]}?`, body: "Only students still marked “Needs review” are changed.", confirmLabel: `Mark ${statusLabel[status]}` }))) return;
    const { data: s } = await supabase.auth.getSession(); const u = { user: s.session?.user ?? null };
    const { error } = await supabase.from("attendance_records").update({
      attendance_status: status, verification_status: "verified", verified_by: u.user!.id, verified_at: new Date().toISOString(),
    }).in("id", targets.map((r) => r.id));
    if (error) return void toast.error(error.message);
    qc.invalidateQueries({ queryKey: ["session", id] });
  }

  async function assignFace(index: number, studentId: string | null) {
    const next = faces.map((f, i) => {
      if (i === index) return { ...f, student_id: studentId, state: studentId ? "matched" : "unknown" };
      if (studentId && f.student_id === studentId) return { ...f, student_id: null, state: "unknown" };
      return f;
    }) as ResolvedFace[];
    const { error } = await supabase.from("attendance_sessions").update({ faces: next as never }).eq("id", id);
    if (error) return void toast.error(error.message);
    const prev = faces[index].student_id;
    if (prev && prev !== studentId) {
      const rec = records.find((r) => r.student_id === prev);
      if (rec) await setStatus(rec.id, "needs_review");
    }
    if (studentId) {
      const rec = records.find((r) => r.student_id === studentId);
      if (rec) await setStatus(rec.id, "present");
    }
    setSelectedFace(null);
    qc.invalidateQueries({ queryKey: ["session", id] });
  }

  async function deleteSession() {
    if (!(await confirmAction({ title: `Delete “${session.subject}” on ${session.attendance_date}?`, body: "The attendance marks and the class photo for this session are removed. This can't be undone.", confirmLabel: "Delete session", destructive: true }))) return;
    if (session.photo_path) await supabase.storage.from("class-photos").remove([session.photo_path]);
    const { error } = await supabase.from("attendance_sessions").delete().eq("id", id);
    if (error) return void toast.error(error.message);
    toast.success("Session deleted");
    qc.invalidateQueries();
    navigate({ to: "/dashboard", replace: true });
  }

  async function confirmSave() {
    if (unconfirmed > 0) return void toast.error(`${unconfirmed} student(s) still need your confirmation before saving.`);
    setSaving(true);
    const { error } = await supabase.from("attendance_sessions").update({ status: "confirmed" }).eq("id", id);
    setSaving(false);
    if (error) return void toast.error(error.message);
    const absentees = records.filter((r) => r.attendance_status === "absent");
    const reachable = absentees.filter((r) => r.students?.parent_phone).length;
    if (reachable > 0 && sms?.configured && autoSmsEnabled()) {
      toast.success("Attendance saved. Sending SMS to parents…");
      qc.invalidateQueries();
      void sendSms();
      return;
    }
    if (reachable > 0) {
      toast.success("Attendance saved.", {
        description: `${absentees.length} absent — send their parents a message.`,
        action: { label: "Notify parents", onClick: () => alertsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }) },
        duration: 10_000,
      });
    } else toast.success("Attendance saved.");
    qc.invalidateQueries();
  }

  function exportCsv() {
    downloadCsv(`attendance-${session.attendance_date}-${session.subject}.csv`, [
      ["Date", "Class", "Subject", "Roll", "Student ID", "Name", "Status", "Match score"],
      ...records.map((r) => [session.attendance_date, session.classes ? classLabel(session.classes) : "", session.subject,
        r.students?.roll_number, r.students?.student_id, r.students?.full_name, statusLabel[r.attendance_status as Status],
        r.match_similarity != null ? r.match_similarity.toFixed(2) : ""]),
    ]);
  }

  const visible = records.filter((r) =>
    (filter === "all" || r.attendance_status === filter) &&
    (!q || `${r.students?.full_name} ${r.students?.student_id} ${r.students?.roll_number}`.toLowerCase().includes(q.toLowerCase())));

  return (
    <>
      <Link to="/dashboard" className="no-print mb-3 inline-flex items-center text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="mr-1 h-4 w-4" />Overview</Link>
      <div className="mb-6 flex flex-col gap-3 border-b pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold md:text-2xl">{session.subject}</h1>
            <Badge variant={confirmed ? "default" : "outline"}>{confirmed ? "Confirmed" : "Draft"}</Badge>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">{session.classes ? classLabel(session.classes) : ""} · {session.attendance_date}</p>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="outline" size="sm" className="no-print"><MoreHorizontal className="mr-2 h-4 w-4" />Actions</Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={exportCsv}><Download className="mr-2 h-4 w-4" />Export to Excel (CSV)</DropdownMenuItem>
            <DropdownMenuItem onClick={() => window.print()}><Printer className="mr-2 h-4 w-4" />Print</DropdownMenuItem>
            {!confirmed && <>
              <DropdownMenuSeparator />
              {photoUrl && <DropdownMenuItem disabled={scanning} onClick={() => rescan(photoUrl)}>Run face recognition again</DropdownMenuItem>}
              <DropdownMenuItem onClick={() => bulk("present")}>Mark all remaining as present</DropdownMenuItem>
              <DropdownMenuItem onClick={() => bulk("absent")}>Mark all remaining as absent</DropdownMenuItem>
            </>}
            {me?.isAdmin && <>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-destructive" onClick={deleteSession}><Trash2 className="mr-2 h-4 w-4" />Delete session</DropdownMenuItem>
            </>}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatCard label="Present" tone="success" value={counts.present} hint={`of ${records.length} students`} />
        <StatCard label="Absent" tone="destructive" value={counts.absent} />
        <StatCard label="Needs review" tone="warning" value={counts.needs_review} />
        <StatCard label="Faces detected" value={session.recognition_used ? faces.length : "–"} hint={session.recognition_used ? `${unknownFaces} unidentified` : "No photo analysed"} />
      </div>

      {confirmed && (
        <ParentAlerts ref={alertsRef} sessionId={id} subject={session.subject} date={session.attendance_date}
          className={session.classes ? classLabel(session.classes) : ""}
          absent={records.filter((r) => r.attendance_status === "absent")} />
      )}

      {scanning && <p className="mb-3 flex items-center text-sm text-muted-foreground"><Loader2 className="mr-2 h-4 w-4 animate-spin" />{scanStep ?? "Scanning faces…"} This can take up to a minute on a phone.</p>}
      {photoUrl && (
        <section className="mb-6 overflow-hidden rounded-lg border bg-card">
          <div className="no-print flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
            <div className="flex items-center gap-4 text-xs text-muted-foreground">
              <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-success" />Identified</span>
              <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-warning" />Unknown / uncertain</span>
              {!confirmed && faces.length > 0 && <span className="hidden sm:inline">Tap a box to correct it</span>}
            </div>
            {faces.length > 0 && <Button variant="ghost" size="sm" onClick={() => setShowLabels(!showLabels)}>
              {showLabels ? <EyeOff className="mr-2 h-4 w-4" /> : <Eye className="mr-2 h-4 w-4" />}{showLabels ? "Hide labels" : "Show labels"}</Button>}
          </div>
          <div className="bg-muted/40 p-3">
            <div className="relative mx-auto w-fit">
              <img src={photoUrl} alt="Classroom" className="max-h-[75vh] w-auto rounded" />
              {showLabels && faces.map((f, i) => {
                const ok = f.state === "matched" && f.student_id;
                return (
                  <button key={i} type="button" disabled={confirmed} onClick={() => setSelectedFace(i)}
                    aria-label={f.student_id ? nameById[f.student_id] : "Unknown face"}
                    className={cn("absolute rounded-sm border-2", ok ? "border-success" : "border-warning", selectedFace === i && "outline outline-2 outline-offset-2 outline-ring")}
                    style={{ left: `${f.box.x * 100}%`, top: `${f.box.y * 100}%`, width: `${f.box.w * 100}%`, height: `${f.box.h * 100}%` }}>
                    <span className={cn("absolute bottom-full left-1/2 mb-0.5 -translate-x-1/2 whitespace-nowrap rounded-sm px-1 py-px text-[10px] font-semibold leading-tight sm:text-[11px]",
                      ok ? "bg-success text-success-foreground" : "bg-warning text-warning-foreground")}>
                      {f.student_id ? [nameById[f.student_id], rollById[f.student_id] && `Roll ${rollById[f.student_id]}`, usnById[f.student_id]].filter(Boolean).join(" · ") : "Unknown"}{f.state === "uncertain" ? " ?" : ""}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
          {selectedFace !== null && (
            <div ref={pickerRef} className="no-print flex flex-col gap-2 border-t bg-accent/40 px-4 py-3 sm:flex-row sm:items-center">
              <span className="text-sm font-medium">Who is this?</span>
              <Select onValueChange={(v) => assignFace(selectedFace, v === "none" ? null : v)}>
                <SelectTrigger className="sm:w-72"><SelectValue placeholder="Select student" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Unknown / not in this class</SelectItem>
                  {records.map((r) => <SelectItem key={r.student_id} value={r.student_id}>{r.students?.full_name}</SelectItem>)}
                </SelectContent>
              </Select>
              <Button variant="ghost" size="sm" onClick={() => setSelectedFace(null)}>Cancel</Button>
            </div>
          )}
          {session.recognition_used && faces.length === 0 && <p className="border-t px-4 py-3 text-sm text-muted-foreground">No faces were found in this photo. Mark attendance using the list below.</p>}
        </section>
      )}

      {records.length === 0 ? (
        <EmptyState title="No students in this class" body="Add students to the class, then take attendance again." action={<Button asChild size="sm"><Link to="/students">Go to students</Link></Button>} />
      ) : (
        <section className="rounded-lg border bg-card">
          <div className="no-print flex flex-col gap-2 border-b p-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {(["all", "needs_review", "present", "absent"] as Filter[]).map((f) => (
                <button key={f} onClick={() => setFilter(f)}
                  className={cn("whitespace-nowrap rounded-md px-3 py-1.5 text-sm", filter === f ? "bg-secondary font-medium" : "text-muted-foreground hover:text-foreground")}>
                  {f === "all" ? `All ${records.length}` : `${statusLabel[f]} ${counts[f]}`}
                </button>
              ))}
            </div>
            <Input placeholder="Search students" value={q} onChange={(e) => setQ(e.target.value)} className="h-9 sm:max-w-[220px]" />
          </div>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader><TableRow>
                <TableHead className="w-16">Roll</TableHead><TableHead>Student</TableHead>
                <TableHead className="hidden md:table-cell">Recognition</TableHead><TableHead className="text-right">Attendance</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {visible.map((r) => {
                  const st = r.attendance_status as Status;
                  return (
                    <TableRow key={r.id}>
                      <TableCell className="tabular text-muted-foreground">{r.students?.roll_number || "—"}</TableCell>
                      <TableCell className="min-w-0"><p className="font-medium leading-tight">{r.students?.full_name}</p><p className="truncate text-xs text-muted-foreground">{r.students?.student_id}
                        <span className="md:hidden">{!r.students?.biometric_consent ? " · manual" : r.match_similarity != null ? ` · match ${r.match_similarity.toFixed(2)}` : session.recognition_used ? " · not in photo" : ""}</span></p></TableCell>
                      <TableCell className="hidden text-sm text-muted-foreground md:table-cell">
                        {!r.students?.biometric_consent ? "Manual (no consent)"
                          : r.match_similarity != null ? <span className="tabular">Matched · {r.match_similarity.toFixed(2)}</span> : "Not found in photo"}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="no-print inline-flex rounded-md border p-0.5" role="radiogroup" aria-label={`Attendance for ${r.students?.full_name}`}>
                          {(["present", "absent", "needs_review"] as Status[]).map((s) => (
                            <button key={s} role="radio" aria-checked={st === s} disabled={confirmed && false} onClick={() => setStatus(r.id, s)}
                              className={cn("min-h-9 min-w-9 rounded px-2.5 py-1 text-sm font-medium transition-colors sm:min-h-0 sm:min-w-0 sm:text-xs",
                                st === s ? (s === "present" ? "bg-success text-success-foreground" : s === "absent" ? "bg-destructive text-destructive-foreground" : "bg-warning text-warning-foreground")
                                  : "text-muted-foreground hover:bg-muted")}>
                              {s === "present" ? "P" : s === "absent" ? "A" : "?"}<span className="sr-only sm:not-sr-only sm:ml-1">{s === "needs_review" ? "Review" : statusLabel[s]}</span>
                            </button>
                          ))}
                        </div>
                        <span className="hidden print:inline">{statusLabel[st]}</span>
                      </TableCell>
                    </TableRow>
                  );
                })}
                {visible.length === 0 && <TableRow><TableCell colSpan={4} className="py-8 text-center text-sm text-muted-foreground">No students match.</TableCell></TableRow>}
              </TableBody>
            </Table>
          </div>
        </section>
      )}

      {!confirmed && records.length > 0 && (
        <div className="no-print sticky bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-30 mt-4 rounded-lg border bg-card shadow-lg md:bottom-4">
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <p className="text-sm">
              {unconfirmed > 0
                ? <><span className="font-semibold">{unconfirmed}</span> <span className="text-muted-foreground">to confirm before saving</span></>
                : <span className="text-muted-foreground">All students reviewed</span>}
            </p>
            <Button onClick={confirmSave} disabled={saving || unconfirmed > 0}>
              {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <CheckCircle2 className="mr-2 h-4 w-4" />}Confirm and save
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
