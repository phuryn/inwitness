import { describe, expect, it } from "vitest";
import { createSampleDataStore } from "@/lib/data/sample/store";
import type { AgreementField, AgreementSigner, CopyRecipient } from "@/lib/data";
import {
  checkRequiredSignatureFields,
  isAgreementVisibleToMember,
  isOnlySelfSigning,
  summarizeAgreementState,
  validateCopyRecipient,
} from "@/lib/domain/rules";

const signerSofia: AgreementSigner = {
  id: "s-sofia",
  name: "Sofia Lindqvist",
  email: "sofia.lindqvist@nordhavn.example",
  initials: "SL",
  colorSlot: 1,
  isOrgMember: false,
  status: "waiting",
};

const signerTomasz: AgreementSigner = {
  id: "s-tomasz",
  name: "Tomasz Kowalczyk",
  email: "tomasz@brightline.example",
  initials: "TK",
  colorSlot: 2,
  isOrgMember: true,
  status: "waiting",
};

const signerJulia: AgreementSigner = {
  id: "s-julia",
  name: "Julia Wrona",
  email: "julia@wronadesign.example",
  initials: "JW",
  colorSlot: 1,
  isOrgMember: true,
  status: "waiting",
};

describe("Phase 1 domain rules", () => {
  it("blocks Next in the field editor while any signer has no required signature field (finding 1)", () => {
    const fieldsOnlySofia: AgreementField[] = [
      {
        id: "f1",
        type: "signature",
        signerId: signerSofia.id,
        required: true,
        rect: { page: 1, x: 56, y: 180, width: 200, height: 48 },
      },
      {
        id: "f2",
        type: "full_name",
        signerId: signerTomasz.id,
        required: true,
        rect: { page: 1, x: 320, y: 140, width: 200, height: 32 },
      },
    ];

    const blocked = checkRequiredSignatureFields({
      signers: [signerSofia, signerTomasz],
      fields: fieldsOnlySofia,
    });
    expect(blocked.canProceed).toBe(false);
    expect(blocked.missingSigners.map((s) => s.id)).toEqual([signerTomasz.id]);

    // A signature field with required: false must NOT satisfy the required-signature gate.
    const optionalSignature = checkRequiredSignatureFields({
      signers: [signerSofia, signerTomasz],
      fields: [
        ...fieldsOnlySofia,
        {
          id: "f3-optional",
          type: "signature",
          signerId: signerTomasz.id,
          required: false,
          rect: { page: 1, x: 320, y: 180, width: 200, height: 48 },
        },
      ],
    });
    expect(optionalSignature.canProceed).toBe(false);
    expect(optionalSignature.missingSigners.map((s) => s.id)).toEqual([
      signerTomasz.id,
    ]);

    const ready = checkRequiredSignatureFields({
      signers: [signerSofia, signerTomasz],
      fields: [
        ...fieldsOnlySofia,
        {
          id: "f3",
          type: "signature",
          signerId: signerTomasz.id,
          required: true,
          rect: { page: 1, x: 320, y: 180, width: 200, height: 48 },
        },
      ],
    });
    expect(ready.canProceed).toBe(true);
    expect(ready.missingSigners).toEqual([]);
  });

  it("identifies when the sender is the only signer (Sign now instead of Send)", () => {
    expect(isOnlySelfSigning([signerJulia], "julia@wronadesign.example")).toBe(
      true
    );
    expect(
      isOnlySelfSigning([signerJulia], "  JULIA@WRONADESIGN.EXAMPLE ")
    ).toBe(true);
    expect(
      isOnlySelfSigning([signerJulia, signerSofia], "julia@wronadesign.example")
    ).toBe(false);
    expect(isOnlySelfSigning([signerSofia], "julia@wronadesign.example")).toBe(
      false
    );
    expect(isOnlySelfSigning([], "julia@wronadesign.example")).toBe(false);
  });

  it("refuses copy recipients that duplicate a signer or another copy recipient", () => {
    const copies: CopyRecipient[] = [
      {
        id: "c1",
        name: "Piotr Nowicki",
        email: "piotr@nowicki-ksiegowosc.example",
        initials: "PN",
      },
    ];

    const dupSigner = validateCopyRecipient(
      "SOFIA.LINDQVIST@nordhavn.example",
      [signerSofia, signerTomasz],
      copies
    );
    expect(dupSigner.ok).toBe(false);
    if (!dupSigner.ok && dupSigner.reason === "duplicate_signer") {
      expect(dupSigner.signer.name).toBe("Sofia Lindqvist");
    } else {
      throw new Error("Expected duplicate_signer");
    }

    expect(
      validateCopyRecipient(
        "piotr@nowicki-ksiegowosc.example",
        [signerSofia],
        copies
      )
    ).toEqual({ ok: false, reason: "duplicate_copy" });

    expect(
      validateCopyRecipient("not-an-email", [signerSofia], copies)
    ).toEqual({ ok: false, reason: "invalid_email" });

    expect(
      validateCopyRecipient("legal@nordhavn.example", [signerSofia], copies)
    ).toEqual({ ok: true });
  });

  it("enforces organization isolation and member visibility in the sample store", async () => {
    const store = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: false,
    });

    const { member, organization } = await store.member.getCurrentMember();
    const all = await store.agreements.listAgreements({ view: "all" });
    const counts = await store.agreements.getViewCounts();

    expect(all.length).toBe(counts.all);
    expect(counts["needs-signature"]).toBeGreaterThan(0);
    expect(counts.waiting).toBeGreaterThan(0);
    expect(counts.completed).toBeGreaterThan(0);

    for (const agreement of all) {
      expect(
        isAgreementVisibleToMember(agreement, organization.id, member.email)
      ).toBe(true);
      expect(
        isAgreementVisibleToMember(agreement, "org-other", member.email)
      ).toBe(false);
      const summary = summarizeAgreementState(agreement, member.email);
      expect(["needs-signature", "waiting", "completed"]).toContain(
        summary.bucket
      );
    }

    // Switch to Julia's first-run workspace: 0 agreements, isolated from Brightline
    await store.member.switchSampleWorkspace?.("first-run");
    const firstRunCounts = await store.agreements.getViewCounts();
    expect(firstRunCounts.all).toBe(0);
    expect(await store.agreements.getAgreement(all[0].id)).toBeNull();
  });

  it("enforces repository invariants: signature always required, consent & required fields before Finish, invalid state transitions refused, and idempotent send/finish (finding 1)", async () => {
    const store = createSampleDataStore({
      initialWorkspace: "first-run",
      persist: false,
    });

    const draft = await store.agreements.createDraft({
      title: "Invariant Check Contract",
      selfOnly: true,
    });

    // Cannot send before a signature field exists
    await expect(store.agreements.sendAgreement(draft.id)).rejects.toThrow(
      /signature field/i
    );

    // updateDraft forces required: true on signature fields even if caller passes required: false
    const updated = await store.agreements.updateDraft(draft.id, {
      fields: [
        {
          id: "fld-sig",
          type: "signature",
          signerId: draft.signers[0].id,
          required: false,
          rect: { page: 2, x: 56, y: 185, width: 210, height: 46 },
        },
        {
          id: "fld-title",
          type: "job_title",
          signerId: draft.signers[0].id,
          required: true,
          rect: { page: 2, x: 56, y: 110, width: 210, height: 28 },
        },
      ],
    });
    expect(updated.fields.find((f) => f.id === "fld-sig")?.required).toBe(true);

    // sendAgreement transitions draft -> waiting and is idempotent on repeat calls
    const sentOnce = await store.agreements.sendAgreement(draft.id);
    const sentTwice = await store.agreements.sendAgreement(draft.id);
    expect(sentOnce.status).toBe("waiting");
    expect(sentTwice.status).toBe("waiting");
    expect(sentTwice.events.filter((e) => e.kind === "sent")).toHaveLength(1);

    const access = { kind: "member" as const, agreementId: draft.id };

    // Refuses Finish without consent
    await expect(store.signing.completeSigning(access)).rejects.toThrow(
      /consent/i
    );

    // Refuses saving field values without consent
    await expect(
      store.signing.saveFieldValue(access, "fld-title", "Director")
    ).rejects.toThrow(/consent/i);

    await store.signing.recordConsent(access);

    // Refuses Finish without signature adoption (round 2 finding 4)
    await expect(store.signing.completeSigning(access)).rejects.toThrow(
      /adopt your signature/i
    );

    await store.signing.adoptSignature(access, "script");
    // Still missing required job_title
    await expect(store.signing.completeSigning(access)).rejects.toThrow(
      /required fields/i
    );

    await store.signing.saveFieldValue(access, "fld-title", "Director");
    const finishedOnce = await store.signing.completeSigning(access);
    expect(finishedOnce.signer.status).toBe("signed");
    expect(finishedOnce.agreement.status).toBe("completed");

    // completeSigning is idempotent when called again
    const finishedTwice = await store.signing.completeSigning(access);
    expect(finishedTwice.signer.signedAt).toBe(finishedOnce.signer.signedAt);
    const completedAgreement = await store.agreements.getAgreement(draft.id);
    expect(
      completedAgreement?.events.filter((e) => e.kind === "signed")
    ).toHaveLength(1);

    // Refuses re-sending an already completed agreement (no moving completed back to waiting)
    await expect(store.agreements.sendAgreement(draft.id)).rejects.toThrow(
      /completed/i
    );
    expect((await store.agreements.getAgreement(draft.id))?.status).toBe(
      "completed"
    );
  });

  it("scopes SigningSession to the signer without peer tokens/emails and signs member agreements via identity (finding 2)", async () => {
    const store = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: false,
    });

    // Member agreement records carry ZERO raw bearer tokens
    const memberAgreement = await store.agreements.getAgreement("agr-nordhavn");
    expect(memberAgreement).not.toBeNull();
    expect(JSON.stringify(memberAgreement)).not.toContain("tok-nordhavn");
    for (const s of memberAgreement!.signers) {
      expect("token" in s).toBe(false);
    }

    // Signer session for Sofia exposes zero peer tokens, zero peer emails, zero audit events
    const sofiaLookup = await store.signing.getSession({
      kind: "token",
      token: "tok-nordhavn-sofia",
    });
    expect(sofiaLookup.state).toBe("active");
    if (sofiaLookup.state !== "active") {
      throw new Error("Expected active signing session");
    }
    const sofiaSession = sofiaLookup.session;
    const serialized = JSON.stringify(sofiaSession);
    expect(serialized).not.toContain("tok-nordhavn");
    expect(serialized).not.toContain("tomasz@brightline.example");
    expect(serialized).not.toContain("piotr@nowicki-ksiegowosc.example");
    expect(serialized).not.toContain("198.51.100.7");
    expect("events" in sofiaSession.agreement).toBe(false);
    expect(
      sofiaSession.myFields.every((f) => f.signerId === sofiaSession.signer.id)
    ).toBe(true);

    // Member identity signing: Agnieszka can sign agr-nda-fernhill via identity (no token)
    const memberLookup = await store.signing.getSession({
      kind: "member",
      agreementId: "agr-nda-fernhill",
    });
    expect(memberLookup.state).toBe("active");
    if (memberLookup.state !== "active") {
      throw new Error("Expected active member signing session");
    }
    expect(memberLookup.session.signer.email).toBe(
      "agnieszka@brightline.example"
    );

    // Agnieszka is NOT a signer on agr-nordhavn (only sender), so identity access is denied
    expect(
      await store.signing.getSession({
        kind: "member",
        agreementId: "agr-nordhavn",
      })
    ).toEqual({ state: "not-found" });

    // Switching to Julia's workspace denies access to Brightline's agr-nda-fernhill
    await store.member.switchSampleWorkspace?.("first-run");
    expect(
      await store.signing.getSession({
        kind: "member",
        agreementId: "agr-nda-fernhill",
      })
    ).toEqual({ state: "not-found" });
  });

  it("auto-fills full_name and email from sender details and refuses signer edits in SigningRepository (finding 7)", async () => {
    const store = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: false,
    });

    const draft = await store.agreements.createDraft({
      title: "Identity Lock Contract",
    });
    const signer = draft.signers[0];
    await store.agreements.updateDraft(draft.id, {
      fields: [
        {
          id: "fld-sig",
          type: "signature",
          signerId: signer.id,
          required: true,
          rect: { page: 2, x: 56, y: 185, width: 210, height: 46 },
        },
        {
          id: "fld-name",
          type: "full_name",
          signerId: signer.id,
          required: true,
          rect: { page: 2, x: 56, y: 248, width: 210, height: 30 },
        },
        {
          id: "fld-email",
          type: "email",
          signerId: signer.id,
          required: true,
          rect: { page: 2, x: 56, y: 140, width: 210, height: 30 },
        },
      ],
    });
    await store.agreements.sendAgreement(draft.id);

    const access = { kind: "member" as const, agreementId: draft.id };
    const session = await store.signing.recordConsent(access);

    // Auto-filled from sender-entered details
    expect(session.myFields.find((f) => f.id === "fld-name")?.value).toBe(
      "Agnieszka Marciniak"
    );
    expect(session.myFields.find((f) => f.id === "fld-email")?.value).toBe(
      "agnieszka@brightline.example"
    );

    // Repository refuses any attempt to change full_name or email
    await expect(
      store.signing.saveFieldValue(access, "fld-name", "Different Name")
    ).rejects.toThrow(/cannot be changed/i);
    await expect(
      store.signing.saveFieldValue(access, "fld-email", "other@example.com")
    ).rejects.toThrow(/cannot be changed/i);
  });

  it("preserves both signatures when two signers finish concurrently in separate tabs (round 2 finding 1)", async () => {
    window.localStorage.clear();

    const tabA = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: true,
    });
    const tabB = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: true,
    });

    try {
      const sampleDoc = await tabA.agreements.createSampleDocument!("fernhill");
      const draft = await tabA.agreements.createDraft({
        title: "Two-Tab Concurrent Signing",
        documentId: sampleDoc.id,
      });
      await tabA.agreements.updateDraft(draft.id, {
        signers: [
          {
            id: draft.signers[0].id,
            name: draft.signers[0].name,
            email: draft.signers[0].email,
            initials: draft.signers[0].initials,
            colorSlot: 1,
            isOrgMember: true,
          },
          {
            id: "sig-tab-sofia",
            name: "Sofia Lindqvist",
            email: "sofia.lindqvist@nordhavn.example",
            initials: "SL",
            colorSlot: 2,
            isOrgMember: false,
          },
        ],
        fields: [
          {
            id: "fld-tab-ag-sig",
            type: "signature",
            signerId: draft.signers[0].id,
            required: true,
            rect: { page: 2, x: 56, y: 185, width: 200, height: 46 },
          },
          {
            id: "fld-tab-sl-sig",
            type: "signature",
            signerId: "sig-tab-sofia",
            required: true,
            rect: { page: 2, x: 320, y: 185, width: 200, height: 46 },
          },
        ],
      });
      const sent = await tabA.agreements.sendAgreement(draft.id);
      const sofiaToken = await tabA.agreements.getSamplePreviewToken!(
        sent.id,
        "sig-tab-sofia"
      );
      expect(sofiaToken).toBeTruthy();

      const agnieszkaAccess = {
        kind: "member" as const,
        agreementId: sent.id,
      };
      const sofiaAccess = {
        kind: "token" as const,
        token: sofiaToken!,
      };

      // Both tabs open their sessions BEFORE either signer finishes (stale tab snapshots).
      const agInitial = await tabA.signing.getSession(agnieszkaAccess);
      const slInitial = await tabB.signing.getSession(sofiaAccess);
      expect(agInitial.state).toBe("active");
      expect(slInitial.state).toBe("active");

      // Tab A finishes Agnieszka first.
      await tabA.signing.recordConsent(agnieszkaAccess);
      await tabA.signing.adoptSignature(agnieszkaAccess, "script");
      const agDone = await tabA.signing.completeSigning(agnieszkaAccess);
      expect(agDone.signer.status).toBe("signed");
      expect(agDone.agreement.status).toBe("waiting");

      // Tab B (which opened before Agnieszka signed) finishes Sofia second.
      await tabB.signing.recordConsent(sofiaAccess);
      await tabB.signing.adoptSignature(sofiaAccess, "serif");
      const slDone = await tabB.signing.completeSigning(sofiaAccess);
      expect(slDone.signer.status).toBe("signed");
      expect(slDone.agreement.status).toBe("completed");

      // A fresh third tab must see BOTH signatures intact and the agreement completed.
      const tabC = createSampleDataStore({
        initialWorkspace: "brightline",
        persist: true,
      });
      const finalAgreement = await tabC.agreements.getAgreement(sent.id);
      expect(finalAgreement?.status).toBe("completed");
      expect(finalAgreement?.signers.every((s) => s.status === "signed")).toBe(
        true
      );
      expect(
        finalAgreement?.fields.find((f) => f.id === "fld-tab-ag-sig")?.value
      ).toBe("Agnieszka Marciniak");
      expect(
        finalAgreement?.fields.find((f) => f.id === "fld-tab-sl-sig")?.value
      ).toBe("Sofia Lindqvist");
      expect(
        finalAgreement?.events.filter((e) => e.kind === "signed")
      ).toHaveLength(2);
      expect(
        finalAgreement?.events.filter((e) => e.kind === "completed")
      ).toHaveLength(1);
    } finally {
      await tabA.agreements.resetSampleData?.();
      window.localStorage.clear();
    }
  });

  it("owns documents by organization and refuses cross-workspace reads or attachments (round 2 finding 3)", async () => {
    const store = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: false,
    });

    // Brightline sample documents carry an org-owned id and zero raw pdfUrl property.
    const brightlineAgreement =
      await store.agreements.getAgreement("agr-nordhavn");
    expect(brightlineAgreement).not.toBeNull();
    expect(brightlineAgreement!.document.id).toBeTruthy();
    expect("pdfUrl" in brightlineAgreement!.document).toBe(false);

    // Brightline creates a sample contract owned by org-brightline.
    const brightlineDoc =
      await store.agreements.createSampleDocument!("fernhill");
    const brightlineBytes = await store.agreements.getDocumentBytes(
      brightlineDoc.id
    );
    expect(brightlineBytes).not.toBeNull();
    expect(brightlineBytes!.byteLength).toBeGreaterThan(100);

    // Switch to Julia's workspace: Brightline's document cannot be read or attached.
    await store.member.switchSampleWorkspace?.("first-run");
    expect(await store.agreements.getDocumentBytes(brightlineDoc.id)).toBeNull();
    expect(
      await store.agreements.getDocumentBytes(brightlineAgreement!.document.id)
    ).toBeNull();

    await expect(
      store.agreements.createDraft({
        title: "Cross-workspace create",
        documentId: brightlineDoc.id,
      })
    ).rejects.toThrow(/workspace|organization|not found/i);

    const juliaDraft = await store.agreements.createDraft({
      title: "Julia's own draft",
    });
    await expect(
      store.agreements.updateDraft(juliaDraft.id, {
        documentId: brightlineDoc.id,
      })
    ).rejects.toThrow(/workspace|organization|not found/i);

    // Julia's own sample contract works in Julia's workspace, not in Brightline's.
    const juliaDoc = await store.agreements.createSampleDocument!("nordhavn");
    const juliaBytes = await store.agreements.getDocumentBytes(juliaDoc.id);
    expect(juliaBytes).not.toBeNull();

    await store.member.switchSampleWorkspace?.("brightline");
    expect(await store.agreements.getDocumentBytes(juliaDoc.id)).toBeNull();
    await expect(
      store.agreements.createDraft({
        title: "Reverse cross-workspace",
        documentId: juliaDoc.id,
      })
    ).rejects.toThrow(/workspace|organization|not found/i);
  });

  it("strips signer values from drafts and refuses completion without the signer's own adoption (round 2 finding 4)", async () => {
    const store = createSampleDataStore({
      initialWorkspace: "first-run",
      persist: false,
    });

    const draft = await store.agreements.createDraft({
      title: "Draft Value Stripping Proof",
      selfOnly: true,
    });
    const signer = draft.signers[0];

    // Attempt to smuggle filled values and signed signer metadata through updateDraft.
    const forgedUpdate = {
      signers: [
        {
          id: signer.id,
          name: signer.name,
          email: signer.email,
          initials: signer.initials,
          colorSlot: 1 as const,
          isOrgMember: true,
          status: "signed",
          adoptedStyle: "script",
          consentedAt: "2026-12-01T00:00:00Z",
          signedAt: "2026-12-01T00:01:00Z",
        },
      ],
      fields: [
        {
          id: "fld-smuggled-sig",
          type: "signature" as const,
          signerId: signer.id,
          required: true,
          rect: { page: 2, x: 56, y: 185, width: 200, height: 46 },
          value: "Forged Signature",
          filledAt: "2026-12-01T00:01:00Z",
        },
        {
          id: "fld-smuggled-text",
          type: "job_title" as const,
          signerId: signer.id,
          required: true,
          rect: { page: 2, x: 56, y: 110, width: 200, height: 28 },
          value: "Forged Director",
          filledAt: "2026-12-01T00:01:00Z",
        },
      ],
    };

    const updated = await store.agreements.updateDraft(
      draft.id,
      forgedUpdate as Parameters<typeof store.agreements.updateDraft>[1]
    );

    // Draft holds field definitions and unsigned signer definitions only.
    expect(updated.signers[0].status).toBe("waiting");
    expect(updated.signers[0].adoptedStyle).toBeUndefined();
    expect(updated.signers[0].consentedAt).toBeUndefined();
    expect(updated.signers[0].signedAt).toBeUndefined();
    expect(
      updated.fields.find((f) => f.id === "fld-smuggled-sig")?.value
    ).toBeUndefined();
    expect(
      updated.fields.find((f) => f.id === "fld-smuggled-text")?.value
    ).toBeUndefined();

    await store.agreements.sendAgreement(draft.id);
    const access = { kind: "member" as const, agreementId: draft.id };
    const session = await store.signing.recordConsent(access);

    // After consent, neither smuggled value exists in the signing session.
    expect(
      session.myFields.find((f) => f.id === "fld-smuggled-sig")?.value
    ).toBeUndefined();
    expect(
      session.myFields.find((f) => f.id === "fld-smuggled-text")?.value
    ).toBeUndefined();

    // Filling text without calling adoptSignature still refuses completion.
    await store.signing.saveFieldValue(access, "fld-smuggled-text", "Founder");
    await expect(store.signing.completeSigning(access)).rejects.toThrow(
      /adopt your signature/i
    );

    // Once the signer adopts their own signature, completion succeeds with that style.
    await store.signing.adoptSignature(access, "print");
    const done = await store.signing.completeSigning(access);
    expect(done.signer.adoptedStyle).toBe("print");
    expect(done.agreement.status).toBe("completed");
  });

  it("generates 128-bit random bearer tokens and locks completed tokens out of document and mutations (round 2 finding 5)", async () => {
    const store = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: false,
    });

    const draft = await store.agreements.createDraft({
      title: "Random Bearer Token Check",
    });
    await store.agreements.updateDraft(draft.id, {
      signers: [
        {
          id: "sig-rnd-1",
          name: "Elena Novak",
          email: "elena@northwind.example",
          initials: "EN",
          colorSlot: 1,
          isOrgMember: false,
        },
        {
          id: "sig-rnd-2",
          name: "Marek Kowalski",
          email: "marek@fernhill.example",
          initials: "MK",
          colorSlot: 2,
          isOrgMember: false,
        },
      ],
      fields: [
        {
          id: "fld-rnd-1",
          type: "signature",
          signerId: "sig-rnd-1",
          required: true,
          rect: { page: 2, x: 56, y: 185, width: 200, height: 46 },
        },
        {
          id: "fld-rnd-2",
          type: "signature",
          signerId: "sig-rnd-2",
          required: true,
          rect: { page: 2, x: 320, y: 185, width: 200, height: 46 },
        },
      ],
    });
    const sent = await store.agreements.sendAgreement(draft.id);

    const token1 = await store.agreements.getSamplePreviewToken!(
      sent.id,
      "sig-rnd-1"
    );
    const token2 = await store.agreements.getSamplePreviewToken!(
      sent.id,
      "sig-rnd-2"
    );

    // 128 random bits -> 22 base64url chars, independent of agreementId and signerId.
    expect(token1).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(token2).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(token1).not.toBe(token2);
    expect(token1).not.toContain(sent.id);
    expect(token1).not.toContain("sig-rnd-1");
    expect(token2).not.toContain(sent.id);
    expect(token2).not.toContain("sig-rnd-2");

    // Both signers complete the agreement.
    const access1 = { kind: "token" as const, token: token1! };
    const access2 = { kind: "token" as const, token: token2! };

    await store.signing.recordConsent(access1);
    await store.signing.adoptSignature(access1, "script");
    await store.signing.completeSigning(access1);

    await store.signing.recordConsent(access2);
    await store.signing.adoptSignature(access2, "serif");
    const completed = await store.signing.completeSigning(access2);
    expect(completed.agreement.status).toBe("completed");

    // Every bearer token entry point now rejects access to the document and mutations.
    const lookup1 = await store.signing.getSession(access1);
    const lookup2 = await store.signing.getSession(access2);
    expect(lookup1.state).toBe("completed");
    expect(lookup2.state).toBe("completed");
    expect("session" in lookup1).toBe(false);
    expect(JSON.stringify(lookup1)).not.toContain(sent.document.id);

    expect(await store.signing.getDocumentBytes(access1)).toBeNull();
    expect(await store.signing.getDocumentBytes(access2)).toBeNull();

    await expect(store.signing.recordConsent(access1)).rejects.toThrow(
      /complete/i
    );
    await expect(
      store.signing.saveFieldValue(access1, "fld-rnd-1", "x")
    ).rejects.toThrow(/complete/i);
    await expect(
      store.signing.adoptSignature(access1, "print")
    ).rejects.toThrow(/complete/i);
    await expect(store.signing.completeSigning(access1)).rejects.toThrow(
      /complete/i
    );
  });

  it("validates unique field ids, valid field owners, non-blank printable signer names at send, and non-blank printable signatures at finish (round 3 findings 3 & 4)", async () => {
    const store = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: false,
    });

    // 1. Send refuses duplicate field ids (e.g. signature + required text sharing an id).
    const dupDraft = await store.agreements.createDraft({
      title: "Duplicate Field ID Check",
      selfOnly: true,
    });
    await store.agreements.updateDraft(dupDraft.id, {
      fields: [
        {
          id: "fld-shared",
          type: "signature",
          signerId: dupDraft.signers[0].id,
          required: true,
          rect: { page: 2, x: 56, y: 185, width: 200, height: 46 },
        },
        {
          id: "fld-shared",
          type: "job_title",
          signerId: dupDraft.signers[0].id,
          required: true,
          rect: { page: 2, x: 56, y: 110, width: 200, height: 28 },
        },
      ],
    });
    await expect(store.agreements.sendAgreement(dupDraft.id)).rejects.toThrow(
      /Duplicate field id/i
    );

    // 2. Send refuses a field owned by someone who isn't a signer on the agreement.
    const orphanDraft = await store.agreements.createDraft({
      title: "Orphan Field Owner Check",
      selfOnly: true,
    });
    await store.agreements.updateDraft(orphanDraft.id, {
      fields: [
        {
          id: "fld-own-sig",
          type: "signature",
          signerId: orphanDraft.signers[0].id,
          required: true,
          rect: { page: 2, x: 56, y: 185, width: 200, height: 46 },
        },
        {
          id: "fld-orphan",
          type: "text",
          signerId: "sig-not-a-signer",
          required: true,
          rect: { page: 2, x: 56, y: 110, width: 200, height: 28 },
        },
      ],
    });
    await expect(
      store.agreements.sendAgreement(orphanDraft.id)
    ).rejects.toThrow(/not a signer/i);

    // 3. Send refuses a blank signer name.
    const blankNameDraft = await store.agreements.createDraft({
      title: "Blank Signer Name Check",
    });
    await store.agreements.updateDraft(blankNameDraft.id, {
      signers: [
        {
          id: "sig-blank",
          name: "   ",
          email: "blank@example.com",
          initials: "BL",
          colorSlot: 1,
          isOrgMember: false,
        },
      ],
      fields: [
        {
          id: "fld-blank-sig",
          type: "signature",
          signerId: "sig-blank",
          required: true,
          rect: { page: 2, x: 56, y: 185, width: 200, height: 46 },
        },
      ],
    });
    await expect(
      store.agreements.sendAgreement(blankNameDraft.id)
    ).rejects.toThrow(/non-blank name/i);

    // 4. Send refuses a signer name containing characters the bundled PDF fonts can't draw.
    const cjkDraft = await store.agreements.createDraft({
      title: "Unprintable Signer Name Check",
    });
    await store.agreements.updateDraft(cjkDraft.id, {
      signers: [
        {
          id: "sig-cjk",
          name: "山田 太郎",
          email: "taro@example.com",
          initials: "YT",
          colorSlot: 1,
          isOrgMember: false,
        },
      ],
      fields: [
        {
          id: "fld-cjk-sig",
          type: "signature",
          signerId: "sig-cjk",
          required: true,
          rect: { page: 2, x: 56, y: 185, width: 200, height: 46 },
        },
      ],
    });
    await expect(store.agreements.sendAgreement(cjkDraft.id)).rejects.toThrow(
      /Inwitness can't print some characters in this name yet/i
    );

    // 5. Finish refuses a blank adopted signature or unprintable signature even if
    //    corrupted into persisted storage after send.
    window.localStorage.clear();
    const persisted = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: true,
    });
    try {
      const validDraft = await persisted.agreements.createDraft({
        title: "Corrupted Finish Guard",
        selfOnly: true,
      });
      await persisted.agreements.updateDraft(validDraft.id, {
        fields: [
          {
            id: "fld-fin-sig",
            type: "signature",
            signerId: validDraft.signers[0].id,
            required: true,
            rect: { page: 2, x: 56, y: 185, width: 200, height: 46 },
          },
        ],
      });
      const sent = await persisted.agreements.sendAgreement(validDraft.id);
      const access = { kind: "member" as const, agreementId: sent.id };
      await persisted.signing.recordConsent(access);

      // Tamper the signer's persisted draft with a whitespace-only signature.
      const draftKey = `inwitness-phase1a-signing-draft-v4-${sent.id}:${sent.signers[0].id}`;
      window.localStorage.setItem(
        draftKey,
        JSON.stringify({
          adoptedStyle: "print",
          values: { "fld-fin-sig": "   " },
          updatedAt: new Date().toISOString(),
        })
      );
      await expect(persisted.signing.completeSigning(access)).rejects.toThrow(
        /blank/i
      );

      // Tamper the persisted waiting agreement's signer name to an unprintable CJK name.
      const dbKey = "inwitness-phase1a-sample-v4";
      const rawDb = window.localStorage.getItem(dbKey);
      expect(rawDb).toBeTruthy();
      const parsed = JSON.parse(rawDb!) as {
        workspaces: {
          brightline: {
            agreements: Array<{
              id: string;
              signers: Array<{ id: string; name: string }>;
            }>;
          };
        };
      };
      const target = parsed.workspaces.brightline.agreements.find(
        (a) => a.id === sent.id
      );
      target!.signers[0].name = "山田 太郎";
      window.localStorage.setItem(dbKey, JSON.stringify(parsed));
      window.localStorage.setItem(
        draftKey,
        JSON.stringify({
          adoptedStyle: "print",
          values: { "fld-fin-sig": "山田 太郎" },
          updatedAt: new Date().toISOString(),
        })
      );

      await expect(
        persisted.signing.adoptSignature(access, "print")
      ).rejects.toThrow(
        /Inwitness can't print some characters in this name yet/i
      );
      await expect(persisted.signing.completeSigning(access)).rejects.toThrow(
        /Inwitness can't print some characters in this name yet/i
      );
    } finally {
      await persisted.agreements.resetSampleData?.();
      window.localStorage.clear();
    }
  });
});
