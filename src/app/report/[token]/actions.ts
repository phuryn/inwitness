"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { abuseReasons } from "@/lib/domain/abuse";
import { reportSigningEmail } from "@/lib/data/real/abuse";
import { requireMutationOrigin } from "@/lib/data/real/request";
import { t } from "@/i18n";

export async function reportEmailAction(token: string, _previous: { sent?: boolean; error?: string }, form: FormData):
  Promise<{ sent?: boolean; error?: string }> {
  const reason = z.enum(abuseReasons).safeParse(form.get("reason"));
  if (!reason.success) return { error: t("abuse.choose") };
  try {
    requireMutationOrigin(await headers());
    return await reportSigningEmail(token, reason.data) ? { sent: true } : { error: t("abuse.unavailable") };
  } catch {
    return { error: t("abuse.failed") };
  }
}
