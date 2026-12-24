import type { TranslationKey } from "@/i18n";
import { connectGuidePath, guidesIndex } from "@/lib/guide-paths";

export type Destination = {
  href: string;
  label: TranslationKey;
  external?: boolean;
  fullPage?: boolean;
};

const destinations = {
  try: { href: "/try", label: "landing.nav.try", fullPage: true },
  how: { href: "/how-signing-works", label: "public.nav.howItWorks" },
  signers: { href: "/for-signers", label: "landing.nav.signers" },
  law: { href: "/the-law", label: "landing.nav.law" },
  guides: { href: guidesIndex.path, label: guidesIndex.title },
  pricing: { href: "/pricing", label: "landing.nav.pricing" },
  connect: { href: connectGuidePath, label: "public.footer.connect" },
  brand: { href: "/brand", label: "brand.title" },
  support: { href: "/support", label: "support.title" },
  status: { href: "https://status.staygreen.io/inwitness", label: "public.footer.status", external: true },
  github: { href: "https://github.com/phuryn/inwitness", label: "public.footer.github", external: true },
  privacy: { href: "/privacy", label: "public.footer.privacy" },
  terms: { href: "/terms", label: "public.footer.terms" },
  dpa: { href: "/dpa", label: "public.footer.dpa" },
  processors: { href: "/sub-processors", label: "public.footer.processors" },
} as const satisfies Record<string, Destination>;

const { try: demo, how, signers, law, guides, pricing, connect, brand, support, status, github,
  privacy, terms, dpa, processors } = destinations;

export const publicNavigation: readonly Destination[] = [demo, how, signers, law, guides, pricing];

const legal = [privacy, terms, dpa, processors];

export const publicFooterGroups = [
  { title: "public.footer.product", links: [
    { ...demo, label: "public.footer.try" },
    { ...how, label: "landing.nav.howItWorks" },
    pricing, connect, brand,
  ] },
  { title: "public.footer.help", links: [guides, support, status, github] },
  { title: "public.footer.legal", links: legal },
] as const satisfies readonly { title: TranslationKey; links: readonly Destination[] }[];

export const compactFooterLinks = {
  member: [guides, support, status, privacy, terms],
  signer: [privacy, terms],
  auth: [...legal, status],
} as const;

export const statusDestination = status;
export const githubDestination = github;
