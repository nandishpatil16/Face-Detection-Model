type Cell = string | number | null | undefined;

/** Builds CSV text that Excel opens correctly (UTF-8 BOM, CRLF, quoted cells). */
export function toCsv(rows: Cell[][]) {
  const esc = (v: Cell) => {
    let s = v == null ? "" : String(v);
    // A text cell starting with = + - @ would run as a formula in Excel; keep it as text.
    if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return "﻿" + rows.map((r) => r.map(esc).join(",")).join("\r\n");
}

export function downloadCsv(filename: string, rows: Cell[][]) {
  const safeName = filename.replace(/[\\/:*?"<>|]+/g, "-");
  const url = URL.createObjectURL(new Blob([toCsv(rows)], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = safeName;
  a.rel = "noopener";
  a.style.display = "none";
  // The link must be in the page and the URL must outlive the click, or phones drop the download.
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 4000);
}
