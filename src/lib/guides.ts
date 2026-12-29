import { joinNames, t, type TranslationKey } from "@/i18n";
import { mcpCapabilityRestrictions, mcpFaqCapabilities } from "@/i18n/en";
import { MAX_UPLOAD_BYTES } from "@/lib/data/real/upload-body";
import { DAY_MS } from "@/lib/domain/agreement-schedule";
import { MAX_PDF_PAGES } from "@/lib/pdf/freeze";
import { mcpToolLimits } from "@/lib/mcp/tools";
import { claudeDirectoryListingUrl, connectGuidePath, connectGuideSlug } from "./guide-paths";

export { guidePath, guidesIndex } from "./guide-paths";

export type GuidePictureSize = {
  id: string;
  width: number;
  height: number;
};

export type GuidePicture = GuidePictureSize & {
  step: TranslationKey;
  alt: TranslationKey;
  mobile: GuidePictureSize & { media: string };
};

// Match the editor, shell drawer, stacked columns and signer rows in design/kit.css.
const fieldDisclosure = "(max-width: 1080px)";
const workspaceDrawer = "(max-width: 900px)";
const stackedColumns = "(max-width: 768px)";
const compactSignerRows = "(max-width: 520px)";
// The email uses a fluid 600 px paper width. PDF and agent excerpts have no app breakpoint.
const narrowEmail = "(max-width: 600px)";
const narrowExcerpt = "(width < 640px)";

function picture(
  id: string, step: TranslationKey, height: number, alt: TranslationKey, media: string, mobileHeight: number, width = 720,
): GuidePicture {
  return { id, step, alt, width, height,
    mobile: { id: `${id}-mobile`, width: 320, height: mobileHeight, media } };
}

type GuideControl = {
  label: TranslationKey;
  file: `src/${string}.tsx`;
};

export type Guide = {
  slug: string;
  title: TranslationKey;
  summary: TranslationKey;
  lastModified: string;
  atGlance: readonly [need: TranslationKey, steps: TranslationKey, result: TranslationKey];
  pictures: readonly [GuidePicture, ...GuidePicture[]];
  thumbnail?: GuidePictureSize;
  steps: readonly {
    title: TranslationKey;
    paragraphs: readonly TranslationKey[];
    flow?: readonly TranslationKey[];
    note?: { tone: "tip" | "caution"; text: TranslationKey };
    legend?: readonly {
      label: TranslationKey;
      name?: string;
      state: "bad" | "warn";
      icon: "close" | "clock";
      description: TranslationKey;
    }[];
  }[];
  controls: Readonly<Record<string, GuideControl>>;
  numbers: Readonly<Record<string, number>>;
  links?: Readonly<Record<string, { href: string; label: TranslationKey }>>;
  text?: Readonly<Record<string, string>>;
};

const people = "src/components/wizard/DocumentsAndPeopleStep.tsx";
const fields = "src/components/wizard/FieldEditorStep.tsx";
const review = "src/components/wizard/ReviewAndSendStep.tsx";
const templateList = "src/components/templates/TemplatesWorkspace.tsx";
const templateSettings = "src/components/templates/TemplateSettingsForm.tsx";
const useTemplate = "src/components/templates/UseTemplateForm.tsx";
const detail = "src/components/agreements/AgreementDetailView.tsx";
const downloads = "src/components/agreements/CompletionDownloadLinks.tsx";

export const guides: readonly Guide[] = [
  {
    slug: "send-an-agreement-for-signature",
    title: "guides.send.title",
    summary: "guides.send.summary",
    lastModified: "2026-12-29",
    atGlance: ["guides.send.need", "guides.send.actions", "guides.send.result"],
    pictures: [
      picture("send-upload", "guides.send.upload", 383, "guides.picture.send-upload", stackedColumns, 354),
      picture("send-people", "guides.send.people", 419, "guides.picture.send-people", stackedColumns, 752),
      picture("send-fields", "guides.send.fields", 609, "guides.picture.send-fields", fieldDisclosure, 784),
      picture("send-review", "guides.send.review", 378, "guides.picture.send-review", stackedColumns, 539),
    ],
    steps: [
      { title: "guides.send.upload", paragraphs: ["guides.send.start", "guides.send.uploadFile", "guides.send.fileLimits", "guides.pdfIncomplete", "guides.pdfImageTooLarge", "guides.send.deleteDraft"] },
      { title: "guides.send.people", paragraphs: ["guides.send.addPeople", "guides.send.addCopies"] },
      { title: "guides.send.fields", paragraphs: ["guides.send.placeFields", "guides.send.reviewNext"] },
      { title: "guides.send.review", paragraphs: ["guides.send.checkAndSend", "review.emailSignersHelp", "guides.send.blocked", "guides.send.afterSending", "guides.send.checkJunk"] },
    ],
    controls: {
      sendDocument: { label: "homeFirst.sendDocument", file: "src/components/agreements/FirstRunHome.tsx" },
      newAgreement: { label: "agreements.newAgreement", file: "src/components/agreements/AgreementsList.tsx" },
      sendForSignature: { label: "agreements.newMenu.sendForSignature", file: "src/components/agreements/AgreementsList.tsx" },
      upload: { label: "wizard.people.uploadButton", file: people },
      deleteDraft: { label: "erase.draft", file: "src/components/agreements/DeleteAgreementButton.tsx" },
      keepEditing: { label: "erase.keepEditing", file: "src/components/agreements/DeleteAgreementButton.tsx" },
      addSigner: { label: "wizard.people.addSignerButton", file: people },
      removeSelf: { label: "wizard.people.dontNeedToSign", file: people },
      addCopy: { label: "wizard.people.addCopyButton", file: people },
      nextFields: { label: "wizard.people.nextFields", file: people },
      placingFor: { label: "editor.placingFor", file: fields },
      signature: { label: "editor.fieldType.signature", file: fields },
      nextReview: { label: "editor.nextReview", file: fields },
      signNow: { label: "review.signNowAction", file: review },
    },
    text: { addFieldForSigner: t("editor.paletteMobileSummary", { name: "Oliver" }) },
    numbers: {
      maxUploadMb: MAX_UPLOAD_BYTES / 1_000_000,
      maxPdfPages: MAX_PDF_PAGES,
    },
  },
  {
    slug: "add-signers-and-set-the-signing-order",
    title: "guides.people.title",
    summary: "guides.people.summary",
    lastModified: "2026-12-28",
    atGlance: ["guides.people.need", "guides.people.actions", "guides.people.result"],
    pictures: [
      picture("people-order", "guides.people.order", 347, "guides.picture.people-order", compactSignerRows, 355),
      picture("people-invitation", "guides.people.invitation", 536, "guides.picture.people-invitation", narrowEmail, 555),
    ],
    steps: [
      { title: "guides.people.recipients", paragraphs: ["guides.people.add", "guides.people.self"] },
      {
        title: "guides.people.order",
        paragraphs: ["guides.people.together", "guides.people.inOrder"],
        flow: ["guides.people.flowFirst", "guides.people.flowRelease", "guides.people.flowNext"],
      },
      { title: "guides.people.invitation", paragraphs: ["guides.people.outside"] },
    ],
    controls: {
      addSigner: { label: "wizard.people.addSignerButton", file: people },
      addCopy: { label: "wizard.people.addCopyButton", file: people },
      removeSelf: { label: "wizard.people.dontNeedToSign", file: people },
      addSelf: { label: "wizard.people.addMeBack", file: people },
      order: { label: "order.switch", file: people },
    },
    numbers: {},
  },
  {
    slug: "create-and-use-a-template",
    title: "guides.template.title",
    summary: "guides.template.summary",
    lastModified: "2026-12-28",
    atGlance: ["guides.template.need", "guides.template.actions", "guides.template.result"],
    thumbnail: { id: "template-roles-thumbnail", width: 720, height: 367 },
    pictures: [
      picture("template-roles", "guides.template.create", 523, "guides.picture.template-roles", stackedColumns, 654),
      picture("template-fields", "guides.template.fields", 768, "guides.picture.template-fields", stackedColumns, 881),
      picture("template-use", "guides.template.send", 547, "guides.picture.template-use", stackedColumns, 685),
    ],
    steps: [
      { title: "guides.template.create", paragraphs: ["guides.template.document", "guides.pdfIncomplete", "guides.template.people"] },
      { title: "guides.template.fields", paragraphs: ["templates.overlayHelp", "guides.template.place"] },
      {
        title: "guides.template.send",
        paragraphs: ["guides.template.use", "guides.template.review", "guides.template.agent"],
        flow: ["guides.template.flowTemplate", "guides.template.flowDraft", "guides.template.flowSend"],
      },
    ],
    controls: {
      templates: { label: "templates.allFolders", file: "src/components/shell/AppShell.tsx" },
      saveAsTemplate: { label: "templates.saveFromAgreement", file: "src/components/library/LibraryWorkspace.tsx" },
      newTemplate: { label: "templates.new", file: templateList },
      fromLibrary: { label: "templates.fromLibrary", file: templateSettings },
      signerRole: { label: "templates.addSigner", file: templateSettings },
      copyRole: { label: "templates.addCopy", file: templateSettings },
      save: { label: "templates.save", file: templateSettings },
      senderText: { label: "templates.valueField", file: "src/components/templates/TemplateFieldEditor.tsx" },
      use: { label: "templates.use", file: templateList },
      continueReview: { label: "templates.review", file: useTemplate },
      continueFields: { label: "templates.placeMissing", file: useTemplate },
    },
    numbers: {},
    links: { connect: { href: connectGuidePath, label: "guides.connect.title" } },
  },
  {
    slug: "track-an-agreement",
    title: "guides.track.title",
    summary: "guides.track.summary",
    lastModified: "2026-12-26",
    atGlance: ["guides.track.need", "guides.track.actions", "guides.track.result"],
    pictures: [
      picture("track-follow-up", "guides.track.followUp", 768, "guides.picture.track-follow-up", stackedColumns, 557),
      picture("track-replace", "guides.track.replace", 273, "guides.picture.track-replace", stackedColumns, 308),
    ],
    steps: [
      {
        title: "guides.track.status",
        paragraphs: ["guides.track.open", "guides.track.linkState"],
        legend: [
          { label: "closure.statusDeclinedBy", name: "Oliver Grant", state: "bad", icon: "close", description: "guides.track.declined" },
          { label: "closure.statusVoided", state: "bad", icon: "close", description: "guides.track.voided" },
          { label: "closure.statusExpired", state: "warn", icon: "clock", description: "guides.track.expired" },
        ],
      },
      { title: "guides.track.followUp", paragraphs: ["guides.track.checkJunk", "guides.track.reminder", "guides.track.schedule", "guides.track.correction"] },
      { title: "guides.track.replace", paragraphs: ["guides.track.void", "guides.track.copy"] },
    ],
    controls: {
      remind: { label: "schedule.remind", file: detail },
      editSchedule: { label: "schedule.edit", file: "src/components/agreements/AgreementScheduleCard.tsx" },
      correct: { label: "schedule.correct", file: detail },
      correctEmail: { label: "schedule.correctEmail", file: detail },
      saveResend: { label: "schedule.saveResend", file: "src/components/agreements/CorrectSignerDialog.tsx" },
      more: { label: "proof.more", file: detail },
      void: { label: "closure.void", file: detail },
      voidAgreement: { label: "closure.voidConfirm", file: "src/components/agreements/AgreementClosureDialog.tsx" },
      copy: { label: "closure.copyEdit", file: detail },
    },
    numbers: { manualReminderHours: DAY_MS / (60 * 60 * 1000) },
  },
  {
    slug: "download-and-check-the-signed-pdf",
    title: "guides.download.title",
    summary: "guides.download.summary",
    lastModified: "2026-12-25",
    atGlance: ["guides.download.need", "guides.download.actions", "guides.download.result"],
    pictures: [
      picture("download-files", "guides.download.agreement", 358, "guides.picture.download-files", stackedColumns, 486),
      picture("download-email", "guides.download.email", 597, "guides.picture.download-email", narrowEmail, 642),
      picture("download-certificate", "guides.download.check", 228, "guides.picture.download-certificate", narrowExcerpt, 204),
    ],
    steps: [
      { title: "guides.download.agreement", paragraphs: ["guides.download.files"] },
      { title: "guides.download.email", paragraphs: ["guides.download.recipients", "guides.download.certificateHelp"] },
      {
        title: "guides.download.check",
        paragraphs: ["guides.download.verify", "guides.download.signerIdentity"],
        note: { tone: "tip", text: "guides.download.saveBoth" },
      },
    ],
    controls: {
      download: { label: "detail.downloadHeading", file: detail },
      combined: { label: "proof.combined", file: downloads },
      pdf: { label: "proof.signed", file: downloads },
      certificate: { label: "proof.certificate", file: downloads },
      more: { label: "proof.more", file: detail },
      signedPdf: { label: "proof.signed", file: detail },
    },
    numbers: {},
    links: { howSigningWorks: { href: "/how-signing-works", label: "landing.nav.howItWorks" } },
  },
  {
    slug: connectGuideSlug,
    title: "guides.connect.title",
    summary: "guides.connect.summary",
    lastModified: "2026-12-13",
    atGlance: ["guides.connect.need", "guides.connect.actions", "guides.connect.result"],
    thumbnail: { id: "connect-progress-thumbnail", width: 468, height: 219 },
    pictures: [
      picture("connect-workspace", "guides.connect.start", 273, "guides.picture.connect-workspace", workspaceDrawer, 462, 576),
      picture("connect-progress", "guides.connect.access", 219, "guides.picture.connect-progress", narrowExcerpt, 209),
    ],
    steps: [
      {
        title: "guides.connect.start",
        paragraphs: ["guides.connect.account", "guides.connect.chooseOrganization"],
        note: { tone: "caution", text: "guides.connect.checkOrganization" },
      },
      { title: "guides.connect.chatgpt", paragraphs: ["guides.connect.chatgptPending"] },
      { title: "guides.connect.claude", paragraphs: ["guides.connect.claudeDirectory"] },
      { title: "guides.connect.access", paragraphs: ["guides.connect.can", "guides.connect.cannot", "guides.connect.identity", "guides.connect.preview"] },
      { title: "guides.connect.limits", paragraphs: ["guides.connect.recent", "guides.connect.progress", "guides.connect.templates", "guides.connect.send"] },
      {
        title: "guides.connect.advanced",
        paragraphs: [
          "guides.connect.server", "guides.connect.chatgptDesktop", "guides.connect.chatgptAuth", "guides.connect.chatgptWeb",
          "guides.connect.claudeDesktop", "guides.connect.claudeAlternate",
        ],
      },
    ],
    controls: {
      openMenu: { label: "common.openMenu", file: "src/components/shell/AppShell.tsx" },
    },
    numbers: {
      recentMin: mcpToolLimits.recentMin,
      recentMax: mcpToolLimits.recentMax,
      recentDefault: mcpToolLimits.recentDefault,
      templatePageSize: mcpToolLimits.templatePageSize,
      deadlineMin: mcpToolLimits.deadlineMin,
      deadlineMax: mcpToolLimits.deadlineMax,
      deadlineDefault: mcpToolLimits.deadlineDefault,
      previewMinutes: mcpToolLimits.previewMinutes,
    },
    links: {
      chatgptWeb: { href: "https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt", label: "guides.connect.chatgptWebLabel" },
      claudeDirectory: { href: claudeDirectoryListingUrl, label: "guides.connect.claudeDirectoryLabel" },
      claudeHelp: { href: "https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp", label: "guides.connect.claudeHelp" },
    },
    text: {
      serverUrl: t("landing.faq.mcp.url"),
      actions: joinNames(Object.values(mcpFaqCapabilities)),
      restrictions: mcpCapabilityRestrictions,
    },
  },
];
