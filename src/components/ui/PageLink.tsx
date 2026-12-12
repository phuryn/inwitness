"use client";

import Link, { type LinkProps } from "next/link";
import { usePathname } from "next/navigation";
import type { ComponentProps } from "react";
import { publicLinkKind } from "@/lib/auth/csp";

type PageLinkProps = ComponentProps<"a"> & Pick<LinkProps, "prefetch" | "onNavigate"> & {
  href: string;
  fullPage?: boolean;
};

export function PageLink({ href, fullPage, prefetch, onNavigate, ...props }: PageLinkProps) {
  const pathname = usePathname();
  // The destination needs its own document CSP, even when it is a public page.
  if (fullPage || (pathname && publicLinkKind(pathname))) return <a href={href} {...props} />;
  return <Link href={href} prefetch={prefetch} onNavigate={onNavigate} {...props} />;
}
