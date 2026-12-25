import { t } from "@/i18n";
import { demoFields } from "./demo-signature-layout.mjs";
import type {
  Agreement,
  AgreementDocument,
  Member,
  Organization,
  SampleDocumentPreset,
  SampleDocumentPresetId,
  SampleWorkspaceId,
} from "../types";

export interface SampleWorkspaceSeed {
  id: SampleWorkspaceId;
  organization: Organization;
  member: Member;
  agreements: Agreement[];
}

export interface SampleTokenEntry {
  agreementId: string;
  signerId: string;
}

/**
 * Private organization-owned document registry entry kept inside the sample store.
 * Mirrors Phase 1b's server-side documents table (org_id + private storage path).
 */
export interface StoredDocumentRecord extends AgreementDocument {
  orgId: string;
  storageRef: string;
}

export const SAMPLE_DOCUMENT_PRESETS: readonly SampleDocumentPreset[] = [
  {
    presetId: "fernhill",
    labelKey: "wizard.people.sampleFernhill",
    defaultTitle: "Website redesign contract — Fernhill Studio",
    fileName: "Fernhill_Website_Redesign_Contract.pdf",
    pageCount: 2,
    fileSizeLabel: "3 KB",
  },
  {
    presetId: "nordhavn",
    labelKey: "wizard.people.sampleNordhavn",
    defaultTitle: "Services agreement — Nordhavn Logistics",
    fileName: "Nordhavn_Services_Agreement_2027.pdf",
    pageCount: 3,
    fileSizeLabel: "5 KB",
  },
];

export const SAMPLE_DOCUMENT_PRESET_STORAGE: Record<
  SampleDocumentPresetId,
  { storageRef: string; fileName: string; pageCount: number; fileSizeLabel: string }
> = {
  fernhill: {
    storageRef: "/samples/website-redesign-fernhill.pdf",
    fileName: "Fernhill_Website_Redesign_Contract.pdf",
    pageCount: 2,
    fileSizeLabel: "3 KB",
  },
  nordhavn: {
    storageRef: "/samples/services-agreement-nordhavn.pdf",
    fileName: "Nordhavn_Services_Agreement_2027.pdf",
    pageCount: 3,
    fileSizeLabel: "5 KB",
  },
};

/**
 * Initial organization-owned documents for the pre-seeded sample agreements.
 */
export const DEMO_NAME_FIELD_ID = "fld-demo-name";

export function createInitialSampleDocumentRegistry(signingDemo = false): Record<
  string,
  StoredDocumentRecord
> {
  return {
    "doc-nda-fernhill": {
      id: "doc-nda-fernhill",
      orgId: "org-brightline",
      storageRef: "/samples/mutual-nda-fernhill.pdf",
      fileName: "Mutual_NDA_Fernhill_Studio.pdf",
      pageCount: 2,
      fileSizeLabel: "3 KB",
      sha256:
        "7a4f19c8e3d2b06f15a94c2e7d8b30a4f1c6e9b2d5a8703c4e1b9f6a2d8c5e31",
    },
    "doc-nordhavn": {
      id: "doc-nordhavn",
      orgId: "org-brightline",
      storageRef: "/samples/services-agreement-nordhavn.pdf",
      fileName: "Nordhavn_Services_Agreement_2027.pdf",
      originalFileName: "Nordhavn_Services_Agreement_2027.docx",
      pageCount: 3,
      fileSizeLabel: "5 KB",
      sha256:
        "9f2c4b7e1d0a6f38c25e97b1a4d8063f5e2b9c71d4a08e63f7b25c19d8e0e41a",
    },
    "doc-b2b-natalia": {
      id: "doc-b2b-natalia",
      orgId: "org-brightline",
      storageRef: "/samples/b2b-contract-natalia.pdf",
      fileName: "B2B_Contract_Natalia_Szymanska_2027.pdf",
      pageCount: 2,
      fileSizeLabel: "3 KB",
      sha256:
        "3c81d4e9a6f207b5e812c4d9f0a37b6e12c5d8f4a790b3e6d1c8f2a5b4e790c1",
    },
    "doc-office-lease": {
      id: "doc-office-lease",
      orgId: "org-brightline",
      storageRef: "/samples/office-lease-addendum.pdf",
      fileName: "Office_Lease_Addendum_2026.pdf",
      pageCount: 2,
      fileSizeLabel: "3 KB",
      sha256:
        "4b90e1c7d3a5f82610c9b4e7d2a85f31c6e9a4b2d7f0835e1a9c6d4b2f80e713",
    },
    "doc-baltic-renewal": {
      id: "doc-baltic-renewal",
      orgId: "org-brightline",
      storageRef: "/samples/support-renewal-baltic.pdf",
      fileName: "Baltic_Freight_Support_Renewal_2027.pdf",
      pageCount: 2,
      fileSizeLabel: "3 KB",
      sha256:
        "5d1e83c07a2f96b4e18d3c5a70f29b6e4c81d07a3e95f2b6c40d18e7a9b35f20",
    },
    "doc-first-fernhill": {
      id: "doc-first-fernhill",
      orgId: "org-julia",
      storageRef: signingDemo ? "/samples/website-redesign-fernhill-demo.pdf" : SAMPLE_DOCUMENT_PRESET_STORAGE.fernhill.storageRef,
      fileName: "Fernhill_Website_Redesign_Contract.pdf",
      originalFileName: "Fernhill_Website_Redesign_Contract.docx",
      pageCount: 2,
      fileSizeLabel: "3 KB",
      sha256:
        "8c3e12f4a9b760d51e4c92a7b3f8061d4e72a9c5b803f1d6a2e94c7b5081f3d2",
    },
  };
}

/**
 * Private token lookup table used ONLY inside the sample data store (never exposed
 * on Agreement, AgreementSigner, or SigningSession). Mirrors Phase 1b's server-only
 * token_hash table so UI code never depends on reading a raw token back.
 */
export function createInitialSampleTokenRegistry(): Record<
  string,
  SampleTokenEntry
> {
  return {
    "tok-nda-oliver": {
      agreementId: "agr-nda-fernhill",
      signerId: "sig-nda-oliver",
    },
    "tok-nda-agnieszka": {
      agreementId: "agr-nda-fernhill",
      signerId: "sig-nda-agnieszka",
    },
    "tok-nordhavn-sofia": {
      agreementId: "agr-nordhavn",
      signerId: "sig-nordhavn-sofia",
    },
    "tok-nordhavn-tomasz": {
      agreementId: "agr-nordhavn",
      signerId: "sig-nordhavn-tomasz",
    },
    "tok-b2b-natalia": {
      agreementId: "agr-b2b-natalia",
      signerId: "sig-nat-natalia",
    },
    "tok-b2b-tomasz": {
      agreementId: "agr-b2b-natalia",
      signerId: "sig-nat-tomasz",
    },
    "tok-lease-agnieszka": {
      agreementId: "agr-office-lease",
      signerId: "sig-lease-agnieszka",
    },
    "tok-lease-marek": {
      agreementId: "agr-office-lease",
      signerId: "sig-lease-marek",
    },
    "tok-baltic-tomasz": {
      agreementId: "agr-baltic-renewal",
      signerId: "sig-baltic-tomasz",
    },
    "tok-baltic-henrik": {
      agreementId: "agr-baltic-renewal",
      signerId: "sig-baltic-henrik",
    },
    "tok-first-julia": {
      agreementId: "agr-first-fernhill",
      signerId: "sig-first-julia",
    },
    "tok-first-oliver": {
      agreementId: "agr-first-fernhill",
      signerId: "sig-first-oliver",
    },
  };
}

export function createInitialSampleWorkspaces(): Record<
  SampleWorkspaceId,
  SampleWorkspaceSeed
> {
  const brightlineOrg: Organization = {
    id: "org-brightline",
    name: "Brightline Software",
    initials: "BS",
    logoKind: "brightline",
    timezone: "Europe/Warsaw",
  };

  const agnieszka: Member = {
    id: "mem-agnieszka",
    name: "Agnieszka Marciniak",
    firstName: "Agnieszka",
    email: "agnieszka@brightline.example",
    initials: "AM",
    orgId: brightlineOrg.id,
    savedSignatureStyle: "script",
    savedSignaturePickedAt: "2026-11-18T09:15:00Z",
    addSelfAsSignerByDefault: true,
  };

  const juliaOrg: Organization = {
    id: "org-julia",
    name: "Julia Wrona",
    initials: "JW",
    logoKind: "monogram",
    timezone: "Europe/Warsaw",
  };

  const julia: Member = {
    id: "mem-julia",
    name: "Julia Wrona",
    firstName: "Julia",
    email: "julia@wronadesign.example",
    initials: "JW",
    orgId: juliaOrg.id,
    savedSignatureStyle: null,
    savedSignaturePickedAt: null,
    addSelfAsSignerByDefault: true,
  };

  const brightlineAgreements: Agreement[] = [
    {
      id: "agr-nda-fernhill",
      code: "AGR-4N8P-31KT",
      orgId: brightlineOrg.id,
      title: "Mutual NDA — Fernhill Studio",
      status: "waiting",
      senderId: "mem-tomasz",
      senderName: "Tomasz Kowalczyk",
      senderFirstName: "Tomasz",
      senderEmail: "tomasz@brightline.example",
      createdAt: "2026-12-02T14:50:00Z",
      sentAt: "2026-12-02T14:52:00Z",
      subject:
        'Tomasz Kowalczyk sent you "Mutual NDA — Fernhill Studio" to sign',
      message:
        "Hi Agnieszka and Oliver, our standard mutual NDA before we share the project brief.",
      document: {
        id: "doc-nda-fernhill",
        fileName: "Mutual_NDA_Fernhill_Studio.pdf",
        pageCount: 2,
        fileSizeLabel: "3 KB",
        sha256:
          "7a4f19c8e3d2b06f15a94c2e7d8b30a4f1c6e9b2d5a8703c4e1b9f6a2d8c5e31",
      },
      signers: [
        {
          id: "sig-nda-oliver",
          name: "Oliver Grant",
          email: "o.grant@fernhill.example",
          initials: "OG",
          colorSlot: 1,
          isOrgMember: false,
          status: "signed",
          openedAt: "2026-12-02T15:06:00Z",
          consentedAt: "2026-12-02T15:07:00Z",
          signedAt: "2026-12-02T15:10:00Z",
          adoptedStyle: "script",
        },
        {
          id: "sig-nda-agnieszka",
          name: "Agnieszka Marciniak",
          email: "agnieszka@brightline.example",
          initials: "AM",
          colorSlot: 2,
          isOrgMember: true,
          status: "waiting",
        },
      ],
      copyRecipients: [
        {
          id: "copy-nda-piotr",
          name: "Piotr Nowicki",
          email: "piotr@nowicki-ksiegowosc.example",
          initials: "PN",
        },
      ],
      fields: [
        {
          id: "fld-nda-og-sig",
          type: "signature",
          signerId: "sig-nda-oliver",
          required: true,
          rect: { page: 2, x: 56, y: 185, width: 210, height: 46 },
          value: "Oliver Grant",
          filledAt: "2026-12-02T15:10:00Z",
        },
        {
          id: "fld-nda-am-sig",
          type: "signature",
          signerId: "sig-nda-agnieszka",
          required: true,
          rect: { page: 2, x: 320, y: 185, width: 210, height: 46 },
        },
        {
          id: "fld-nda-am-date",
          type: "date_signed",
          signerId: "sig-nda-agnieszka",
          required: true,
          rect: { page: 2, x: 320, y: 96, width: 150, height: 28 },
        },
      ],
      events: [
        {
          id: "ev-nda-1",
          kind: "created",
          at: "2026-12-02T14:50:00Z",
          actorName: "Tomasz Kowalczyk",
          detail: "Created by Tomasz Kowalczyk",
        },
        {
          id: "ev-nda-2",
          kind: "sent",
          at: "2026-12-02T14:52:00Z",
          actorName: "Tomasz Kowalczyk",
          detail: "Sent to Oliver Grant and Agnieszka Marciniak",
        },
        {
          id: "ev-nda-3",
          kind: "signed",
          at: "2026-12-02T15:10:00Z",
          actorName: "Oliver Grant",
          detail: "Signed by Oliver Grant",
        },
      ],
    },
    {
      id: "agr-nordhavn",
      code: "AGR-7K2M-94QX",
      orgId: brightlineOrg.id,
      title: "Services agreement — Nordhavn Logistics",
      status: "waiting",
      senderId: agnieszka.id,
      senderName: agnieszka.name,
      senderFirstName: agnieszka.firstName,
      senderEmail: agnieszka.email,
      createdAt: "2026-12-02T14:10:00Z",
      sentAt: "2026-12-02T14:12:00Z",
      subject:
        'Agnieszka Marciniak sent you "Services agreement — Nordhavn Logistics" to sign',
      message: "Hi Sofia, as agreed on Tuesday's call. Thanks!",
      document: {
        id: "doc-nordhavn",
        fileName: "Nordhavn_Services_Agreement_2027.pdf",
        originalFileName: "Nordhavn_Services_Agreement_2027.docx",
        pageCount: 3,
        fileSizeLabel: "5 KB",
        sha256:
          "9f2c4b7e1d0a6f38c25e97b1a4d8063f5e2b9c71d4a08e63f7b25c19d8e0e41a",
      },
      signers: [
        {
          id: "sig-nordhavn-sofia",
          name: "Sofia Lindqvist",
          email: "sofia.lindqvist@nordhavn.example",
          initials: "SL",
          colorSlot: 1,
          isOrgMember: false,
          status: "waiting",
        },
        {
          id: "sig-nordhavn-tomasz",
          name: "Tomasz Kowalczyk",
          email: "tomasz@brightline.example",
          initials: "TK",
          colorSlot: 2,
          isOrgMember: true,
          status: "opened",
          openedAt: "2026-12-03T11:05:00Z",
        },
      ],
      copyRecipients: [
        {
          id: "copy-nordhavn-piotr",
          name: "Piotr Nowicki",
          email: "piotr@nowicki-ksiegowosc.example",
          initials: "PN",
        },
      ],
      fields: [
        {
          id: "fld-nh-sl-name",
          type: "full_name",
          signerId: "sig-nordhavn-sofia",
          required: true,
          rect: { page: 3, x: 56, y: 248, width: 210, height: 30 },
          value: "Sofia Lindqvist",
        },
        {
          id: "fld-nh-sl-sig",
          type: "signature",
          signerId: "sig-nordhavn-sofia",
          required: true,
          rect: { page: 3, x: 56, y: 185, width: 210, height: 46 },
        },
        {
          id: "fld-nh-sl-title",
          type: "job_title",
          signerId: "sig-nordhavn-sofia",
          required: true,
          rect: { page: 3, x: 56, y: 96, width: 210, height: 28 },
        },
        {
          id: "fld-nh-sl-date",
          type: "date",
          signerId: "sig-nordhavn-sofia",
          required: true,
          rect: { page: 3, x: 56, y: 60, width: 150, height: 28 },
        },
        {
          id: "fld-nh-tk-sig",
          type: "signature",
          signerId: "sig-nordhavn-tomasz",
          required: true,
          rect: { page: 3, x: 320, y: 185, width: 210, height: 46 },
        },
        {
          id: "fld-nh-tk-name",
          type: "full_name",
          signerId: "sig-nordhavn-tomasz",
          required: true,
          rect: { page: 3, x: 320, y: 96, width: 210, height: 28 },
          value: "Tomasz Kowalczyk",
        },
      ],
      events: [
        {
          id: "ev-nh-1",
          kind: "created",
          at: "2026-12-02T14:10:00Z",
          actorName: "Agnieszka Marciniak",
          detail: "Created by Agnieszka Marciniak",
        },
        {
          id: "ev-nh-2",
          kind: "sent",
          at: "2026-12-02T14:12:00Z",
          actorName: "Agnieszka Marciniak",
          detail: "Sent to Sofia Lindqvist and Tomasz Kowalczyk",
        },
        {
          id: "ev-nh-3",
          kind: "opened",
          at: "2026-12-03T11:05:00Z",
          actorName: "Tomasz Kowalczyk",
          detail: "Opened by Tomasz Kowalczyk · Chrome on Windows",
          ip: "198.51.100.7",
          userAgent: "Chrome on Windows",
        },
      ],
    },
    {
      id: "agr-b2b-natalia",
      code: "AGR-9R5V-62LM",
      orgId: brightlineOrg.id,
      title: "B2B contract — Natalia Szymańska",
      status: "waiting",
      senderId: agnieszka.id,
      senderName: agnieszka.name,
      senderFirstName: agnieszka.firstName,
      senderEmail: agnieszka.email,
      createdAt: "2026-11-27T10:00:00Z",
      sentAt: "2026-11-27T10:05:00Z",
      subject:
        'Agnieszka Marciniak sent you "B2B contract — Natalia Szymańska" to sign',
      message: "Hi Natalia, here is the 2027 contractor agreement as discussed.",
      document: {
        id: "doc-b2b-natalia",
        fileName: "B2B_Contract_Natalia_Szymanska_2027.pdf",
        pageCount: 2,
        fileSizeLabel: "3 KB",
        sha256:
          "3c81d4e9a6f207b5e812c4d9f0a37b6e12c5d8f4a790b3e6d1c8f2a5b4e790c1",
      },
      signers: [
        {
          id: "sig-nat-natalia",
          name: "Natalia Szymańska",
          email: "natalia@szymanska.example",
          initials: "NS",
          colorSlot: 1,
          isOrgMember: false,
          status: "waiting",
        },
        {
          id: "sig-nat-tomasz",
          name: "Tomasz Kowalczyk",
          email: "tomasz@brightline.example",
          initials: "TK",
          colorSlot: 2,
          isOrgMember: true,
          status: "signed",
          signedAt: "2026-11-27T11:20:00Z",
          adoptedStyle: "serif",
        },
      ],
      copyRecipients: [],
      fields: [
        {
          id: "fld-nat-sig",
          type: "signature",
          signerId: "sig-nat-natalia",
          required: true,
          rect: { page: 2, x: 56, y: 185, width: 210, height: 46 },
        },
        {
          id: "fld-nat-date",
          type: "date_signed",
          signerId: "sig-nat-natalia",
          required: true,
          rect: { page: 2, x: 56, y: 96, width: 150, height: 28 },
        },
        {
          id: "fld-nat-tk-sig",
          type: "signature",
          signerId: "sig-nat-tomasz",
          required: true,
          rect: { page: 2, x: 320, y: 185, width: 210, height: 46 },
          value: "Tomasz Kowalczyk",
          filledAt: "2026-11-27T11:20:00Z",
        },
      ],
      events: [
        {
          id: "ev-nat-1",
          kind: "created",
          at: "2026-11-27T10:00:00Z",
          actorName: "Agnieszka Marciniak",
          detail: "Created by Agnieszka Marciniak",
        },
        {
          id: "ev-nat-2",
          kind: "sent",
          at: "2026-11-27T10:05:00Z",
          actorName: "Agnieszka Marciniak",
          detail: "Sent to Natalia Szymańska and Tomasz Kowalczyk",
        },
        {
          id: "ev-nat-3",
          kind: "signed",
          at: "2026-11-27T11:20:00Z",
          actorName: "Tomasz Kowalczyk",
          detail: "Signed by Tomasz Kowalczyk",
        },
      ],
    },
    {
      id: "agr-office-lease",
      code: "AGR-2H7C-88WD",
      orgId: brightlineOrg.id,
      title: "Office lease addendum",
      status: "completed",
      senderId: agnieszka.id,
      senderName: agnieszka.name,
      senderFirstName: agnieszka.firstName,
      senderEmail: agnieszka.email,
      createdAt: "2026-11-21T09:10:00Z",
      sentAt: "2026-11-21T09:15:00Z",
      completedAt: "2026-11-28T16:40:00Z",
      subject: 'Agnieszka Marciniak sent you "Office lease addendum" to sign',
      message: "Updated parking and storage terms for Suite 4B.",
      document: {
        id: "doc-office-lease",
        fileName: "Office_Lease_Addendum_2026.pdf",
        pageCount: 2,
        fileSizeLabel: "3 KB",
        sha256:
          "4b90e1c7d3a5f82610c9b4e7d2a85f31c6e9a4b2d7f0835e1a9c6d4b2f80e713",
      },
      signers: [
        {
          id: "sig-lease-agnieszka",
          name: "Agnieszka Marciniak",
          email: "agnieszka@brightline.example",
          initials: "AM",
          colorSlot: 1,
          isOrgMember: true,
          status: "signed",
          consentedAt: "2026-11-21T09:16:00Z",
          signedAt: "2026-11-21T09:17:00Z",
          adoptedStyle: "script",
        },
        {
          id: "sig-lease-marek",
          name: "Marek Kowalski",
          email: "biuro@odra-park.example",
          initials: "MK",
          colorSlot: 2,
          isOrgMember: false,
          status: "signed",
          openedAt: "2026-11-28T16:34:00Z",
          consentedAt: "2026-11-28T16:36:00Z",
          signedAt: "2026-11-28T16:40:00Z",
          adoptedStyle: "print",
        },
      ],
      copyRecipients: [
        {
          id: "copy-lease-piotr",
          name: "Piotr Nowicki",
          email: "piotr@nowicki-ksiegowosc.example",
          initials: "PN",
          sentAt: "2026-11-28T16:40:00Z",
        },
      ],
      fields: [
        {
          id: "fld-lease-am-sig",
          type: "signature",
          signerId: "sig-lease-agnieszka",
          required: true,
          rect: { page: 2, x: 56, y: 185, width: 210, height: 46 },
          value: "Agnieszka Marciniak",
          filledAt: "2026-11-21T09:17:00Z",
        },
        {
          id: "fld-lease-mk-sig",
          type: "signature",
          signerId: "sig-lease-marek",
          required: true,
          rect: { page: 2, x: 320, y: 185, width: 210, height: 46 },
          value: "Marek Kowalski",
          filledAt: "2026-11-28T16:40:00Z",
        },
      ],
      events: [
        {
          id: "ev-lease-1",
          kind: "created",
          at: "2026-11-21T09:10:00Z",
          actorName: "Agnieszka Marciniak",
          detail: "Created by Agnieszka Marciniak",
        },
        {
          id: "ev-lease-2",
          kind: "sent",
          at: "2026-11-21T09:15:00Z",
          actorName: "Agnieszka Marciniak",
          detail: "Sent to Marek Kowalski",
        },
        {
          id: "ev-lease-3",
          kind: "signed",
          at: "2026-11-21T09:17:00Z",
          actorName: "Agnieszka Marciniak",
          detail: "Signed by Agnieszka Marciniak",
        },
        {
          id: "ev-lease-4",
          kind: "signed",
          at: "2026-11-28T16:40:00Z",
          actorName: "Marek Kowalski",
          detail: "Signed by Marek Kowalski",
        },
        {
          id: "ev-lease-5",
          kind: "completed",
          at: "2026-11-28T16:40:00Z",
          detail: "Completed and emailed to all signers and Piotr Nowicki",
        },
      ],
    },
    {
      id: "agr-baltic-renewal",
      code: "AGR-6F3R-28WJ",
      orgId: brightlineOrg.id,
      title: "Support services renewal — Baltic Freight",
      status: "completed",
      senderId: agnieszka.id,
      senderName: agnieszka.name,
      senderFirstName: agnieszka.firstName,
      senderEmail: agnieszka.email,
      createdAt: "2026-11-12T11:00:00Z",
      sentAt: "2026-11-12T11:05:00Z",
      completedAt: "2026-11-15T14:22:00Z",
      subject:
        'Agnieszka Marciniak sent you "Support services renewal — Baltic Freight" to sign',
      message: "Annual support renewal for 2027.",
      document: {
        id: "doc-baltic-renewal",
        fileName: "Baltic_Freight_Support_Renewal_2027.pdf",
        pageCount: 2,
        fileSizeLabel: "3 KB",
        sha256:
          "5d1e83c07a2f96b4e18d3c5a70f29b6e4c81d07a3e95f2b6c40d18e7a9b35f20",
      },
      signers: [
        {
          id: "sig-baltic-tomasz",
          name: "Tomasz Kowalczyk",
          email: "tomasz@brightline.example",
          initials: "TK",
          colorSlot: 1,
          isOrgMember: true,
          status: "signed",
          signedAt: "2026-11-12T13:10:00Z",
          adoptedStyle: "serif",
        },
        {
          id: "sig-baltic-henrik",
          name: "Henrik Holm",
          email: "h.holm@balticfreight.example",
          initials: "HH",
          colorSlot: 2,
          isOrgMember: false,
          status: "signed",
          signedAt: "2026-11-15T14:22:00Z",
          adoptedStyle: "script",
        },
      ],
      copyRecipients: [
        {
          id: "copy-baltic-piotr",
          name: "Piotr Nowicki",
          email: "piotr@nowicki-ksiegowosc.example",
          initials: "PN",
          sentAt: "2026-11-15T14:22:00Z",
        },
      ],
      fields: [
        {
          id: "fld-baltic-tk-sig",
          type: "signature",
          signerId: "sig-baltic-tomasz",
          required: true,
          rect: { page: 2, x: 56, y: 185, width: 210, height: 46 },
          value: "Tomasz Kowalczyk",
          filledAt: "2026-11-12T13:10:00Z",
        },
        {
          id: "fld-baltic-hh-sig",
          type: "signature",
          signerId: "sig-baltic-henrik",
          required: true,
          rect: { page: 2, x: 320, y: 185, width: 210, height: 46 },
          value: "Henrik Holm",
          filledAt: "2026-11-15T14:22:00Z",
        },
      ],
      events: [
        {
          id: "ev-baltic-1",
          kind: "created",
          at: "2026-11-12T11:00:00Z",
          actorName: "Agnieszka Marciniak",
          detail: "Created by Agnieszka Marciniak",
        },
        {
          id: "ev-baltic-2",
          kind: "completed",
          at: "2026-11-15T14:22:00Z",
          detail: "Completed and emailed to all signers and Piotr Nowicki",
        },
      ],
    },
  ];

  return {
    brightline: {
      id: "brightline",
      organization: brightlineOrg,
      member: agnieszka,
      agreements: brightlineAgreements,
    },
    "first-run": {
      id: "first-run",
      organization: juliaOrg,
      member: julia,
      agreements: [],
    },
  };
}

export interface StandaloneSigningSeed {
  organization: Organization;
  agreement: Agreement;
}

/**
 * Standalone sample signing scenarios for `scr-first-sign-*` (Julia's first send to Oliver Grant),
 * kept outside the `first-run` member workspace list so `/agreements?workspace=first-run` stays
 * at 0 agreements while `/sign/tok-first-oliver` demonstrates the complete first-run signer flow.
 */
export function createStandaloneSigningSeeds(signingDemo = false): StandaloneSigningSeed[] {
  const juliaOrg: Organization = {
    id: "org-julia",
    name: "Julia Wrona",
    initials: "JW",
    logoKind: "monogram",
    timezone: "Europe/Warsaw",
  };

  const fernhillFirstSend: Agreement = {
    id: "agr-first-fernhill",
    code: "AGR-6F3R-28WJ",
    orgId: juliaOrg.id,
    title: "Website redesign contract — Fernhill Studio",
    status: "waiting",
    senderId: "mem-julia",
    senderName: "Julia Wrona",
    senderFirstName: "Julia",
    senderEmail: "julia@wronadesign.example",
    createdAt: "2026-12-01T16:18:00Z",
    sentAt: "2026-12-01T16:20:00Z",
    subject:
      'Julia Wrona sent you "Website redesign contract — Fernhill Studio" to sign',
    message:
      "Hi Oliver, here's the contract for the website redesign we discussed. Thanks, Julia",
    document: {
      id: "doc-first-fernhill",
      fileName: "Fernhill_Website_Redesign_Contract.pdf",
      originalFileName: "Fernhill_Website_Redesign_Contract.docx",
      pageCount: 2,
      fileSizeLabel: "3 KB",
      sha256:
        "8c3e12f4a9b760d51e4c92a7b3f8061d4e72a9c5b803f1d6a2e94c7b5081f3d2",
    },
    signers: [
      {
        id: "sig-first-julia",
        name: "Julia Wrona",
        email: "julia@wronadesign.example",
        initials: "JW",
        colorSlot: 1,
        isOrgMember: true,
        status: "signed",
        openedAt: "2026-12-01T16:21:00Z",
        consentedAt: "2026-12-01T16:22:00Z",
        signedAt: "2026-12-01T16:23:00Z",
        adoptedStyle: "script",
      },
      {
        id: "sig-first-oliver",
        name: "Oliver Grant",
        email: "o.grant@fernhill.example",
        initials: "OG",
        colorSlot: 2,
        isOrgMember: false,
        status: "waiting",
      },
    ],
    copyRecipients: [
      {
        id: "copy-first-piotr",
        name: "Piotr Nowicki",
        email: "piotr@nowicki-ksiegowosc.example",
        initials: "PN",
      },
    ],
    fields: [
      {
        id: "fld-first-og-sig",
        type: "signature",
        signerId: "sig-first-oliver",
        required: true,
        rect: signingDemo ? { ...demoFields.visitorSignature } : { page: 2, x: 56, y: 185, width: 210, height: 46 },
      },
      {
        id: "fld-first-og-date",
        type: "date_signed",
        signerId: "sig-first-oliver",
        required: true,
        rect: signingDemo ? { ...demoFields.visitorDate } : { page: 2, x: 56, y: 96, width: 150, height: 28 },
      },
      {
        id: "fld-first-jw-sig",
        type: "signature",
        signerId: "sig-first-julia",
        required: true,
        rect: signingDemo ? { ...demoFields.designerSignature } : { page: 2, x: 320, y: 185, width: 210, height: 46 },
        value: "Julia Wrona",
        filledAt: "2026-12-01T16:23:00Z",
      },
      {
        id: "fld-first-jw-date",
        type: "date_signed",
        signerId: "sig-first-julia",
        required: true,
        rect: signingDemo ? { ...demoFields.designerDate } : { page: 2, x: 320, y: 96, width: 150, height: 28 },
        value: "2026-12-01T16:23:00Z",
        filledAt: "2026-12-01T16:23:00Z",
      },
    ],
    events: [
      {
        id: "ev-first-1",
        kind: "created",
        at: "2026-12-01T16:18:00Z",
        actorName: "Julia Wrona",
        detail: "Created by Julia Wrona",
      },
      {
        id: "ev-first-2",
        kind: "sent",
        at: "2026-12-01T16:20:00Z",
        actorName: "Julia Wrona",
        detail: "Sent to Julia Wrona and Oliver Grant",
      },
      {
        id: "ev-first-3",
        kind: "signed",
        at: "2026-12-01T16:23:00Z",
        actorName: "Julia Wrona",
        detail: "Signed by Julia Wrona",
      },
    ],
  };

  if (signingDemo) {
    const visitor = fernhillFirstSend.signers[1];
    visitor.name = t("demo.signer");
    visitor.initials = "DS";
    fernhillFirstSend.fields.push({
      id: DEMO_NAME_FIELD_ID,
      type: "text",
      label: t("editor.fieldType.full_name"),
      signerId: visitor.id,
      required: true,
      rect: { ...demoFields.name },
    }, {
      id: "fld-first-og-company",
      type: "company",
      signerId: visitor.id,
      required: true,
      rect: { ...demoFields.company },
    });
  }

  const fernhillFirstCompleted: Agreement = {
    id: "agr-first-fernhill-completed",
    code: "AGR-6F3R-28WJ",
    orgId: juliaOrg.id,
    title: "Website redesign contract — Fernhill Studio",
    status: "completed",
    senderId: "mem-julia",
    senderName: "Julia Wrona",
    senderFirstName: "Julia",
    senderEmail: "julia@wronadesign.example",
    createdAt: "2026-12-01T16:18:00Z",
    sentAt: "2026-12-01T16:20:00Z",
    completedAt: "2026-12-04T17:05:00Z",
    subject:
      'Julia Wrona sent you "Website redesign contract — Fernhill Studio" to sign',
    message:
      "Hi Oliver, here's the contract for the website redesign we discussed. Thanks, Julia",
    document: {
      id: "doc-first-fernhill",
      fileName: "Fernhill_Website_Redesign_Contract.pdf",
      originalFileName: "Fernhill_Website_Redesign_Contract.docx",
      pageCount: 2,
      fileSizeLabel: "3 KB",
      sha256:
        "8c3e12f4a9b760d51e4c92a7b3f8061d4e72a9c5b803f1d6a2e94c7b5081f3d2",
    },
    signers: [
      {
        id: "sig-first-done-julia",
        name: "Julia Wrona",
        email: "julia@wronadesign.example",
        initials: "JW",
        colorSlot: 1,
        isOrgMember: true,
        status: "signed",
        openedAt: "2026-12-01T16:21:00Z",
        consentedAt: "2026-12-01T16:22:00Z",
        signedAt: "2026-12-01T16:23:00Z",
        adoptedStyle: "script",
      },
      {
        id: "sig-first-done-oliver",
        name: "Oliver Grant",
        email: "o.grant@fernhill.example",
        initials: "OG",
        colorSlot: 2,
        isOrgMember: false,
        status: "signed",
        openedAt: "2026-12-04T17:01:00Z",
        consentedAt: "2026-12-04T17:02:00Z",
        signedAt: "2026-12-04T17:05:00Z",
        adoptedStyle: "script",
      },
    ],
    copyRecipients: [
      {
        id: "copy-first-done-piotr",
        name: "Piotr Nowicki",
        email: "piotr@nowicki-ksiegowosc.example",
        initials: "PN",
        sentAt: "2026-12-04T17:05:00Z",
      },
    ],
    fields: [
      {
        id: "fld-first-done-og-sig",
        type: "signature",
        signerId: "sig-first-done-oliver",
        required: true,
        rect: { page: 2, x: 56, y: 185, width: 210, height: 46 },
        value: "Oliver Grant",
        filledAt: "2026-12-04T17:05:00Z",
      },
      {
        id: "fld-first-done-og-date",
        type: "date_signed",
        signerId: "sig-first-done-oliver",
        required: true,
        rect: { page: 2, x: 56, y: 96, width: 150, height: 28 },
        value: "2026-12-04T17:05:00Z",
        filledAt: "2026-12-04T17:05:00Z",
      },
      {
        id: "fld-first-done-jw-sig",
        type: "signature",
        signerId: "sig-first-done-julia",
        required: true,
        rect: { page: 2, x: 320, y: 185, width: 210, height: 46 },
        value: "Julia Wrona",
        filledAt: "2026-12-01T16:23:00Z",
      },
      {
        id: "fld-first-done-jw-date",
        type: "date_signed",
        signerId: "sig-first-done-julia",
        required: true,
        rect: { page: 2, x: 320, y: 96, width: 150, height: 28 },
        value: "2026-12-01T16:23:00Z",
        filledAt: "2026-12-01T16:23:00Z",
      },
    ],
    events: [
      {
        id: "ev-first-done-1",
        kind: "created",
        at: "2026-12-01T16:18:00Z",
        actorName: "Julia Wrona",
        detail: "Created by Julia Wrona",
      },
      {
        id: "ev-first-done-2",
        kind: "sent",
        at: "2026-12-01T16:20:00Z",
        actorName: "Julia Wrona",
        detail: "Sent to Oliver Grant",
      },
      {
        id: "ev-first-done-3",
        kind: "signed",
        at: "2026-12-01T16:23:00Z",
        actorName: "Julia Wrona",
        detail: "Signed by Julia Wrona",
      },
      {
        id: "ev-first-done-4",
        kind: "signed",
        at: "2026-12-04T17:05:00Z",
        actorName: "Oliver Grant",
        detail: "Signed by Oliver Grant",
      },
      {
        id: "ev-first-done-5",
        kind: "completed",
        at: "2026-12-04T17:05:00Z",
        detail: "Completed and emailed to all signers and Piotr Nowicki",
      },
    ],
  };

  return [
    { organization: juliaOrg, agreement: fernhillFirstSend },
    { organization: juliaOrg, agreement: fernhillFirstCompleted },
  ];
}
