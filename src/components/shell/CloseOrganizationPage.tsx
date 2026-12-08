"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { closeOrganizationAction } from "@/app/actions/organization";
import { runClientAction } from "@/lib/actions/client";
import { Button } from "@/components/ui/Button";
import { Banner } from "@/components/ui/Primitives";
import { Icon } from "@/components/ui/Icon";
import { t } from "@/i18n";

export function CloseOrganizationPage({ workspace }: { workspace: string }) {
  const router = useRouter();
  const [started, setStarted] = useState(false);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "neutral" | "bad"; text: string }>();

  async function close() {
    if (!saved || busy) return;
    setBusy(true);
    setMessage(undefined);
    const result = await runClientAction(() => closeOrganizationAction(workspace, saved), t("auth.actionFailed"));
    if (!result.ok) {
      setMessage({ tone: "bad", text: result.error });
      setBusy(false);
      return;
    }
    setMessage({ tone: "neutral", text: t("erase.cleanupPending") });
    if (result.data) router.replace("/");
  }

  return <section className="hb-org-settings hb-stack">
    <div className="hb-stack-sm">
      <h2 className="hb-h2">{t("erase.closeOrganization")}</h2>
      <p className="hb-help">{t("erase.closeDescription")}</p>
    </div>
    <div>
      <a className="hb-btn hb-btn-primary" href={`/api/organization/export?workspace=${encodeURIComponent(workspace)}`}
        download onClick={() => setStarted(true)}><Icon name="download" />{t("erase.export")}</a>
    </div>
    <label className="hb-check">
      <input type="checkbox" checked={saved} disabled={!started || busy} onChange={(event) => setSaved(event.target.checked)} />
      <span>{t("erase.saved")}</span>
    </label>
    {message && <Banner tone={message.tone}>{message.text}</Banner>}
    <div><Button variant="danger" disabled={!saved || busy} onClick={() => void close()}>{t("erase.closeOrganization")}</Button></div>
  </section>;
}
