import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SigningClosedNotice } from "@/components/signing/SigningClosedNotice";
import { SigningTurnNotice } from "@/components/signing/SigningTurnNotice";
import { SigningExperience } from "@/components/signing/SigningExperience";
import { requireSigner } from "@/lib/auth/guards";
import { closedSigningNotice } from "@/lib/data/real/agreement-closure";
import { AgreementClosedError, AuthzError } from "@/lib/auth/errors";
import { t } from "@/i18n";
import { readSigning, SigningTurnError } from "@/lib/data/real/signing";

export const metadata: Metadata = {
  title: `${t("sign.pageTitle")} — ${t("app.name")}`,
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function SignAgreementPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  let session;
  try {
    session = await readSigning(await requireSigner(token));
  } catch (error) {
    if (error instanceof SigningTurnError) return <SigningTurnNotice {...error.details} />;
    if (error instanceof AgreementClosedError) return <SigningClosedNotice closure={await closedSigningNotice(error)} />;
    if (error instanceof AuthzError) notFound();
    throw error;
  }
  return <SigningExperience key={token} access={{ kind: "token", token }} initialSession={session} />;
}
