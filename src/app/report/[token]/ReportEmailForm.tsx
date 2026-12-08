"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/Button";
import { Banner } from "@/components/ui/Primitives";
import { t } from "@/i18n";
import { abuseReasons } from "@/lib/domain/abuse";
import { reportEmailAction } from "./actions";

export function ReportEmailForm({ token }: { token: string }) {
  const [result, action, pending] = useActionState(reportEmailAction.bind(null, token), {});
  if (result.sent) return <p role="status">{t("abuse.sent")}</p>;
  return <form className="hb-stack" action={action}>
    <div className="hb-field">
      <label htmlFor="reason">{t("abuse.reason")}</label>
      <select className="hb-input" name="reason" id="reason" required defaultValue="">
        <option value="" disabled>{t("abuse.choose")}</option>
        {abuseReasons.map((reason) => <option key={reason} value={reason}>{t(`abuse.${reason}`)}</option>)}
      </select>
    </div>
    {result.error && <Banner tone="bad">{result.error}</Banner>}
    <div><Button type="submit" variant="primary" disabled={pending}>{t("abuse.send")}</Button></div>
  </form>;
}
