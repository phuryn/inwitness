import { render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import SignAgreementPage from "@/app/sign/[token]/page";
import { registerResourceLookups } from "@/lib/auth/guards";
import { generateSignerToken } from "@/lib/auth/signer-token";
import { agreementClosedError, closedSigningNotice } from "@/lib/data/real/agreement-closure";
import type { AgreementRow } from "@/lib/supabase/types";

const profile = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/session", () => ({ getStoredMemberProfile: profile }));
vi.mock("@/components/signing/SigningExperience", () => ({ SigningExperience: () => null }));

it("keeps a member's expiry notice if the sender profile is unavailable", async () => {
  const error = agreementClosedError({
    workspace_id: "workspace", sender_id: "sender", title: "Contract", status: "expired",
    expires_at: "2026-01-02T11:00:00Z",
  } as AgreementRow, "UTC");
  profile.mockRejectedValueOnce(new Error("Unavailable"));
  expect(await closedSigningNotice(error!)).toEqual({
    status: "expired", title: "Contract", expiredAt: "2026-01-02T11:00:00Z", timeZone: "UTC",
  });
  expect(profile).toHaveBeenCalledWith("workspace", "sender");
});

it.each(["Workspace", "Alex Sender"])("shows the sender on a closed personal link for %s", async (name) => {
  registerResourceLookups({ signerToken: async () => ({
    signerId: "signer", agreementId: "agreement", workspaceId: "workspace", agreementStatus: "voided",
    agreement: { workspace_id: "workspace", sender_id: "sender", title: "Contract", status: "voided" } as AgreementRow,
  }) });
  profile.mockResolvedValue({ member: { name: "Alex Sender", email: "private@example.test" },
    organization: { name, logoKind: "monogram" } });
  const notice = await SignAgreementPage({ params: Promise.resolve({ token: generateSignerToken() }) });
  render(notice);
  const header = within(screen.getByRole("banner"));
  expect(header.getByText("Contract")).toBeVisible();
  expect(header.getByText(name === "Workspace" ? "From Alex Sender, Workspace" : "From Alex Sender")).toBeVisible();
  expect(profile).toHaveBeenCalledWith("workspace", "sender");
  expect(JSON.stringify(notice.props)).not.toContain("private@example.test");
});
