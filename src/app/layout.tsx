import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import "../../design/tokens.css";
import "../../design/kit.css";
import { t } from "@/i18n";
import { LikelySignedInProvider } from "@/components/shell/MemberHomeButton";
import { hasClerkSessionCookie } from "@/lib/auth/csp";
import { readThemeCookie } from "@/lib/theme";
import { brandColors } from "@/lib/brand-colors";
import { fontVariableClasses } from "./fonts";

/**
 * Every HTML route renders per request so Next.js attaches the per-request CSP
 * nonce from the proxy to all framework, chunk, and inline scripts,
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
  const requestCookies = (await cookies()).toString();
  const theme = readThemeCookie(requestCookies);
  const likelySignedIn = hasClerkSessionCookie(requestCookies);

  return (
    <html
      lang="en"
      className={fontVariableClasses}
      data-theme={theme ?? undefined}
      suppressHydrationWarning
    >
      <body>
        <LikelySignedInProvider likelySignedIn={likelySignedIn}>{children}</LikelySignedInProvider>
      </body>
    </html>
  );
}
