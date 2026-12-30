import { describe, expect, it } from "vitest";
import { isChunkError } from "./chunk-recovery";

describe("reloading the page after a failed download", () => {
  it("reloads for app files that no longer exist", () => {
    expect(isChunkError(new TypeError("Failed to fetch dynamically imported module: https://x/assets/a.js"))).toBe(true);
    expect(isChunkError(new Error("Unable to preload CSS for /assets/a.css"))).toBe(true);
  });
  it("never reloads because the face models or the engine failed", () => {
    for (const m of ["The connection is too weak to download the face detection files (error 503).", "No internet connection.", "The face engine stopped responding.", "closed", "Could not download the face detection model."])
      expect(isChunkError(new Error(m))).toBe(false);
    expect(isChunkError(undefined)).toBe(false);
  });
});
