import { createFileRoute, useNavigate, Link } from "@tanstack/react-router";
import { useState, useEffect } from "react";
import { toast } from "sonner";
import { FileSpreadsheet, Loader2, MessageSquare, ScanFace, ShieldCheck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Brand } from "@/components/PageHeader";

export const Route = createFileRoute("/auth")({
  head: () => ({
    meta: [
      { title: "Sign in — ClassLens" },
      { name: "description", content: "Staff sign-in for ClassLens classroom attendance." },
      { property: "og:title", content: "Sign in — ClassLens" },
      { property: "og:description", content: "Staff sign-in for ClassLens classroom attendance." },
    ],
  }),
  component: AuthPage,
});

function AuthPage() {
  const navigate = useNavigate();
  const [mode, setMode] = useState<"in" | "up">("in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  // Show "Continue with Google" only once Google is enabled in Supabase (Authentication -> Sign In / Providers).
  const [googleEnabled, setGoogleEnabled] = useState(false);
  useEffect(() => {
    const url = import.meta.env["VITE_SUPABASE_URL"], key = import.meta.env["VITE_SUPABASE_PUBLISHABLE_KEY"];
    if (!url || !key) return;
    fetch(`${url}/auth/v1/settings`, { headers: { apikey: key } })
      .then((r) => r.json())
      .then((s: { external?: { google?: boolean } }) => setGoogleEnabled(!!s.external?.google))
      .catch(() => setGoogleEnabled(false));
  }, []);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      if (data.session) navigate({ to: "/dashboard", replace: true });
    });
    const { data } = supabase.auth.onAuthStateChange((_e, s) => {
      if (s) navigate({ to: "/dashboard", replace: true });
    });
    return () => data.subscription.unsubscribe();
  }, [navigate]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    if (mode === "in") {
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) toast.error(error.message);
    } else {
      const { data, error } = await supabase.auth.signUp({ email, password, options: { emailRedirectTo: window.location.origin + "/auth" } });
      if (error) toast.error(error.message);
      else if (data.session) toast.success("Account created.");
      else toast.success("Check your email to confirm your account, then sign in.");
    }
    setBusy(false);
  }

  async function google() {
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: window.location.origin + "/auth" },
    });
    if (error) toast.error(error.message);
  }

  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <div className="relative hidden flex-col justify-between overflow-hidden bg-gradient-to-br from-emerald-600 via-emerald-700 to-emerald-950 p-12 text-white lg:flex">
        {/* soft lens rings in the background */}
        <div aria-hidden className="pointer-events-none absolute -right-40 -top-40 h-[34rem] w-[34rem] rounded-full border-[56px] border-white/[0.06]" />
        <div aria-hidden className="pointer-events-none absolute -bottom-48 -left-24 h-[28rem] w-[28rem] rounded-full border-[40px] border-white/[0.05]" />
        <Brand tone="light" size="lg" className="relative" />
        <div className="relative max-w-md">
          <h2 className="text-3xl font-semibold leading-tight tracking-tight">Attendance for the whole class from one photo.</h2>
          <p className="mt-3 text-emerald-100/90">Take one picture of the room. ClassLens finds every face — even the back rows — and marks attendance in seconds.</p>
          <ul className="mt-8 space-y-4 text-sm">
            {[
              [ScanFace, "Recognises 70+ students in one photo, near or far"],
              [ShieldCheck, "You confirm every result; consent is always respected"],
              [FileSpreadsheet, "Daily, weekly and monthly reports with Excel and PDF"],
              [MessageSquare, "Automatic SMS to parents of absent students"],
            ].map(([Icon, text]) => {
              const I = Icon as typeof ScanFace;
              return (
                <li key={text as string} className="flex items-center gap-3">
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-white/10 ring-1 ring-white/15"><I className="h-[18px] w-[18px]" /></span>
                  <span className="text-emerald-50">{text as string}</span>
                </li>
              );
            })}
          </ul>
        </div>
        <div className="relative flex items-center justify-between text-xs text-emerald-100/70">
          <span>© {new Date().getFullYear()} ClassLens</span>
          <Link to="/privacy" className="hover:text-white">Privacy & data retention</Link>
        </div>
      </div>
      <div className="flex items-center justify-center px-5 py-10">
        <div className="w-full max-w-sm">
          <Brand size="lg" className="mb-8 lg:hidden" />
          <h1 className="text-xl font-semibold">{mode === "in" ? "Sign in" : "Create staff account"}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {mode === "in" ? "Use your college account." : "The first account becomes the administrator."}
          </p>
          {googleEnabled ? (
            <>
              <Button variant="outline" className="mt-6 w-full" onClick={google}>Continue with Google</Button>
              <div className="my-5 flex items-center gap-3 text-xs text-muted-foreground"><span className="h-px flex-1 bg-border" />or<span className="h-px flex-1 bg-border" /></div>
            </>
          ) : <div className="mt-6" />}
          <form onSubmit={submit} className="space-y-4">
            <div className="space-y-1.5"><Label htmlFor="email">Email</Label>
              <Input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></div>
            <div className="space-y-1.5"><Label htmlFor="pw">Password</Label>
              <Input id="pw" type="password" autoComplete={mode === "in" ? "current-password" : "new-password"} required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} /></div>
            <Button className="w-full" disabled={busy}>{busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{mode === "in" ? "Sign in" : "Create account"}</Button>
          </form>
          <p className="mt-6 text-center text-sm text-muted-foreground">
            {mode === "in" ? "New to ClassLens? " : "Already have an account? "}
            <button className="font-medium text-primary hover:underline" onClick={() => setMode(mode === "in" ? "up" : "in")}>
              {mode === "in" ? "Create an account" : "Sign in"}
            </button>
          </p>
        </div>
      </div>
    </div>
  );
}
