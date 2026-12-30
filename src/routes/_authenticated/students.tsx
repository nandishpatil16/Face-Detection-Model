import { createFileRoute } from "@tanstack/react-router";
import { PhotoPicker } from "@/components/PhotoPicker";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Pencil, Trash2, ScanFace, Download, Plus, MoreHorizontal, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { useClasses, useMe, classLabel , studentsQuery } from "@/hooks/use-session";
import { PageHeader, EmptyState } from "@/components/PageHeader";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { enrollFace, getEmbeddingCounts, deleteEmbeddings } from "@/lib/recognition.functions";
import { prepareImage, validateImageFile } from "@/lib/image";
import { downloadCsv } from "@/lib/csv";
import { phoneError, tidyPhone } from "@/lib/phone";
import { confirmAction } from "@/components/ConfirmDialog";
import { UnassignedStudents } from "@/components/UnassignedStudents";

export const Route = createFileRoute("/_authenticated/students")({
  head: () => ({ meta: [{ title: "Students — ClassLens" }] }),
  component: StudentsPage,
});

type Student = Tables<"students">;
const LAST_CLASS = "rc-last-class"; // the class the previous student was added to
const empty = { student_id: "", full_name: "", roll_number: "", department: "", academic_year: "", section: "", phone: "", parent_phone: "", class_id: "", biometric_consent: false };

function StudentsPage() {
  const qc = useQueryClient();
  const { data: me } = useMe();
  const { data: classes = [] } = useClasses();
  const [classFilter, setClassFilter] = useState("all");
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<(typeof empty & { id?: string }) | null>(null);
  const [enrolling, setEnrolling] = useState<Student | null>(null);
  const [photo, setPhoto] = useState<{ descriptor: number[]; modelVersion: string } | null>(null);
  const [photoStatus, setPhotoStatus] = useState<{ busy: boolean; msg: string; ok: boolean; retry?: File } | null>(null);
  const enrollFn = useServerFn(enrollFace);
  // On phones, free the face models' memory when leaving this page.
  useEffect(() => () => { if (window.matchMedia("(pointer: coarse)").matches) import("@/lib/face-engine").then((m) => m.disposeEngine()).catch(() => {}); }, []);
  // Fetch the face models before the first photo is taken (saved on the device, one time only).
  useEffect(() => {
    const t = setTimeout(() => { import("@/lib/face-engine").then((m) => m.prefetchModels()).catch(() => {}); }, 1500);
    return () => clearTimeout(t);
  }, []);
  // Each photo analysis gets a number; a result arriving after the form was closed or another
  // photo was picked is thrown away, so a face can never end up on the wrong student.
  const photoJob = useRef(0);
  function resetPhoto() { photoJob.current++; setPhoto(null); setPhotoStatus(null); }
  function openEditor(v: (typeof empty & { id?: string }) | null) { resetPhoto(); setEditing(v); }

  /** A new student goes to the class being viewed, else the class used last, else the only class. */
  function defaultClass() {
    if (classFilter !== "all") return classFilter;
    let last = "";
    try { last = localStorage.getItem(LAST_CLASS) ?? ""; } catch { /* storage blocked */ }
    return classes.some((c) => c.id === last) ? last : classes.length === 1 ? classes[0]!.id : "";
  }

  async function onPhotoFile(file: File | null) {
    resetPhoto();
    if (!file) return;
    // A face photo needs the student's consent: ask here, instead of quietly ignoring the photo.
    if (editing && !editing.biometric_consent) {
      const ok = await confirmAction({
        title: "Has the student agreed to face recognition?",
        body: "The photo is turned into a face template on this device and used only to mark attendance. The photo itself is not stored.",
        confirmLabel: "Yes, agreed",
      });
      if (!ok) return setPhotoStatus({ busy: false, msg: "Photo not used: consent is needed for face recognition.", ok: false });
      setEditing((v) => v && ({ ...v, biometric_consent: true }));
    }
    const job = photoJob.current;
    const err = validateImageFile(file);
    if (err) return setPhotoStatus({ busy: false, msg: err, ok: false });
    const live = () => job === photoJob.current;
    try {
      setPhotoStatus({ busy: true, msg: "Analyzing photo…", ok: false });
      const { extractReference, MODEL_VERSION } = await import("@/lib/face-engine");
      const img = await prepareImage(file, 1200);
      const ref = await extractReference(img.blob, (msg) => { if (live()) setPhotoStatus({ busy: true, msg, ok: false }); });
      if (!live()) return;
      if (!ref.ok) return setPhotoStatus({ busy: false, msg: ref.reason, ok: false });
      setPhoto({ descriptor: ref.descriptor, modelVersion: MODEL_VERSION });
      setPhotoStatus({ busy: false, msg: "Face detected — will be used for recognition.", ok: true });
    } catch (e) { console.error(e); if (live()) setPhotoStatus({ busy: false, msg: photoError(e), ok: false, retry: file }); }
  }
  const countsFn = useServerFn(getEmbeddingCounts);
  const delEmb = useServerFn(deleteEmbeddings);
  const { data: counts = {} } = useQuery({ queryKey: ["emb-counts"], queryFn: () => countsFn() });

  const { data: students = [], isLoading } = useQuery(studentsQuery);
  const filtered = useMemo(() => students.filter((s) =>
    (classFilter === "all" || s.class_id === classFilter) &&
    (!q || `${s.full_name} ${s.student_id} ${s.roll_number}`.toLowerCase().includes(q.toLowerCase()))), [students, classFilter, q]);
  const classMap = Object.fromEntries(classes.map((c) => [c.id, c]));

  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    // A second tap while the first save is still running is ignored (no duplicate students).
    if (!editing || photoStatus?.busy || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try { await doSave(); } finally { savingRef.current = false; setSaving(false); }
  }
  async function doSave() {
    if (!editing) return;
    const { id, ...rest } = editing;
    const payload = {
      ...rest,
      student_id: rest.student_id.trim() || `S-${Date.now().toString(36).toUpperCase()}`,
      full_name: rest.full_name.trim().replace(/\s+/g, " "),
      roll_number: rest.roll_number.trim(),
      department: rest.department.trim(),
      academic_year: rest.academic_year.trim(),
      section: rest.section.trim(),
      phone: tidyPhone(rest.phone),
      parent_phone: tidyPhone(rest.parent_phone),
      class_id: rest.class_id || null,
      consent_recorded_at: rest.biometric_consent ? new Date().toISOString() : null,
    };
    if (!payload.full_name) return void toast.error("Enter the student's name.");
    if (!payload.class_id) return void toast.error(classes.length ? "Choose the class. Without a class this student can't be recognised in a class photo." : "Create a class first (Classes page), then add the student to it.");
    const badPhone = phoneError(payload.phone) ? "Student mobile" : phoneError(payload.parent_phone) ? "Parent mobile" : null;
    if (badPhone) return void toast.error(`${badPhone}: enter a 10-digit mobile number.`);
    const prev = id ? students.find((s) => s.id === id) : null;
    if (!id) {
      const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
      const twin = students.find((s) => norm(s.full_name) === norm(payload.full_name) && (s.class_id ?? null) === payload.class_id);
      if (twin && !(await confirmAction({
        title: `${twin.full_name} is already in this class`,
        body: `There is already a student with this name${twin.roll_number ? ` (roll ${twin.roll_number})` : ""}. Add another student with the same name?`,
        confirmLabel: "Add anyway",
      }))) return;
    }
    const { data: inserted, error } = id
      ? await supabase.from("students").update(payload).eq("id", id)
      : await supabase.from("students").insert(payload).select("id").single();
    if (error) return void toast.error(error.code === "23505" ? "A student with this USN already exists." : error.message);
    const newId = id ?? (inserted as { id: string } | null)?.id;
    if (newId && photo && payload.biometric_consent) {
      const r = await enrollFn({ data: { studentId: newId, descriptor: photo.descriptor, modelVersion: photo.modelVersion } })
        .catch(() => ({ ok: false as const, message: "the connection was lost. Open Edit details and add the photo again." }));
      if (!r.ok) toast.warning(`Saved, but face photo was not enrolled: ${r.message}`);
      else if ("sameFaceAs" in r && r.sameFaceAs) toast.warning(`This face is almost the same as ${r.sameFaceAs}. If it is the same person, delete one of the two, or neither can be marked automatically.`, { duration: 12_000 });
      else toast.success("Face photo saved. This student will now be recognised.");
    } else if (!id && payload.biometric_consent && photoStatus && !photoStatus.ok) {
      toast.warning(`Saved without a face photo: ${photoStatus.msg} Add one via "Add reference photos".`);
    } else if (photo && !payload.biometric_consent) {
      toast.warning("Photo ignored — consent is off.");
    } else if (!id && !photo) {
      toast.info("Saved without a face photo: mark this student by hand, or add a photo from Edit details.");
    }
    try { localStorage.setItem(LAST_CLASS, payload.class_id); } catch { /* storage blocked */ }
    resetPhoto();
    if (id && prev?.biometric_consent && !payload.biometric_consent) {
      await delEmb({ data: { studentId: id } });
      toast.info("Consent withdrawn — face templates deleted.");
    }
    toast.success(id ? "Student updated" : "Student added");
    openEditor(null);
    qc.invalidateQueries({ queryKey: ["students"] });
    qc.invalidateQueries({ queryKey: ["emb-counts"] });
  }
  async function remove(s: Student) {
    if (!(await confirmAction({ title: `Delete ${s.full_name}?`, body: "Their attendance history and face photos will be removed. This can't be undone.", confirmLabel: "Delete", destructive: true }))) return;
    const { error } = await supabase.from("students").delete().eq("id", s.id);
    if (error) return void toast.error(error.message);
    qc.invalidateQueries({ queryKey: ["students"] });
  }

  return (
    <>
      <PageHeader title="Students" description={`${students.length} enrolled`}
        actions={<>
          <Button variant="outline" onClick={() => downloadCsv("students.csv", [
            ["USN", "Name", "Roll", "Class", "Department", "Year", "Section", "Student mobile", "Parent mobile", "Consent"],
            ...filtered.map((s) => [s.student_id, s.full_name, s.roll_number, s.class_id ? classLabel(classMap[s.class_id] ?? { class_name: "", section: "" }) : "", s.department, s.academic_year, s.section, s.phone, s.parent_phone, s.biometric_consent ? "Yes" : "No"]),
          ])}><Download className="mr-2 h-4 w-4" />Export</Button>
          <Button onClick={() => openEditor({ ...empty, class_id: defaultClass() })}><Plus className="mr-2 h-4 w-4" />Add student</Button>
        </>} />
      <UnassignedStudents className="mb-4" />
      <div className="mb-4 flex flex-col gap-2 sm:flex-row">
        <Input placeholder="Search name, USN or roll…" value={q} onChange={(e) => setQ(e.target.value)} className="sm:max-w-xs" />
        <Select value={classFilter} onValueChange={setClassFilter}>
          <SelectTrigger className="sm:w-64"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All classes</SelectItem>
            {classes.map((c) => <SelectItem key={c.id} value={c.id}>{classLabel(c)}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : filtered.length === 0 ? (
        <EmptyState title="No students" body={classes.length ? "Add students to build the class roster." : "Create a class first, then add students."} />
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <Table>
            <TableHeader><TableRow>
              <TableHead className="w-12">Roll</TableHead><TableHead>Name</TableHead><TableHead className="hidden sm:table-cell">USN</TableHead>
              <TableHead className="hidden md:table-cell">Class</TableHead><TableHead>Face</TableHead><TableHead className="w-10 text-right"><span className="sr-only sm:not-sr-only">Actions</span></TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {filtered.map((s) => (
                <TableRow key={s.id}>
                  <TableCell>{s.roll_number || "—"}</TableCell>
                  <TableCell><p className="font-medium leading-tight">{s.full_name}</p><p className="text-xs text-muted-foreground sm:hidden">{s.student_id}</p>
                    <p className={`text-xs md:hidden ${s.class_id ? "text-muted-foreground" : "font-medium text-destructive"}`}>{s.class_id && classMap[s.class_id] ? classLabel(classMap[s.class_id]) : "No class"}</p></TableCell>
                  <TableCell className="hidden whitespace-nowrap sm:table-cell">{s.student_id}</TableCell>
                  <TableCell className="hidden md:table-cell">{s.class_id && classMap[s.class_id] ? classLabel(classMap[s.class_id]) : <span className="font-medium text-destructive">No class</span>}</TableCell>
                  <TableCell>
                    {!s.biometric_consent ? <Badge variant="outline" className="whitespace-nowrap">Manual only</Badge>
                      : counts[s.id] ? <Badge className="whitespace-nowrap bg-success text-success-foreground">{counts[s.id]} photo{counts[s.id] > 1 ? "s" : ""}</Badge>
                      : <Badge variant="secondary" className="whitespace-nowrap">No photo yet</Badge>}
                  </TableCell>
                  <TableCell className="text-right">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label={`Actions for ${s.full_name}`}><MoreHorizontal className="h-4 w-4" /></Button></DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem disabled={!s.biometric_consent} onClick={() => setEnrolling(s)}><ScanFace className="mr-2 h-4 w-4" />Add reference photos</DropdownMenuItem>
                        <DropdownMenuItem onClick={() => openEditor({ ...empty, ...s, class_id: s.class_id ?? "" })}><Pencil className="mr-2 h-4 w-4" />Edit details</DropdownMenuItem>
                        {<><DropdownMenuSeparator /><DropdownMenuItem className="text-destructive" onClick={() => remove(s)}><Trash2 className="mr-2 h-4 w-4" />Delete student</DropdownMenuItem></>}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <Dialog open={!!editing} onOpenChange={(o) => { if (!o) openEditor(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto" {...keepOpenWhileCamera}>
          <DialogHeader><DialogTitle>{editing?.id ? "Edit student" : "Add student"}</DialogTitle></DialogHeader>
          {editing && (
            <form onSubmit={save} className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-2"><Label>Class (required)</Label>
                <Select value={editing.class_id} onValueChange={(v) => setEditing({ ...editing, class_id: v })}>
                  <SelectTrigger className={editing.class_id ? undefined : "border-destructive"}><SelectValue placeholder={classes.length ? "Choose the class" : "No classes yet"} /></SelectTrigger>
                  <SelectContent>{classes.map((c) => <SelectItem key={c.id} value={c.id}>{classLabel(c)}</SelectItem>)}</SelectContent>
                </Select>
                {classes.length === 0 && <p className="text-xs text-destructive">Create a class on the Classes page first.</p>}
              </div>
              {([["full_name", "Full name", true], ["roll_number", "Roll number", false], ["department", "Department", false], ["academic_year", "Year", false], ["section", "Section", false]] as const).map(([k, l, req]) => (
                <div key={k} className="space-y-1.5"><Label htmlFor={k}>{l}</Label>
                  <Input id={k} required={req} maxLength={150} value={editing[k]} onChange={(e) => setEditing({ ...editing, [k]: e.target.value })} /></div>
              ))}
              {([["phone", "Student mobile"], ["parent_phone", "Parent mobile (for absence alerts)"]] as const).map(([k, l]) => (
                <div key={k} className="space-y-1.5"><Label htmlFor={k}>{l}</Label>
                  <Input id={k} type="tel" inputMode="tel" autoComplete="off" maxLength={20} placeholder="10-digit mobile"
                    value={editing[k]} onChange={(e) => setEditing({ ...editing, [k]: e.target.value })}
                    aria-invalid={!!phoneError(editing[k])} className={phoneError(editing[k]) ? "border-destructive" : undefined} /></div>
              ))}
                <div className="space-y-1.5 sm:col-span-2">
                  <Label>{editing.id ? "Add another face photo" : "Face photo (needed for recognition)"}</Label>
                  <PhotoPicker disabled={photoStatus?.busy} onFiles={(f) => onPhotoFile(f[0] ?? null)} />
                  <p className="text-xs text-muted-foreground">One clear, front-facing photo with only this student. It is checked on this device; the photo itself is not stored.</p>
                  {photoStatus && (
                    <p className={`flex items-center text-sm ${photoStatus.ok ? "text-success" : photoStatus.busy ? "text-muted-foreground" : "text-destructive"}`}>
                      {photoStatus.busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{photoStatus.msg}
                    </p>
                  )}
                  {photoStatus?.retry && (
                    <Button type="button" variant="outline" className="h-11 w-full" onClick={() => void onPhotoFile(photoStatus.retry!)}>Try again with this photo</Button>
                  )}
                </div>
              <label className="flex items-start gap-3 rounded-lg border p-3 sm:col-span-2">
                <Switch checked={editing.biometric_consent} onCheckedChange={(v) => setEditing({ ...editing, biometric_consent: v })} />
                <span className="text-sm"><strong>Face-recognition consent recorded</strong><br />
                  <span className="text-muted-foreground">Signed consent from the student or guardian. Leave off to use manual attendance only. Turning it off deletes stored face templates.</span></span>
              </label>
              <Button className="h-11 sm:col-span-2" disabled={!!photoStatus?.busy || saving}>
                {photoStatus?.busy ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Analyzing photo — please wait</>
                  : saving ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Saving…</> : "Save"}
              </Button>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <EnrollDialog student={enrolling} onClose={() => { setEnrolling(null); qc.invalidateQueries({ queryKey: ["emb-counts"] }); }} />
    </>
  );
}

/** Connection and photo problems already explain what to do; anything else gets a short introduction. */
function photoError(e: unknown): string {
  const m = e instanceof Error ? e.message : "";
  return /connection|photo/i.test(m) ? m : `This photo could not be processed on this device${m ? ` (${m})` : ""}. Please try again.`;
}

function EnrollDialog({ student, onClose }: { student: Student | null; onClose: () => void }) {
  const enroll = useServerFn(enrollFace);
  const [busy, setBusy] = useState<string | null>(null);
  const [results, setResults] = useState<{ name: string; ok: boolean; msg: string }[]>([]);
  async function onFiles(files: File[] | null) {
    if (!files || !student) return;
    setResults([]);
    const { extractReference, MODEL_VERSION } = await import("@/lib/face-engine");
    for (const file of Array.from(files)) {
      const push = (ok: boolean, msg: string) => setResults((r) => [...r, { name: file.name, ok, msg }]);
      const err = validateImageFile(file);
      if (err) { push(false, err); continue; }
      try {
        setBusy(`Checking ${file.name}`);
        const img = await prepareImage(file, 1200);
        const ref = await extractReference(img.blob, (msg) => setBusy(`${file.name}: ${msg}`));
        if (!ref.ok) { push(false, ref.reason); continue; }
        const r = await enroll({ data: { studentId: student.id, descriptor: ref.descriptor, modelVersion: MODEL_VERSION } });
        push(r.ok, r.message);
      } catch (e) { console.error(e); push(false, photoError(e)); }
    }
    setBusy(null);
  }
  return (
    <Dialog open={!!student} onOpenChange={(o) => { if (!o) { setResults([]); onClose(); } }}>
      <DialogContent {...keepOpenWhileCamera}>
        <DialogHeader>
          <DialogTitle>Reference photos</DialogTitle>
          <DialogDescription>{student?.full_name} — add 2–5 clear, front-facing photos with only this student. Each photo is converted to a face template on this device; the photo itself is not stored.</DialogDescription>
        </DialogHeader>
        <PhotoPicker multiple disabled={!!busy} onFiles={onFiles} />
        {busy && <p className="flex items-center text-sm text-muted-foreground"><Loader2 className="mr-2 h-4 w-4 animate-spin" />{busy}…</p>}
        {results.length > 0 && (
          <ul className="space-y-1 text-sm">
            {results.map((r, i) => (
              <li key={i} className="flex justify-between gap-3"><span className="truncate">{r.name}</span>
                <span className={r.ok ? "text-success" : "text-destructive"}>{r.msg}</span></li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

// Taps and the Back/Escape key inside the full-screen camera must not close the form underneath.
const cameraIsOpen = () => !!document.querySelector("[data-camera]");
const keepOpenWhileCamera = {
  onPointerDownOutside: (e: Event) => { if (cameraIsOpen()) e.preventDefault(); },
  onInteractOutside: (e: Event) => { if (cameraIsOpen()) e.preventDefault(); },
  onFocusOutside: (e: Event) => { if (cameraIsOpen()) e.preventDefault(); },
  onEscapeKeyDown: (e: KeyboardEvent) => { if (cameraIsOpen()) e.preventDefault(); },
};
