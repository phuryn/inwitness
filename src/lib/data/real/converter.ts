import "server-only";

import { readUpload } from "./upload-body";

export interface WordConverter {
  toPdf(bytes: Uint8Array<ArrayBuffer>, fileName: string, contentType: string): Promise<Uint8Array<ArrayBuffer>>;
}

export function gotenbergConverter(baseUrl: string, username: string, password: string): WordConverter {
  const authorization = "Basic " + Buffer.from(`${username}:${password}`).toString("base64");
  return {
    async toPdf(bytes, fileName, contentType) {
      const body = new FormData();
      body.append("files", new Blob([bytes], { type: contentType }), fileName);
      const url = new URL("forms/libreoffice/convert", baseUrl.replace(/\/?$/, "/"));
      const response = await fetch(url, {
        method: "POST", body, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(45_000),
        headers: { authorization },
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error("Word conversion failed.");
      }
      return readUpload(response);
    },
  };
}
