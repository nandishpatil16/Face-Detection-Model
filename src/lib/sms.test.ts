import { describe, expect, it, vi } from "vitest";
import { absenceSms, indianMobile, sendFast2Sms } from "./sms";

describe("sms", () => {
  it("accepts Indian mobiles only", () => {
    expect(indianMobile("+91 98765 43210")).toBe("9876543210");
    expect(indianMobile("98765-43210")).toBe("9876543210");
    expect(indianMobile("5876543210")).toBeNull(); // Indian mobiles start 6–9
    expect(indianMobile("+1 415 555 0100")).toBeNull();
    expect(indianMobile("")).toBeNull();
  });

  it("writes a short plain-alphabet message", () => {
    const m = absenceSms({ student: "Adinath", subject: "DBMS", className: "BE · Sec B · 3rd", date: "2026-12-12" });
    expect(m).toBe("Dear Parent, Adinath was absent for DBMS (BE - Sec B - 3rd) on 12-12-2026. Please contact the class teacher if needed. -ClassLens");
    expect(m.length).toBeLessThanOrEqual(160);
    expect(/[^\x20-\x7e]/.test(m)).toBe(false);
  });

  it("posts route q with the key in the header and reads success", async () => {
    const f = vi.fn().mockResolvedValue(new Response(JSON.stringify({ return: true, request_id: "S123", message: ["SMS sent successfully."] })));
    const r = await sendFast2Sms("KEY", "9876543210", "hi", f);
    expect(r).toEqual({ ok: true, requestId: "S123" });
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe("https://www.fast2sms.com/dev/bulkV2");
    expect(init.headers.authorization).toBe("KEY");
    expect(JSON.parse(init.body)).toEqual({ route: "q", message: "hi", numbers: "9876543210" });
  });

  it("explains account errors", async () => {
    const f = vi.fn().mockResolvedValue(new Response(JSON.stringify({ return: false, status_code: 999, message: "x" }), { status: 400 }));
    const r = await sendFast2Sms("KEY", "9876543210", "hi", f);
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/₹100/) });
    const g = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    expect(await sendFast2Sms("KEY", "9876543210", "hi", g)).toEqual({ ok: false, error: "Could not reach Fast2SMS." });
  });
});

import { sendSmsGate } from "./sms";
describe("sms gateway (free, phone app)", () => {
  it("posts textMessage + phoneNumbers with basic auth", async () => {
    const f = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "abc", state: "Pending" }), { status: 202 }));
    const r = await sendSmsGate({ username: "U", password: "P" }, "9876543210", "hi", f);
    expect(r).toEqual({ ok: true, requestId: "abc" });
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe("https://api.sms-gate.app/3rdparty/v1/messages");
    expect(init.headers.authorization).toBe(`Basic ${btoa("U:P")}`);
    expect(JSON.parse(init.body)).toEqual({ textMessage: { text: "hi" }, phoneNumbers: ["+919876543210"] });
  });
  it("explains a wrong password", async () => {
    const f = vi.fn().mockResolvedValue(new Response("{}", { status: 401 }));
    const r = await sendSmsGate({ username: "U", password: "bad" }, "9876543210", "hi", f);
    expect(r.ok).toBe(false);
  });
});
