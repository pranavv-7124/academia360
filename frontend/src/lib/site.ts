/** Who runs Academia 360, and how to reach them. Edit here; the footer and About page read from this file. */
export const TEAM: { name: string; role: string }[] = [
  { name: "Pranav Kalbhor", role: "Co-founder" },
  { name: "Tejas Gavhane", role: "Co-founder" },
  { name: "Om Akolkar", role: "Co-founder" },
];

/** Shown on the About page and in the footer when set (VITE_CONTACT_EMAIL at build time, or edit here). */
export const CONTACT_EMAIL: string = import.meta.env.VITE_CONTACT_EMAIL || "";

export const REPO_URL = "https://github.com/pranavv-7124/academia360";

export const teamLine = () => {
  const n = TEAM.map((t) => t.name);
  return n.length > 1 ? `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}` : n[0] || "";
};
