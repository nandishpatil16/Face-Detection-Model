// Light / dark / system theme, remembered on this device.
export type Theme = "light" | "dark" | "system";
const KEY = "rc-theme";

export function getTheme(): Theme {
  if (typeof localStorage === "undefined") return "light";
  const t = localStorage.getItem(KEY);
  return t === "dark" || t === "system" ? t : "light";
}

export function applyTheme(t: Theme = getTheme()) {
  if (typeof document === "undefined") return;
  const dark = t === "dark" || (t === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#0f1714" : "#ffffff");
}

export function setTheme(t: Theme) {
  localStorage.setItem(KEY, t);
  applyTheme(t);
}

/** Runs before the page paints (inlined in <head>) so there is no white flash in dark mode. */
export const themeBootScript = `try{var t=localStorage.getItem("${KEY}");if(t==="dark"||(t==="system"&&matchMedia("(prefers-color-scheme: dark)").matches))document.documentElement.classList.add("dark")}catch(e){}`;
