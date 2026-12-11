// App-styled replacement for window.confirm(): readable on phones, and it doesn't freeze the page.
// Usage: if (await confirmAction({ title, body, confirmLabel, destructive })) { ... }
import { useEffect, useState } from "react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";

type Request = { title: string; body?: string; confirmLabel?: string; destructive?: boolean; resolve: (ok: boolean) => void };
let push: ((r: Request) => void) | null = null;

export function confirmAction(opts: Omit<Request, "resolve">): Promise<boolean> {
  return new Promise((resolve) => {
    if (!push) return resolve(window.confirm(opts.title));
    push({ ...opts, resolve });
  });
}

export function ConfirmHost() {
  const [req, setReq] = useState<Request | null>(null);
  useEffect(() => { push = setReq; return () => { push = null; }; }, []);
  const close = (ok: boolean) => { req?.resolve(ok); setReq(null); };
  return (
    <AlertDialog open={!!req} onOpenChange={(o) => { if (!o) close(false); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{req?.title}</AlertDialogTitle>
          {req?.body && <AlertDialogDescription>{req.body}</AlertDialogDescription>}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => close(false)}>Cancel</AlertDialogCancel>
          <AlertDialogAction className={cn(req?.destructive && "bg-destructive text-destructive-foreground hover:bg-destructive/90")}
            onClick={() => close(true)}>{req?.confirmLabel ?? "OK"}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
