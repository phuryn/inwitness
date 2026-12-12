import "server-only";

import { t } from "@/i18n";
import { AgreementInputError } from "./request";

export const MAX_UPLOAD_BYTES = 18_000_000;

export class UploadLimitError extends AgreementInputError {
  constructor() {
    super(t("b2.uploadTooLarge"));
  }
}

export function checkDeclaredUploadSize(request: Pick<Request, "headers" | "body">) {
  return checkDeclaredBodySize(request, MAX_UPLOAD_BYTES, () => new UploadLimitError());
}

export async function readUpload(request: Pick<Request, "headers" | "body">) {
  return readBoundedBody(request, MAX_UPLOAD_BYTES, () => new UploadLimitError(),
    () => new AgreementInputError(t("wizard.people.pdfReadError")));
}

async function checkDeclaredBodySize(request: Pick<Request, "headers" | "body">, limit: number, tooLarge: () => Error) {
  if (Number(request.headers.get("content-length")) > limit) {
    await request.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }
}

export async function readBoundedBody(
  request: Pick<Request, "headers" | "body">, limit: number, tooLarge: () => Error, missingBody?: () => Error,
) {
  await checkDeclaredBodySize(request, limit, tooLarge);
  const reader = request.body?.getReader();
  if (!reader) {
    if (missingBody) throw missingBody();
    return new Uint8Array();
  }
  const bytes = new Uint8Array(limit);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return bytes.subarray(0, length);
      if (length + value.byteLength > limit) throw tooLarge();
      bytes.set(value, length);
      length += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
