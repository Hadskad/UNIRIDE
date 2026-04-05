import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Uniride Student Web",
    short_name: "Uniride",
    description: "Student-only web access for Uniride student accounts.",
    start_url: "/",
    display: "standalone",
    background_color: "#091a2a",
    theme_color: "#11365b",
  };
}
