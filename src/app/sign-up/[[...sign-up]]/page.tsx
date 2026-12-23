import { SignUp } from "@clerk/nextjs";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AuthChrome } from "@/components/auth/AuthChrome";
import { t } from "@/i18n";
import { clerkAppearance } from "@/lib/auth/clerk-appearance";
import { signupReturnPath, signupSource } from "@/lib/auth/signup-source";

export const metadata: Metadata = {
  title: `${t("signup.pageTitle")} — ${t("app.name")}`,
};

export default async function SignUpPage({ params, searchParams }: PageProps<"/sign-up/[[...sign-up]]">) {
  const [route, query] = await Promise.all([params, searchParams]);
  // Clerk carries redirect_url through verification and OAuth. Establish it on
  // the entry page only, leaving Clerk's own continuation and return URLs alone.
  if (!route["sign-up"]?.length) {
    const source = query.redirect_url === undefined
      ? signupSource(query.utm_source, (await headers()).get("referer")) : "direct";
    if (source !== "direct" || query.utm_source !== undefined) {
      const continuation = new URLSearchParams();
      for (const [key, value] of Object.entries(query)) {
        if (key === "utm_source" || value === undefined) continue;
        for (const item of [value].flat()) continuation.append(key, item);
      }
      if (query.redirect_url === undefined) continuation.set("redirect_url", signupReturnPath(source));
      redirect(`/sign-up?${continuation}`);
    }
  }
  return (
    <AuthChrome
      heading={t("signup.heading")}
      helpText={t("signup.orgHelp")}
    >
      <Suspense fallback={null}>
        <SignUp
          routing="path"
          path="/sign-up"
          signInUrl="/sign-in"
          fallbackRedirectUrl="/agreements"
          appearance={clerkAppearance}
        />
      </Suspense>
    </AuthChrome>
  );
}
