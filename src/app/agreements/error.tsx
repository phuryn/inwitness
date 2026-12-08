"use client";

import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { Banner, Card } from "@/components/ui/Primitives";
import { t } from "@/i18n";

export default function AgreementsErrorBoundary({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="hb-quiet">
      <main className="hb-quiet-mid">
        <Card className="hb-auth-card">
          <h1 className="hb-h1">{t("shell.nav.agreementsGroup")}</h1>
          <Banner tone="bad">{t("auth.actionFailed")}</Banner>
          <div className="hb-row">
            <Button variant="primary" onClick={() => reset()}>
              {t("common.open")}
            </Button>
            <Link href="/" className="hb-btn hb-btn-secondary">
              {t("common.backHome")}
            </Link>
          </div>
        </Card>
      </main>
    </div>
  );
}
