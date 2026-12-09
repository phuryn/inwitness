export const guidesIndex = {
  path: "/guides",
  title: "guides.title",
  summary: "guides.summary",
  lastModified: "2026-12-09",
} as const;

export function guidePath(slug: string): `${typeof guidesIndex.path}/${string}` {
  return `${guidesIndex.path}/${slug}`;
}

export function guidePictureFile(id: string, theme: "light" | "dark", scale: 1 | 2) {
  return `/guide-pictures/${id}-${theme}${scale === 2 ? "@2x" : ""}.webp`;
}

export const connectGuideSlug = "connect-chatgpt-or-claude";
export const connectGuidePath = guidePath(connectGuideSlug);
