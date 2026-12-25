"use client";

import { useState, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import { AgreementDetailView } from "@/components/agreements/AgreementDetailView";
import { AgreementsList } from "@/components/agreements/AgreementsList";
import { EmailPreviewWorkbench } from "@/components/email/EmailPreviewWorkbench";
import { AppShell } from "@/components/shell/AppShell";
import { SigningExperience } from "@/components/signing/SigningExperience";
import { DataProvider, type Agreement, type AgreementSigner, type Member, type Organization, type SigningRepository, type SigningSession } from "@/lib/data";
import { createRealDataStore } from "@/lib/data/real/store";

const member: Member = {
  id: "ola", name: "Ola Nowak", firstName: "Ola", initials: "ON", email: "ola@fernhill.example",
  emailVerified: true, orgId: "fernhill", savedSignatureStyle: null, savedSignaturePickedAt: null, addSelfAsSignerByDefault: true,
};
const organization: Organization = {
  id: member.orgId, name: "Fernhill Studio", initials: "FS", logoKind: "monogram", timezone: "Europe/Warsaw",
};
const invitedAt = "2026-12-25T08:53:00Z";
const openedAt = "2026-12-25T09:21:00Z";
const jonas: AgreementSigner = {
  id: "jonas", name: "Jonas Weber", email: "jonas@northwind.example", initials: "JW",
  colorSlot: 1, isOrgMember: false, status: "waiting", invitedAt,
};
const ana: AgreementSigner = {
  ...jonas, id: "ana", name: "Ana Costa", email: "ana@northwind.example", initials: "AC", colorSlot: 2,
};
const counts = { "needs-signature": 0, waiting: 3, completed: 0, drafts: 0, all: 3 };
const documentUrl = "/samples/website-redesign-fernhill.pdf";

function agreementFor(signers: AgreementSigner[]): Agreement {
  return {
    id: "redesign", code: "AGR-7K2M-94QX", orgId: member.orgId, title: "Website redesign agreement", status: "waiting",
    senderId: member.id, senderName: member.name, senderFirstName: member.firstName, senderEmail: member.email,
    document: { id: "redesign", fileName: "Website redesign agreement.pdf", pageCount: 2, fileSizeLabel: "142 KB" },
    signers, copyRecipients: [], fields: [], events: [], subject: "", message: "", createdAt: invitedAt, sentAt: invitedAt,
    expiresAt: "2027-01-24T08:53:00Z", reminderDays: 3, reminderState: { paused: false, pendingSignerIds: [] },
    evidence: {
      agreementId: "redesign", reference: "AGR-7K2M-94QX", title: "Website redesign agreement",
      organization, sender: member, createdAt: invitedAt, sentAt: invitedAt, completedAt: null,
      files: { original: { id: "redesign", fileName: "Website redesign agreement.pdf", pageCount: 2, fileSizeLabel: "142 KB",
        sha256: "ab".repeat(32) }, signed: null },
      copyRecipients: [], events: [],
      signers: signers.map((signer) => ({
        ...signer, sentAt: signer.invitedAt, identification: "email_link", ip: null, device: "Browser",
      })),
    },
  };
}

const openedAna = { ...ana, status: "opened" as const, openedAt };
const parallel = agreementFor([jonas, openedAna]);
const ordered = {
  ...parallel, id: "ordered", title: "Supplier update", signInOrder: true,
  signers: [{ ...ana, status: "signed" as const }, jonas, { ...ana, id: "luca", name: "Luca Rossi", invitedAt: undefined }],
};
const recent = {
  ...parallel, id: "recent", title: "Photography release",
  signers: [{ ...ana, name: "Lea Martin", invitedAt: "2026-12-26T08:53:00Z" }],
};
const completed = {
  ...parallel, status: "completed" as const, completedAt: "2026-12-26T10:24:00Z",
  signers: [jonas, ana].map((signer) => ({
    ...signer, status: "signed" as const, consentedAt: openedAt, signedAt: "2026-12-26T10:24:00Z",
  })),
};
const consent: SigningSession = {
  agreement: parallel, signer: jonas, organization, myFields: [], otherCommittedFields: [], restoredDraftFields: false,
};
const fields: SigningSession = {
  ...consent, signer: { ...jonas, consentedAt: openedAt },
  myFields: [
    { id: "company", signerId: jonas.id, type: "company", required: true,
      rect: { page: 1, x: 56, y: 120, width: 210, height: 24 } },
    { id: "job", signerId: jonas.id, type: "job_title", required: true,
      rect: { page: 2, x: 56, y: 250, width: 210, height: 24 } },
    { id: "signature", signerId: jonas.id, type: "signature", required: true,
      rect: { page: 2, x: 56, y: 185, width: 210, height: 46 } },
  ],
};
const saveFieldValue: SigningRepository["saveFieldValue"] = async (_, fieldId, value) => ({ fieldId, value });
const done: SigningSession = {
  ...consent, agreement: completed, signer: completed.signers[0], hasCertificate: true,
  downloadUrl: "/download/fixture",
};

const subscribe = () => () => undefined;
async function documentBytes() {
  return new Uint8Array(await (await fetch(documentUrl)).arrayBuffer());
}

export default function SigningReachFixture() {
  const ready = useSyncExternalStore(subscribe, () => true, () => false);
  const params = useSearchParams();
  const screen = params.get("screen");
  const signers = screen === "queued" ? [jonas, ana].map((signer) => ({ ...signer, invitedAt: undefined }))
    : screen === "internal" ? [{ ...jonas, isOrgMember: true, memberId: "colleague" }]
      : screen === "again" ? [{ ...jonas, lastReminderAt: "2026-12-26T08:53:00Z", lastManualReminderAt: "2026-12-26T08:53:00Z" }, openedAna]
        : screen === "post-send" ? [jonas, ana] : parallel.signers;
  const [detail] = useState(() => ({ agreement: agreementFor(signers), member, timezone: organization.timezone! }));
  const [store] = useState(() => {
    const base = createRealDataStore({ member, organization });
    return {
      ...base,
      agreements: {
        ...base.agreements, getAgreement: async () => detail.agreement, getViewCounts: async () => counts,
        getDocumentBytes: documentBytes,
      },
      signing: {
        ...base.signing, getDocumentBytes: documentBytes, recordOpened: async () => undefined,
        saveFieldValue, getTypingStyles: undefined,
        recordConsent: async () => ({ ...consent, signer: { ...jonas, consentedAt: openedAt } }),
        completeSigning: async () => done,
      },
    };
  });
  if (!ready) return null;
  if (screen === "email") return <EmailPreviewWorkbench />;
  return (
    <DataProvider store={store}>
      {screen === "list" ? (
        <AppShell activeView="waiting">
          <AgreementsList member={member} organization={organization} view="waiting" query="" counts={counts}
            onSelectView={() => undefined} onQueryChange={() => undefined} agreements={[parallel, ordered, recent]} />
        </AppShell>
      ) : screen === "consent" || screen === "done" || screen === "legacy" || screen === "fields" ? (
        <SigningExperience access={params.has("member") ? { kind: "member", agreementId: parallel.id } : { kind: "token", token: "fixture" }}
          initialSession={screen === "fields" ? fields : screen === "consent" ? consent : { ...done, hasCertificate: screen !== "legacy" }} />
      ) : <AgreementDetailView agreementId={detail.agreement.id} initial={detail} folders={[]} />}
    </DataProvider>
  );
}
