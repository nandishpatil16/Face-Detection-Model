// Institution-wide settings (one row, admins edit) and this user's own preferences
// (stored on their account, so they follow them to every device).
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export type AppSettings = {
  institution_name: string;
  institution_address: string;
  academic_year: string;
  min_attendance: number;
};
const DEFAULTS: AppSettings = { institution_name: "", institution_address: "", academic_year: "", min_attendance: 75 };

export function useAppSettings() {
  return useQuery({
    queryKey: ["app-settings"],
    queryFn: async (): Promise<AppSettings> => {
      const { data } = await supabase.from("app_settings").select("institution_name, institution_address, academic_year, min_attendance").eq("id", 1).maybeSingle();
      return { ...DEFAULTS, ...(data ?? {}) };
    },
    staleTime: 10 * 60_000,
    placeholderData: DEFAULTS,
  });
}

/** The minimum attendance % below which a student is flagged (default 75). */
export function useMinAttendance() {
  return useAppSettings().data?.min_attendance ?? 75;
}

export type UserPrefs = { full_name?: string; phone?: string; designation?: string; default_class_id?: string };
