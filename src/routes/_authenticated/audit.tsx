import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { PageHeader, EmptyState } from "@/components/PageHeader";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export const Route = createFileRoute("/_authenticated/audit")({
  head: () => ({ meta: [{ title: "Audit log — ClassLens" }] }),
  component: Audit,
});

function summary(r: { table_name: string; old_data: unknown; new_data: unknown }) {
  const o = (r.old_data ?? {}) as Record<string, unknown>;
  const n = (r.new_data ?? {}) as Record<string, unknown>;
  if (r.table_name === "attendance_records" && o.attendance_status !== n.attendance_status)
    return `${o.attendance_status ?? "—"} → ${n.attendance_status ?? "deleted"}`;
  if (r.table_name === "students") return String(n.full_name ?? o.full_name ?? "");
  if (r.table_name === "attendance_sessions") return `${n.subject ?? o.subject} ${n.status ?? ""}`;
  return "";
}

function Audit() {
  const { data = [], isLoading, error } = useQuery({
    queryKey: ["audit"],
    queryFn: async () => {
      const { data, error } = await supabase.from("audit_logs").select("*").order("created_at", { ascending: false }).limit(200);
      if (error) throw error;
      return data;
    },
  });
  return (
    <>
      <PageHeader title="Audit log" description="Latest 200 changes to students and attendance. Administrators only." />
      {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : error || !data.length ? (
        <EmptyState title="Nothing to show" body="Changes will appear here, or you may not have administrator access." />
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <Table>
            <TableHeader><TableRow><TableHead>When</TableHead><TableHead>Action</TableHead><TableHead>Table</TableHead><TableHead>Change</TableHead><TableHead>By</TableHead></TableRow></TableHeader>
            <TableBody>
              {data.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="whitespace-nowrap text-xs">{new Date(r.created_at).toLocaleString()}</TableCell>
                  <TableCell>{r.action}</TableCell><TableCell>{r.table_name.replace("_", " ")}</TableCell>
                  <TableCell className="text-sm">{summary(r)}</TableCell>
                  <TableCell className="font-mono text-xs">{r.actor_id?.slice(0, 8) ?? "system"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </>
  );
}
