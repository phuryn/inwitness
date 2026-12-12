import "server-only";

import { readUpload } from "./upload-body";
import { UploadBusyError } from "./upload-capacity";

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
      const signal = AbortSignal.timeout(45_000);
      try {
        const response = await fetch(url, {
          method: "POST", body, cache: "no-store", redirect: "manual", signal, headers: { authorization },
        });
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          if ([429, 502, 503, 504].includes(response.status)) throw new UploadBusyError();
          throw new Error("Word conversion failed.");
        }
        return await readUpload(response);
      } catch (error) {
        if (error instanceof TypeError || (error instanceof Error &&
          (error.name === "TimeoutError" || error.name === "AbortError"))) throw new UploadBusyError();
        throw error;
      }
    },
  };
}
