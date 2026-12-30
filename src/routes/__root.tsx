import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  HeadContent,
  Scripts,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";

import appCss from "../styles.css?url";
import { Toaster } from "@/components/ui/sonner";
import { supabase } from "@/integrations/supabase/client";
import { setupInstall } from "@/hooks/use-install";
import { UpdateBanner } from "@/components/UpdateBanner";
import { ConfirmHost } from "@/components/ConfirmDialog";
import { isChunkError, recoverFromChunkError } from "@/lib/chunk-recovery";
import { applyTheme, getTheme, themeBootScript } from "@/lib/theme";

// Registered as early as possible: the browser's "installable" event can fire right after load.
setupInstall();

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  console.error(error);
  const router = useRouter();
  const chunk = isChunkError(error);
  useEffect(() => {
    // Part of the app failed to download: fetch fresh copies and reload, once.
    if (chunk) void recoverFromChunkError(error);
  }, [chunk, error]);
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          This page didn't load
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {chunk ? "Part of the app could not be downloaded — check your internet connection and try again." : "Something went wrong on our end. You can try refreshing or head back home."}
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              if (chunk) { sessionStorage.removeItem("rc-chunk-reload"); return void recoverFromChunkError(error); }
              router.invalidate();
              reset();
            }}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Try again
          </button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Go home
          </a>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover, interactive-widget=resizes-content" },
      { title: "ClassLens — Classroom Attendance" },
      { name: "description", content: "Teacher-reviewed classroom attendance for colleges." },
      { property: "og:title", content: "ClassLens — Classroom Attendance" },
      { property: "og:description", content: "Teacher-reviewed classroom attendance for colleges." },
      { property: "og:type", content: "website" },
      // Link previews need a full address.
      { property: "og:image", content: "https://face-detection-model-xi.vercel.app/og.png" },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "theme-color", content: "#ffffff" },
      { name: "mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-title", content: "ClassLens" },
      { name: "apple-mobile-web-app-status-bar-style", content: "default" },
    ],
    links: [
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600;700&display=swap",
      },
      { rel: "stylesheet", href: appCss },
      { rel: "icon", href: "/favicon.svg?v=4", type: "image/svg+xml" },
      { rel: "icon", href: "/favicon.png?v=4", type: "image/png", sizes: "64x64" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png?v=4" },
      { rel: "manifest", href: "/manifest.webmanifest?v=4" },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootScript }} />
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  const router = useRouter();

  useEffect(() => {
    // Keep "System" theme in step with the phone/computer setting.
    applyTheme(getTheme());
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => { if (getTheme() === "system") applyTheme("system"); };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    // After a new deploy, a page left open still runs the old code and its files no longer
    // exist; reload once to pick up the new version instead of failing.
    const onStale = (e: Event) => {
      const err = (e as Event & { payload?: unknown }).payload;
      // Vite also reports errors thrown by code that runs right after an import (for example a face
      // model that could not be downloaded). Reloading for those would wipe the form being filled in.
      if (!isChunkError(err)) return;
      void recoverFromChunkError(err).then((reloading) => { if (reloading) e.preventDefault(); });
    };
    window.addEventListener("vite:preloadError", onStale);
    return () => window.removeEventListener("vite:preloadError", onStale);
  }, []);

  useEffect(() => {
    // Supabase re-sends SIGNED_IN whenever the tab regains focus; reload data only when the
    // signed-in user actually changes, not on every tab switch.
    let currentUser: string | null | undefined;
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      const user = session?.user.id ?? null;
      if (event === "INITIAL_SESSION") { currentUser = user; return; }
      if (event !== "SIGNED_IN" && event !== "SIGNED_OUT" && event !== "USER_UPDATED") return;
      if (event === "SIGNED_IN" && user === currentUser) return;
      currentUser = user;
      router.invalidate();
      if (event !== "SIGNED_OUT") queryClient.invalidateQueries();
    });
    return () => data.subscription.unsubscribe();
  }, [router, queryClient]);

  return (
    <QueryClientProvider client={queryClient}>
      <Outlet />
      <Toaster richColors position="top-center" />
      <ConfirmHost />
      <UpdateBanner />
    </QueryClientProvider>
  );
}
