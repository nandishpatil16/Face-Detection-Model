// When part of the app fails to download, a browser may have stored a bad answer for that file
// (a "not found" from a moment during a deploy, or a cut-off download on weak signal). A normal
// reload re-uses stored files, so it would fail again. This re-downloads the failing file and
// everything it imports, overwriting the stored copies, then reloads the page.

export const isChunkError = (e: unknown) =>
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading chunk|ChunkLoadError|Unable to preload CSS/i
    .test(e instanceof Error ? `${e.name} ${e.message}` : String(e));

const assetUrls = (text: string) => [...text.matchAll(/\/assets\/[\w.-]+\.(?:js|css)/g)].map((m) => m[0]);

async function refreshFiles(seeds: string[]) {
  const seen = new Set<string>();
  const queue = [...seeds];
  while (queue.length && seen.size < 400) {
    const url = queue.shift()!;
    if (seen.has(url)) continue;
    seen.add(url);
    try {
      const r = await fetch(url, { cache: "reload" });
      if (!r.ok || !url.endsWith(".js")) continue;
      const text = await r.text();
      for (const m of text.matchAll(/(?:from|import)\s*\(?\s*"\.\/([\w.-]+\.(?:js|css))"/g)) queue.push(`/assets/${m[1]}`);
    } catch { /* offline: the reload will show the error page again */ }
  }
}

/** Re-downloads the app's files (at most once every 30 s) and reloads. Returns false when it
 *  already tried just now, so the caller shows an error instead of reloading in a loop. */
export async function recoverFromChunkError(error: unknown): Promise<boolean> {
  const last = Number(sessionStorage.getItem("rc-chunk-reload") ?? 0);
  if (Date.now() - last < 30_000) return false;
  sessionStorage.setItem("rc-chunk-reload", String(Date.now()));
  const fromError = assetUrls(error instanceof Error ? error.message : String(error));
  const loaded = performance.getEntriesByType("resource").map((e) => new URL(e.name).pathname).filter((p) => p.startsWith("/assets/"));
  const scripts = [...document.querySelectorAll<HTMLScriptElement | HTMLLinkElement>("script[src], link[rel=modulepreload], link[rel=stylesheet]")]
    .map((el) => new URL((el as HTMLScriptElement).src || (el as HTMLLinkElement).href, location.href).pathname).filter((p) => p.startsWith("/assets/"));
  await refreshFiles([...fromError, ...scripts, ...loaded]);
  location.reload();
  return true;
}
