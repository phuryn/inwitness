import "server-only";

import { t } from "@/i18n";
import { AgreementInputError } from "./request";

export const MAX_UPLOAD_BYTES = 18_000_000;

export class UploadLimitError extends AgreementInputError {
  constructor() {
    super(t("b2.uploadTooLarge"));
  }
}

export async function readUpload(request: Pick<Request, "headers" | "body">) {
  if (Number(request.headers.get("content-length")) > MAX_UPLOAD_BYTES) {
    await request.body?.cancel().catch(() => undefined);
    throw new UploadLimitError();
  }
  const reader = request.body?.getReader();
  if (!reader) throw new AgreementInputError(t("wizard.people.pdfReadError"));
  const bytes = new Uint8Array(MAX_UPLOAD_BYTES);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return bytes.subarray(0, length);
      if (length + value.byteLength > MAX_UPLOAD_BYTES) throw new UploadLimitError();
      bytes.set(value, length);
      length += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
