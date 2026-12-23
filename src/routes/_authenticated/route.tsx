import { createFileRoute, Outlet, redirect, Link, useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { LayoutDashboard, Camera, Users, School, BarChart3, ScrollText, LogOut, ChevronDown, Shield, Download, Settings, User, Palette, Bell } from "lucide-react";
import { toast } from "sonner";
import { useInstall } from "@/hooks/use-install";
import { supabase } from "@/integrations/supabase/client";
import { classesQuery, studentsQuery, useMe } from "@/hooks/use-session";
import { Button } from "@/components/ui/button";
import { Brand } from "@/components/Logo";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async () => {
    // Checked once, then kept up to date by the auth listener below — so a page change never
    // waits on Supabase (getSession can stall for seconds while it refreshes the token after the
    // phone wakes up). Every data request is still verified by Supabase and row-level security.
    if (signedIn === true) return;
    const { data } = await supabase.auth.getSession();
    signedIn = !!data.session;
    if (!signedIn) throw redirect({ to: "/auth" });
  },
  component: Shell,
});

let signedIn: boolean | null = null;
if (typeof window !== "undefined") {
  supabase.auth.onAuthStateChange((event, session) => {
    signedIn = event === "SIGNED_OUT" ? false : !!session;
  });
}

const groups = [
  { label: "Attendance", items: [
    { to: "/dashboard", label: "Overview", icon: LayoutDashboard },
    { to: "/attendance/new", label: "Take attendance", icon: Camera },
    { to: "/reports", label: "Reports", icon: BarChart3 },
  ] },
  { label: "Records", items: [
    { to: "/students", label: "Students", icon: Users },
    { to: "/classes", label: "Classes", icon: School },
  ] },
] as const;

const linkCls = "flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm text-sidebar-foreground transition-colors hover:bg-sidebar-accent active:bg-sidebar-accent";
const activeCls = { className: "bg-sidebar-accent font-medium text-sidebar-accent-foreground" };

function Shell() {
  const { data: me } = useMe();
  const app = useInstall();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const router = useRouter();
  const pending = useRouterState({ select: (s) => s.status === "pending" });

  // Once the first page is up, quietly fetch every other page and the common data, so later
  // taps open instantly even on a slow phone connection.
  useEffect(() => {
    const idle = (cb: () => void) => ("requestIdleCallback" in window ? window.requestIdleCallback(cb, { timeout: 3000 }) : globalThis.setTimeout(cb, 1200));
    const id = idle(() => {
      for (const to of ["/dashboard", "/students", "/classes", "/reports", "/attendance/new", "/settings"] as const) {
        router.preloadRoute({ to }).catch(() => {});
      }
      void qc.prefetchQuery({ ...classesQuery, staleTime: 60_000 });
      void qc.prefetchQuery({ ...studentsQuery, staleTime: 60_000 });
    });
    return () => { if ("cancelIdleCallback" in window) window.cancelIdleCallback(id as number); else clearTimeout(id as number); };
  }, [router, qc]);

  async function signOut() {
    await qc.cancelQueries();
    qc.clear();
    await supabase.auth.signOut();
    navigate({ to: "/auth", replace: true });
  }
  const avatar = (size: string) => me?.avatarUrl
    ? <img src={me.avatarUrl} alt="" referrerPolicy="no-referrer" className={`${size} shrink-0 rounded-full object-cover`} />
    : <span className={`${size} grid shrink-0 place-items-center rounded-full bg-primary text-[11px] font-semibold text-primary-foreground`}>{me?.initials ?? "?"}</span>;
  const userMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="gap-2 px-1.5 sm:px-2" aria-label="Account menu">
          {avatar("h-7 w-7")}
          <span className="hidden max-w-[160px] truncate text-sm sm:inline">{me?.name || me?.email}</span>
          <ChevronDown className="hidden h-3.5 w-3.5 text-muted-foreground sm:block" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="flex items-center gap-3 py-2 font-normal">
          {avatar("h-9 w-9")}
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium">{me?.name || me?.email}</span>
            <span className="block truncate text-xs text-muted-foreground">{me?.name ? me.email : me?.isAdmin ? "Administrator" : "Teacher"}</span>
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild><Link to="/settings" search={{ section: "profile" }}><User className="mr-2 h-4 w-4" />Profile</Link></DropdownMenuItem>
        <DropdownMenuItem asChild><Link to="/settings" search={{}}><Settings className="mr-2 h-4 w-4" />Settings</Link></DropdownMenuItem>
        <DropdownMenuItem asChild><Link to="/settings" search={{ section: "appearance" }}><Palette className="mr-2 h-4 w-4" />Appearance</Link></DropdownMenuItem>
        <DropdownMenuItem asChild><Link to="/settings" search={{ section: "notifications" }}><Bell className="mr-2 h-4 w-4" />Notifications & SMS</Link></DropdownMenuItem>
        <DropdownMenuSeparator />
        {me?.isAdmin && <DropdownMenuItem asChild><Link to="/audit"><ScrollText className="mr-2 h-4 w-4" />Audit log</Link></DropdownMenuItem>}
        {(app.canPrompt || app.iosHint) && (
          <DropdownMenuItem onClick={() => app.canPrompt ? app.install() : toast.info("On iPhone: tap the Share button, then “Add to Home Screen”.", { duration: 8000 })}>
            <Download className="mr-2 h-4 w-4" />Install app
          </DropdownMenuItem>
        )}
        <DropdownMenuItem asChild><Link to="/privacy"><Shield className="mr-2 h-4 w-4" />Privacy policy</Link></DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={signOut} className="text-destructive focus:text-destructive"><LogOut className="mr-2 h-4 w-4" />Sign out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <div className="min-h-screen overflow-x-clip bg-background md:pl-56">
      {/* Thin loading bar while a page is opening */}
      <div aria-hidden className={`no-print fixed inset-x-0 top-0 z-50 h-0.5 origin-left bg-primary transition-[transform,opacity] duration-300 ${pending ? "scale-x-75 opacity-100" : "scale-x-100 opacity-0"}`} />
      <aside className="no-print fixed inset-y-0 left-0 hidden w-56 flex-col border-r bg-sidebar md:flex">
        <div className="flex h-14 items-center border-b px-4"><Link to="/dashboard" aria-label="ClassLens, go to overview"><Brand /></Link></div>
        <nav className="flex-1 space-y-6 p-3">
          {groups.map((g) => (
            <div key={g.label}>
              <p className="mb-1 px-2.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{g.label}</p>
              <div className="space-y-0.5">
                {g.items.map((n) => (
                  <Link key={n.to} to={n.to} className={linkCls} activeProps={activeCls}><n.icon className="h-4 w-4" />{n.label}</Link>
                ))}
              </div>
            </div>
          ))}
          {me?.isAdmin && (
            <div>
              <p className="mb-1 px-2.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Admin</p>
              <Link to="/audit" className={linkCls} activeProps={activeCls}><ScrollText className="h-4 w-4" />Audit log</Link>
            </div>
          )}
        </nav>
        <div className="border-t p-3">
          <Link to="/settings" search={{}} className={linkCls} activeProps={activeCls}><Settings className="h-4 w-4" />Settings</Link>
          <Link to="/settings" search={{ section: "profile" }} className="mt-2 flex items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-sidebar-accent">
            {avatar("h-8 w-8")}
            <span className="min-w-0 text-left">
              <span className="block truncate text-sm font-medium">{me?.name || "Your profile"}</span>
              <span className="block truncate text-xs text-muted-foreground">{me?.isAdmin ? "Administrator" : "Teacher"}</span>
            </span>
          </Link>
        </div>
      </aside>

      <header className="no-print gpu-layer sticky top-0 z-30 flex h-14 items-center justify-between border-b bg-card px-4 md:px-8">
        <Link to="/dashboard" aria-label="ClassLens, go to overview" className="md:hidden"><Brand /></Link>
        <div className="hidden md:block" />
        <div className="flex items-center gap-2">
          <Button size="sm" asChild className="hidden sm:inline-flex"><Link to="/attendance/new"><Camera className="mr-2 h-4 w-4" />New attendance</Link></Button>
          {userMenu}
        </div>
      </header>

      <main className="px-4 pb-28 pt-6 md:px-8 md:pb-12">
        <div className="mx-auto max-w-6xl"><Outlet /></div>
      </main>

      <nav className="no-print gpu-layer fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t bg-card pb-[env(safe-area-inset-bottom)] md:hidden">
        {[groups[0].items[0], groups[1].items[0]].map((n) => <MobileLink key={n.to} {...n} />)}
        <Link to="/attendance/new" className="flex items-center justify-center" aria-label="Take attendance">
          <span className="-mt-5 grid h-12 w-12 place-items-center rounded-full bg-primary text-primary-foreground shadow-md transition-transform duration-100 active:scale-90"><Camera className="h-5 w-5" /></span>
        </Link>
        {[groups[1].items[1], groups[0].items[2]].map((n) => <MobileLink key={n.to} {...n} />)}
      </nav>
    </div>
  );
}

function MobileLink({ to, label, icon: Icon }: { to: string; label: string; icon: typeof Camera }) {
  return (
    <Link to={to} className="flex select-none flex-col items-center gap-0.5 py-2 text-[11px] text-muted-foreground transition-[color,transform] duration-100 active:scale-90 active:text-primary" activeProps={{ className: "text-primary font-medium" }}>
      <Icon className="h-5 w-5" />{label}
    </Link>
  );
}
