import "server-only";

import { postGotenberg } from "./gotenberg";

export interface WordConverter {
  toPdf(bytes: Uint8Array<ArrayBuffer>, fileName: string, contentType: string): Promise<Uint8Array<ArrayBuffer>>;
}

export function gotenbergConverter(baseUrl: string, username: string, password: string): WordConverter {
  return {
    async toPdf(bytes, fileName, contentType) {
      const body = new FormData();
      body.append("files", new Blob([bytes], { type: contentType }), fileName);
      return postGotenberg(baseUrl, "forms/libreoffice/convert", body, {
        timeoutMs: 45_000, failureMessage: "Word conversion failed.", credentials: [username, password],
      });
    },
  };
}
