// Automatic SMS to parents. Two ways, chosen by which server settings exist:
//  - FREE: "SMS Gateway for Android" (https://sms-gate.app). The free app on the teacher's own
//    Android phone sends each SMS from its SIM, using the plan's free SMS. Settings:
//    SMSGATE_USERNAME, SMSGATE_PASSWORD (shown in the app), optional SMSGATE_URL.
//  - Paid: Fast2SMS "Quick SMS" (route=q), FAST2SMS_API_KEY.
// Keys and passwords live only on the server, never in the browser.
import { intlDigits } from "./phone";

export const FAST2SMS_URL = "https://www.fast2sms.com/dev/bulkV2";

/** 10-digit Indian mobile number for Fast2SMS, or null for anything else. */
export function indianMobile(raw: string): string | null {
  const d = intlDigits(raw);
  if (!d || d.length !== 12 || !d.startsWith("91")) return null;
  const local = d.slice(2);
  return /^[6-9]\d{9}$/.test(local) ? local : null;
}

/** Plain-text absence SMS. Kept to the basic SMS alphabet where possible: one special character
 *  (like "·") switches the whole SMS to Unicode, which fits 70 characters per part instead of 160. */
export function absenceSms(p: { student: string; subject: string; className: string; date: string }) {
  const [y, m, d] = p.date.split("-");
  const when = y && m && d ? `${d}-${m}-${y}` : p.date;
  const clean = (s: string) => s.replace(/[·•]/g, "-").replace(/[–—]/g, "-").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();
  return clean(`Dear Parent, ${p.student} was absent for ${p.subject} (${p.className}) on ${when}. Please contact the class teacher if needed. -ClassLens`);
}

export type SmsResult = { ok: true; requestId: string } | { ok: false; error: string };

/** Friendlier text for the errors a teacher can fix in their Fast2SMS account. */
function explain(code: unknown, message: string) {
  switch (Number(code)) {
    case 999: return "Fast2SMS needs one recharge of ₹100 or more before the API works.";
    case 428: return "Turn on “Quick API Access” in Fast2SMS → API Key.";
    case 412: case 413: case 414: return "Fast2SMS rejected the API key (wrong key, API access off, or IP whitelist on).";
    case 416: return "Fast2SMS wallet balance is too low — recharge to keep sending.";
    case 411: return "Invalid mobile number.";
    case 427: return "This number is on Fast2SMS's block list.";
    case 998: return "Quick SMS is blocked on this Fast2SMS account.";
    default: return message || "SMS could not be sent.";
  }
}

export async function sendFast2Sms(apiKey: string, number: string, message: string, fetchImpl: typeof fetch = fetch): Promise<SmsResult> {
  try {
    const res = await fetchImpl(FAST2SMS_URL, {
      method: "POST",
      headers: { authorization: apiKey, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ route: "q", message, numbers: number }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => ({}))) as { return?: boolean; request_id?: string; message?: unknown; status_code?: unknown };
    const msg = Array.isArray(body.message) ? body.message.join(" ") : String(body.message ?? "");
    if (body.return === true) return { ok: true, requestId: body.request_id ?? "" };
    return { ok: false, error: explain(body.status_code, msg || `HTTP ${res.status}`) };
  } catch (e) {
    return { ok: false, error: e instanceof Error && e.name === "TimeoutError" ? "Fast2SMS did not answer in time." : "Could not reach Fast2SMS." };
  }
}

export const SMSGATE_URL = "https://api.sms-gate.app/3rdparty/v1";

/** Sends through the SMS Gateway for Android cloud: the phone with the app sends the SMS. */
export async function sendSmsGate(
  cfg: { username: string; password: string; baseUrl?: string },
  number: string, message: string, fetchImpl: typeof fetch = fetch,
): Promise<SmsResult> {
  try {
    const res = await fetchImpl(`${(cfg.baseUrl || SMSGATE_URL).replace(/\/$/, "")}/messages`, {
      method: "POST",
      headers: {
        authorization: `Basic ${btoa(`${cfg.username}:${cfg.password}`)}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ textMessage: { text: message }, phoneNumbers: [`+91${number}`] }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string; error?: string };
    if (res.ok) return { ok: true, requestId: body.id ?? "" };
    if (res.status === 401) return { ok: false, error: "SMS Gateway rejected the username/password — copy them again from the app's Cloud Server section." };
    return { ok: false, error: body.message || body.error || `SMS Gateway error (HTTP ${res.status}).` };
  } catch (e) {
    return { ok: false, error: e instanceof Error && e.name === "TimeoutError" ? "SMS Gateway did not answer in time." : "Could not reach SMS Gateway." };
  }
}