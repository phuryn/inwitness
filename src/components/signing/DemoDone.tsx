"use client";

import { useEffect, useRef, useState } from "react";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Banner } from "@/components/ui/Primitives";
import { t } from "@/i18n";
import type { SigningSession } from "@/lib/data";
import { SignerFooter } from "./SignerFrame";

const demoFileName = "website-redesign-fernhill-demo-copy.pdf";

export function DemoDone({ session, source }: { session: SigningSession; source: Uint8Array | null }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [copy, setCopy] = useState<{ url: string } | "failed" | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => {
    let active = true;
    let pagePresent = true;
    let blob: Blob | undefined;
    let url: string | undefined;

    function releaseCopy() {
      pagePresent = false;
      if (url) URL.revokeObjectURL(url);
      url = undefined;
    }

    function makeCopyAvailable() {
      pagePresent = true;
      if (!blob || url) return;
      url = URL.createObjectURL(blob);
      setCopy({ url });
    }

    async function prepareCopy() {
      if (!source) throw new Error(t("demo.done.failed"));
      const { stampAgreementPdf } = await import("@/lib/pdf/stamp");
      const bytes = await stampAgreementPdf(source, {
        code: session.agreement.code,
        demo: true,
        fields: [...session.otherCommittedFields, ...session.myFields],
        signers: session.agreement.signers.map((signer) => ({
          ...signer,
          drawnAdoption: session.sampleCommittedDrawings?.[signer.id],
        })),
      });
      if (!active) return;
      blob = new Blob([new Uint8Array(bytes)], { type: "application/pdf" });
      if (pagePresent) makeCopyAvailable();
    }

    void prepareCopy().catch(() => { if (active) setCopy("failed"); });
    window.addEventListener("pagehide", releaseCopy);
    window.addEventListener("pageshow", makeCopyAvailable);
    return () => {
      active = false;
      releaseCopy();
      window.removeEventListener("pagehide", releaseCopy);
      window.removeEventListener("pageshow", makeCopyAvailable);
    };
  }, [attempt, session, source]);

  return <main className="hb-done">
    <span className="hb-sign-status-icon" aria-hidden="true"><Icon name="check" size="lg" /></span>
    <h1 className="hb-h1" ref={heading} tabIndex={-1}>{t("demo.done.title")}</h1>
    <p className="hb-sub">{t("demo.done.body")}</p>
    <div className="hb-done-downloads">
      {copy === "failed" ? <>
        <Banner tone="bad">{t("demo.done.failed")}</Banner>
        <Button variant="primary" block onClick={() => { setCopy(null); setAttempt(attempt + 1); }}>
          {t("demo.done.retry")}
        </Button>
      </> : copy ? (
        <ButtonLink variant="primary" block href={copy.url} download={demoFileName} target="_blank" rel="noopener">
          <Icon name="download" /><span>{t("demo.done.signed")}</span>
        </ButtonLink>
      ) : <p className="hb-meta" role="status">{t("demo.done.preparing")}</p>}
      <div className="hb-stack-sm">
        <p className="hb-meta">{t("demo.done.sealNote")}</p>
        <p className="hb-meta">{t("demo.done.emailNote")}</p>
      </div>
      <div>
        <a className="hb-link hb-tap-link" href="/samples/completed/website-redesign-fernhill-certificate.pdf" download>
          {t("demo.done.certificate")}
        </a>
      </div>
    </div>
    <ButtonLink href="/sign-up">{t("landing.hero.primaryCta")}</ButtonLink>
    <SignerFooter />
  </main>;
}
