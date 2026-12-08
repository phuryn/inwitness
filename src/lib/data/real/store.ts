"use client";

import { saveMemberSignatureStyleAction } from "@/app/actions/member";
import { t } from "@/i18n";
import { runClientAction } from "@/lib/actions/client";
import { createAgreementsRepository } from "./agreements-client";
import { realSigningRepository } from "./signing-client";
import type {
  AgreementsRepository,
  InwitnessDataStore,
  MemberRepository,
} from "../interfaces";
import type {
  AgreementViewCounts,
  Member,
  Organization,
  SignatureStyle,
} from "../types";

const EMPTY_VIEW_COUNTS: AgreementViewCounts = {
  "needs-signature": 0,
  waiting: 0,
  completed: 0,
  drafts: 0,
  all: 0,
};

const EMPTY_AGREEMENTS_REPOSITORY: AgreementsRepository = {
  async listAgreements() {
    return [];
  },
  async getViewCounts() {
    return { ...EMPTY_VIEW_COUNTS };
  },
  async getAgreement() {
    return null;
  },
  async uploadDocument() {
    throw new Error(t("auth.actionFailed"));
  },
  async getDocumentBytes() {
    return null;
  },
  async createDraft() {
    throw new Error(t("auth.actionFailed"));
  },
  async updateDraft() {
    throw new Error(t("auth.actionFailed"));
  },
  async sendAgreement() {
    throw new Error(t("auth.actionFailed"));
  },
  async createSelfSampleAgreement() {
    throw new Error(t("auth.actionFailed"));
  },
};

const EMPTY_MEMBER_FALLBACK: { member: Member; organization: Organization } = {
  member: {
    id: "",
    name: "",
    firstName: "",
    email: "",
    initials: "",
    orgId: "",
    savedSignatureStyle: null,
    savedSignaturePickedAt: null,
    addSelfAsSignerByDefault: true,
  },
  organization: {
    id: "",
    name: "",
    initials: "",
    logoKind: "monogram",
    timezone: "UTC",
  },
};

export interface RealDataStoreInit {
  member: Member;
  organization: Organization;
}

export function createRealDataStore(
  initial: RealDataStoreInit
): InwitnessDataStore & { setWorkspaceTimezone: (timezone: string) => void } {
  let currentMember: Member = initial.member;
  let currentOrganization: Organization = initial.organization;
  let version = 0;
  const listeners = new Set<() => void>();

  function notify() {
    version += 1;
    for (const listener of listeners) {
      listener();
    }
  }

  const memberRepo: MemberRepository = {
    async getCurrentMember() {
      return {
        member: currentMember,
        organization: currentOrganization,
      };
    },
    async saveSignatureStyle(style: SignatureStyle) {
      const result = await runClientAction(
        () => saveMemberSignatureStyleAction(currentOrganization.id, style),
        t("auth.actionFailed")
      );
      if (!result.ok) {
        throw new Error(result.error);
      }
      currentMember = result.data;
      notify();
      return currentMember;
    },
    async renameOrganization() {
      // Organization rename goes through Clerk's own organization modal.
      return currentOrganization;
    },
  };

  return {
    isSampleData: false,
    member: memberRepo,
    agreements: createAgreementsRepository(initial.member, notify),
    signing: realSigningRepository,
    setWorkspaceTimezone(timezone) {
      if (currentOrganization.timezoneInitialized) return;
      currentOrganization = { ...currentOrganization, timezone, timezoneInitialized: true };
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getVersion() {
      return version;
    },
  };
}

/** The public signer has an invitation repository without a member workspace. */
export function createEmptyDataStore(): InwitnessDataStore {
  const listeners = new Set<() => void>();
  return {
    isSampleData: false,
    member: {
      async getCurrentMember() {
        return EMPTY_MEMBER_FALLBACK;
      },
      async saveSignatureStyle() {
        throw new Error(t("auth.actionFailed"));
      },
      async renameOrganization() {
        return EMPTY_MEMBER_FALLBACK.organization;
      },
    },
    agreements: EMPTY_AGREEMENTS_REPOSITORY,
    signing: realSigningRepository,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getVersion() {
      return 0;
    },
  };
}
