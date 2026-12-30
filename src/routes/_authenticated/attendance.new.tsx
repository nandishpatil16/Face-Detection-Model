import { createFileRoute, useNavigate, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Camera, Check, ImageUp, Loader2, RotateCcw, ScanFace, Video, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useQuery } from "@tanstack/react-query";
import { useClasses, classLabel, studentsQuery, useMe } from "@/hooks/use-session";
import { UnassignedStudents } from "@/components/UnassignedStudents";
import { confirmAction } from "@/components/ConfirmDialog";
import { PageHeader } from "@/components/PageHeader";
import { CameraCapture } from "@/components/CameraCapture";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getEmbeddingCounts, matchClassFaces } from "@/lib/recognition.functions";
import { attachPhoto, claimDraft } from "@/lib/session.functions";
import { prepareImage, validateImageFile, canAnalyseDirectly } from "@/lib/image";
import { syncRoster } from "@/lib/roster";
import { cn } from "@/lib/utils";
import { clearPendingPhoto, loadPendingPhoto, savePendingPhoto, saveSessionFaces } from "@/lib/pending-photo";

export const Route = createFileRoute("/_authenticated/attendance/new")({
  head: () => ({ meta: [{ title: "Take attendance — ClassLens" }] }),
  component: TakeAttendance,
});

// Local date (toISOString would give yesterday/tomorrow near midnight in many time zones).
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const FORM_KEY = "rc-attendance-form";
const isPhone = () => typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;

const STAGES = ["Preparing photo", "Creating session", "Finding faces", "Matching", "Saving photo"] as const;
function stageIndex(step: string | null) {
  if (!step) return -1;
  if (/^(Detecting|Finding|Loading|Downloading|Starting|Reading|Scanning|Sharpening)/i.test(step)) return 2;
  const i = STAGES.findIndex((s) => step.startsWith(s.split(" ")[0]!));
  return i;
}

function loadForm(): { classId: string; subject: string } {
  try { return { classId: "", subject: "", ...JSON.parse(sessionStorage.getItem(FORM_KEY) ?? "{}") }; } catch { return { classId: "", subject: "" }; }
}

function TakeAttendance() {
  const navigate = useNavigate();
  const { data: classes = [], isLoading } = useClasses();
  const match = useServerFn(matchClassFaces);
  const countsFn = useServerFn(getEmbeddingCounts);
  const claim = useServerFn(claimDraft);
  const attach = useServerFn(attachPhoto);
  const { data: students } = useQuery(studentsQuery);
  const { data: counts } = useQuery({ queryKey: ["emb-counts"], queryFn: () => countsFn() });
  // The form survives a page reload (e.g. the phone closing the tab in the background).
  const [classId, setClassId] = useState(() => (typeof window === "undefined" ? "" : loadForm().classId));
  const [subject, setSubject] = useState(() => (typeof window === "undefined" ? "" : loadForm().subject));
  const [date, setDate] = useState(today());
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [step, setStep] = useState<string | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const camRef = useRef<HTMLInputElement>(null);
  const upRef = useRef<HTMLInputElement>(null);

  useEffect(() => { sessionStorage.setItem(FORM_KEY, JSON.stringify({ classId, subject })); }, [classId, subject]);
  // Drop a remembered class that no longer exists.
  useEffect(() => { if (!isLoading && classId && !classes.some((c) => c.id === classId)) setClassId(""); }, [isLoading, classes, classId]);
  // Pre-select the teacher's default class (Settings → Attendance) when nothing is chosen yet.
  const { data: me } = useMe();
  useEffect(() => {
    if (!classId && me?.defaultClassId && classes.some((c) => c.id === me.defaultClassId)) setClassId(me.defaultClassId);
  }, [me?.defaultClassId, classes]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  // Warm up the face models in the background worker. Phones only download them now (once) and
  // start them when a photo is chosen, so the camera has the memory; computers start right away.
  const warm = () => { import("@/lib/face-engine").then((m) => m.loadEngine()).catch(() => {}); };
  const prefetch = () => { import("@/lib/face-engine").then((m) => m.prefetchModels()).catch(() => {}); };
  useEffect(() => {
    const t = setTimeout(isPhone() ? prefetch : warm, 800);
    return () => clearTimeout(t);
  }, []);
  // On phones, free the models' memory when leaving this page.
  useEffect(() => () => { if (isPhone()) import("@/lib/face-engine").then((m) => m.disposeEngine()).catch(() => {}); }, []);

  const fileRef = useRef<File | null>(null);
  function show(f: File) {
    fileRef.current = f;
    setFile(f);
    setPreview(URL.createObjectURL(f));
  }
  async function pick(f: File | undefined) {
    if (!f) return;
    const err = validateImageFile(f);
    if (err) return void toast.error(err);
    show(f);
    // Keep it on the phone first: if the page reloads now, the photo comes back.
    await savePendingPhoto(f);
    warm();
  }
  function removePhoto() { fileRef.current = null; setFile(null); setPreview(null); void clearPendingPhoto(); }
  // A photo taken before a reload (tab closed in the background, app update) is restored.
  useEffect(() => {
    let alive = true;
    loadPendingPhoto().then((f) => {
      if (!alive || !f || fileRef.current) return;
      show(f);
      toast.info("Your class photo was restored — continue with Analyze photo.");
    });
    return () => { alive = false; };
  }, []);
  // The camera opens inside the page: leaving for the phone's camera app lets Android close
  // this tab in the background, and the page reloads without the photo.
  function takePhoto() { setCameraOpen(true); }
  const closeCamera = useCallback(() => setCameraOpen(false), []);
  const cameraUnavailable = useCallback((reason: string) => {
    setCameraOpen(false);
    if (isPhone()) { toast.info(`${reason} Opening the phone camera instead.`); camRef.current?.click(); }
    else toast.error(`${reason} Use “Choose from gallery” to pick a saved photo.`);
  }, []);

  async function createSession(withPhoto: boolean) {
    const { data: s } = await supabase.auth.getSession();
    const userId = s.session?.user.id;
    if (!userId) throw new Error("Your sign-in expired. Please sign in again.");
    const { data: session, error } = await supabase.from("attendance_sessions")
      .insert({ class_id: classId, subject: subject.trim(), attendance_date: date, teacher_id: userId }).select().single();
    if (error) {
      if (error.code === "23505") {
        const { data: existing } = await supabase.from("attendance_sessions").select("*")
          .eq("class_id", classId).eq("subject", subject.trim()).eq("attendance_date", date).single();
        // One session per class, subject and date: it may have been started from another account.
        if (existing && existing.teacher_id !== userId && !me?.isAdmin) {
          const c = existing.status === "draft" ? await claim({ data: { sessionId: existing.id } }) : null;
          if (!c?.ok) throw new Error(`${subject.trim()} for this class and date was already saved from another account. Change the subject name or the date, or sign in with that account.`);
        }
        if (existing && existing.status === "draft") {
          const added = await syncRoster(supabase, existing.id, classId);
          toast.info(`Updating the existing draft for this class, subject and date${added ? ` (${added} new student${added > 1 ? "s" : ""} added)` : ""}.`);
          return existing;
        }
        // Already saved today. Opening the old result here would look like the new photo was not
        // recognised, so the teacher decides.
        if (existing && withPhoto && (await confirmAction({
          title: `${subject.trim()} is already saved for this date`,
          body: "Use the new photo and mark this attendance again? The marks saved earlier are replaced after you check and save.",
          confirmLabel: "Use new photo",
        }))) {
          const { error: reopen } = await supabase.from("attendance_sessions").update({ status: "draft" }).eq("id", existing.id);
          if (reopen) throw reopen;
          await syncRoster(supabase, existing.id, classId);
          return { ...existing, status: "draft" as const };
        }
        if (existing) { toast.info("Opening the attendance saved earlier."); navigate({ to: "/sessions/$id", params: { id: existing.id } }); }
        return null;
      }
      throw error;
    }
    await syncRoster(supabase, session.id, classId);
    return session;
  }

  // Who can be recognised in the chosen class, shown before the photo is analysed.
  const roster = classId && students ? students.filter((s) => s.class_id === classId) : null;
  const noFace = roster && counts ? roster.filter((s) => s.biometric_consent && !counts[s.id]) : [];
  const running = useRef(false);
  async function start(withPhoto: boolean) {
    if (running.current) return; // ignore a second tap while starting
    if (!classId) return void toast.error("Choose the class first.");
    if (!subject.trim()) return void toast.error("Enter the subject first.");
    if (roster && roster.length === 0) return void toast.error("This class has no students yet. Add students to this class first, or nobody can be recognised.");
    running.current = true;
    try {
      // Open the photo first: if it can't be read, no empty session is created.
      // Faces are analysed at (almost) full camera resolution, so back-row students keep their
      // detail; a smaller copy is what gets uploaded and shown.
      let img: Awaited<ReturnType<typeof prepareImage>> | null = null;
      let analysis: Blob | null = null;
      if (withPhoto && file) {
        setStep("Preparing photo");
        // Normal photos go to the face engine as they are; only larger ones are shrunk to 4096 px.
        analysis = (await canAnalyseDirectly(file, 4096)) ? file : (await prepareImage(file, 4096, 0.95)).blob;
        img = await prepareImage(analysis, 2000);
      }
      setStep("Creating session");
      const session = await createSession(withPhoto && !!file);
      if (!session) return;
      if (img) {
        const path = `${session.id}-${Date.now()}.jpg`; // a new name each time: photos can't be overwritten
        // Upload and face analysis run at the same time.
        const upload = (async () => {
          const { error: upErr } = await supabase.storage.from("class-photos").upload(path, img.blob, { contentType: "image/jpeg" });
          if (upErr) throw new Error(`Photo upload failed: ${upErr.message}`);
          const a = await attach({ data: { sessionId: session.id, path } });
          if (!a.ok) throw new Error(`Could not attach the photo: ${a.message}`);
        })();
        upload.catch(() => {}); // reported below
        try {
          setStep("Finding faces");
          const { detectFaces } = await import("@/lib/face-engine");
          const faces = await detectFaces(analysis ?? img.blob, undefined, setStep);
          setStep(`Matching ${faces.length} faces`);
          const r = await match({ data: { sessionId: session.id, faces: faces.map((f) => ({ box: f.box, descriptor: f.descriptor, quality: f.quality, score: Math.min(1, f.score) })) } });
          // Keep, in the same order, exactly the faces the server stored (it leaves out posters etc.).
          if (r.ok && "keep" in r && r.keep) void saveSessionFaces(session.id, r.keep.map((i) => faces[i]!));
          if (r.ok && "enrolled" in r && r.enrolled === 0) toast.warning(`${faces.length} faces found, but no student in this class has a saved face photo yet. Add a photo for each student on the Students page, then try again.`);
          else if (r.ok) toast.success(r.message);
          else toast.error(r.message);
        } catch (e) {
          console.error(e);
          const msg = e instanceof Error ? e.message : "";
          toast.error(/connection/i.test(msg) ? "The connection is too weak to check the faces now. Your photo is kept: tap “Check the photo” when the signal is better." : `Face recognition failed${msg ? ` (${msg})` : ""}. Tap “Check the photo” to try again, or mark attendance by hand.`, { duration: 10_000 });
        }
        setStep("Saving photo");
        try { await upload; } catch (e) { toast.error(e instanceof Error ? e.message : "Photo upload failed."); }
      }
      sessionStorage.removeItem(FORM_KEY);
      void clearPendingPhoto();
      navigate({ to: "/sessions/$id", params: { id: session.id } });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      running.current = false;
      setStep(null);
    }
  }

  const stage = stageIndex(step);
  const ready = !!classId && !!subject.trim();

  return (
    <>
      <PageHeader title="Take attendance" description="Choose the class, take one photo of the whole room, then review." />

      <UnassignedStudents classId={classId || undefined} className="mb-5" />
      <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
        {/* Details first on phones, on the right on computers */}
        <aside className="space-y-4 lg:order-2">
          <section className="rounded-lg border bg-card">
            <div className="flex items-center gap-2 border-b px-5 py-3 text-sm font-semibold">
              <StepDot n={1} done={ready} />Session details
            </div>
            <div className="space-y-4 p-5">
              <div className="space-y-1.5"><Label>Class & section</Label>
                <Select value={classId} onValueChange={setClassId}>
                  <SelectTrigger className="h-11 sm:h-10"><SelectValue placeholder={isLoading ? "Loading…" : "Select class"} /></SelectTrigger>
                  <SelectContent>{classes.map((c) => <SelectItem key={c.id} value={c.id}>{classLabel(c)}</SelectItem>)}</SelectContent>
                </Select>
                {roster && (roster.length === 0
                  ? <p className="text-xs font-medium text-destructive">No students in this class. <Link to="/students" className="underline">Add students</Link></p>
                  : <p className="text-xs text-muted-foreground">{roster.length} student{roster.length > 1 ? "s" : ""}{counts ? ` · ${roster.filter((s) => s.biometric_consent && counts[s.id]).length} can be recognised` : ""}</p>)}
                {noFace.length > 0 && <p className="text-xs text-destructive">No face photo: {noFace.slice(0, 4).map((s) => s.full_name).join(", ")}{noFace.length > 4 ? ` and ${noFace.length - 4} more` : ""}. <Link to="/students" className="underline">Add photos</Link></p>}
                {!isLoading && classes.length === 0 && <p className="text-xs text-muted-foreground">No classes yet. <Link to="/classes" className="text-primary hover:underline">Create one</Link>.</p>}
              </div>
              <div className="space-y-1.5"><Label htmlFor="subj">Subject</Label>
                <Input id="subj" className="h-11 sm:h-10" maxLength={100} value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="e.g. Data Structures" autoComplete="off" enterKeyHint="done" /></div>
              <div className="space-y-1.5"><Label htmlFor="date">Date</Label>
                <Input id="date" className="h-11 sm:h-10" type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} /></div>
            </div>
            <div className="hidden space-y-2 border-t p-5 lg:block">
              <ActionButtons step={step} file={file} onStart={start} />
            </div>
          </section>
          <p className="hidden px-1 text-xs text-muted-foreground lg:block">Faces are analysed on this device. Results are only proposals — you review and confirm every student on the next screen.</p>
        </aside>

        <section className="rounded-lg border bg-card lg:order-1">
          <div className="flex items-center gap-2 border-b px-5 py-3 text-sm font-semibold">
            <StepDot n={2} done={!!file} />Classroom photo
          </div>
          <div className="p-4 sm:p-5">
            {preview ? (
              <div className="relative overflow-hidden rounded-md border bg-muted">
                <img src={preview} alt="Classroom" className={cn("max-h-[60vh] w-full object-contain transition", step && "opacity-60")} />
                {!step && (
                  <div className="absolute right-2 top-2 flex gap-2">
                    <Button size="sm" variant="secondary" onClick={takePhoto}><RotateCcw className="mr-1.5 h-4 w-4" />Retake</Button>
                    <Button size="icon" variant="secondary" className="h-9 w-9" aria-label="Remove photo" onClick={removePhoto}><X className="h-4 w-4" /></Button>
                  </div>
                )}
                {step && (
                  <div className="absolute inset-x-3 bottom-3 rounded-lg bg-card/95 p-3 shadow-lg">
                    <ol className="space-y-1.5 text-sm">
                      {STAGES.map((s, i) => (
                        <li key={s} className={cn("flex items-center gap-2", i > stage && "text-muted-foreground")}>
                          {i < stage ? <Check className="h-4 w-4 text-success" /> : i === stage ? <Loader2 className="h-4 w-4 animate-spin text-primary" /> : <span className="h-4 w-4 rounded-full border" />}
                          {i === stage ? `${step}…` : s}
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center rounded-md border border-dashed px-5 py-10 text-center sm:py-14"
                onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); pick(e.dataTransfer.files[0]); }}>
                <ScanFace className="h-9 w-9 text-muted-foreground" />
                <p className="mt-3 text-sm font-medium">Add a photo of the class</p>
                <p className="mt-1 max-w-sm text-xs text-muted-foreground">Stand at the front, include every row, keep faces visible and avoid backlight.</p>
                <ul className="mt-3 max-w-sm space-y-1 text-left text-xs text-muted-foreground">
                  <li>• <span className="font-medium text-foreground">Big class?</span> Hold the phone sideways and stand a little higher (on the platform) so back rows aren&apos;t hidden.</li>
                  <li>• Use the normal 1× lens, not 0.5× wide — wide makes distant faces tiny.</li>
                  <li>• Ask students to look up for 2 seconds. Even far-away faces are found.</li>
                </ul>
                <div className="mt-5 grid w-full max-w-sm grid-cols-1 gap-2 sm:grid-cols-2">
                  <Button className="h-12 text-base sm:h-11 sm:text-sm" onClick={takePhoto}><Camera className="mr-2 h-5 w-5 sm:h-4 sm:w-4" />Take photo</Button>
                  <Button className="h-12 text-base sm:h-11 sm:text-sm" variant="outline" onClick={() => upRef.current?.click()}><ImageUp className="mr-2 h-5 w-5 sm:h-4 sm:w-4" /><span className="sm:hidden">Choose from gallery</span><span className="hidden sm:inline">Upload photo</span></Button>
                </div>
                <button type="button" onClick={() => camRef.current?.click()} className="mt-3 inline-flex items-center gap-1.5 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline sm:hidden">
                  <Video className="h-3.5 w-3.5" />Camera not opening? Use the phone's camera app
                </button>
              </div>
            )}
            {/* Fallbacks: the phone's own camera app, and the photo gallery */}
            <input ref={camRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
            <input ref={upRef} type="file" accept="image/*,.heic,.heif" hidden onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
          </div>
        </section>

        {/* Phones: actions at the end of the page, always reachable */}
        <div className="space-y-1 rounded-lg border bg-card p-3 lg:hidden">
          <ActionButtons step={step} file={file} onStart={start} />
        </div>
      </div>

      <CameraCapture open={cameraOpen} onClose={closeCamera} onUnavailable={cameraUnavailable}
        onCapture={(f) => { setCameraOpen(false); pick(f); }} />
    </>
  );
}

function StepDot({ n, done }: { n: number; done: boolean }) {
  return (
    <span className={cn("grid h-5 w-5 place-items-center rounded-full text-[11px] font-semibold", done ? "bg-success text-success-foreground" : "bg-muted text-muted-foreground")}>
      {done ? <Check className="h-3 w-3" /> : n}
    </span>
  );
}

function ActionButtons({ step, file, onStart }: { step: string | null; file: File | null; onStart: (withPhoto: boolean) => void }) {
  return (
    <>
      <Button className="h-11 w-full" disabled={!!step || !file} onClick={() => onStart(true)}>
        {step ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Working…</> : <><ScanFace className="mr-2 h-4 w-4" />Analyze photo</>}
      </Button>
      <Button variant="ghost" className="w-full text-muted-foreground" disabled={!!step} onClick={() => onStart(false)}>Mark manually without photo</Button>
    </>
  );
}
