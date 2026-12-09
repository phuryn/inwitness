import { PublicPageSchema } from "@/components/shell/PublicPageSchema";
import { PublicShell } from "@/components/shell/PublicShell";
import { t } from "@/i18n";
import { publicPageMetadata } from "@/lib/public-metadata";
import { SignerJourneyDetails } from "../landing-content";

const path = "/for-signers";
const title = t("landing.nav.signers");

export const metadata = publicPageMetadata(path, `${title} · ${t("app.name")}`, t("landing.signer.identity"));

export default function ForSignersPage() {
  return <PublicShell>
    <PublicPageSchema path={path} name={title} />
    <article className="hb-stack">
      <h1 className="hb-h1">{title}</h1>
      <SignerJourneyDetails standalone />
    </article>
  </PublicShell>;
}
