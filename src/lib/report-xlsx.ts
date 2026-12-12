// Builds a formatted Excel workbook for an attendance report. exceljs is loaded only when a
// teacher downloads, so it never slows the app down.
import type { Worksheet } from "exceljs";
import { niceDate, parseDate, type Report } from "./report";

type Meta = { title: string; institution?: string; className: string; periodText: string; subject: string; classOf: (id: string) => string; allClasses: boolean };

const GREEN = "FF1F6B47";
const LIGHT = "FFEAF3EE";
const RED_BG = "FFFDE2E1";
const RED = "FFB42318";
const GREY = "FF667085";
const thin = { style: "thin" as const, color: { argb: "FFD0D5DD" } };
const border = { top: thin, left: thin, bottom: thin, right: thin };
const statusShort: Record<string, string> = { present: "P", absent: "A", needs_review: "?" };
const statusLong: Record<string, string> = { present: "Present", absent: "Absent", needs_review: "Needs review" };

function titleBlock(ws: Worksheet, sheetTitle: string, meta: Meta, width: number) {
  ws.addRow([meta.institution ? `${meta.institution} — ${meta.title}` : meta.title]);
  ws.mergeCells(1, 1, 1, Math.max(width, 4));
  Object.assign(ws.getCell(1, 1), { font: { bold: true, size: 16, color: { argb: GREEN } } });
  ws.getRow(1).height = 24;
  const lines: [string, string][] = [
    ["Report", sheetTitle], ["Class", meta.className], ["Period", meta.periodText], ["Subject", meta.subject],
    ["Generated", new Date().toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })],
  ];
  for (const [k, v] of lines) {
    const row = ws.addRow([k, v]);
    row.getCell(1).font = { bold: true, color: { argb: GREY } };
    ws.mergeCells(row.number, 2, row.number, Math.max(width, 4));
  }
  ws.addRow([]);
}

function header(ws: Worksheet, cols: string[]) {
  const row = ws.addRow(cols);
  row.height = 30;
  row.eachCell((c) => {
    c.font = { bold: true, color: { argb: "FFFFFFFF" } };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREEN } };
    c.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    c.border = border;
  });
  ws.views = [{ state: "frozen", ySplit: row.number, xSplit: 0 }];
  ws.autoFilter = { from: { row: row.number, column: 1 }, to: { row: row.number, column: cols.length } };
  return row.number;
}

function body(ws: Worksheet, values: (string | number)[], opts: { pctCol?: number; low?: boolean; zebra?: boolean } = {}) {
  const row = ws.addRow(values);
  row.eachCell({ includeEmpty: true }, (c, i) => {
    c.border = border;
    c.alignment = { vertical: "middle", horizontal: typeof values[i - 1] === "number" ? "center" : "left" };
    if (opts.zebra) c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF9FAFB" } };
  });
  if (opts.pctCol) row.getCell(opts.pctCol).numFmt = "0.0%";
  if (opts.low) row.eachCell((c) => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: RED_BG } }; });
  if (opts.low && opts.pctCol) row.getCell(opts.pctCol).font = { bold: true, color: { argb: RED } };
  return row;
}

function totalRow(ws: Worksheet, values: (string | number)[], pctCol?: number) {
  const row = ws.addRow(values);
  row.eachCell({ includeEmpty: true }, (c) => {
    c.font = { bold: true };
    c.border = border;
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: LIGHT } };
    c.alignment = { horizontal: "center" };
  });
  row.getCell(1).alignment = { horizontal: "left" };
  if (pctCol) row.getCell(pctCol).numFmt = "0.0%";
}

const dayName = (d: string) => parseDate(d).toLocaleDateString("en-IN", { weekday: "short" });

export async function downloadReportXlsx(report: Report, meta: Meta, fileName: string) {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  wb.creator = "ClassLens";
  wb.created = new Date();

  // 1. Summary — one row per student, subject-wise attended/held, overall percentage.
  {
    const ws = wb.addWorksheet("Summary", { pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
    const cols = ["S.No", "Roll No", "USN", "Student name", ...(meta.allClasses ? ["Class"] : []),
      ...report.subjects.map((s) => `${s}\n(attended / held)`), "Classes attended", "Classes missed", "Total classes", "Attendance %", "Status"];
    titleBlock(ws, "Student attendance summary", meta, cols.length);
    header(ws, cols);
    const pctCol = cols.length - 1;
    report.students.forEach((s, i) => {
      const low = s.pct < report.threshold;
      body(ws, [i + 1, s.roll || "—", s.usn, s.name, ...(meta.allClasses ? [meta.classOf(s.classId)] : []),
        ...report.subjects.map((sub) => (s.bySubject[sub] ? `${s.bySubject[sub]!.present} / ${s.bySubject[sub]!.total}` : "—")),
        s.present, s.total - s.present, s.total, s.pct / 100, low ? `Below ${report.threshold}%` : "Good"], { pctCol, low, zebra: i % 2 === 1 });
    });
    const tp = report.students.reduce((n, s) => n + s.present, 0);
    const tt = report.students.reduce((n, s) => n + s.total, 0);
    totalRow(ws, ["Class total", "", "", `${report.students.length} students`, ...(meta.allClasses ? [""] : []),
      ...report.subjectRows.map((r) => `${r.present} / ${r.total}`), tp, tt - tp, tt, report.average / 100,
      `${report.below} below ${report.threshold}%`], pctCol);
    ws.columns.forEach((c, i) => { c.width = [6, 9, 16, 26][i] ?? (meta.allClasses && i === 4 ? 22 : 14); });
  }

  // 2. Subject-wise
  {
    const ws = wb.addWorksheet("Subject-wise");
    const cols = ["Subject", "Classes held", "Total marks", "Present marks", "Average attendance %", `Students below ${report.threshold}%`];
    titleBlock(ws, "Subject-wise attendance", meta, cols.length);
    header(ws, cols);
    report.subjectRows.forEach((r, i) => body(ws, [r.subject, r.held, r.total, r.present, r.pct / 100, r.below], { pctCol: 5, low: r.pct < report.threshold, zebra: i % 2 === 1 }));
    ws.columns.forEach((c, i) => { c.width = i === 0 ? 28 : 18; });
  }

  // 3. Register — the classic attendance register: students × classes, P / A.
  {
    const ws = wb.addWorksheet("Register", { pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
    const cols = ["Roll No", "Student name", ...report.sessions.map((s) => `${niceDate(s.date).slice(0, 6)}\n${s.subject}`), "Present", "Total", "%"];
    titleBlock(ws, "Attendance register (P = present, A = absent)", meta, cols.length);
    header(ws, cols);
    report.students.forEach((s, i) => {
      const row = body(ws, [s.roll || "—", s.name, ...report.sessions.map((x) => statusShort[s.bySession[x.id] ?? ""] ?? "–"), s.present, s.total, s.pct / 100],
        { pctCol: cols.length, zebra: i % 2 === 1 });
      report.sessions.forEach((_, j) => {
        const c = row.getCell(3 + j);
        c.alignment = { horizontal: "center" };
        if (c.value === "A") { c.font = { bold: true, color: { argb: RED } }; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: RED_BG } }; }
        if (c.value === "P") c.font = { color: { argb: GREEN } };
      });
      if (s.pct < report.threshold) row.getCell(cols.length).font = { bold: true, color: { argb: RED } };
    });
    totalRow(ws, ["", "Present (of total)", ...report.sessions.map((x) => `${x.present}/${x.total}`), "", "", ""]);
    ws.columns.forEach((c, i) => { c.width = i === 0 ? 9 : i === 1 ? 26 : 11; });
  }

  // 4. Day-wise
  {
    const ws = wb.addWorksheet("Day-wise");
    const cols = ["Date", "Day", ...(meta.allClasses ? ["Class"] : []), "Subject", "Present", "Absent", "Total", "Attendance %"];
    titleBlock(ws, "Class-by-class attendance", meta, cols.length);
    header(ws, cols);
    report.sessions.forEach((s, i) => {
      const p = s.total ? s.present / s.total : 0;
      body(ws, [niceDate(s.date), dayName(s.date), ...(meta.allClasses ? [meta.classOf(s.classId)] : []), s.subject, s.present, s.total - s.present, s.total, p],
        { pctCol: cols.length, low: p * 100 < report.threshold, zebra: i % 2 === 1 });
    });
    ws.columns.forEach((c, i) => { c.width = [14, 8][i] ?? (meta.allClasses && i === 2 ? 22 : 16); });
  }

  // 5. Every individual mark
  {
    const ws = wb.addWorksheet("All records");
    const cols = ["Date", "Day", "Class", "Subject", "Roll No", "USN", "Student name", "Status"];
    titleBlock(ws, "All attendance records", meta, cols.length);
    header(ws, cols);
    let i = 0;
    for (const s of report.sessions) for (const st of report.students) {
      const status = st.bySession[s.id];
      if (!status) continue;
      const row = body(ws, [niceDate(s.date), dayName(s.date), meta.classOf(s.classId), s.subject, st.roll || "—", st.usn, st.name, statusLong[status] ?? status], { zebra: i++ % 2 === 1 });
      if (status === "absent") row.getCell(8).font = { bold: true, color: { argb: RED } };
    }
    ws.columns.forEach((c, i) => { c.width = [14, 8, 22, 22, 9, 16, 26, 14][i] ?? 14; });
  }

  const buf = await wb.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const a = document.createElement("a");
  a.href = url; a.download = fileName; a.style.display = "none";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
