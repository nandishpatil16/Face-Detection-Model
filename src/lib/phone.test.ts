import { describe, expect, it } from "vitest";
import { absenceMessage, intlDigits, phoneError, smsLink, whatsappLink } from "./phone";

describe("phone", () => {
  it("treats 10-digit numbers as Indian", () => {
    expect(intlDigits("98765 43210")).toBe("919876543210");
    expect(intlDigits("098765-43210")).toBe("919876543210");
    expect(intlDigits("+91 98765 43210")).toBe("919876543210");
    expect(intlDigits("+1 415 555 0100")).toBe("14155550100");
  });
  it("validates", () => {
    expect(phoneError("")).toBeNull();
    expect(phoneError("12345")).toMatch(/10-digit/);
    expect(intlDigits("12345")).toBeNull();
  });
  it("builds links and message", () => {
    const msg = absenceMessage({ student: "Adinath", subject: "DBMS", className: "BE · Sec B · 3rd", date: "2026-12-12" });
    expect(msg).toContain("Adinath was ABSENT for DBMS (BE · Sec B · 3rd) on 12-12-2026");
    expect(whatsappLink("9876543210", msg)).toMatch(/^https:\/\/wa\.me\/919876543210\?text=Dear%20Parent/);
    expect(smsLink("9876543210", "hi")).toBe("sms:+919876543210?body=hi");
    expect(whatsappLink("", msg)).toBeNull();
  });
});
