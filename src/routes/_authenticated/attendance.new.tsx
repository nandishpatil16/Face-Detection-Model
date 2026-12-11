import { createFileRoute, useNavigate, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Camera, ImageUp, Loader2, ScanFace, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useClasses, classLabel } from "@/hooks/use-session";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { matchClassFaces } from "@/lib/recognition.functions";
import { prepareImage, validateImageFile } from "@/lib/image";

export const Route = createFileRoute("/_authenticated/attendance/new")({
  head: () => ({ meta: [{ title: "Take attendance — RollCall" }] }),
  component: TakeAttendance,
});

// Local date (toISOString would give yesterday/tomorrow near midnight in many time zones).
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

function TakeAttendance() {
  const navigate = useNavigate();
  const { data: classes = [], isLoading } = useClasses();
  const match = useServerFn(matchClassFaces);
  const [classId, setClassId] = useState("");
  const [subject, setSubject] = useState("");
  const [date, setDate] = useState(today());
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [step, setStep] = useState<string | null>(null);
  const camRef = useRef<HTMLInputElement>(null);
  const upRef = useRef<HTMLInputElement>(null);

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  // Warm up the face models in the background worker. On phones this is heavy (download +
  // compile), so it starts only once a photo is chosen; on computers it starts right away.
  const warm = () => { import("@/lib/face-engine").then((m) => m.loadEngine()).catch(() => {}); };
  useEffect(() => {
    if (window.matchMedia("(pointer: coarse)").matches) return;
    const t = setTimeout(warm, 800);
    return () => clearTimeout(t);
  }, []);

  function pick(f: File | undefined) {
    if (!f) return;
    const err = validateImageFile(f);
    if (err) return void toast.error(err);
    warm();
    setFile(f);
    setPreview(URL.createObjectURL(f));
  }

  async function createSession() {
    const { data: s } = await supabase.auth.getSession(); const u = { user: s.session?.user ?? null };
    const { data: session, error } = await supabase.from("attendance_sessions")
      .insert({ class_id: classId, subject: subject.trim(), attendance_date: date, teacher_id: u.user!.id }).select().single();
    if (error) {
      if (error.code === "23505") {
        const { data: existing } = await supabase.from("attendance_sessions").select("*")
          .eq("class_id", classId).eq("subject", subject.trim()).eq("attendance_date", date).single();
        if (existing && existing.status === "draft") {
          toast.info("Updating the existing draft for this class, subject and date.");
          return existing;
        }
        toast.info("Attendance for this class, subject and date is already saved — opening it.");
        if (existing) navigate({ to: "/sessions/$id", params: { id: existing.id } });
        return null;
      }
      throw error;
    }
    const { data: students } = await supabase.from("students").select("id").eq("class_id", classId);
    if (students?.length) {
      const { error: rErr } = await supabase.from("attendance_records").insert(students.map((s) => ({ session_id: session.id, student_id: s.id })));
      if (rErr) throw rErr;
    }
    return session;
  }

  async function start(withPhoto: boolean) {
    if (!classId || !subject.trim()) return void toast.error("Select a class and enter the subject first.");
    try {
      // Open the photo first: if it can't be read, no empty session is created.
      let img: Awaited<ReturnType<typeof prepareImage>> | null = null;
      if (withPhoto && file) {
        setStep("Preparing photo");
        img = await prepareImage(file, 2000);
      }
      setStep("Creating session");
      const session = await createSession();
      if (!session) return;
      if (img) {
        const path = `${session.id}.jpg`;
        // Upload and face analysis run at the same time.
        const upload = (async () => {
          const { error: upErr } = await supabase.storage.from("class-photos").upload(path, img.blob, { contentType: "image/jpeg", upsert: true });
          if (upErr) throw new Error(`Photo upload failed: ${upErr.message}`);
          const { error: pErr } = await supabase.from("attendance_sessions").update({ photo_path: path }).eq("id", session.id);
          if (pErr) throw new Error(`Could not attach the photo: ${pErr.message}`);
        })();
        upload.catch(() => {}); // reported below
        try {
          setStep("Detecting faces");
          const { detectFaces } = await import("@/lib/face-engine");
          const faces = await detectFaces(img.blob, undefined, setStep);
          setStep(`Matching ${faces.length} faces`);
          const r = await match({ data: { sessionId: session.id, faces: faces.map((f) => ({ box: f.box, descriptor: f.descriptor })) } });
          if (r.ok && "enrolled" in r && r.enrolled === 0) toast.warning(`${faces.length} faces found, but no student in this class has a saved face photo yet. Add a photo for each student on the Students page, then try again.`);
          else if (r.ok) toast.success(r.message);
          else toast.error(r.message);
        } catch (e) {
          console.error(e);
          const msg = e instanceof Error ? e.message : "";
          toast.error(`Face recognition failed${msg ? ` (${msg})` : ""}. You can mark attendance manually on the next screen.`);
        }
        setStep("Saving photo");
        try { await upload; } catch (e) { toast.error(e instanceof Error ? e.message : "Photo upload failed."); }
      }
      navigate({ to: "/sessions/$id", params: { id: session.id } });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setStep(null);
    }
  }

  return (
    <>
      <PageHeader title="Take attendance" description="Enter the session details, then add one photo of the whole class." />

      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <section className="rounded-lg border bg-card">
          <div className="border-b px-5 py-3 text-sm font-semibold">Classroom photo</div>
          <div className="p-5">
            {preview ? (
              <div className="relative overflow-hidden rounded-md border bg-muted">
                <img src={preview} alt="Classroom" className="max-h-[60vh] w-full object-contain" />
                <Button size="icon" variant="secondary" className="absolute right-2 top-2" aria-label="Remove photo"
                  onClick={() => { setFile(null); setPreview(null); }}><X className="h-4 w-4" /></Button>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center rounded-md border border-dashed px-6 py-14 text-center"
                onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); pick(e.dataTransfer.files[0]); }}>
                <ScanFace className="h-8 w-8 text-muted-foreground" />
                <p className="mt-3 text-sm font-medium">Add a photo of the class</p>
                <p className="mt-1 max-w-sm text-xs text-muted-foreground">Stand at the front, include every row, keep faces visible and avoid backlight. JPG, PNG, WEBP or HEIC up to 40 MB.</p>
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  <Button onClick={() => camRef.current?.click()}><Camera className="mr-2 h-4 w-4" />Capture photo</Button>
                  <Button variant="outline" onClick={() => upRef.current?.click()}><ImageUp className="mr-2 h-4 w-4" />Upload photo</Button>
                </div>
              </div>
            )}
            <input ref={camRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
            <input ref={upRef} type="file" accept="image/*,.heic,.heif" hidden onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
          </div>
        </section>

        <aside className="space-y-4">
          <section className="rounded-lg border bg-card">
            <div className="border-b px-5 py-3 text-sm font-semibold">Session details</div>
            <div className="space-y-4 p-5">
              <div className="space-y-1.5"><Label>Class & section</Label>
                <Select value={classId} onValueChange={setClassId}>
                  <SelectTrigger><SelectValue placeholder={isLoading ? "Loading…" : "Select class"} /></SelectTrigger>
                  <SelectContent>{classes.map((c) => <SelectItem key={c.id} value={c.id}>{classLabel(c)}</SelectItem>)}</SelectContent>
                </Select>
                {!isLoading && classes.length === 0 && <p className="text-xs text-muted-foreground">No classes yet. <Link to="/classes" className="text-primary hover:underline">Create one</Link>.</p>}
              </div>
              <div className="space-y-1.5"><Label htmlFor="subj">Subject</Label>
                <Input id="subj" maxLength={100} value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="e.g. Data Structures" /></div>
              <div className="space-y-1.5"><Label htmlFor="date">Date</Label>
                <Input id="date" type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} /></div>
            </div>
            <div className="space-y-2 border-t p-5">
              <Button className="w-full" disabled={!!step || !file} onClick={() => start(true)}>
                {step ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />{step}…</> : "Analyze photo"}
              </Button>
              <Button variant="ghost" className="w-full text-muted-foreground" disabled={!!step} onClick={() => start(false)}>Mark manually without photo</Button>
            </div>
          </section>
          <p className="px-1 text-xs text-muted-foreground">Faces are analysed on this device. Results are only proposals — you review and confirm every student on the next screen.</p>
        </aside>
      </div>
    </>
  );
}
