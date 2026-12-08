// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import AgreementDetailPage from "@/app/agreements/[id]/page";
import MemberSignAgreementPage from "@/app/agreements/[id]/sign/page";
import NewAgreementPage from "@/app/agreements/new/page";
import NewTemplatePage from "@/app/templates/new/page";

const spies = vi.hoisted(() => ({
  agreement: vi.fn(), folders: vi.fn(), folder: vi.fn(), readSigning: vi.fn(), memberSigner: vi.fn(),
  ctx: { state: "active", auth: { workspaceId: "workspace" }, member: {}, organization: { timezone: "UTC" }, capabilities: {} },
}));
vi.mock("@/lib/auth/require-member", () => ({ requireMemberPage: async () => spies.ctx }));
vi.mock("@/lib/data/real/agreements", () => ({ readAgreement: spies.agreement, sentTemplateSource: vi.fn() }));
vi.mock("@/lib/data/real/library", () => ({
  listFolders: spies.folders, requireFolder: spies.folder, listLibraryDocuments: async () => [],
  requireLibraryDocument: vi.fn(),
}));
vi.mock("@/lib/data/real/draft-page", () => ({ assertDraftPage: async () => undefined }));
vi.mock("@/lib/data/real/signing", () => ({
  assertSigningTurn: async () => undefined, requireMemberSigner: spies.memberSigner,
  readSigning: spies.readSigning, SigningTurnError: class extends Error {},
}));
vi.mock("@/components/auth/MemberDataBridge", () => ({ MemberDataBridge: () => null }));
vi.mock("@/components/agreements/AgreementDetailView", () => ({ AgreementDetailView: () => null }));
vi.mock("@/components/signing/SigningExperience", () => ({ SigningExperience: () => null }));
vi.mock("@/components/wizard/DocumentsAndPeopleStep", () => ({ DocumentsAndPeopleStep: () => null }));
vi.mock("@/components/templates/TemplateSettingsForm", () => ({ TemplateSettingsForm: () => null }));

const folder = "00000000-0000-4000-8000-000000000001";
const params = Promise.resolve({ id: "agreement" });

beforeEach(() => {
  vi.clearAllMocks();
  spies.folders.mockResolvedValue([{ id: folder, name: "Fixture", parentId: null }]);
});

it("supplies the authorized member signing session in the initial render", async () => {
  const signer = { agreementId: "agreement", signerId: "member" };
  const initialSession = { signer: { id: signer.signerId } };
  spies.memberSigner.mockResolvedValueOnce(signer);
  spies.readSigning.mockResolvedValueOnce(initialSession);
  const page = await MemberSignAgreementPage({ params });
  expect(page.props).toMatchObject({ serverContent: true, children: { props: { initialSession } } });
  expect(spies.readSigning).toHaveBeenCalledExactlyOnceWith(signer);
});

it("starts the folder query while agreement detail is still loading", async () => {
  let finish!: (agreement: { id: string; status: string }) => void;
  spies.agreement.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const render = AgreementDetailPage({ params });
  await vi.waitFor(() => expect(spies.agreement).toHaveBeenCalledOnce());
  try {
    expect(spies.folders).toHaveBeenCalledOnce();
  } finally {
    finish({ id: "agreement", status: "waiting" });
    await render;
  }
});

it.each([["agreement", NewAgreementPage], ["template", NewTemplatePage]] as const)(
  "validates the new %s's folder from the loaded workspace folders", async (_name, page) => {
    await page({ searchParams: Promise.resolve({ folder }) });
    expect(spies.folders).toHaveBeenCalledOnce();
    expect(spies.folder).not.toHaveBeenCalled();
  },
);

