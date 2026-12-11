import { createFileRoute, Outlet, redirect, Link, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { LayoutDashboard, Camera, Users, School, BarChart3, ScrollText, LogOut, ChevronDown, Shield, Download } from "lucide-react";
import { toast } from "sonner";
import { useInstall } from "@/hooks/use-install";
import { supabase } from "@/integrations/supabase/client";
import { useMe } from "@/hooks/use-session";
import { Button } from "@/components/ui/button";
import { Brand } from "@/components/PageHeader";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async () => {
    // getSession reads the locally stored session (no network round-trip per page change).
    // Every data request is still verified by Supabase and row-level security.
    const { data } = await supabase.auth.getSession();
    if (!data.session) throw redirect({ to: "/auth" });
  },
  component: Shell,
});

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

const linkCls = "flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm text-sidebar-foreground transition-colors hover:bg-sidebar-accent";
const activeCls = { className: "bg-sidebar-accent font-medium text-sidebar-accent-foreground" };

function Shell() {
  const { data: me } = useMe();
  const app = useInstall();
  const qc = useQueryClient();
  const navigate = useNavigate();
  async function signOut() {
    await qc.cancelQueries();
    qc.clear();
    await supabase.auth.signOut();
    navigate({ to: "/auth", replace: true });
  }
  const userMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="gap-2">
          <span className="grid h-6 w-6 place-items-center rounded-full bg-accent text-[11px] font-semibold text-accent-foreground">
            {me?.email?.[0]?.toUpperCase() ?? "?"}
          </span>
          <span className="hidden max-w-[160px] truncate text-sm sm:inline">{me?.email}</span>
          <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="font-normal">
          <p className="truncate text-sm">{me?.email}</p>
          <p className="text-xs text-muted-foreground">{me?.isAdmin ? "Administrator" : "Teacher"}</p>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {me?.isAdmin && <DropdownMenuItem asChild><Link to="/audit"><ScrollText className="mr-2 h-4 w-4" />Audit log</Link></DropdownMenuItem>}
        {(app.canPrompt || app.iosHint) && (
          <DropdownMenuItem onClick={() => app.canPrompt ? app.install() : toast.info("On iPhone: tap the Share button, then “Add to Home Screen”.", { duration: 8000 })}>
            <Download className="mr-2 h-4 w-4" />Install app
          </DropdownMenuItem>
        )}
        <DropdownMenuItem asChild><Link to="/privacy"><Shield className="mr-2 h-4 w-4" />Privacy policy</Link></DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={signOut}><LogOut className="mr-2 h-4 w-4" />Sign out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <div className="min-h-screen bg-background md:pl-56">
      <aside className="no-print fixed inset-y-0 left-0 hidden w-56 flex-col border-r bg-sidebar md:flex">
        <div className="flex h-14 items-center border-b px-4"><Brand /></div>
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
      </aside>

      <header className="no-print sticky top-0 z-30 flex h-14 items-center justify-between border-b bg-card px-4 md:px-8">
        <Brand className="md:hidden" />
        <div className="hidden md:block" />
        <div className="flex items-center gap-2">
          <Button size="sm" asChild className="hidden sm:inline-flex"><Link to="/attendance/new"><Camera className="mr-2 h-4 w-4" />New attendance</Link></Button>
          {userMenu}
        </div>
      </header>

      <main className="px-4 pb-28 pt-6 md:px-8 md:pb-12">
        <div className="mx-auto max-w-6xl"><Outlet /></div>
      </main>

      <nav className="no-print fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t bg-card pb-[env(safe-area-inset-bottom)] md:hidden">
        {[groups[0].items[0], groups[1].items[0]].map((n) => <MobileLink key={n.to} {...n} />)}
        <Link to="/attendance/new" className="flex items-center justify-center" aria-label="Take attendance">
          <span className="-mt-5 grid h-12 w-12 place-items-center rounded-full bg-primary text-primary-foreground shadow-md"><Camera className="h-5 w-5" /></span>
        </Link>
        {[groups[1].items[1], groups[0].items[2]].map((n) => <MobileLink key={n.to} {...n} />)}
      </nav>
    </div>
  );
}

function MobileLink({ to, label, icon: Icon }: { to: string; label: string; icon: typeof Camera }) {
  return (
    <Link to={to} className="flex flex-col items-center gap-0.5 py-2 text-[11px] text-muted-foreground" activeProps={{ className: "text-primary font-medium" }}>
      <Icon className="h-5 w-5" />{label}
    </Link>
  );
}
