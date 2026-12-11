import "./lib/error-capture";

import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

// h3 swallows in-handler throws into a normal 500 Response with body
// {"unhandled":true,"message":"HTTPError"} — try/catch alone never fires for those.
async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!isH3SwallowedErrorBody(body)) return response;

  console.error(consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`));
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function isH3SwallowedErrorBody(body: string): boolean {
  try {
    const payload = JSON.parse(body) as { unhandled?: unknown; message?: unknown };
    return payload.unhandled === true && payload.message === "HTTPError";
  } catch {
    return false;
  }
}

// Cross-origin isolation lets the face engine use multi-threaded WASM (several times faster on
// devices without WebGPU). "credentialless" still allows cross-origin images and CDN scripts.
function withIsolation(response: Response): Response {
  if (response.headers.get("cross-origin-embedder-policy")) return response;
  const headers = new Headers(response.headers);
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Embedder-Policy", "credentialless");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

// Configuration check for operators: says whether the server can reach the database with its
// secret key. Reports only booleans and error text, never key values.
async function health(): Promise<Response> {
  const out: Record<string, unknown> = { ok: false, supabaseUrl: import.meta.env["VITE_SUPABASE_URL"] ?? null };
  out["serviceRoleKeySet"] = !!process.env["SUPABASE_SERVICE_ROLE_KEY"];
  try {
    const { supabaseAdmin } = await import("./integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("classes").select("id", { count: "exact", head: true });
    out["database"] = error ? `error: ${error.message}` : "ok";
    out["ok"] = !error;
  } catch (e) {
    out["database"] = `error: ${e instanceof Error ? e.message : String(e)}`;
  }
  return new Response(JSON.stringify(out), { status: out["ok"] ? 200 : 503, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}

export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    const path = new URL(request.url).pathname;
    // Real files in /assets never reach this function (the host serves them directly). A request
    // that does is for a file that isn't there — answer a plain 404 that must not be cached, or
    // a browser could keep the "not found" for a year and the app would stay broken.
    if (path.startsWith("/assets/")) {
      return withIsolation(new Response("Not found", {
        status: 404,
        headers: { "content-type": "text/plain", "cache-control": "no-store, max-age=0", "cdn-cache-control": "no-store" },
      }));
    }
    if (path === "/api/health") return withIsolation(await health());
    if (path === "/api/version") {
      return withIsolation(new Response(JSON.stringify({ build: __BUILD_ID__ }), {
        headers: { "content-type": "application/json", "cache-control": "no-store" },
      }));
    }
    try {
      const handler = await getServerEntry();
      const response = await handler.fetch(request, env, ctx);
      return withIsolation(await normalizeCatastrophicSsrResponse(response));
    } catch (error) {
      console.error(error);
      return new Response(renderErrorPage(), {
        status: 500,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
  },
};
