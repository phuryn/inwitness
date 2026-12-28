import { t } from "@/i18n";

export interface UploadGrant {
  uploadUrl?: string;
  contentType: string;
  ticket: string;
}

const POSTS_PDF = "x-inwitness-posts-pdf";

/** Whether this client posts PDF bytes to the app. A tab opened before that can only use an upload URL. */
export function postsPdf(headers: Headers) {
  return headers.get(POSTS_PDF) === "1";
}

export function requestUpload(path: string, payload: object, headers: Record<string, string>) {
  return postUpload<UploadGrant>(path, JSON.stringify(payload), {
    ...headers, "content-type": "application/json", [POSTS_PDF]: "1",
  });
}

async function postUpload<T>(path: string, body: Blob | string, headers: Record<string, string>, busyRetries = 0): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(path, {
      method: "POST", headers, body,
    });
    if (response.ok) return response.json();
    const detail: { error?: string; code?: string } | null = await response.json().catch(() => null);
    if (response.status === 429 && detail?.code === "upload_busy" && attempt < busyRetries) {
      await new Promise<void>((resolve) => setTimeout(resolve, 750));
      continue;
    }
    throw new Error(detail?.error ?? t("b2.uploadFailed"));
  }
}

export async function finalizeUpload<T>(path: string, grant: UploadGrant, body: Blob, headers: Record<string, string>) {
  if (!grant.uploadUrl) {
    return postUpload<T>(path, body, {
      ...headers, "content-type": grant.contentType, "x-inwitness-ticket": grant.ticket,
    }, 2);
  }
  const stored = await fetch(grant.uploadUrl, {
    method: "PUT", headers: { "content-type": grant.contentType }, body,
    credentials: "omit", redirect: "error", cache: "no-store",
  }).catch(() => null);
  if (!stored?.ok) throw new Error(t("b2.uploadFailed"));
  return postUpload<T>(path, JSON.stringify({ ticket: grant.ticket }), { ...headers, "content-type": "application/json" }, 2);
}

export async function uploadLibraryFile(
  workspaceId: string, file: File,
  target: { operation: "upload"; folderId: string | null } | { operation: "replace"; documentId: string },
) {
  const headers = { "x-inwitness-workspace": workspaceId };
  const grant = await requestUpload("/api/library", { fileName: file.name, size: file.size, target }, headers);
  return finalizeUpload<{ id: string }>("/api/library", grant, file, headers);
}
