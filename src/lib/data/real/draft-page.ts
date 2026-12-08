import "server-only";

import { notFound } from "next/navigation";
import { AuthzError } from "@/lib/auth/errors";
import type { MemberPageContext } from "@/lib/auth/require-member";
import { visibleAgreementRow } from "./agreements";

export async function assertDraftPage(
  draft: string | string[] | undefined,
  ctx: Extract<MemberPageContext, { state: "ready" }>,
  permission: "agreements:write" | "agreements:send",
) {
  if (draft === undefined) return;
  if (typeof draft !== "string") notFound();
  try {
    const agreement = await visibleAgreementRow(draft, ctx.auth, permission);
    if (agreement.status !== "draft") notFound();
    return agreement;
  } catch (error) {
    if (error instanceof AuthzError && error.status === 404) notFound();
    throw error;
  }
}
