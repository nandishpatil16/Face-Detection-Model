// Keeps a draft attendance session's student list in step with its class. Students registered
// after a session was started would otherwise never appear in it (and never be marked).
// Works with the browser client and with the server's per-request client.
type Client = {
  from: (table: string) => any; // eslint-disable-line @typescript-eslint/no-explicit-any
};

export async function syncRoster(client: Client, sessionId: string, classId: string): Promise<number> {
  const [{ data: students, error: sErr }, { data: recs, error: rErr }] = await Promise.all([
    client.from("students").select("id").eq("class_id", classId),
    client.from("attendance_records").select("student_id").eq("session_id", sessionId),
  ]);
  if (sErr) throw sErr;
  if (rErr) throw rErr;
  const have = new Set((recs ?? []).map((r: { student_id: string }) => r.student_id));
  const missing = (students ?? []).filter((s: { id: string }) => !have.has(s.id));
  if (!missing.length) return 0;
  const { error } = await client.from("attendance_records").upsert(
    missing.map((s: { id: string }) => ({ session_id: sessionId, student_id: s.id })),
    { onConflict: "session_id,student_id", ignoreDuplicates: true },
  );
  if (error) throw error;
  return missing.length;
}
