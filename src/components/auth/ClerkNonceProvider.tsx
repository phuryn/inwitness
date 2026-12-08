import { ClerkProvider } from "@clerk/nextjs";
import { headers } from "next/headers";
import type { ReactNode } from "react";
import { clerkAppearance } from "@/lib/auth/clerk-appearance";
import { extractNonceFromCsp } from "@/lib/auth/csp";

/**
 * The auth and member surfaces load Clerk's client. Passive public pages share
 * the same root HTML and nonce policy without creating Clerk browser storage.
 */
export async function ClerkNonceProvider({ children }: { children: ReactNode }) {
  const nonce = extractNonceFromCsp((await headers()).get("content-security-policy"));
  return (
    <ClerkProvider
      nonce={nonce}
      signInUrl="/sign-in"
      signUpUrl="/sign-up"
      signInFallbackRedirectUrl="/agreements"
      signUpFallbackRedirectUrl="/agreements"
      afterSignOutUrl="/"
      appearance={clerkAppearance}
    >
      {children}
    </ClerkProvider>
  );
}
