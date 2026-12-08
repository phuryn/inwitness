import "server-only";

import { Buffer } from "node:buffer";
import { Readable } from "node:stream";
import { ZipFile } from "yazl";
import { t } from "@/i18n";
import { requireWorkspaceAccess } from "@/lib/auth/guards";
import type { VerifiedMemberAuth } from "@/lib/auth/session";
import { completionFileName } from "@/lib/data/completion-files";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import type { AgreementRow } from "@/lib/supabase/types";
import { readFinalObject } from "./completion";
import { readExportCertificate } from "./completion-proof";
import { AgreementInputError, checkDb } from "./request";

export function agreementArchive(
  rows: AgreementRow[],
  signed = readFinalObject,
  certificate = readExportCertificate,
) {
  const zip = new ZipFile();
  const output = zip.outputStream as Readable;
  zip.on("error", (error: Error) => output.destroy(error));
  for (const row of rows) {
    for (const [file, load] of [["signed", signed], ["certificate", certificate]] as const) {
      const name = `${row.reference}/${completionFileName(row.title, row.reference, file)}`;
      zip.addReadStreamLazy(name, { compress: false }, (callback) => {
        void load(row).then((bytes) => callback(null, Readable.from([Buffer.from(bytes)])), (error: unknown) => {
          output.destroy(error instanceof Error ? error : new Error(t("proof.unavailable")));
        });
      });
    }
  }
  zip.end();
  return output;
}

async function* completeExport(rows: AgreementRow[], record: () => Promise<void>) {
  yield* agreementArchive(rows);
  await record();
}

export async function workspaceExport(auth: VerifiedMemberAuth) {
  requireWorkspaceAccess(auth.workspaceId, auth, "organization:manage");
  const db = getSupabaseAdmin();
  const scope = { p_workspace_id: auth.workspaceId };
  const fingerprint = await db.rpc("workspace_export_fingerprint", scope);
  checkDb(fingerprint.error);
  if (!fingerprint.data) throw new Error(t("auth.actionFailed"));

  const rows: AgreementRow[] = [];
  const pageSize = 100;
  let after: string | undefined;
  for (;;) {
    const query = db.from("agreements").select().eq("workspace_id", auth.workspaceId)
      .eq("status", "completed").order("id").limit(pageSize);
    const { data, error } = await (after ? query.gt("id", after) : query);
    checkDb(error);
    if (!data?.length) break;
    rows.push(...data);
    if (data.length < pageSize) break;
    after = data.at(-1)?.id;
  }
  const exportFingerprint = fingerprint.data;
  const body = awaitableArchive(rows, async () => {
    const { data, error } = await db.rpc("record_workspace_final_export", {
      ...scope, p_member_id: auth.memberId, p_fingerprint: exportFingerprint,
    });
    checkDb(error);
    if (!data) throw new AgreementInputError(t("erase.exportRequired"));
  });
  return new Response(body, {
    headers: {
      "cache-control": "private, no-store",
      "content-type": "application/zip",
      "content-disposition": 'attachment; filename="Inwitness-final-export.zip"',
      "x-content-type-options": "nosniff",
    },
  });
}

function awaitableArchive(rows: AgreementRow[], record: () => Promise<void>) {
  return Readable.toWeb(Readable.from(completeExport(rows, record), { objectMode: false })) as ReadableStream<Uint8Array>;
}
