import { describe, expect, it } from "vitest";
import { toCsv } from "./csv";

describe("toCsv", () => {
  it("starts with a BOM and uses CRLF rows", () => {
    expect(toCsv([["a", "b"], [1, 2]])).toBe("﻿a,b\r\n1,2");
  });
  it("quotes commas, quotes and newlines", () => {
    expect(toCsv([['Rao, "K"', "x\ny"]])).toBe('﻿"Rao, ""K""","x\ny"');
  });
  it("keeps formula-like text as text", () => {
    expect(toCsv([["=SUM(A1)", "+91", "-x", "@me"]])).toBe("﻿'=SUM(A1),'+91,'-x,'@me");
  });
  it("leaves numbers and empty cells alone", () => {
    expect(toCsv([[-5, null, undefined, 0]])).toBe("﻿-5,,,0");
  });
});
