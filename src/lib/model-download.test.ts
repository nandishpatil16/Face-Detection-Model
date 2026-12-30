import { describe, expect, it } from "vitest";
import { DownloadError, downloadModel, downloadWhole, partKey, type PartStore } from "./model-download";

const FILE = Uint8Array.from({ length: 1_000_003 }, (_, i) => (i * 31 + (i >> 8)) & 255);
const PART = 200_000;
type Fault = (n: number, from: number) => { cut?: number; status?: number; hang?: boolean; whole?: boolean } | null;

/** A server that can break the connection, hang, answer with an error or ignore the range. */
function server(fault: Fault = () => null) {
  const log: number[] = [];
  let n = 0;
  const fetchFn = (async (_url: string, init?: RequestInit) => {
    const [, a, b] = /bytes=(\d+)-(\d+)/.exec((init?.headers as Record<string, string> | undefined)?.["Range"] ?? "") ?? [];
    const f = fault(++n, Number(a ?? 0)) ?? {};
    log.push(Number(a ?? 0));
    if (f.status) return new Response("no", { status: f.status });
    const whole = f.whole || a === undefined;
    const body = whole ? FILE : FILE.subarray(Number(a), Number(b) + 1);
    let at = 0;
    const stream = new ReadableStream<Uint8Array>({
      async pull(c) {
        if (f.hang && at > 0) return new Promise(() => {});
        if (f.cut !== undefined && at >= f.cut) return c.error(new TypeError("network error"));
        if (at >= body.length) return c.close();
        const next = body.slice(at, at + 40_000); at += next.length; c.enqueue(next);
      },
    });
    return new Response(stream, { status: whole ? 200 : 206, headers: whole ? {} : { "content-range": `bytes ${a}-${b}/${FILE.length}` } });
  }) as unknown as typeof fetch;
  return { fetchFn, log };
}
function memory() {
  const m = new Map<string, Uint8Array>();
  const store: PartStore = { get: async (k) => { const v = m.get(k); return v ? (v.slice().buffer as ArrayBuffer) : null; }, put: async (k, d) => void m.set(k, d) };
  return { m, store };
}
const base = { url: "/models/x.onnx", bytes: FILE.length, label: "face detection", partBytes: PART, stallMs: 150, waitMs: () => 1 };
const same = (a: Uint8Array) => a.length === FILE.length && a.every((v, i) => v === FILE[i]);

describe("downloading the face models", () => {
  it("joins the pieces into the exact file and saves each piece", async () => {
    const s = server(), { m, store } = memory();
    expect(same(await downloadModel({ ...base, store, fetchFn: s.fetchFn }))).toBe(true);
    expect(m.size).toBe(6);
    const again = server();
    expect(same(await downloadModel({ ...base, store, fetchFn: again.fetchFn }))).toBe(true);
    expect(again.log).toHaveLength(0); // nothing is downloaded twice
  });
  it("continues from the last byte when the connection keeps dropping", async () => {
    const s = server((n) => (n % 3 ? { cut: 80_000 } : null));
    expect(same(await downloadModel({ ...base, fetchFn: s.fetchFn }))).toBe(true);
    expect(s.log).toContain(80_000);
  });
  it("replaces a connection that hangs", async () => {
    const s = server((n) => (n <= 3 ? { hang: true } : null));
    expect(same(await downloadModel({ ...base, fetchFn: s.fetchFn }))).toBe(true);
  });
  it("survives server errors and servers that ignore the range", async () => {
    const s = server((n) => (n % 4 === 1 ? { status: 503 } : n % 4 === 2 ? { whole: true } : null));
    expect(same(await downloadModel({ ...base, fetchFn: s.fetchFn }))).toBe(true);
  });
  it("gives up with a clear message, keeps the finished pieces and continues next time", async () => {
    const { m, store } = memory();
    const bad = server((_n, from) => (from >= 600_000 ? { status: 503 } : null));
    await expect(downloadModel({ ...base, store, fetchFn: bad.fetchFn })).rejects.toThrow(/too weak.*error 503.*continues where it stopped/);
    await expect(downloadModel({ ...base, store, fetchFn: bad.fetchFn })).rejects.toBeInstanceOf(DownloadError);
    expect(m.has(partKey(base.url, 0, PART))).toBe(true);
    const good = server();
    expect(same(await downloadModel({ ...base, store, fetchFn: good.fetchFn }))).toBe(true);
    expect(good.log.every((from) => from >= 600_000)).toBe(true);
  });
  it("downloads again when a saved piece has the wrong size", async () => {
    const { m, store } = memory();
    m.set(partKey(base.url, 1, PART), new Uint8Array(10));
    expect(same(await downloadModel({ ...base, store, fetchFn: server().fetchFn }))).toBe(true);
  });
  it("fetches a small file whole and tries again after a drop", async () => {
    const s = server((n) => (n <= 2 ? { cut: 120_000 } : null));
    expect(same(await downloadWhole({ url: "/a.wasm", label: "face engine", fetchFn: s.fetchFn, stallMs: 150, waitMs: () => 1 }))).toBe(true);
  });
});
