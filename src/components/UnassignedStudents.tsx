// Students saved without a class are never compared with a class photo, so they would always
// show as "Unknown". This notice names them and puts them in a class with one tap.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { classLabel, studentsQuery, useClasses } from "@/hooks/use-session";

export function UnassignedStudents({ classId, className }: { classId?: string | undefined; className?: string }) {
  const qc = useQueryClient();
  const { data: classes = [] } = useClasses();
  const { data: students = [] } = useQuery(studentsQuery);
  const [picked, setPicked] = useState("");
  const [busy, setBusy] = useState(false);
  const loose = students.filter((s) => !s.class_id);
  if (!loose.length || !classes.length) return null;
  const target = classId || picked || (classes.length === 1 ? classes[0]!.id : "");
  const targetClass = classes.find((c) => c.id === target);
  const names = loose.slice(0, 3).map((s) => s.full_name).join(", ") + (loose.length > 3 ? ` and ${loose.length - 3} more` : "");

  async function move() {
    if (!targetClass || busy) return;
    setBusy(true);
    const { error } = await supabase.from("students").update({ class_id: targetClass.id }).in("id", loose.map((s) => s.id));
    setBusy(false);
    if (error) return void toast.error(error.message);
    toast.success(`${loose.length} student${loose.length > 1 ? "s" : ""} added to ${classLabel(targetClass)}.`);
    qc.invalidateQueries({ queryKey: ["students"] });
    qc.invalidateQueries({ queryKey: ["session"] });
  }

  return (
    <div role="status" className={`rounded-lg border border-warning bg-warning/10 p-4 text-sm ${className ?? ""}`}>
      <p className="flex items-start gap-2 font-medium"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning-foreground" />
        {loose.length === 1 ? "1 student is not in any class" : `${loose.length} students are not in any class`}</p>
      <p className="mt-1 text-muted-foreground">{names}. Their faces can&apos;t be recognised until they are added to a class.</p>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        {!classId && classes.length > 1 && (
          <Select value={picked} onValueChange={setPicked}>
            <SelectTrigger className="h-10 sm:w-64"><SelectValue placeholder="Choose the class" /></SelectTrigger>
            <SelectContent>{classes.map((c) => <SelectItem key={c.id} value={c.id}>{classLabel(c)}</SelectItem>)}</SelectContent>
          </Select>
        )}
        <Button type="button" className="h-10" disabled={!targetClass || busy} onClick={move}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{targetClass ? `Add to ${classLabel(targetClass)}` : "Add to class"}
        </Button>
      </div>
    </div>
  );
}
