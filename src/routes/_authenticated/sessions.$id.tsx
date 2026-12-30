import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { learnFromSession, matchClassFaces } from "@/lib/recognition.functions";
import { clearSessionFaces, loadSessionFaces, saveSessionFaces } from "@/lib/pending-photo";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, Printer, Download, Loader2, MoreHorizontal, ArrowLeft, Eye, EyeOff, Trash2, Share2, Copy } from "lucide-react";
import { FacePhoto } from "@/components/FacePhoto";
import { niceDate } from "@/lib/report";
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
import { UnassignedStudents } from "@/components/UnassignedStudents";
import { claimDraft } from "@/lib/session.functions";
import type { ResolvedFace } from "@/lib/matching";

export const Route = createFileRoute("/_authenticated/sessions/$id")({
  head: () => ({ meta: [{ title: "Review attendance — ClassLens" }] }),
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
  const learn = useServerFn(learnFromSession);
  const claim = useServerFn(claimDraft);
  const [claiming, setClaiming] = useState(false);
  async function continueDraft() {
    setClaiming(true);
    try {
      const r = await claim({ data: { sessionId: id } });
      if (r.ok) toast.success(r.message); else toast.error(r.message);
      await qc.invalidateQueries({ queryKey: ["session", id] });
    } catch { toast.error("The connection was lost. Please try again."); } finally { setClaiming(false); }
  }
  const [scanning, setScanning] = useState(false);
  const [scanStep, setScanStep] = useState<string | null>(null);
  async function rescan(url: string) {
    setScanning(true);
    try {
      const blob = await (await fetch(url)).blob();
      const { detectFaces } = await import("@/lib/face-engine");
      const found = await detectFaces(blob, undefined, setScanStep);
      const r = await match({ data: { sessionId: id, faces: found.map((f) => ({ box: f.box, descriptor: f.descriptor, quality: f.quality, score: Math.min(1, f.score) })) } });
      if (r.ok && "keep" in r && r.keep) void saveSessionFaces(id, r.keep.map((i) => found[i]!));
      if (r.ok && "enrolled" in r && r.enrolled === 0) toast.warning(`${found.length} faces found, but no student in this class has a saved face photo yet.`);
      else if (r.ok) toast.success(r.message); else toast.error(r.message);
      qc.invalidateQueries();
    } catch (e) {
      console.error(e);
      toast.error(e instanceof Error && /connection/i.test(e.message) ? e.message : `Face recognition failed${e instanceof Error && e.message ? ` (${e.message})` : ""}.`, { duration: 10_000 });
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
  const people = useMemo(() => Object.fromEntries((data?.records ?? []).map((r) => [r.student_id, { name: r.students?.full_name ?? "?", roll: r.students?.roll_number ?? "", usn: r.students?.student_id ?? "" }])), [data]);
  const counts = useMemo(() => {
    const c = { present: 0, absent: 0, needs_review: 0 } as Record<Status, number>;
    data?.records.forEach((r) => c[r.attendance_status as Status]++);
    return c;
  }, [data]);

  if (isLoading) return <p className="text-sm text-muted-foreground">Loading session…</p>;
  if (error || !data) return <EmptyState title="Session not found" body="It may have been deleted." action={<Button asChild size="sm"><Link to="/dashboard">Back to overview</Link></Button>} />;
  const { session, records, photoUrl, faces } = data;
  const confirmed = session.status === "confirmed";
  const unknownFaces = faces.filter((f) => !f.student_id).length;
  // Only its own teacher (or an administrator) can change a session.
  const foreign = !confirmed && !!me && !me.isAdmin && session.teacher_id !== me.id;
  // The face check failed while the photo was being taken (for example no signal): offer it again.
  const notChecked = !confirmed && !foreign && !!photoUrl && !session.recognition_used;
  const nobodyKnown = !confirmed && !foreign && !!photoUrl && records.length > 0 && faces.length > 0 && unknownFaces === faces.length;

  // Marks change on screen instantly; the save to the server happens in the background and the
  // mark is put back (with a message) only if that save fails.
  function patchRecords(ids: string[], change: Record<string, unknown>) {
    qc.setQueryData(["session", id], (old: typeof data) => old && ({
      ...old, records: old.records.map((r) => (ids.includes(r.id) ? { ...r, ...change } : r)),
    }));
  }
  async function writeStatus(ids: string[], status: Status) {
    const verified = status !== "needs_review";
    const change = {
      attendance_status: status,
      verification_status: verified ? "verified" : "unverified",
      verified_by: verified ? me?.id ?? null : null,
      verified_at: verified ? new Date().toISOString() : null,
    };
    patchRecords(ids, change);
    const { error } = await supabase.from("attendance_records").update(change).in("id", ids);
    if (error) {
      toast.error(`Could not save the mark: ${error.message}`);
      qc.invalidateQueries({ queryKey: ["session", id] });
      return false;
    }
    return true;
  }
  async function setStatus(recordId: string, status: Status) { await writeStatus([recordId], status); }

  async function bulk(status: "present" | "absent") {
    const targets = records.filter((r) => r.attendance_status === "needs_review");
    if (!targets.length) return void toast.info("No students need review.");
    if (!(await confirmAction({ title: `Mark ${targets.length} student(s) as ${statusLabel[status]}?`, body: "Only students still marked “Needs review” are changed.", confirmLabel: `Mark ${statusLabel[status]}` }))) return;
    await writeStatus(targets.map((r) => r.id), status);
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
    if (saving) return;
    // Students still marked "?" need a decision; everyone else keeps the mark shown on screen.
    const undecided = records.filter((r) => r.attendance_status === "needs_review");
    if (undecided.length) {
      const names = undecided.slice(0, 4).map((r) => r.students?.full_name).join(", ") + (undecided.length > 4 ? ` and ${undecided.length - 4} more` : "");
      const ok = await confirmAction({
        title: `${undecided.length} student${undecided.length > 1 ? "s are" : " is"} not marked yet`,
        body: `${names}. Mark ${undecided.length > 1 ? "them" : "this student"} Absent and save? To mark someone Present instead, tap Cancel and tap P next to their name.`,
        confirmLabel: "Mark absent & save",
      });
      if (!ok) { setFilter("needs_review"); return; }
    }
    setSaving(true);
    try {
      if (undecided.length && !(await writeStatus(undecided.map((r) => r.id), "absent"))) return;
      // Accept the marks shown on screen for everyone not tapped individually.
      const pending = records.filter((r) => r.verification_status !== "verified" && r.attendance_status !== "needs_review").map((r) => r.id);
      if (pending.length) {
        const { error: vErr } = await supabase.from("attendance_records").update({
          verification_status: "verified", verified_by: me?.id ?? null, verified_at: new Date().toISOString(),
        }).in("id", pending);
        if (vErr) return void toast.error(`Could not save: ${vErr.message}`);
      }
      const { error } = await supabase.from("attendance_sessions").update({ status: "confirmed" }).eq("id", id);
      if (error) return void toast.error(`Could not save: ${error.message}`);
    } finally { setSaving(false); }
    // Self-learning: the faces the teacher has just confirmed become extra references, so the
    // next photo of this class is recognised more accurately. Runs quietly in the background.
    void (async () => {
      const stored = await loadSessionFaces(id);
      if (!stored || stored.length !== faces.length) return;
      const items = faces.flatMap((f, i) => (f.student_id ? [{ studentId: f.student_id, descriptor: stored[i]!.descriptor, quality: stored[i]!.quality }] : []));
      if (items.length) await learn({ data: { sessionId: id, faces: items } });
      await clearSessionFaces(id);
    })().catch(() => {});
    const finalRecords = records.map((r) => (undecided.some((u) => u.id === r.id) ? { ...r, attendance_status: "absent" } : r));
    const absentees = finalRecords.filter((r) => r.attendance_status === "absent");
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

  function summaryText() {
    const absent = records.filter((r) => r.attendance_status === "absent");
    const pct = records.length ? Math.round((counts.present / records.length) * 100) : 0;
    return [
      `Attendance - ${session.subject}`,
      `${session.classes ? classLabel(session.classes) : ""} - ${niceDate(session.attendance_date)}`,
      `Present: ${counts.present}/${records.length} (${pct}%)`,
      absent.length ? `Absent (${absent.length}): ${absent.map((r) => `${r.students?.full_name}${r.students?.roll_number ? ` (${r.students.roll_number})` : ""}`).join(", ")}` : "No absentees",
      counts.needs_review ? `Not yet marked: ${counts.needs_review}` : "",
    ].filter(Boolean).join("\n");
  }
  async function share() {
    const text = summaryText();
    if (navigator.share) {
      try { await navigator.share({ title: `Attendance - ${session.subject}`, text }); return; } catch (e) { if (e instanceof DOMException && e.name === "AbortError") return; }
    }
    await navigator.clipboard.writeText(text).then(() => toast.success("Summary copied — paste it in WhatsApp or email."), () => toast.error("Couldn't copy the summary."));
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
          <p className="mt-1 text-sm text-muted-foreground">{session.classes ? classLabel(session.classes) : ""} · {niceDate(session.attendance_date)}</p>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="outline" size="sm" className="no-print"><MoreHorizontal className="mr-2 h-4 w-4" />Actions</Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={share}><Share2 className="mr-2 h-4 w-4" />Share summary</DropdownMenuItem>
            <DropdownMenuItem onClick={() => navigator.clipboard.writeText(summaryText()).then(() => toast.success("Summary copied"))}><Copy className="mr-2 h-4 w-4" />Copy summary</DropdownMenuItem>
            <DropdownMenuItem onClick={exportCsv}><Download className="mr-2 h-4 w-4" />Export to Excel (CSV)</DropdownMenuItem>
            <DropdownMenuItem onClick={() => window.print()}><Printer className="mr-2 h-4 w-4" />Print</DropdownMenuItem>
            {!confirmed && <>
              <DropdownMenuSeparator />
              {photoUrl && !foreign && <DropdownMenuItem disabled={scanning} onClick={() => rescan(photoUrl)}>Run face recognition again</DropdownMenuItem>}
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

      {!confirmed && <UnassignedStudents classId={session.class_id} className="mb-6" />}
      {foreign && (
        <div role="status" className="mb-6 rounded-lg border border-warning bg-warning/10 p-4 text-sm">
          <p className="font-medium">This attendance was started from another account</p>
          <p className="mt-1 text-muted-foreground">It was never saved. Continue it with your account to change marks or recognise the faces again.</p>
          <Button className="mt-3 h-10" disabled={claiming} onClick={continueDraft}>{claiming && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Continue with my account</Button>
        </div>
      )}
      {notChecked && !scanning && (
        <div role="status" className="mb-6 rounded-lg border border-warning bg-warning/10 p-4 text-sm">
          <p className="font-medium">This photo hasn't been checked for faces yet</p>
          <p className="mt-1 text-muted-foreground">The photo is saved. Check it now, or mark attendance by hand below.</p>
          <Button className="mt-3 h-10" onClick={() => rescan(photoUrl!)}>Check the photo</Button>
        </div>
      )}
      {nobodyKnown && !scanning && (
        <div role="status" className="mb-6 rounded-lg border border-warning bg-warning/10 p-4 text-sm">
          <p className="font-medium">Nobody in this photo was recognised</p>
          <p className="mt-1 text-muted-foreground">If you have just added students or their face photos, check the photo again. You can also tap a face to choose the student.</p>
          <Button className="mt-3 h-10" onClick={() => rescan(photoUrl!)}>Check the photo again</Button>
        </div>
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
            <FacePhoto src={photoUrl} faces={faces} people={people} showLabels={showLabels} selected={selectedFace} disabled={confirmed} onSelect={setSelectedFace} />
          </div>
          {faces.length > 0 && (
            <details className="no-print group border-t" open={faces.length <= 12}>
              <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-2.5 text-sm font-medium hover:bg-muted/40">
                People in this photo ({faces.length})
                <span className="text-xs font-normal text-muted-foreground group-open:hidden">Show</span>
                <span className="hidden text-xs font-normal text-muted-foreground group-open:inline">Hide</span>
              </summary>
              <ol className="grid gap-px border-t bg-border sm:grid-cols-2 lg:grid-cols-3">
                {faces.map((f, i) => {
                  const p = f.student_id ? people[f.student_id] : null;
                  const ok = f.state === "matched" && !!p;
                  return (
                    <li key={i}>
                      <button type="button" disabled={confirmed} onClick={() => setSelectedFace(i)}
                        className={cn("flex w-full items-center gap-3 bg-card px-4 py-2 text-left hover:bg-muted/40 disabled:cursor-default disabled:hover:bg-card", selectedFace === i && "bg-accent/50")}>
                        <span className={cn("grid h-6 w-6 shrink-0 place-items-center rounded text-xs font-bold", ok ? "bg-success text-success-foreground" : "bg-warning text-warning-foreground")}>{i + 1}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">{p ? p.name : "Unknown face"}{f.state === "uncertain" ? " (check)" : ""}</span>
                          <span className="block truncate text-xs text-muted-foreground">{p ? [p.roll && `Roll ${p.roll}`, p.usn].filter(Boolean).join(" · ") : confirmed ? "Not identified" : "Tap to choose who this is"}</span>
                        </span>
                        {f.similarity != null && p && <span className="tabular shrink-0 text-xs text-muted-foreground">{f.similarity.toFixed(2)}</span>}
                      </button>
                    </li>
                  );
                })}
              </ol>
            </details>
          )}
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
        <EmptyState title="No students in this class" body="Nobody can be recognised until students are added to this class. Add them, then open Actions → Run face recognition again." action={<Button asChild size="sm"><Link to="/students">Go to students</Link></Button>} />
      ) : (
        <section className="rounded-lg border bg-card">
          <div className="no-print flex flex-col gap-2 border-b p-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="grid grid-cols-4 gap-1 rounded-md bg-muted p-1 sm:inline-flex">
              {(["all", "needs_review", "present", "absent"] as Filter[]).map((f) => (
                <button key={f} onClick={() => setFilter(f)}
                  className={cn("flex flex-col items-center whitespace-nowrap rounded px-2 py-1 text-xs sm:flex-row sm:gap-1.5 sm:px-3 sm:text-sm", filter === f ? "bg-card font-medium shadow-sm" : "text-muted-foreground hover:text-foreground")}>
                  <span>{f === "all" ? "All" : f === "needs_review" ? "Review" : statusLabel[f]}</span>
                  <span className="tabular font-semibold">{f === "all" ? records.length : counts[f]}</span>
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
            <p className="min-w-0 text-sm leading-tight">
              <span className="font-semibold text-success">{counts.present} P</span>
              <span className="mx-1.5 text-muted-foreground">·</span>
              <span className="font-semibold text-destructive">{counts.absent} A</span>
              {counts.needs_review > 0 && <><span className="mx-1.5 text-muted-foreground">·</span><span className="font-semibold text-warning-foreground">{counts.needs_review} ?</span></>}
              <span className="block text-xs text-muted-foreground">Check the marks, then save</span>
            </p>
            <Button className="h-11 shrink-0 px-5" onClick={confirmSave} disabled={saving}>
              {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <CheckCircle2 className="mr-2 h-4 w-4" />}Confirm and save
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
