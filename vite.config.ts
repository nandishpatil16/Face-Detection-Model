import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import tsConfigPaths from "vite-tsconfig-paths";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";

// Cross-origin isolation enables multi-threaded WASM for the face engine. Every response (HTML,
// JS and workers) needs these headers, or the engine's worker threads are blocked.
const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "credentialless",
};

// One id per build, shared by the page and the server, so an open page can tell it is outdated.
const buildId = (process.env["VERCEL_GIT_COMMIT_SHA"] ?? "").slice(0, 12) || `local-${Date.now()}`;

export default defineConfig(({ command }) => ({
  define: { __BUILD_ID__: JSON.stringify(buildId) },
  server: {
    host: true,
    port: 8080,
    strictPort: true,
    headers: isolation,
  },
  preview: { headers: isolation },
  plugins: [
    tsConfigPaths({ projects: ["./tsconfig.json"] }),
    tailwindcss(),
    tanstackStart({
      server: { entry: "server" },
    }),
    react(),
    ...(command === "build" ? [nitro({ preset: process.env["VERCEL"] ? "vercel" : "node-server",
      // Run the server next to the Supabase database (Mumbai). Override with the FUNCTION_REGION env var.
      vercel: { functions: { regions: [process.env["FUNCTION_REGION"] ?? "bom1"] } },
      routeRules: {
      "/**": { headers: isolation },
      // Hosts such as Vercel stop at the first matching header rule, so assets repeat them.
      // Hashed file names never change, so real files are cached for a year. Missing ones reach
      // src/server.ts, which answers a 404 marked no-store.
      // The face models: their names change whenever their contents do.
      "/models/**": { headers: { ...isolation, "cache-control": "public, max-age=31536000, immutable" } },
      "/assets/**": { headers: { ...isolation, "cache-control": "public, max-age=31536000, immutable" } },
    } })] : []),
  ],
  resolve: {
    dedupe: ["react", "react-dom", "@tanstack/react-router", "@tanstack/react-start"],
  },
}));
