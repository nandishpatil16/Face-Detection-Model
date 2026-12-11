import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export function useMe() {
  return useQuery({
    queryKey: ["me"],
    queryFn: async () => {
      const { data: s } = await supabase.auth.getSession();
      const u = { user: s.session?.user ?? null };
      if (!u.user) return null;
      const { data: roles } = await supabase.from("user_roles").select("role").eq("user_id", u.user.id);
      const list = (roles ?? []).map((r) => r.role);
      const meta = (u.user.user_metadata ?? {}) as Record<string, unknown>;
      const str = (k: string) => (typeof meta[k] === "string" ? (meta[k] as string) : "");
      const name = str("full_name") || str("name");
      return {
        id: u.user.id, email: u.user.email ?? "", isAdmin: list.includes("admin"), roles: list,
        name, phone: str("phone"), designation: str("designation"), defaultClassId: str("default_class_id"),
        avatarUrl: str("avatar_url") || str("picture"),
        initials: (name || u.user.email || "?").split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join(""),
        provider: (u.user.app_metadata?.["provider"] as string | undefined) ?? "email",
        createdAt: u.user.created_at, lastSignInAt: u.user.last_sign_in_at ?? null,
      };
    },
    staleTime: 5 * 60_000,
  });
}

export const classesQuery = {
  queryKey: ["classes"],
  queryFn: async () => {
    const { data, error } = await supabase.from("classes").select("*").order("class_name");
    if (error) throw error;
    return data;
  },
};
export function useClasses() {
  return useQuery(classesQuery);
}

export const studentsQuery = {
  queryKey: ["students"],
  queryFn: async () => {
    const { data, error } = await supabase.from("students").select("*").order("roll_number").order("full_name");
    if (error) throw error;
    return data;
  },
};

export function classLabel(c: { class_name: string; section: string; academic_year?: string }) {
  return [c.class_name, c.section && `Sec ${c.section}`, c.academic_year].filter(Boolean).join(" · ");
}
