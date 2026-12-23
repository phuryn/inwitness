import type { ReactNode } from "react";
import { PublicHeader } from "./PublicHeader";
import { SiteFooter } from "./SiteFooter";

export interface PublicShellProps {
  children: ReactNode;
  fullWidth?: boolean;
  signupHref?: string;
}

export function PublicShell({ children, fullWidth = false, signupHref }: PublicShellProps) {
  return (
    <div className="hb-site">
      <PublicHeader signupHref={signupHref} />

      <main className={fullWidth ? "hb-site-main hb-site-main-full" : "hb-site-main"}>{children}</main>

      <SiteFooter variant="public" />
    </div>
  );
}
