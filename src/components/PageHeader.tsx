import { useId, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The ClassLens mark: a "C" shaped as a camera lens ring, with the lens at its centre. */
export function LogoMark({ className }: { className?: string }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  return (
    <svg viewBox="0 0 512 512" aria-hidden className={cn("h-8 w-8 shrink-0 drop-shadow-sm", className)}>
      <defs>
        <linearGradient id={`${id}g`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#16A374" /><stop offset="1" stopColor="#064E3B" />
        </linearGradient>
        <radialGradient id={`${id}s`} cx="0.2" cy="0.1" r="0.9">
          <stop offset="0" stopColor="#fff" stopOpacity="0.2" /><stop offset="0.55" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="512" height="512" rx="116" fill={`url(#${id}g)`} />
      <rect width="512" height="512" rx="116" fill={`url(#${id}s)`} />
      <path d="M 358.55 348.34 A 138 138 0 1 1 358.55 163.66" fill="none" stroke="#fff" strokeWidth="56" strokeLinecap="round" />
      <circle cx="256" cy="256" r="62" fill="#fff" />
      <circle cx="256" cy="256" r="34" fill="#065F46" />
      <circle cx="244" cy="244" r="10" fill="#fff" opacity="0.9" />
      <circle cx="394" cy="256" r="22" fill="#A7F3D0" />
    </svg>
  );
}

/** Logo + wordmark. `tone="light"` for use on the dark brand panel. */
export function Brand({ className, tone = "default", size = "md" }: { className?: string; tone?: "default" | "light"; size?: "md" | "lg" }) {
  return (
    <span className={cn("flex items-center gap-2.5", className)}>
      <LogoMark className={cn(size === "lg" ? "h-11 w-11" : "h-8 w-8", tone === "light" && "rounded-[23%] ring-1 ring-white/30")} />
      <span className={cn("font-semibold tracking-tight", size === "lg" ? "text-2xl" : "text-[17px]", tone === "light" ? "text-white" : "text-foreground")}>
        Class<span className={tone === "light" ? "text-emerald-200" : "text-primary"}>Lens</span>
      </span>
    </span>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-col gap-3 border-b pb-5 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <h1 className="text-xl font-semibold md:text-2xl">{title}</h1>
        {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="no-print flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function EmptyState({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed bg-card px-6 py-12 text-center">
      <h3 className="text-sm font-semibold">{title}</h3>
      <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">{body}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function StatCard({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: string; tone?: "success" | "warning" | "destructive" }) {
  return (
    <div className="rounded-lg border bg-card p-4">
      <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        {tone && <span className={cn("h-2 w-2 rounded-full", tone === "success" && "bg-success", tone === "warning" && "bg-warning", tone === "destructive" && "bg-destructive")} />}
        {label}
      </div>
      <p className="tabular mt-2 text-2xl font-semibold">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
