import { t } from "@/i18n";

export interface UploadGrant {
  uploadUrl: string;
  contentType: string;
  ticket: string;
}

export async function uploadControl<T>(path: string, payload: object, headers: Record<string, string>): Promise<T> {
  const response = await fetch(path, {
    method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const detail: { error?: string } | null = await response.json().catch(() => null);
    throw new Error(detail?.error ?? t("b2.uploadFailed"));
  }
  return response.json();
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
  return uploadControl<{ id: string }>("/api/library", { ticket: grant.ticket }, headers);
}
