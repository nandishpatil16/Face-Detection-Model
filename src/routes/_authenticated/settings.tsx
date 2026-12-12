import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { LogoMark } from "@/components/PageHeader";
import { useEffect, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  Bell, Building2, Check, ChevronLeft, ChevronRight, Database, Download, Info, KeyRound, Loader2, LogOut, Monitor, Moon, Palette,
  RefreshCw, School, Send, Shield, Sun, User,
} from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { classLabel, useClasses, useMe } from "@/hooks/use-session";
import { useAppSettings } from "@/hooks/use-settings";
import { useInstall } from "@/hooks/use-install";
import { useSmsStatus, autoSmsEnabled } from "@/components/ParentAlerts";
import { sendTestSms } from "@/lib/sms.functions";
import { absenceSms } from "@/lib/sms";
import { getTheme, setTheme, type Theme } from "@/lib/theme";
import { confirmAction } from "@/components/ConfirmDialog";
import { recoverFromChunkError } from "@/lib/chunk-recovery";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

const SECTIONS = [
  { id: "profile", label: "Profile", icon: User },
  { id: "account", label: "Account & security", icon: KeyRound },
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "attendance", label: "Attendance", icon: School },
  { id: "notifications", label: "Notifications & SMS", icon: Bell },
  { id: "institution", label: "Institution", icon: Building2, admin: true },
  { id: "data", label: "Data & privacy", icon: Database },
  { id: "about", label: "About & app", icon: Info },
] as const;
type SectionId = (typeof SECTIONS)[number]["id"];

export const Route = createFileRoute("/_authenticated/settings")({
  head: () => ({ meta: [{ title: "Settings — ClassLens" }] }),
  validateSearch: (s: Record<string, unknown>): { section?: SectionId } =>
    SECTIONS.some((x) => x.id === s["section"]) ? { section: s["section"] as SectionId } : {},
  component: SettingsPage,
});

const HINTS: Record<SectionId, string> = {
  profile: "Name, designation, mobile",
  account: "Password, sign-in, sessions",
  appearance: "Light, dark or system theme",
  attendance: "Default class, minimum %",
  notifications: "Parent SMS and WhatsApp",
  institution: "Name and address on reports",
  data: "Downloads and privacy",
  about: "Version, updates, repair",
};

function SettingsPage() {
  const { section } = Route.useSearch();
  const { data: me } = useMe();
  const sections = SECTIONS.filter((s) => !("admin" in s) || me?.isAdmin);
  // Computers always show a section (Profile by default). Phones show the list first.
  const current = sections.find((s) => s.id === section) ?? null;
  const shown = current ?? sections[0]!;

  return (
    <>
      <div className={cn("mb-6 border-b pb-5", current && "hidden md:block")}>
        <h1 className="text-xl font-semibold md:text-2xl">Settings</h1>
        <p className="mt-1 text-sm text-muted-foreground">Manage your profile, preferences and how ClassLens works for your institution.</p>
      </div>
      <div className="grid gap-6 md:grid-cols-[230px_1fr]">
        {/* Phone: full-width list; computer: side menu */}
        <nav aria-label="Settings sections" className={cn("md:block", current && "hidden")}>
          <ul className="overflow-hidden rounded-lg border bg-card md:space-y-0.5 md:overflow-visible md:rounded-none md:border-0 md:bg-transparent">
            {sections.map((s, i) => (
              <li key={s.id} className={cn(i > 0 && "border-t md:border-0")}>
                <Link to="/settings" search={{ section: s.id }} replace={!!current}
                  className={cn("flex items-center gap-3 px-4 py-3.5 text-sm transition-colors hover:bg-muted md:rounded-md md:px-3 md:py-2",
                    shown.id === s.id ? "md:bg-muted md:font-medium md:text-foreground" : "md:text-muted-foreground")}>
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-accent text-accent-foreground md:h-auto md:w-auto md:bg-transparent md:text-current"><s.icon className="h-4 w-4" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium md:font-[inherit]">{s.label}</span>
                    <span className="block truncate text-xs text-muted-foreground md:hidden">{HINTS[s.id]}</span>
                  </span>
                  <ChevronRight className="h-4 w-4 text-muted-foreground md:hidden" />
                </Link>
              </li>
            ))}
          </ul>
          <p className="mt-4 px-1 text-center text-xs text-muted-foreground md:hidden">ClassLens · version {__BUILD_ID__.slice(0, 7)}</p>
        </nav>
        <div className={cn("min-w-0 space-y-6", !current && "hidden md:block")}>
          <Link to="/settings" search={{}} className="-mt-2 mb-1 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground md:hidden">
            <ChevronLeft className="h-4 w-4" />Settings
          </Link>
          <h1 className="text-xl font-semibold md:hidden">{shown.label}</h1>
          {shown.id === "profile" && <ProfileSection />}
          {shown.id === "account" && <AccountSection />}
          {shown.id === "appearance" && <AppearanceSection />}
          {shown.id === "attendance" && <AttendanceSection />}
          {shown.id === "notifications" && <NotificationsSection />}
          {shown.id === "institution" && <InstitutionSection />}
          {shown.id === "data" && <DataSection />}
          {shown.id === "about" && <AboutSection />}
        </div>
      </div>
    </>
  );
}
function Card({ title, description, children, footer }: { title: string; description?: string | undefined; children: ReactNode; footer?: ReactNode }) {
  return (
    <section className="overflow-hidden rounded-lg border bg-card">
      <div className="border-b px-5 py-4">
        <h2 className="font-semibold">{title}</h2>
        {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
      </div>
      <div className="space-y-4 px-5 py-4">{children}</div>
      {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t bg-muted/30 px-5 py-3">{footer}</div>}
    </section>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string | undefined; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0"><p className="text-sm font-medium">{label}</p>{hint && <p className="text-xs text-muted-foreground">{hint}</p>}</div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

// ---------- Profile ----------
function ProfileSection() {
  const { data: me } = useMe();
  const qc = useQueryClient();
  const [form, setForm] = useState({ full_name: "", phone: "", designation: "" });
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (me) setForm({ full_name: me.name, phone: me.phone, designation: me.designation }); }, [me]);
  const dirty = !!me && (form.full_name !== me.name || form.phone !== me.phone || form.designation !== me.designation);

  async function save() {
    setSaving(true);
    const { error } = await supabase.auth.updateUser({ data: { full_name: form.full_name.trim(), phone: form.phone.trim(), designation: form.designation.trim() } });
    setSaving(false);
    if (error) return void toast.error(error.message);
    toast.success("Profile updated");
    qc.invalidateQueries({ queryKey: ["me"] });
  }

  return (
    <Card title="Profile" description="How you appear in ClassLens and on the reports you create."
      footer={<Button onClick={save} disabled={!dirty || saving}>{saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save changes</Button>}>
      <div className="flex items-center gap-4">
        {me?.avatarUrl
          ? <img src={me.avatarUrl} alt="" className="h-14 w-14 rounded-full object-cover" referrerPolicy="no-referrer" />
          : <span className="grid h-14 w-14 place-items-center rounded-full bg-primary text-lg font-semibold text-primary-foreground">{me?.initials}</span>}
        <div className="min-w-0">
          <p className="truncate font-medium">{me?.name || "Add your name"}</p>
          <p className="truncate text-sm text-muted-foreground">{me?.email}</p>
          <Badge variant="secondary" className="mt-1">{me?.isAdmin ? "Administrator" : "Teacher"}</Badge>
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5"><Label htmlFor="pf-name">Full name</Label><Input id="pf-name" maxLength={80} value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} placeholder="e.g. Prof. Anita Rao" /></div>
        <div className="space-y-1.5"><Label htmlFor="pf-role">Designation</Label><Input id="pf-role" maxLength={60} value={form.designation} onChange={(e) => setForm({ ...form, designation: e.target.value })} placeholder="e.g. Assistant Professor, CSE" /></div>
        <div className="space-y-1.5"><Label htmlFor="pf-phone">Mobile number</Label><Input id="pf-phone" type="tel" inputMode="tel" maxLength={20} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="10-digit mobile" /></div>
        <div className="space-y-1.5"><Label htmlFor="pf-email">Email</Label><Input id="pf-email" value={me?.email ?? ""} disabled /><p className="text-xs text-muted-foreground">Your sign-in email can't be changed here.</p></div>
      </div>
    </Card>
  );
}

// ---------- Account ----------
function AccountSection() {
  const { data: me } = useMe();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [pw, setPw] = useState({ next: "", confirm: "" });
  const [busy, setBusy] = useState(false);
  const google = me?.provider === "google";
  const fmt = (d: string | null | undefined) => (d ? new Date(d).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "—");

  async function changePassword() {
    if (pw.next.length < 8) return void toast.error("Use at least 8 characters.");
    if (pw.next !== pw.confirm) return void toast.error("The two passwords don't match.");
    setBusy(true);
    const { error } = await supabase.auth.updateUser({ password: pw.next });
    setBusy(false);
    if (error) return void toast.error(error.message);
    setPw({ next: "", confirm: "" });
    toast.success("Password changed");
  }
  async function signOut(scope: "local" | "global") {
    if (scope === "global" && !(await confirmAction({ title: "Sign out everywhere?", body: "You will be signed out on every phone and computer, including this one.", confirmLabel: "Sign out everywhere" }))) return;
    await qc.cancelQueries(); qc.clear();
    await supabase.auth.signOut({ scope });
    navigate({ to: "/auth", replace: true });
  }

  return (
    <>
      <Card title="Account">
        <Row label="Signed in with" hint={me?.email}><Badge variant="outline">{google ? "Google" : "Email & password"}</Badge></Row>
        <Row label="Role"><Badge variant="secondary">{me?.isAdmin ? "Administrator" : "Teacher"}</Badge></Row>
        <Row label="Member since"><span className="text-sm text-muted-foreground">{fmt(me?.createdAt)}</span></Row>
        <Row label="Last sign-in"><span className="text-sm text-muted-foreground">{fmt(me?.lastSignInAt)}</span></Row>
      </Card>
      <Card title="Password" description={google ? "You sign in with Google, so your password is managed by your Google account." : "Choose a strong password you don't use anywhere else."}
        footer={!google && <Button onClick={changePassword} disabled={busy || !pw.next}>{busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Update password</Button>}>
        {!google ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5"><Label htmlFor="pw1">New password</Label><Input id="pw1" type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></div>
            <div className="space-y-1.5"><Label htmlFor="pw2">Confirm new password</Label><Input id="pw2" type="password" autoComplete="new-password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} /></div>
          </div>
        ) : <p className="text-sm text-muted-foreground">Nothing to change here.</p>}
      </Card>
      <Card title="Sessions" description="Sign out of ClassLens on this device, or on every device at once (for example if a phone was lost).">
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => signOut("local")}><LogOut className="mr-2 h-4 w-4" />Sign out</Button>
          <Button variant="outline" className="text-destructive hover:text-destructive" onClick={() => signOut("global")}><Shield className="mr-2 h-4 w-4" />Sign out everywhere</Button>
        </div>
      </Card>
    </>
  );
}

// ---------- Appearance ----------
function AppearanceSection() {
  const [theme, set] = useState<Theme>(getTheme);
  const options: { id: Theme; label: string; icon: typeof Sun; hint: string }[] = [
    { id: "light", label: "Light", icon: Sun, hint: "Bright, best in daylight" },
    { id: "dark", label: "Dark", icon: Moon, hint: "Easier on the eyes at night" },
    { id: "system", label: "System", icon: Monitor, hint: "Follow this device" },
  ];
  return (
    <Card title="Theme" description="Saved on this device.">
      <div className="grid gap-3 sm:grid-cols-3" role="radiogroup" aria-label="Theme">
        {options.map((o) => (
          <button key={o.id} type="button" role="radio" aria-checked={theme === o.id} onClick={() => { setTheme(o.id); set(o.id); }}
            className={cn("relative rounded-lg border p-4 text-left transition-colors hover:bg-muted/50", theme === o.id && "border-primary ring-1 ring-primary")}>
            <o.icon className="mb-2 h-5 w-5" />
            <p className="text-sm font-medium">{o.label}</p>
            <p className="text-xs text-muted-foreground">{o.hint}</p>
            {theme === o.id && <Check className="absolute right-3 top-3 h-4 w-4 text-primary" />}
          </button>
        ))}
      </div>
    </Card>
  );
}

// ---------- Attendance ----------
function AttendanceSection() {
  const { data: me } = useMe();
  const { data: classes = [] } = useClasses();
  const { data: settings } = useAppSettings();
  const qc = useQueryClient();
  const [min, setMin] = useState(75);
  useEffect(() => { if (settings) setMin(settings.min_attendance); }, [settings]);

  async function setDefaultClass(v: string) {
    const { error } = await supabase.auth.updateUser({ data: { default_class_id: v === "none" ? "" : v } });
    if (error) return void toast.error(error.message);
    toast.success("Default class saved");
    qc.invalidateQueries({ queryKey: ["me"] });
  }
  async function saveMin() {
    const n = Math.round(min);
    if (!(n >= 1 && n <= 100)) return void toast.error("Enter a percentage between 1 and 100.");
    const { error } = await supabase.from("app_settings").update({ min_attendance: n, updated_at: new Date().toISOString(), updated_by: me?.id ?? null }).eq("id", 1);
    if (error) return void toast.error(error.message);
    toast.success(`Minimum attendance set to ${n}%`);
    qc.invalidateQueries({ queryKey: ["app-settings"] });
  }

  return (
    <>
      <Card title="Taking attendance">
        <Row label="Default class" hint="Pre-selected when you start a new attendance.">
          <Select value={me?.defaultClassId || "none"} onValueChange={setDefaultClass}>
            <SelectTrigger className="w-full sm:w-64"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="none">No default</SelectItem>{classes.map((c) => <SelectItem key={c.id} value={c.id}>{classLabel(c)}</SelectItem>)}</SelectContent>
          </Select>
        </Row>
      </Card>
      <Card title="Minimum attendance" description="Students below this percentage are flagged in red on reports and in Excel downloads."
        footer={me?.isAdmin ? <Button onClick={saveMin} disabled={min === settings?.min_attendance}>Save</Button> : undefined}>
        <Row label="Required attendance" hint={me?.isAdmin ? "Applies to everyone at your institution." : "Set by your administrator."}>
          <div className="flex items-center gap-2">
            <Input type="number" min={1} max={100} className="w-24" value={min} disabled={!me?.isAdmin} onChange={(e) => setMin(Number(e.target.value))} />
            <span className="text-sm text-muted-foreground">%</span>
          </div>
        </Row>
      </Card>
    </>
  );
}

// ---------- Notifications ----------
function NotificationsSection() {
  const { data: me } = useMe();
  const { data: sms, isLoading } = useSmsStatus();
  const test = useServerFn(sendTestSms);
  const [auto, setAuto] = useState(autoSmsEnabled);
  const [phone, setPhone] = useState("");
  const [sending, setSending] = useState(false);
  const sample = absenceSms({ student: "Adinath", subject: "DBMS", className: "BE · Sec B · 3rd", date: new Date().toISOString().slice(0, 10) });

  return (
    <>
      <Card title="Parent absence messages" description="After you save attendance, the parent of every absent student gets a message.">
        <Row label="Automatic SMS" hint={isLoading ? "Checking…" : sms?.configured ? (sms.provider === "phone" ? "Connected — free, sent from your Android phone's SIM" : "Connected — Fast2SMS") : "Not set up — messages open in WhatsApp / SMS for you to send"}>
          <Badge variant={sms?.configured ? "default" : "outline"}>{sms?.configured ? "Active" : "Off"}</Badge>
        </Row>
        {sms?.configured && (
          <Row label="Send automatically on this device" hint="When off, use “Send SMS to all” on the session page.">
            <Switch checked={auto} onCheckedChange={(v) => { setAuto(v); localStorage.setItem("rc-auto-sms", v ? "on" : "off"); }} />
          </Row>
        )}
        <div>
          <p className="mb-1.5 text-sm font-medium">Message parents receive</p>
          <p className="rounded-md border bg-muted/40 p-3 text-sm">{sample}</p>
        </div>
      </Card>

      {!sms?.configured && !isLoading && (
        <Card title="Set up free automatic SMS" description="Uses your own Android phone and its free SMS — no SMS company, no cost per message.">
          <ol className="list-decimal space-y-2 pl-5 text-sm">
            <li>On an Android phone, install <strong>SMS Gateway for Android</strong> from <a className="text-primary underline" href="https://github.com/capcom6/android-sms-gateway/releases" target="_blank" rel="noreferrer">its download page</a> and allow SMS permission.</li>
            <li>In that app, switch on <strong>Cloud server</strong>, tap <strong>Start Service</strong> and confirm <strong>Sign Up</strong>. A username and password appear.</li>
            <li>In <a className="text-primary underline" href="https://vercel.com/dashboard" target="_blank" rel="noreferrer">Vercel</a> → your project → Settings → Environment Variables, add <code className="rounded bg-muted px-1">SMSGATE_USERNAME</code> and <code className="rounded bg-muted px-1">SMSGATE_PASSWORD</code>, then Redeploy.</li>
            <li>Come back here — this page will show <strong>Active</strong>. Keep that phone on with internet.</li>
          </ol>
        </Card>
      )}

      {sms?.configured && me?.isAdmin && (
        <Card title="Send a test SMS" description="Check the setup by sending one message to your own number.">
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input type="tel" inputMode="tel" placeholder="Your 10-digit mobile" value={phone} onChange={(e) => setPhone(e.target.value)} className="sm:max-w-xs" />
            <Button disabled={sending || phone.replace(/\D/g, "").length < 10} onClick={async () => {
              setSending(true);
              try { const r = await test({ data: { phone } }); (r.ok ? toast.success : toast.error)(r.message); }
              catch { toast.error("Could not send the test SMS."); }
              finally { setSending(false); }
            }}>{sending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}Send test</Button>
          </div>
        </Card>
      )}
    </>
  );
}

// ---------- Institution ----------
function InstitutionSection() {
  const { data: settings } = useAppSettings();
  const { data: me } = useMe();
  const qc = useQueryClient();
  const [form, setForm] = useState({ institution_name: "", institution_address: "", academic_year: "" });
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (settings) setForm({ institution_name: settings.institution_name, institution_address: settings.institution_address, academic_year: settings.academic_year }); }, [settings]);

  async function save() {
    setSaving(true);
    const { error } = await supabase.from("app_settings").update({
      institution_name: form.institution_name.trim(), institution_address: form.institution_address.trim(), academic_year: form.academic_year.trim(),
      updated_at: new Date().toISOString(), updated_by: me?.id ?? null,
    }).eq("id", 1);
    setSaving(false);
    if (error) return void toast.error(error.message);
    toast.success("Institution details saved");
    qc.invalidateQueries({ queryKey: ["app-settings"] });
  }
  return (
    <Card title="Institution" description="Printed at the top of reports and Excel downloads."
      footer={<Button onClick={save} disabled={saving}>{saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save</Button>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="in-name">Institution name</Label><Input id="in-name" maxLength={120} value={form.institution_name} onChange={(e) => setForm({ ...form, institution_name: e.target.value })} placeholder="e.g. ABC Institute of Technology" /></div>
        <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="in-addr">Address / department</Label><Input id="in-addr" maxLength={200} value={form.institution_address} onChange={(e) => setForm({ ...form, institution_address: e.target.value })} placeholder="e.g. Dept. of CSE, Bengaluru" /></div>
        <div className="space-y-1.5"><Label htmlFor="in-year">Academic year</Label><Input id="in-year" maxLength={30} value={form.academic_year} onChange={(e) => setForm({ ...form, academic_year: e.target.value })} placeholder="e.g. 2026–27" /></div>
      </div>
    </Card>
  );
}

// ---------- Data ----------
function DataSection() {
  return (
    <>
      <Card title="Your data" description="Download everything you need, any time.">
        <Row label="Attendance reports" hint="Day, week, month or any date range — Excel, CSV or PDF."><Button variant="outline" asChild><Link to="/reports"><Download className="mr-2 h-4 w-4" />Open reports</Link></Button></Row>
        <Row label="Student list" hint="Names, USNs, classes and mobile numbers."><Button variant="outline" asChild><Link to="/students"><Download className="mr-2 h-4 w-4" />Open students</Link></Button></Row>
      </Card>
      <Card title="Privacy">
        <p className="text-sm text-muted-foreground">Face photos are turned into templates on your device; the photos of students are not stored. Students without recorded consent are always marked manually. Turning consent off deletes that student's face templates.</p>
        <Button variant="outline" asChild><Link to="/privacy"><Shield className="mr-2 h-4 w-4" />Privacy & data retention</Link></Button>
      </Card>
    </>
  );
}

// ---------- About ----------
function AboutSection() {
  const app = useInstall();
  const [checking, setChecking] = useState(false);
  async function checkUpdate() {
    setChecking(true);
    try {
      const r = await fetch("/api/version", { cache: "no-store" });
      const { build } = (await r.json()) as { build?: string };
      if (build && build !== __BUILD_ID__) {
        toast.info("A new version is available — updating…");
        setTimeout(() => location.reload(), 800);
      } else toast.success("You're on the latest version.");
    } catch { toast.error("Couldn't check — are you online?"); }
    finally { setChecking(false); }
  }
  return (
    <>
      <Card title="About">
        <div className="flex items-center gap-4">
          <LogoMark className="h-14 w-14" />
          <div>
            <p className="text-lg font-semibold tracking-tight">Class<span className="text-primary">Lens</span></p>
            <p className="text-sm text-muted-foreground">Attendance for the whole class from one photo.</p>
          </div>
        </div>
        <Row label="Version" hint="Updates install automatically."><code className="rounded bg-muted px-2 py-1 text-xs">{__BUILD_ID__.slice(0, 7)}</code></Row>
        <Row label="Check for updates"><Button variant="outline" onClick={checkUpdate} disabled={checking}>{checking ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}Check now</Button></Row>
        {(app.canPrompt || app.iosHint) && (
          <Row label="Install the app" hint="Opens full-screen from your home screen, like a normal app.">
            <Button variant="outline" onClick={() => app.canPrompt ? app.install() : toast.info("On iPhone: tap Share, then “Add to Home Screen”.", { duration: 8000 })}><Download className="mr-2 h-4 w-4" />Install</Button>
          </Row>
        )}
      </Card>
      <Card title="Troubleshooting">
        <Row label="Repair app" hint="If a page won't load or looks broken: downloads fresh app files and restarts.">
          <Button variant="outline" onClick={() => { sessionStorage.removeItem("rc-chunk-reload"); void recoverFromChunkError("manual repair"); }}><RefreshCw className="mr-2 h-4 w-4" />Repair & reload</Button>
        </Row>
      </Card>
    </>
  );
}
