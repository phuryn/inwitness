import type { ReactNode } from "react";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { LegalLinks } from "@/components/shell/LegalLinks";
import { MemberHomeButton } from "@/components/shell/MemberHomeButton";
import { ProductLogoLink } from "@/components/shell/ProductLogoLink";

export interface AuthChromeProps {
  heading: string;
  subtitle?: string;
  helpText?: string;
  children: ReactNode;
}

export function AuthChrome({
  heading,
  subtitle,
  helpText,
  children,
}: AuthChromeProps) {
  return (
    <div className="hb-quiet">
      <header className="hb-quiet-top">
        <ProductLogoLink href="/" />
        <div className="hb-row">
          <ThemeToggle />
          <MemberHomeButton />
        </div>
      </header>

      <main className="hb-quiet-mid">
        <div className="hb-auth-clerk">
          <div className="hb-auth-head">
            <h1 className="hb-h1">{heading}</h1>
            {subtitle ? <p className="hb-sub">{subtitle}</p> : null}
          </div>
          {children}
          {helpText ? <p className="hb-help hb-center">{helpText}</p> : null}
        </div>
      </main>

      <footer className="hb-quiet-foot">
        <LegalLinks />
      </footer>
    </div>
  );
}
