// Attendance report maths, kept apart from the page so it can be tested and reused for Excel.

export type ReportRecord = {
  status: string; // present | absent | needs_review
  session: { id: string; subject: string; date: string; classId: string };
  student: { id: string; name: string; usn: string; roll: string };
};

export type SessionInfo = { id: string; subject: string; date: string; classId: string; present: number; total: number };
export type StudentRow = {
  id: string; name: string; usn: string; roll: string; classId: string;
  present: number; total: number; pct: number;
  bySubject: Record<string, { present: number; total: number }>;
  bySession: Record<string, string>; // session id -> status
};
export type SubjectRow = { subject: string; held: number; present: number; total: number; pct: number; below: number };
export type DayRow = { date: string; sessions: number; present: number; total: number; pct: number };

export const LOW_ATTENDANCE = 75; // % — the usual minimum in Indian colleges

const byRoll = (a: { roll: string; name: string }, b: { roll: string; name: string }) =>
  (a.roll || "~").localeCompare(b.roll || "~", undefined, { numeric: true }) || a.name.localeCompare(b.name);
const pct = (p: number, t: number) => (t ? (p / t) * 100 : 0);

export function buildReport(records: ReportRecord[], threshold = LOW_ATTENDANCE) {
  const sessions = new Map<string, SessionInfo>();
  const students = new Map<string, StudentRow>();
  for (const r of records) {
    const present = r.status === "present" ? 1 : 0;
    const s = sessions.get(r.session.id) ?? { ...r.session, present: 0, total: 0 };
    s.present += present; s.total++;
    sessions.set(r.session.id, s);

    const st = students.get(r.student.id) ?? { ...r.student, classId: r.session.classId, present: 0, total: 0, pct: 0, bySubject: {}, bySession: {} };
    st.present += present; st.total++;
    const sub = (st.bySubject[r.session.subject] ??= { present: 0, total: 0 });
    sub.present += present; sub.total++;
    st.bySession[r.session.id] = r.status;
    students.set(r.student.id, st);
  }
  const studentRows = [...students.values()].map((s) => ({ ...s, pct: pct(s.present, s.total) })).sort(byRoll);
  const sessionList = [...sessions.values()].sort((a, b) => a.date.localeCompare(b.date) || a.subject.localeCompare(b.subject));
  const subjects = [...new Set(sessionList.map((s) => s.subject))].sort((a, b) => a.localeCompare(b));

  const subjectRows: SubjectRow[] = subjects.map((subject) => {
    const ss = sessionList.filter((s) => s.subject === subject);
    const present = ss.reduce((n, s) => n + s.present, 0);
    const total = ss.reduce((n, s) => n + s.total, 0);
    const below = studentRows.filter((st) => st.bySubject[subject] && pct(st.bySubject[subject]!.present, st.bySubject[subject]!.total) < threshold).length;
    return { subject, held: ss.length, present, total, pct: pct(present, total), below };
  });

  const days = new Map<string, DayRow>();
  for (const s of sessionList) {
    const d = days.get(s.date) ?? { date: s.date, sessions: 0, present: 0, total: 0, pct: 0 };
    d.sessions++; d.present += s.present; d.total += s.total;
    days.set(s.date, d);
  }
  const dayRows = [...days.values()].map((d) => ({ ...d, pct: pct(d.present, d.total) }));

  const totalPresent = studentRows.reduce((n, s) => n + s.present, 0);
  const totalMarks = studentRows.reduce((n, s) => n + s.total, 0);
  return {
    students: studentRows,
    sessions: sessionList,
    subjects,
    subjectRows,
    dayRows,
    average: pct(totalPresent, totalMarks),
    below: studentRows.filter((s) => s.pct < threshold).length,
    threshold,
  };
}
export type Report = ReturnType<typeof buildReport>;

// ---- dates (local calendar, never UTC) ----
export const isoDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const parseDate = (s: string) => { const [y, m, d] = s.split("-").map(Number); return new Date(y!, (m ?? 1) - 1, d ?? 1); };
export const niceDate = (s: string) => parseDate(s).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });

export type Period = "day" | "week" | "month" | "custom";
/** The date range for a period that contains `anchor` (weeks run Monday–Sunday). */
export function periodRange(period: Period, anchor: string): { from: string; to: string } {
  const d = parseDate(anchor);
  if (period === "day") return { from: anchor, to: anchor };
  if (period === "week") {
    const mon = new Date(d); mon.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    const sun = new Date(mon); sun.setDate(mon.getDate() + 6);
    return { from: isoDate(mon), to: isoDate(sun) };
  }
  const first = new Date(d.getFullYear(), d.getMonth(), 1);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0);
  return { from: isoDate(first), to: isoDate(last) };
}
/** Moves the anchor one period back (-1) or forward (+1). */
export function shiftAnchor(period: Period, anchor: string, dir: -1 | 1) {
  const d = parseDate(anchor);
  if (period === "day") d.setDate(d.getDate() + dir);
  else if (period === "week") d.setDate(d.getDate() + 7 * dir);
  else d.setMonth(d.getMonth() + dir, 1);
  return isoDate(d);
}
export function periodLabel(period: Period, r: { from: string; to: string }) {
  if (period === "day") return parseDate(r.from).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  if (period === "month") return parseDate(r.from).toLocaleDateString("en-IN", { month: "long", year: "numeric" });
  return `${niceDate(r.from)} – ${niceDate(r.to)}`;
}
