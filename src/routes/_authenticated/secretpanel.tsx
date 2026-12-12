import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { toast } from "sonner";
import { confirmAction } from "@/components/ConfirmDialog";
import { MoreHorizontal, Search } from "lucide-react";
import { adminOverview, setUserRole, setUserBlocked, deleteUser, sendPasswordReset } from "@/lib/admin.functions";
import { useMe } from "@/hooks/use-session";
import { PageHeader, EmptyState, StatCard } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export const Route = createFileRoute("/_authenticated/secretpanel")({
  head: () => ({ meta: [{ title: "Admin panel — ClassLens" }, { name: "robots", content: "noindex, nofollow" }] }),
  component: SecretPanel,
});

const fmt = (d: string | null) => (d ? new Date(d).toLocaleString() : "Never");

function SecretPanel() {
  const { data: me, isLoading: meLoading } = useMe();
  const qc = useQueryClient();
  const overview = useServerFn(adminOverview);
  const roleFn = useServerFn(setUserRole);
  const blockFn = useServerFn(setUserBlocked);
  const delFn = useServerFn(deleteUser);
  const resetFn = useServerFn(sendPasswordReset);
  const [q, setQ] = useState("");

  const { data, isLoading, error } = useQuery({
    queryKey: ["admin-overview"],
    queryFn: () => overview(),
    enabled: !!me?.isAdmin,
  });

  async function run(p: Promise<unknown>, ok: string) {
    try { await p; toast.success(ok); qc.invalidateQueries({ queryKey: ["admin-overview"] }); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Action failed"); }
  }

  if (meLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (!me?.isAdmin) return <EmptyState title="Not available" body="This page is for administrators only." />;

  const users = (data?.users ?? []).filter((u) => u.email.toLowerCase().includes(q.toLowerCase()));
  const s = data?.stats;

  return (
    <>
      <PageHeader title="Admin panel" description="Manage accounts, roles and access. Passwords are never visible — send a reset link instead." />
      {s && (
        <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-5">
          <StatCard label="Accounts" value={s.users} />
          <StatCard label="Classes" value={s.classes} />
          <StatCard label="Students" value={s.students} />
          <StatCard label="Face templates" value={s.templates} />
          <StatCard label="Sessions" value={s.sessions} />
        </div>
      )}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="relative w-full max-w-xs">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="pl-8" placeholder="Search email" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="flex gap-2 text-sm">
          <Button variant="outline" size="sm" asChild><Link to="/classes">Classes</Link></Button>
          <Button variant="outline" size="sm" asChild><Link to="/students">Students</Link></Button>
          <Button variant="outline" size="sm" asChild><Link to="/audit">Audit log</Link></Button>
        </div>
      </div>
      {isLoading ? <p className="text-sm text-muted-foreground">Loading accounts…</p> : error ? (
        <EmptyState title="Couldn't load accounts" body={(error as Error).message} />
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <Table>
            <TableHeader><TableRow>
              <TableHead>Email</TableHead><TableHead>Sign-in method</TableHead><TableHead>Role</TableHead>
              <TableHead>Status</TableHead><TableHead>Last sign-in</TableHead><TableHead>Joined</TableHead><TableHead />
            </TableRow></TableHeader>
            <TableBody>
              {users.map((u) => {
                const isAdmin = u.roles.includes("admin");
                const self = u.id === me.id;
                return (
                  <TableRow key={u.id}>
                    <TableCell className="font-medium">{u.email}{self && <span className="ml-1 text-xs text-muted-foreground">(you)</span>}</TableCell>
                    <TableCell className="capitalize">{u.provider}</TableCell>
                    <TableCell>{isAdmin ? <Badge>Admin</Badge> : u.roles.includes("teacher") ? <Badge variant="secondary">Teacher</Badge> : <Badge variant="outline">None</Badge>}</TableCell>
                    <TableCell>{u.banned ? <Badge variant="destructive">Blocked</Badge> : u.confirmed ? "Active" : "Unconfirmed"}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{fmt(u.last_sign_in_at)}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{fmt(u.created_at)}</TableCell>
                    <TableCell className="text-right">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label="Account actions"><MoreHorizontal className="h-4 w-4" /></Button></DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onClick={() => run(resetFn({ data: { email: u.email, redirectTo: `${window.location.origin}/reset-password` } }), `Reset link sent to ${u.email}`)}>Send password reset link</DropdownMenuItem>
                          {!self && (isAdmin
                            ? <DropdownMenuItem onClick={() => run(roleFn({ data: { userId: u.id, role: "admin", grant: false } }), "Admin role removed")}>Remove admin</DropdownMenuItem>
                            : <DropdownMenuItem onClick={() => run(roleFn({ data: { userId: u.id, role: "admin", grant: true } }), "Made admin")}>Make admin</DropdownMenuItem>)}
                          {!u.roles.includes("teacher") && <DropdownMenuItem onClick={() => run(roleFn({ data: { userId: u.id, role: "teacher", grant: true } }), "Teacher role added")}>Give teacher access</DropdownMenuItem>}
                          {!self && <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onClick={() => run(blockFn({ data: { userId: u.id, blocked: !u.banned } }), u.banned ? "Account unblocked" : "Account blocked")}>{u.banned ? "Unblock account" : "Block account"}</DropdownMenuItem>
                            <DropdownMenuItem className="text-destructive" onClick={async () => { if (await confirmAction({ title: `Delete ${u.email}?`, body: "This cannot be undone.", confirmLabel: "Delete account", destructive: true })) run(delFn({ data: { userId: u.id } }), "Account deleted"); }}>Delete account</DropdownMenuItem>
                          </>}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </>
  );
}
