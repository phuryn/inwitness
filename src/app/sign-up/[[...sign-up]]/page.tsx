import { SignUp } from "@clerk/nextjs";
import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthChrome } from "@/components/auth/AuthChrome";
import { t } from "@/i18n";
import { clerkAppearance } from "@/lib/auth/clerk-appearance";

export const metadata: Metadata = {
  title: `${t("signup.pageTitle")} — ${t("app.name")}`,
};

export default function SignUpPage() {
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
