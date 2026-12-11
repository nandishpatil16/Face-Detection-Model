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
      return { id: u.user.id, email: u.user.email ?? "", isAdmin: list.includes("admin"), roles: list };
    },
    staleTime: 5 * 60_000,
  });
}

export function useClasses() {
  return useQuery({
    queryKey: ["classes"],
    queryFn: async () => {
      const { data, error } = await supabase.from("classes").select("*").order("class_name");
      if (error) throw error;
      return data;
    },
  });
}

export function classLabel(c: { class_name: string; section: string; academic_year?: string }) {
  return [c.class_name, c.section && `Sec ${c.section}`, c.academic_year].filter(Boolean).join(" · ");
}
