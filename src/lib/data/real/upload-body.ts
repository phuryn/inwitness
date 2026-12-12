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
  const header = request.headers.get("content-length");
  const declared = header !== null && /^\d+$/.test(header) ? Number(header) : undefined;
  if (declared !== undefined && declared > limit) {
    await request.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }
  return declared;
}

export async function readBoundedBody(
  request: Pick<Request, "headers" | "body">, limit: number, tooLarge: () => Error, missingBody?: () => Error,
) {
  const declared = await checkDeclaredBodySize(request, limit, tooLarge);
  const reader = request.body?.getReader();
  if (!reader) {
    if (missingBody) throw missingBody();
    return new Uint8Array();
  }
  let bytes = new Uint8Array(declared ?? Math.min(64 * 1024, limit));
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return bytes.subarray(0, length);
      const nextLength = length + value.byteLength;
      if (nextLength > limit) throw tooLarge();
      if (nextLength > bytes.byteLength) {
        const grown = new Uint8Array(Math.min(limit, Math.max(nextLength, bytes.byteLength * 2)));
        grown.set(bytes.subarray(0, length));
        bytes = grown;
      }
      bytes.set(value, length);
      length = nextLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
