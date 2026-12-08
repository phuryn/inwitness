import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import "../../design/tokens.css";
import "../../design/kit.css";
import { t } from "@/i18n";
import { extractNonceFromCsp } from "@/lib/auth/csp";
import { THEME_INIT_SCRIPT } from "@/lib/theme";
import { brandColors } from "@/lib/brand-colors";
import { fontVariableClasses } from "./fonts";

/**
 * Every HTML route renders per request so Next.js attaches the per-request CSP
 * nonce from Clerk's middleware to all framework, chunk, and inline scripts,
 * and server reads are never statically cached.
 */
export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: brandColors.lightAccent },
    { media: "(prefers-color-scheme: dark)", color: brandColors.darkAccent },
  ],
};

export const metadata: Metadata = {
  title: `${t("app.name")} — ${t("app.tagline")}`,
  description: t("app.metaDescription"),
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const requestHeaders = await headers();
  const nonce = extractNonceFromCsp(
    requestHeaders.get("content-security-policy")
  );

  return (
    <html
      lang="en"
      className={fontVariableClasses}
      suppressHydrationWarning
    >
      <head>
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }}
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
