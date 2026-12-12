import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "ClassLens — Classroom attendance" },
      { name: "description", content: "Classroom photo attendance with teacher review for colleges." },
      { property: "og:title", content: "ClassLens — Classroom attendance" },
      { property: "og:description", content: "Take one classroom photo, review the proposed list, save attendance." },
    ],
  }),
  beforeLoad: () => {
    throw redirect({ to: "/dashboard" });
  },
});
