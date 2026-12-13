import "server-only";

import { renderChromium } from "@/lib/data/real/chromium";
import { UploadLimitError } from "@/lib/data/real/upload-body";
import { UploadBusyError } from "@/lib/data/real/upload-capacity";
import { error, type ResolvedAgreementMarkdown } from "./model";
import { toPrintHtml } from "./print";
import { checkRenderedPdf, pdfSizeIssue, type AgreementRenderResult } from "./rendered-pdf";

export async function renderAgreement(model: ResolvedAgreementMarkdown): Promise<AgreementRenderResult> {
  const print = toPrintHtml(model);
  let pdf: Uint8Array<ArrayBuffer>;
  try {
    pdf = await renderChromium(print);
  } catch (cause) {
    if (cause instanceof UploadLimitError) return { ok: false, issues: [pdfSizeIssue()] };
    const issue = cause instanceof UploadBusyError
      ? error("RENDER_BUSY", "The agreement renderer is busy. Try again shortly.")
      : error("RENDER_FAILED", "The agreement PDF could not be rendered. Try again or contact support if it keeps failing.");
    return { ok: false, issues: [issue] };
  }
  return checkRenderedPdf(pdf, print.expectedFields);
}
