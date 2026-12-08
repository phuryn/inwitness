import { SignIn } from "@clerk/nextjs";
import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthChrome } from "@/components/auth/AuthChrome";
import { t } from "@/i18n";
import { clerkAppearance } from "@/lib/auth/clerk-appearance";

export const metadata: Metadata = {
  title: `${t("signin.pageTitle")} — ${t("app.name")}`,
};

export default function SignInPage() {
  return (
    <AuthChrome heading={t("signin.heading")} subtitle={t("signin.subtitle")}>
      <Suspense fallback={null}>
        <SignIn
          routing="path"
          path="/sign-in"
          signUpUrl="/sign-up"
          fallbackRedirectUrl="/agreements"
          appearance={clerkAppearance}
        />
      </Suspense>
    </AuthChrome>
  );
}
