import "server-only";

import { getStoredMemberProfile } from "@/lib/auth/session";
import type { Member } from "@/lib/data/types";
import type { SignerRow } from "@/lib/supabase/types";
import { signerIdentityMemberId, type SignerIdentityRow } from "./signing-projection";

export async function legacySignerProfile(
  signer: Pick<SignerRow, "workspace_id"> & SignerIdentityRow,
  knownMember?: Member,
  freshClerkUser = false,
) {
  const id = signerIdentityMemberId(signer);
  if (!id) return undefined;
  if (id === knownMember?.id) return knownMember;
  return (await getStoredMemberProfile(signer.workspace_id, id, { freshClerkUser })).member;
}
