import { z } from "zod";

export const companyAddressLength = 500;
export const companyNumberLength = 80;

export const companyDetailsInput = z.object({
  address: z.string().trim().max(companyAddressLength),
  number: z.string().trim().max(companyNumberLength),
});

export const clerkLogoOrigin = "https://img.clerk.com";

export function clerkLogoUrl(value: string) {
  const url = URL.parse(value);
  if (!url || url.origin !== clerkLogoOrigin || url.username || url.password || value.length > 2048) return undefined;
  url.searchParams.set("width", "128");
  url.searchParams.set("height", "128");
  url.searchParams.set("fit", "scale-down");
  return url.href;
}
