import { createFileRoute, Link } from "@tanstack/react-router";
import { Brand } from "@/components/Logo";

export const Route = createFileRoute("/privacy")({
  head: () => ({
    meta: [
      { title: "Privacy & data retention — ClassLens" },
      { name: "description", content: "How ClassLens handles biometric data, consent, retention and deletion." },
      { property: "og:title", content: "Privacy & data retention — ClassLens" },
      { property: "og:description", content: "Consent, access control, retention and deletion policy for ClassLens." },
    ],
  }),
  component: Privacy,
});

function Privacy() {
  return (
    <main className="mx-auto max-w-3xl px-5 py-12">
      <div className="flex items-center justify-between gap-4 border-b pb-5">
        <Link to="/" aria-label="ClassLens home"><Brand /></Link>
        <Link to="/" className="text-sm text-primary">← Home</Link>
      </div>
      <h1 className="mt-8 text-3xl font-semibold">Privacy, consent & retention</h1>
      <div className="mt-6 space-y-5 text-muted-foreground [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:text-foreground">
        <section><h2>Purpose</h2><p>Data is used only to record class attendance. It is never public and never shared for other purposes.</p></section>
        <section><h2>Consent</h2><p>Face matching is used only for students whose (or whose guardian's) consent is recorded. Students without consent are always marked by hand by the teacher.</p></section>
        <section><h2>Reference photos</h2><p>Reference photos are converted to a face template on the teacher’s device and are never uploaded or stored. Only the template is stored, and it can never be read from the browser.</p></section>
        <section><h2>Classroom photos</h2><p>Stored privately, visible only to signed-in staff. Recommended retention: delete classroom photos 30 days after attendance is confirmed; keep attendance records for the academic year as required by your institution.</p></section>
        <section><h2>Deletion</h2><p>Removing consent or deleting a student removes their face templates immediately. Administrators can delete sessions and photos.</p></section>
        <section><h2>Access & audit</h2><p>Only administrators and teachers can sign in to view data. Every change to students and attendance is written to an audit log visible to administrators.</p></section>
      </div>
    </main>
  );
}
