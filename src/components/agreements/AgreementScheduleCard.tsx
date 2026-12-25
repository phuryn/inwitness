"use client";

import { useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Card, CardHead } from "@/components/ui/Primitives";
import { Icon } from "@/components/ui/Icon";
import { formatDateTime, formatShortDateTime, joinNames, t } from "@/i18n";
import type { Agreement } from "@/lib/data";
import { defaultSigningSchedule, nextAutomaticReminder, type SigningSchedule } from "@/lib/domain/agreement-schedule";
import { parseScheduleFields, SigningScheduleFields } from "./SigningScheduleFields";

export function AgreementScheduleCard({ agreement, timeZone, now, onSave }: {
  agreement: Agreement;
  timeZone: string;
  now: number;
  onSave?: (input: SigningSchedule) => Promise<unknown>;
}) {
  const heading = useId();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const minimum = agreement.deadlineDays ?? defaultSigningSchedule.deadlineDays;
  const reminderDays = agreement.reminderDays ?? defaultSigningSchedule.reminderDays;
  const [fields, setFields] = useState({ deadline: String(minimum), reminders: String(reminderDays) });
  const schedule = parseScheduleFields(fields, minimum);
  const next = nextAutomaticReminder(agreement, now);
  const nextLabel = next && t(next.names.length ? "schedule.nextReminderFor" : "schedule.nextReminder", {
    dateTime: formatShortDateTime(next.at, timeZone, false), names: joinNames(next.names),
  });

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!onSave || !schedule || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSave(schedule);
      setEditing(false);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : t("auth.actionFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card labelledBy={heading}>
      <CardHead><h2 className="hb-h2" id={heading}>{t("schedule.heading")}</h2></CardHead>
      {agreement.expiresAt && (
        <dl className="hb-kv">
          <dt>{t("schedule.deadlineDate")}</dt>
          <dd><time dateTime={agreement.expiresAt}>{formatDateTime(agreement.expiresAt, timeZone)}</time></dd>
        </dl>
      )}
      {!editing && <>
        {agreement.status === "waiting" && <p className="hb-meta">
          {reminderDays === 0 ? t("schedule.remindersOff") : reminderDays === 1 ? t("schedule.remindersDaily")
            : t("schedule.remindersEvery", { days: reminderDays })}
          {nextLabel && <>. {nextLabel}</>}
        </p>}
        {onSave && <div className="hb-row"><Button onClick={() => {
          setFields({ deadline: String(minimum), reminders: String(reminderDays) });
          setError(null);
          setEditing(true);
        }}><Icon name="pen" />{t("schedule.edit")}</Button></div>}
      </>}
      {editing && onSave && <form className="hb-stack-sm" onSubmit={save}>
        <SigningScheduleFields values={fields} onChange={setFields} minimumDeadline={minimum} disabled={busy} />
        {error && <p className="hb-error" role="alert">{error}</p>}
        <div className="hb-row">
          <Button onClick={() => setEditing(false)} disabled={busy}>{t("common.cancel")}</Button>
          <Button type="submit" variant="primary" disabled={busy || !schedule}>{t("schedule.save")}</Button>
        </div>
      </form>}
    </Card>
  );
}
