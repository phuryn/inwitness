import { t } from "@/i18n";

export interface UploadGrant {
  uploadUrl: string;
  contentType: string;
  ticket: string;
}

export async function uploadControl<T>(path: string, payload: object, headers: Record<string, string>, busyRetries = 0): Promise<T> {
  const body = JSON.stringify(payload);
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(path, {
      method: "POST", headers: { ...headers, "content-type": "application/json" }, body,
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

export function finalizeUpload<T>(path: string, ticket: string, headers: Record<string, string>) {
  return uploadControl<T>(path, { ticket }, headers, 2);
}

export async function putUpload(grant: UploadGrant, body: Blob) {
  const stored = await fetch(grant.uploadUrl, {
    method: "PUT", headers: { "content-type": grant.contentType }, body,
    credentials: "omit", redirect: "error", cache: "no-store",
  }).catch(() => null);
  if (!stored?.ok) throw new Error(t("b2.uploadFailed"));
}

export async function uploadLibraryFile(
  workspaceId: string, file: File,
  target: { operation: "upload"; folderId: string | null } | { operation: "replace"; documentId: string },
) {
  const headers = { "x-inwitness-workspace": workspaceId };
  const grant = await uploadControl<UploadGrant>("/api/library", { fileName: file.name, size: file.size, target }, headers);
  await putUpload(grant, file);
  return finalizeUpload<{ id: string }>("/api/library", grant.ticket, headers);
}
