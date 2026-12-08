"use client";

import { useId } from "react";
import { t } from "@/i18n";
import { defaultSigningSchedule, MAX_SCHEDULE_DAYS, signingScheduleSchema } from "@/lib/domain/agreement-schedule";

export type ScheduleFields = { deadline: string; reminders: string };
export const initialScheduleFields = {
  deadline: String(defaultSigningSchedule.deadlineDays),
  reminders: String(defaultSigningSchedule.reminderDays),
};

export function parseScheduleFields(fields: ScheduleFields, minimumDeadline = 1) {
  if (!/^\d+$/.test(fields.deadline) || !/^\d+$/.test(fields.reminders)) return null;
  const parsed = signingScheduleSchema.safeParse({ deadlineDays: Number(fields.deadline), reminderDays: Number(fields.reminders) });
  return parsed.success && parsed.data.deadlineDays >= minimumDeadline ? parsed.data : null;
}

export function SigningScheduleFields({ values, onChange, minimumDeadline = 1, disabled = false }: {
  values: ScheduleFields;
  onChange: (values: ScheduleFields) => void;
  minimumDeadline?: number;
  disabled?: boolean;
}) {
  const deadlineId = useId();
  const reminderId = useId();
  return (
    <div className="hb-stack-sm">
      <div className="hb-field">
        <label className="hb-label" htmlFor={deadlineId}>{t("schedule.deadlineDays")}</label>
        <input id={deadlineId} className="hb-input" type="number" inputMode="numeric"
          min={minimumDeadline} max={MAX_SCHEDULE_DAYS} required value={values.deadline} disabled={disabled}
          aria-describedby={deadlineId + "-help"}
          onChange={(event) => onChange({ ...values, deadline: event.target.value })} />
        <p className="hb-help" id={deadlineId + "-help"}>{t(minimumDeadline > 1 ? "schedule.invalidExtension" : "schedule.deadlineHelp")}</p>
      </div>
      <div className="hb-field">
        <label className="hb-label" htmlFor={reminderId}>{t("schedule.reminderDays")}</label>
        <input id={reminderId} className="hb-input" type="number" inputMode="numeric"
          min={0} max={MAX_SCHEDULE_DAYS} required value={values.reminders} disabled={disabled}
          aria-describedby={reminderId + "-help"}
          onChange={(event) => onChange({ ...values, reminders: event.target.value })} />
        <p className="hb-help" id={reminderId + "-help"}>{t("schedule.reminderHelp")}</p>
      </div>
    </div>
  );
}
