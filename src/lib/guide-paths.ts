export const guidesIndex = {
  path: "/guides",
  title: "guides.title",
  summary: "guides.summary",
  lastModified: "2026-12-08",
} as const;

export function guidePath(slug: string): `${typeof guidesIndex.path}/${string}` {
  return `${guidesIndex.path}/${slug}`;
}

export const connectGuideSlug = "connect-chatgpt-or-claude";
export const connectGuidePath = guidePath(connectGuideSlug);
