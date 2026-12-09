import type { ReactNode } from "react";
import { PublicHeader } from "./PublicHeader";
import { SiteFooter } from "./SiteFooter";

export interface PublicShellProps {
  children: ReactNode;
  fullWidth?: boolean;
}

export function PublicShell({ children, fullWidth = false }: PublicShellProps) {
  return (
    <div className="hb-site">
      <PublicHeader />

      <main className={fullWidth ? "hb-site-main hb-site-main-full" : "hb-site-main"}>{children}</main>

      <SiteFooter variant="public" />
    </div>
  );
}
