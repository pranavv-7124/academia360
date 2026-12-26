/** Who runs Academia 360, and how to reach them. Edit here; the footer and About page read from this file. */
export type Member = { name: string; role: string; email: string; github: string; linkedin: string };

export const TEAM: Member[] = [
  { name: "Pranav Kalbhor", role: "Co-founder", email: "pranavkalbhor07@gmail.com",
    github: "https://github.com/pranavv-7124", linkedin: "https://www.linkedin.com/in/pranavkalbhor-7124-" },
  { name: "Tejas Gavhane", role: "Co-founder", email: "tgavhane340@gmail.com",
    github: "https://github.com/tjsss10", linkedin: "https://www.linkedin.com/in/tejas-gavhane-b25455324/" },
  { name: "Om Akolkar", role: "Co-founder", email: "omakolkar04@gmail.com",
    github: "https://github.com/omakolkar4", linkedin: "https://www.linkedin.com/in/om-akolkar07/" },
];

/** Faculty who guide the project. Shown on the About page; no contact details. */
export const GUIDES: { name: string; role: string; note: string }[] = [
  { name: "Chhaya Mhaske", role: "Project Guide", note: "Guides the project's direction and reviews each milestone with the team." },
];

/** The main contact address, shown in the footer and on the About page (VITE_CONTACT_EMAIL at build time overrides it). */
export const CONTACT_EMAIL: string = import.meta.env.VITE_CONTACT_EMAIL || TEAM[0].email;

export const REPO_URL = "https://github.com/pranavv-7124/academia360";

export const teamLine = () => {
  const n = TEAM.map((t) => t.name);
  return n.length > 1 ? `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}` : n[0] || "";
};
