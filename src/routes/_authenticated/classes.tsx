import { createFileRoute } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { confirmAction } from "@/components/ConfirmDialog";
import { Trash2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useClasses, useMe } from "@/hooks/use-session";
import { PageHeader, EmptyState } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export const Route = createFileRoute("/_authenticated/classes")({
  head: () => ({ meta: [{ title: "Classes — ClassLens" }] }),
  component: ClassesPage,
});

function ClassesPage() {
  const { data: me } = useMe();
  const { data: classes = [], isLoading } = useClasses();
  const qc = useQueryClient();
  const [f, setF] = useState({ class_name: "", section: "", department: "", academic_year: "" });

  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (busy.current) return;
    busy.current = true; setSaving(true);
    try { await doAdd(); } finally { busy.current = false; setSaving(false); }
  }
  async function doAdd() {
    const row = { class_name: f.class_name.trim(), section: f.section.trim(), department: f.department.trim(), academic_year: f.academic_year.trim() };
    if (!row.class_name) return void toast.error("Enter the class name.");
    const norm = (s: string) => s.trim().toLowerCase();
    if (classes.some((c) => norm(c.class_name) === norm(row.class_name) && norm(c.section) === norm(row.section) && norm(c.academic_year ?? "") === norm(row.academic_year)))
      return void toast.error("That class and section already exists.");
    const { error } = await supabase.from("classes").insert(row);
    if (error) return void toast.error(error.code === "23505" ? "That class already exists." : error.message);
    toast.success("Class added");
    setF({ class_name: "", section: "", department: "", academic_year: "" });
    qc.invalidateQueries({ queryKey: ["classes"] });
  }
  async function remove(id: string) {
    if (!(await confirmAction({ title: "Delete this class?", body: "All its attendance sessions are deleted too. Its students are kept but no longer belong to a class.", confirmLabel: "Delete class", destructive: true }))) return;
    const { error } = await supabase.from("classes").delete().eq("id", id);
    if (error) return void toast.error(error.message);
    toast.success("Class deleted");
    qc.invalidateQueries();
  }

  return (
    <>
      <PageHeader title="Classes" description="Classes and sections that attendance is taken for." />
      <form onSubmit={add} className="mb-6 grid gap-3 rounded-xl border bg-card p-4 sm:grid-cols-5 sm:items-end">
        {(["class_name", "section", "department", "academic_year"] as const).map((k) => (
          <div key={k} className="space-y-1.5">
            <Label htmlFor={k}>{{ class_name: "Class", section: "Section", department: "Department", academic_year: "Year" }[k]}</Label>
            <Input id={k} required={k === "class_name"} value={f[k]} maxLength={k === "section" || k === "academic_year" ? 20 : 100}
              onChange={(e) => setF({ ...f, [k]: e.target.value })}
              placeholder={{ class_name: "B.Sc CS", section: "A", department: "Computer Science", academic_year: "2nd year" }[k]} />
          </div>
        ))}
        <Button disabled={saving}>{saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Add class</Button>
      </form>
      {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : classes.length === 0 ? (
        <EmptyState title="No classes yet" body="Add your first class above to start enrolling students." />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {classes.map((c) => (
            <div key={c.id} className="flex items-start justify-between rounded-xl border bg-card p-4">
              <div>
                <p className="font-semibold">{c.class_name}{c.section && ` · Sec ${c.section}`}</p>
                <p className="text-sm text-muted-foreground">{[c.department, c.academic_year].filter(Boolean).join(" · ") || "—"}</p>
              </div>
              {(
                <Button variant="ghost" size="icon" aria-label="Delete class" onClick={() => remove(c.id)}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
