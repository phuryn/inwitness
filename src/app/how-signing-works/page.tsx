import Link from "next/link";
import { Fragment } from "react";
import { PublicShell } from "@/components/shell/PublicShell";
import { PublicPageSchema } from "@/components/shell/PublicPageSchema";
import { t } from "@/i18n";
import { getServerEnv } from "@/lib/env";
import { guidePath, guides } from "@/lib/guides";
import { publicPageMetadata } from "@/lib/public-metadata";

const title = t("howSigningWorks.title");
const downloadGuide = guides.find((guide) => guide.title === "guides.download.title")!;

export const metadata = publicPageMetadata(
  "/how-signing-works", `${title} · ${t("app.name")}`, t("howSigningWorks.intro"),
);

export default function HowSigningWorksPage() {
  const fingerprint = getServerEnv().seal?.certificate.fingerprint256;
  return (
    <PublicShell>
      <PublicPageSchema path="/how-signing-works" name={title} />
      <article className="hb-prose">
        <h1 className="hb-h1">{title}</h1>
        <p>{t("howSigningWorks.intro")}</p>
        <h2>{t("proof.deliveryHeading")}</h2>
        <p>{t("proof.delivery")}</p>
        <p>{t("proof.simple")}</p>
        <h2>{t("proof.certificateHeading")}</h2>
        <p>{t("proof.certificateAbout")}</p>
        <h2>{t("proof.sealHeading")}</h2>
        <p>{t("proof.sealAbout")}</p>
        <p>{t("proof.acrobat")}</p>
        <p className="hb-stack-xs">
          <strong>{t("proof.sealFingerprint")}</strong>
          {fingerprint ? (
            <code className="hb-mono">
              {fingerprint.match(/(?:[A-F0-9]{2}:?){1,8}/g)?.map((group, index) => (
                <Fragment key={index}>{group}<wbr /></Fragment>
              ))}
            </code>
          ) : t("proof.fingerprintUnavailable")}
        </p>
        <h2>{t("proof.checkHeading")}</h2>
        <p>{t("proof.checkAbout")}</p>
        <p><Link className="hb-link" href={guidePath(downloadGuide.slug)}>{t("howSigningWorks.downloadGuide")}</Link></p>
        <dl className="hb-stack-sm">
          <div className="hb-stack-xs"><dt>{t("proof.windows")}</dt><dd><code>certutil -hashfile file.pdf SHA256</code></dd></div>
          <div className="hb-stack-xs"><dt>{t("proof.macLinux")}</dt><dd><code>shasum -a 256 file.pdf</code></dd></div>
        </dl>
      </article>
    </PublicShell>
  );
}
