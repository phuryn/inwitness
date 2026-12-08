import { z } from "zod";
import { AuthzError } from "@/lib/auth/errors";
import { requireCurrentWorkspace } from "@/lib/data/real/request";
import { workspaceExport } from "@/lib/data/real/workspace-export";

export async function GET(request: Request) {
  const workspace = z.uuid().safeParse(new URL(request.url).searchParams.get("workspace"));
  const headers = { "cache-control": "private, no-store" };
  if (request.headers.get("sec-fetch-site") !== "same-origin") return new Response(null, { status: 403, headers });
  if (!workspace.success) return new Response(null, { status: 404, headers });
  try {
    const auth = await requireCurrentWorkspace(workspace.data, "organization:manage");
    return await workspaceExport(auth);
  } catch (error) {
    return new Response(null, { status: error instanceof AuthzError ? error.status : 503, headers });
  }
}
