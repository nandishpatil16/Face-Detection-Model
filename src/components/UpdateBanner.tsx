// Phones keep an installed app (or a browser tab) alive for days without reloading it, so it keeps
// running old code after an update. This checks for a newer version when the app comes back to
// the screen and every few minutes, and offers a one-tap update. It never reloads on its own,
// so nothing the teacher is doing (a photo, a half-filled form) is lost.
import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";

async function latestBuild(): Promise<string | null> {
  try {
    const r = await fetch("/api/version", { cache: "no-store" });
    if (!r.ok) return null;
    return ((await r.json()) as { build?: string }).build ?? null;
  } catch {
    return null;
  }
}

export function UpdateBanner() {
  const [outdated, setOutdated] = useState(false);
  useEffect(() => {
    if (__BUILD_ID__.startsWith("local-")) return; // dev builds
    let stopped = false;
    const check = async () => {
      if (document.visibilityState !== "visible") return;
      const b = await latestBuild();
      if (!stopped && b && b !== __BUILD_ID__) setOutdated(true);
    };
    check();
    const t = setInterval(check, 5 * 60_000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => { stopped = true; clearInterval(t); document.removeEventListener("visibilitychange", check); window.removeEventListener("focus", check); };
  }, []);
  if (!outdated) return null;
  return (
    <div className="no-print fixed inset-x-3 top-3 z-[70] mx-auto flex max-w-md items-center gap-3 rounded-lg border bg-card p-3 shadow-lg">
      <RefreshCw className="h-5 w-5 shrink-0 text-primary" />
      <p className="flex-1 text-sm"><span className="font-medium">A new version of ClassLens is ready.</span> Update to get the latest fixes.</p>
      <Button size="sm" onClick={() => location.reload()}>Update</Button>
    </div>
  );
}
