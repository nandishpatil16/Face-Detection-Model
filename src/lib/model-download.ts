// Downloads the face models so that a weak mobile connection can't spoil them. A file is fetched
// in small pieces, each piece is saved on the device as soon as it is complete, and a dropped or
// stuck connection continues from the last byte received instead of starting again.

/** The message is written for the teacher and is shown as it is. */
export class DownloadError extends Error {}

export type PartStore = {
  get: (key: string) => Promise<ArrayBuffer | null>;
  put: (key: string, data: Uint8Array) => Promise<void>;
};
export type DownloadOptions = {
  url: string;
  bytes: number;
  label: string;
  store?: PartStore | null;
  onProgress?: (msg: string) => void;
  /** Replaced in tests. */
  fetchFn?: typeof fetch;
  partBytes?: number;
  stallMs?: number;
  waitMs?: (attempt: number) => number;
};

const PART_BYTES = 2 * 1024 * 1024;
const PARALLEL = 3;
/** No data for this long means the connection is dead, even if the browser hasn't noticed. */
const STALL_MS = 10_000;
/** Tries in a row that bring (almost) nothing before giving up; any real progress starts the count again. */
const MAX_TRIES = 7;
const USEFUL_BYTES = 16 * 1024;
const backoff = (attempt: number) => Math.min(4000, 300 * 2 ** attempt);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const offline = () => typeof navigator !== "undefined" && navigator.onLine === false;

export const partKey = (url: string, part: number, partBytes = PART_BYTES) => `${url}?piece=${partBytes}-${part}`;

function giveUp(label: string, reason: string): DownloadError {
  return new DownloadError(offline()
    ? `No internet connection. The ${label} files are needed once on each device. Connect and tap Try again: it continues where it stopped.`
    : `The connection is too weak to download the ${label} files (${reason}). Move to a better signal or Wi-Fi and tap Try again: it continues where it stopped.`);
}

/** Runs a request that is cancelled when no data arrives for a while. `alive` restarts the clock. */
async function guarded<T>(stallMs: number, run: (signal: AbortSignal, alive: () => void) => Promise<T>): Promise<T> {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stuck: (e: Error) => void = () => {};
  const stalled = new Promise<never>((_, reject) => { stuck = reject; });
  const alive = () => { clearTimeout(timer); timer = setTimeout(() => { stuck(new Error("no data received")); ctl.abort(); }, stallMs); };
  alive();
  try { return await Promise.race([run(ctl.signal, alive), stalled]); }
  finally { clearTimeout(timer); ctl.abort(); }
}

export async function downloadModel(o: DownloadOptions): Promise<Uint8Array> {
  const partBytes = o.partBytes ?? PART_BYTES, stallMs = o.stallMs ?? STALL_MS, waitMs = o.waitMs ?? backoff;
  const doFetch = o.fetchFn ?? fetch;
  const buf = new Uint8Array(o.bytes); // filled in place: no second copy in memory
  const parts = Math.ceil(o.bytes / partBytes);
  let done = 0, last = 0, stopped = false;
  const report = (note = "") => {
    if (!note && Date.now() - last < 300) return;
    last = Date.now();
    o.onProgress?.(`Downloading ${o.label} ${Math.floor((done / o.bytes) * 100)}% (one-time)${note}`);
  };

  /** Fetches bytes from `at` up to `end`; returns how far it got, also when the connection breaks. */
  async function read(at: number, end: number): Promise<{ at: number; error: string | null }> {
    let pos = at;
    try {
      await guarded(stallMs, async (signal, alive) => {
        const res = await doFetch(o.url, { cache: "no-store", signal, headers: { Range: `bytes=${at}-${end - 1}` } });
        if ((res.status !== 206 && res.status !== 200) || !res.body) throw new Error(`error ${res.status}`);
        // A server or proxy that ignores the range sends the whole file: skip to the wanted bytes.
        let skip = res.status === 200 ? at : 0;
        if (res.status === 206) {
          const range = res.headers.get("content-range");
          if (range && !range.startsWith(`bytes ${at}-`)) throw new Error("wrong piece received");
        }
        const reader = res.body.getReader();
        while (pos < end) {
          const { done: finished, value } = await reader.read();
          if (finished) break;
          if (signal.aborted) return; // too late: this piece is already being fetched again
          alive();
          const chunk = skip >= value.length ? null : value.subarray(skip, skip + end - pos);
          skip = Math.max(0, skip - value.length);
          if (!chunk) continue;
          buf.set(chunk, pos);
          pos += chunk.length; done += chunk.length;
          report();
        }
      });
      return { at: pos, error: pos < end ? "connection closed" : null };
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      return { at: pos, error: /^(error \d+|no data|wrong piece)/.test(m) ? m : "connection lost" };
    }
  }

  async function piece(i: number) {
    const start = i * partBytes, end = Math.min(o.bytes, start + partBytes), key = partKey(o.url, i, partBytes);
    const saved = await o.store?.get(key).catch(() => null);
    if (saved && saved.byteLength === end - start) { buf.set(new Uint8Array(saved), start); done += end - start; report(); return; }
    let at = start, tries = 0;
    while (at < end) {
      if (stopped) return;
      const r = await read(at, end);
      tries = r.at - at >= USEFUL_BYTES ? 0 : tries + 1;
      at = r.at;
      if (at >= end) break;
      if (tries >= MAX_TRIES) throw giveUp(o.label, r.error ?? "connection lost");
      report(". Weak connection, trying again");
      await sleep(waitMs(tries));
    }
    await o.store?.put(key, buf.slice(start, end)).catch(() => {}); // storage full: still usable now
  }

  let next = 0;
  const lane = async () => { while (next < parts && !stopped) await piece(next++); };
  try { await Promise.all(Array.from({ length: Math.min(PARALLEL, parts) }, lane)); }
  catch (e) { stopped = true; throw e; }
  return buf;
}

/** A small file fetched whole (the server compresses it well), tried again when the connection drops. */
export async function downloadWhole(o: { url: string; label: string; onProgress?: (msg: string) => void; fetchFn?: typeof fetch; stallMs?: number; waitMs?: (attempt: number) => number }): Promise<Uint8Array> {
  let reason = "connection lost";
  for (let n = 0; n < MAX_TRIES; n++) {
    if (n) { o.onProgress?.("Weak connection, trying again"); await sleep((o.waitMs ?? backoff)(n)); }
    try {
      return await guarded(o.stallMs ?? STALL_MS, async (signal, alive) => {
        const res = await (o.fetchFn ?? fetch)(o.url, { signal });
        if (!res.ok || !res.body) throw new Error(`error ${res.status}`);
        const reader = res.body.getReader(), chunks: Uint8Array[] = [];
        let size = 0;
        for (;;) { const { done, value } = await reader.read(); if (done) break; alive(); chunks.push(value); size += value.length; }
        const all = new Uint8Array(size);
        let at = 0;
        for (const c of chunks) { all.set(c, at); at += c.length; }
        return all;
      });
    } catch (e) { reason = e instanceof Error && /^(error \d+|no data)/.test(e.message) ? e.message : "connection lost"; }
  }
  throw giveUp(o.label, reason);
}
