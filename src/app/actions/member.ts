"use server";

import { headers } from "next/headers";
import { z } from "zod";
import type { ActionResult } from "@/lib/actions/client";
import { t } from "@/i18n";
import { AuthzError } from "@/lib/auth/errors";
import { requireWorkspaceAccess } from "@/lib/auth/guards";
import { getMemberProfile, verifySession } from "@/lib/auth/session";
import type { Member, SignatureStyle } from "@/lib/data/types";
import { requireCurrentWorkspace, requireMutationOrigin } from "@/lib/data/real/request";
import { SIGNATURE_STYLES } from "@/lib/domain/signature-styles";
import { getSupabaseAdmin } from "@/lib/supabase/server";

const signatureStyleSchema = z.enum(SIGNATURE_STYLES);

export async function initializeTimezoneAction(workspace: string, timezone: string): Promise<string | null> {
  if (typeof timezone !== "string" || timezone.length > 100) return null;
  try {
    requireMutationOrigin(await headers());
    const zone = new Intl.DateTimeFormat("en", { timeZone: timezone }).resolvedOptions().timeZone;
    const session = await verifySession();
    if (session.kind !== "active" || session.workspaceId !== workspace) return null;
    requireWorkspaceAccess(workspace, session, "agreements:write");
    const { data, error } = await getSupabaseAdmin().rpc("initialize_workspace_timezone", {
      p_workspace_id: workspace, p_member_id: session.memberId, p_timezone: zone,
    });
    return error ? null : data;
  } catch {
    return null;
  }
}

export async function saveMemberSignatureStyleAction(
  workspace: string, style: SignatureStyle,
): Promise<ActionResult<Member>> {
  const parsed = signatureStyleSchema.safeParse(style);
  if (!parsed.success) {
    return { ok: false, error: t("auth.actionFailed") };
  }

  try {
    requireMutationOrigin(await headers());
    const session = await requireCurrentWorkspace(workspace, "agreements:write");

    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.rpc("save_member_signature_style", {
      p_workspace_id: session.workspaceId,
      p_clerk_user_id: session.clerkUserId,
      p_style: parsed.data,
    });
    if (error || !data) {
      return { ok: false, error: t("auth.actionFailed") };
    }

    const profile = await getMemberProfile(session);
    return { ok: true, data: {
      ...profile.member,
      savedSignatureStyle: data.saved_signature_style,
      savedSignaturePickedAt: data.saved_signature_picked_at,
    } };
  } catch (err) {
    if (err instanceof AuthzError) {
      return { ok: false, error: err.message };
    }
    return { ok: false, error: t("auth.actionFailed") };
  }
}
