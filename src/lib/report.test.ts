import { describe, expect, it } from "vitest";
import { buildReport, periodRange, shiftAnchor, type ReportRecord } from "./report";

const rec = (sid: string, subject: string, date: string, stu: string, roll: string, status: string): ReportRecord => ({
  status, session: { id: sid, subject, date, classId: "c1" }, student: { id: stu, name: stu, usn: `U-${stu}`, roll },
});

describe("buildReport", () => {
  const r = buildReport([
    rec("s1", "DBMS", "2026-12-10", "Asha", "2", "present"),
    rec("s1", "DBMS", "2026-12-10", "Bala", "10", "absent"),
    rec("s2", "OS", "2026-12-11", "Asha", "2", "present"),
    rec("s2", "OS", "2026-12-11", "Bala", "10", "present"),
    rec("s3", "DBMS", "2026-12-11", "Asha", "2", "absent"),
    rec("s3", "DBMS", "2026-12-11", "Bala", "10", "needs_review"),
  ]);
  it("totals students with percentages and per-subject counts", () => {
    expect(r.students.map((s) => s.name)).toEqual(["Asha", "Bala"]); // numeric roll order: 2 before 10
    expect(r.students[0]).toMatchObject({ present: 2, total: 3 });
    expect(r.students[0]!.pct).toBeCloseTo(66.67, 1);
    expect(r.students[1]!.bySubject["DBMS"]).toEqual({ present: 0, total: 2 });
    expect(r.students[1]!.bySession["s2"]).toBe("present");
  });
  it("summarises subjects, days and the class", () => {
    expect(r.subjects).toEqual(["DBMS", "OS"]);
    expect(r.subjectRows[0]).toMatchObject({ subject: "DBMS", held: 2, present: 1, total: 4, pct: 25, below: 2 });
    expect(r.dayRows.map((d) => [d.date, d.sessions, d.present])).toEqual([["2026-12-10", 1, 1], ["2026-12-11", 2, 2]]);
    expect(r.average).toBe(50);
    expect(r.below).toBe(2);
  });
});

describe("periods", () => {
  it("weeks run Monday to Sunday", () => {
    expect(periodRange("week", "2026-12-12")).toEqual({ from: "2026-12-07", to: "2026-12-13" }); // a Saturday
    expect(periodRange("week", "2026-12-07")).toEqual({ from: "2026-12-07", to: "2026-12-13" });
    expect(periodRange("week", "2026-12-13")).toEqual({ from: "2026-12-07", to: "2026-12-13" });
  });
  it("months and days", () => {
    expect(periodRange("month", "2026-02-14")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(periodRange("day", "2026-12-12")).toEqual({ from: "2026-12-12", to: "2026-12-12" });
  });
  it("moves back and forward", () => {
    expect(shiftAnchor("day", "2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftAnchor("week", "2026-12-12", -1)).toBe("2026-12-05");
    expect(shiftAnchor("month", "2026-01-31", 1)).toBe("2026-02-01");
  });
});
