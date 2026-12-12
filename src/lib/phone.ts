// Mobile numbers: stored as the teacher typed them (tidied), turned into international form for
// WhatsApp / SMS links. A 10-digit number is taken to be Indian (+91).

/** Keeps a leading + and digits only. */
export function tidyPhone(raw: string) {
  const t = raw.trim();
  return (t.startsWith("+") ? "+" : "") + t.replace(/\D/g, "");
}

/** Error text for an invalid number, or null when it is fine (empty is fine: the field is optional). */
export function phoneError(raw: string): string | null {
  const t = tidyPhone(raw);
  if (!t) return null;
  const digits = t.replace("+", "");
  if (digits.length < 10 || digits.length > 15) return "Enter a 10-digit mobile number (or include the country code).";
  return null;
}

/** International digits without "+", e.g. 919876543210 — the form wa.me and SMS apps accept. */
export function intlDigits(raw: string): string | null {
  const t = tidyPhone(raw);
  if (!t || phoneError(t)) return null;
  let d = t.replace("+", "");
  if (!t.startsWith("+")) {
    if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
    if (d.length === 10) d = `91${d}`;
  }
  return d;
}

export function absenceMessage(p: { student: string; subject: string; className: string; date: string; teacher?: string }) {
  const [y, m, d] = p.date.split("-");
  const when = y && m && d ? `${d}-${m}-${y}` : p.date;
  return `Dear Parent, ${p.student} was ABSENT for ${p.subject} (${p.className}) on ${when}.` +
    (p.teacher ? ` — ${p.teacher}` : "") + " (ClassLens attendance)";
}

export function whatsappLink(phone: string, text: string) {
  const d = intlDigits(phone);
  return d ? `https://wa.me/${d}?text=${encodeURIComponent(text)}` : null;
}

export function smsLink(phone: string, text: string) {
  const d = intlDigits(phone);
  // "?body=" works on Android and iOS 8+.
  return d ? `sms:+${d}?body=${encodeURIComponent(text)}` : null;
}
