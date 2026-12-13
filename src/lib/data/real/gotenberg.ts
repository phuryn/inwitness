import "server-only";

import { readUpload } from "./upload-body";
import { UploadBusyError } from "./upload-capacity";

interface ConversionOptions {
  timeoutMs: number;
  failureMessage: string;
  credentials?: readonly [string, string];
}

export async function postGotenberg(baseUrl: string, route: string, body: FormData, options: ConversionOptions) {
  const url = new URL(route, baseUrl.replace(/\/?$/, "/"));
  const signal = AbortSignal.timeout(options.timeoutMs);
  const headers = options.credentials
    ? { authorization: "Basic " + Buffer.from(options.credentials.join(":")).toString("base64") }
    : undefined;
  try {
    const response = await fetch(url, {
      method: "POST", body, cache: "no-store", redirect: "manual", signal, headers,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      if ([429, 502, 503, 504].includes(response.status)) throw new UploadBusyError();
      throw new Error(options.failureMessage);
    }
    return await readUpload(response);
  } catch (error) {
    if (error instanceof TypeError || (error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError"))) throw new UploadBusyError();
    throw error;
  }
}
