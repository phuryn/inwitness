import type { TranslationKey } from "@/i18n";
import { MAX_UPLOAD_BYTES } from "@/lib/data/real/upload-body";
import { MAX_PDF_PAGES } from "@/lib/pdf/freeze";

type GuideControl = {
  label: TranslationKey;
  file: `src/${string}.tsx`;
};

export type Guide = {
  slug: string;
  title: TranslationKey;
  summary: TranslationKey;
  lastModified: string;
  steps: readonly {
    title: TranslationKey;
    paragraphs: readonly TranslationKey[];
  }[];
  controls: Readonly<Record<string, GuideControl>>;
  numbers: Readonly<Record<string, number>>;
};

export const guidesIndex = {
  path: "/guides",
  title: "guides.title",
  summary: "guides.summary",
  lastModified: "2026-12-08",
} as const;

const people = "src/components/wizard/DocumentsAndPeopleStep.tsx";
const fields = "src/components/wizard/FieldEditorStep.tsx";
const review = "src/components/wizard/ReviewAndSendStep.tsx";

export const guides: readonly Guide[] = [
  {
    slug: "send-an-agreement-for-signature",
    title: "guides.send.title",
    summary: "guides.send.summary",
    lastModified: "2026-12-08",
    steps: [
      { title: "guides.send.upload", paragraphs: ["guides.send.start", "guides.send.uploadFile", "guides.send.fileLimits"] },
      { title: "guides.send.people", paragraphs: ["guides.send.addPeople", "guides.send.addCopies"] },
      { title: "guides.send.fields", paragraphs: ["guides.send.placeFields", "guides.send.reviewNext"] },
      { title: "guides.send.review", paragraphs: ["guides.send.checkAndSend", "guides.send.afterSending"] },
    ],
    controls: {
      sendDocument: { label: "homeFirst.sendDocument", file: "src/components/agreements/FirstRunHome.tsx" },
      newAgreement: { label: "agreements.newAgreement", file: "src/components/agreements/AgreementsList.tsx" },
      sendForSignature: { label: "agreements.newMenu.sendForSignature", file: "src/components/agreements/AgreementsList.tsx" },
      upload: { label: "wizard.people.uploadButton", file: people },
      addSigner: { label: "wizard.people.addSignerButton", file: people },
      removeSelf: { label: "wizard.people.dontNeedToSign", file: people },
      addCopy: { label: "wizard.people.addCopyButton", file: people },
      nextFields: { label: "wizard.people.nextFields", file: people },
      placingFor: { label: "editor.placingFor", file: fields },
      signature: { label: "editor.fieldType.signature", file: fields },
      nextReview: { label: "editor.nextReview", file: fields },
      signNow: { label: "review.signNowAction", file: review },
    },
    numbers: {
      maxUploadMb: MAX_UPLOAD_BYTES / 1_000_000,
      maxPdfPages: MAX_PDF_PAGES,
    },
  },
];

export function guidePath(slug: string): `${typeof guidesIndex.path}/${string}` {
  return `${guidesIndex.path}/${slug}`;
}
