"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Card } from "@/components/ui/Primitives";
import { t } from "@/i18n";
import type { AgreementEvidence } from "@/lib/data/agreement-evidence";

function Fingerprint({ label, hash, expanded }: { label: string; hash: string; expanded?: boolean }) {
  const [feedback, setFeedback] = useState<"copied" | "failed" | null>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(hash);
      setFeedback("copied");
    } catch {
      setFeedback("failed");
    }
  }

  return (
    <details className="hb-details" open={expanded}>
      <summary>
        <span>
          {label}{" "}
          <span className="hb-mono hb-token">{t("evidence.fingerprintShort", { start: hash.slice(0, 4), end: hash.slice(-4) })}</span>
        </span>
        <Icon name="chevronDown" size="sm" />
      </summary>
      <div className="hb-details-body">
        <code className="hb-mono hb-hash">{hash}</code>
        <div className="hb-row">
          <Button aria-label={t("evidence.copyFingerprint", { label })} onClick={() => void copy()}>
            {t("evidence.copy")}
          </Button>
          <span role="status">{feedback && t(feedback === "copied" ? "evidence.copied" : "evidence.copyFailed")}</span>
        </div>
      </div>
    </details>
  );
}

export function AgreementFingerprints({ files }: { files: AgreementEvidence["files"] }) {
  const headingId = useId();
  return (
    <Card labelledBy={headingId}>
      <h2 className="hb-h2" id={headingId}>{t("evidence.fingerprints")}</h2>
      <div>
        <Fingerprint label={t("evidence.originalFingerprint")} hash={files.original.sha256} expanded />
        {files.signed && <Fingerprint label={t("evidence.signedFingerprint")} hash={files.signed.sha256} />}
      </div>
      <p className="hb-help">{t("evidence.fingerprintHint")}</p>
    </Card>
  );
}
