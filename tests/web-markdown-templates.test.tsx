// @vitest-environment node
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { startMarkdownTemplateDraftAction } from "@/app/actions/agreements";
import TemplatePage from "@/app/templates/[id]/page";
import UseTemplatePage from "@/app/templates/[id]/use/page";
import { GET as templateFile } from "@/app/templates/[id]/file/route";
import { GET as templateSource } from "@/app/templates/[id]/source/route";
import { TemplatesWorkspace } from "@/components/templates/TemplatesWorkspace";
import { applyValues, parse } from "@/lib/agreement-markdown";
import type { MemberProfile, VerifiedMemberAuth } from "@/lib/auth/session";
import { deleteTemplate, listTemplates } from "@/lib/data/real/templates";
import { McpError } from "@/lib/mcp/access";
import { McpIssueError } from "@/lib/mcp/document-render";
import type { TemplateRow } from "@/lib/supabase/types";

const mocks = vi.hoisted(() => ({
  session: vi.fn(), profile: vi.fn(), select: vi.fn(), remove: vi.fn(), storage: vi.fn(),
  preview: vi.fn(), readPreview: vi.fn(), render: vi.fn(), start: vi.fn(), redirect: vi.fn(),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "sec-fetch-site": "same-origin" }) }));
vi.mock("next/navigation", () => ({
  notFound: () => { throw new Error("404"); },
  redirect: (url: string) => { mocks.redirect(url); throw new Error("redirect"); },
  useRouter: () => ({}),
  usePathname: () => "/templates",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/auth/session", () => ({ verifySession: mocks.session, getMemberProfile: mocks.profile }));
vi.mock("@/lib/data/real/agreements", () => ({ startRenderedDraft: mocks.start }));
vi.mock("@/lib/mcp/document-render", async (original) => ({
  ...await original<typeof import("@/lib/mcp/document-render")>(),
  renderTemplate: mocks.render, renderTemplatePreview: mocks.preview, readTemplatePreview: mocks.readPreview,
}));
vi.mock("@/components/auth/MemberDataBridge", () => ({
  MemberDataBridge: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/shell/AppShell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/components/templates/TemplateSettingsForm", () => ({ TemplateSettingsForm: () => <div>PDF settings</div> }));
vi.mock("@/components/templates/UseTemplateForm", () => ({ UseTemplateForm: () => <div>Use form</div> }));
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseAdmin: () => ({
    storage: { from: mocks.storage },
    from(table: string) {
      const filters: Record<string, unknown> = {};
      let deleting = false;
      const query = {
        select: () => query,
        delete: () => { deleting = true; return query; },
        eq: (key: string, value: unknown) => { filters[key] = value; return query; },
        is: (key: string, value: unknown) => { filters[key] = value; return query; },
        order: () => query,
        range: () => mocks.select(table, filters, false),
        maybeSingle: () => deleting ? mocks.remove(table, filters) : mocks.select(table, filters, true),
        then: (resolve: (result: unknown) => void) => Promise.resolve(mocks.select(table, filters, false)).then(resolve),
      };
      return query;
    },
  }),
}));

const id = "ad220226-eddd-471a-9baa-cf29572e7f70";
const pdfId = "9acbd30d-45e8-47d1-97b8-4a2d92316ca0";
const foreignId = "1e073b66-077f-4829-b96e-aee15cb0b05a";
const folderId = "d5499303-37d1-47d3-b9ec-facd9f296a00";
const workspace = "workspace";
const date = "2026-12-02T10:00:00Z";
const profile: MemberProfile = {
  member: { id: "author", orgId: workspace, name: "Alex Morgan", firstName: "Alex", initials: "AM", email: "alex@example.test",
    savedSignatureStyle: null, savedSignaturePickedAt: null, addSelfAsSignerByDefault: false },
  organization: { id: workspace, name: "Fernhill Studio", initials: "FS", logoKind: "monogram", timezone: "Europe/Warsaw" },
};
const role = { id: "client", label: "Client", kind: "signer" as const };
const field = { id: "signature", signerId: role.id, type: "signature", required: true,
  rect: { page: 1, x: 90, y: 120, width: 180, height: 28 } };
const markdown: TemplateRow = {
  id, workspace_id: workspace, author_id: "author", author_name: "Alex Morgan", editor_name: "Alex Morgan",
  name: "Design & review", revision: 3, format: "markdown", folder_id: null, save_folder_id: folderId,
  created_at: date, updated_at: date, last_used_at: null, used_count: 0,
  definition: { roles: [role], variables: [
    { id: "scope", label: "Scope", multiline: true, required: true, default: "Design review\nTwo revisions" },
    { id: "notes", label: "Notes", multiline: false, required: false },
  ] },
  language: null, file_name: null, original_name: null, page_count: null, byte_size: null, sha256: null,
};
const pdf = { ...markdown, id: pdfId, format: "pdf", name: "Paper design", folder_id: folderId,
  language: "English", file_name: "design.pdf", definition: { roles: [role], values: [], fields: [field], signInOrder: false } };
const source = `---
title: Design & review
roles:
  - { id: client, label: Client }
variables:
  scope:
    label: Scope
    multiline: true
    default: |-
      Design review
      Two revisions
  notes: { label: Notes, required: false }
---
# Agreement

{{scope}}
{{notes}}

[[signature role=client]]
`;
const auth = (memberId = "author", orgRole = "org:member"): VerifiedMemberAuth => ({
  kind: "active", workspaceId: workspace, workspaceTimezone: "Europe/Warsaw",
  clerkUserId: `user_${memberId}`, clerkOrgId: "org_fern", memberId, orgRole,
});
const params = (value = id) => ({ params: Promise.resolve({ id: value }) });
const request = new Request("http://localhost/templates/file");

beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue(auth());
  mocks.profile.mockResolvedValue(profile);
  mocks.preview.mockResolvedValue({});
  mocks.select.mockImplementation((table: string, filters: Record<string, unknown>, single: boolean) => {
    const records = table === "templates" ? [markdown, pdf, { ...markdown, id: foreignId, workspace_id: "foreign" }]
      : table === "markdown_template_versions" ? [{
        template_id: id, workspace_id: workspace, version: 3, created_at: date,
        name: "../\\Résumé\"\r\nQ4", source: "\\x" + Buffer.from(source).toString("hex"),
      }] : table === "folders" ? [{ id: folderId, workspace_id: workspace, name: "Design" }] : [];
    const matching = records.filter((row) => Object.entries(filters).every(([key, value]) => Reflect.get(row, key) === value));
    return { data: single ? matching[0] ?? null : matching, error: null };
  });
  mocks.remove.mockResolvedValue({ data: { id }, error: null });
});

it("lists Markdown with its format and agent attribution beside PDF templates", async () => {
  const templates = await listTemplates(auth());
  expect(templates.map(({ id }) => id)).toEqual([id, pdfId]);
  const html = renderToStaticMarkup(<TemplatesWorkspace folders={[]} organization={profile.organization} templates={templates} />);
  expect(html).toContain(">Markdown<");
  expect(html).toContain("Saved by an agent");
  expect(html).toContain(`href="/templates/${id}"`);
  expect(html).toContain("English");
  await expect(listTemplates(auth(), null)).resolves.toMatchObject([{ id, format: "markdown" }]);
});

it("returns 404 on the template page for a non-member or a foreign ID", async () => {
  mocks.session.mockResolvedValueOnce({ kind: "unauthenticated" });
  await expect(TemplatePage(params())).rejects.toThrow("404");
  await expect(TemplatePage(params(foreignId))).rejects.toThrow("404");
  expect(mocks.redirect).not.toHaveBeenCalled();
  expect(mocks.preview).not.toHaveBeenCalled();
});

it.each([["author", "org:member", true], ["admin", "org:admin", true], ["colleague", "org:member", false]])(
  "opens the Markdown template for %s and shows Delete according to permission", async (memberId, orgRole, canDelete) => {
    mocks.session.mockResolvedValue(auth(memberId, orgRole));
    const html = renderToStaticMarkup(await TemplatePage(params()));
    expect(html).toContain("Design &amp; review");
    expect(html).toContain("Asked when sending");
    expect(html.includes(">Delete template<")).toBe(canDelete);
  },
);

it("leaves Use and download available with a retry time when rendering is limited", async () => {
  mocks.preview.mockRejectedValue(new McpError(429, "mcp_render_limit", "render limited", 120));
  const html = renderToStaticMarkup(await TemplatePage(params()));
  expect(html).toContain("pages can");
  expect(html).toContain("120 seconds");
  expect(html).toContain(`href="/templates/${id}/use"`);
  expect(html).toContain(`href="/templates/${id}/source"`);
});

it("shows the saved default on the template page and uses a placeholder only where there is no default", async () => {
  const html = renderToStaticMarkup(await TemplatePage(params()));
  expect(html).toContain("Default value · Design review\nTwo revisions");
  expect(mocks.preview).toHaveBeenCalledExactlyOnceWith(auth(), markdown, {
    source, values: { scope: "Design review\nTwo revisions", notes: "[Notes]" },
  });
});

it("refuses a foreign template on both the Use page and the file route", async () => {
  await expect(UseTemplatePage(params(foreignId))).rejects.toThrow("404");
  expect((await templateFile(request, params(foreignId))).status).toBe(404);
  expect(mocks.readPreview).not.toHaveBeenCalled();
});

it("downloads the latest source as a private Markdown attachment with a safe title", async () => {
  const response = await templateSource(request, params());
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  const attachment = response.headers.get("content-disposition")!;
  expect(attachment).toMatch(/^attachment; filename\*=UTF-8''/);
  expect(decodeURIComponent(attachment.split("''")[1])).toMatch(/^Résumé[ _-]+Q4\.md$/u);
  expect(await response.text()).toBe(source);
});

it.each([pdfId, foreignId])("returns the same 404 for PDF and foreign source IDs (%s)", async (value) => {
  expect((await templateSource(request, params(value))).status).toBe(404);
});

const input = { revision: 3, people: { client: { name: "Jamie Lee", email: "jamie@example.test" } },
  values: { scope: "Design review\nTwo revisions" } };
const use = (templateId = id) => startMarkdownTemplateDraftAction(workspace, templateId, input);

it("refuses an explicitly cleared required default before writing a draft", async () => {
  mocks.render.mockImplementation(async (_auth, input) => {
    const parsed = parse(input.source);
    if (!parsed.model) throw new Error("Invalid Markdown fixture");
    const { issues } = applyValues(parsed.model, input.values);
    throw new McpIssueError("template_render_issues", "Fix the issues.", issues);
  });
  await expect(startMarkdownTemplateDraftAction(workspace, id, { ...input, values: { scope: "", notes: "" } }))
    .resolves.toMatchObject({ ok: true, data: { issues: [{ variableId: "scope", message: expect.stringContaining("required") }] } });
  expect(mocks.start).not.toHaveBeenCalled();
});

it("returns value and layout issues on Use without creating a draft", async () => {
  mocks.render.mockRejectedValue(new McpIssueError("template_render_issues", "Fix the issues.", [
    { code: "VALUE_TOO_LONG", severity: "error", message: "Value for {{scope}} exceeds the limit." },
    { code: "FIELD_OUT_OF_BOUNDS", severity: "error", message: "Signature falls outside the page." },
  ]));
  await expect(use()).resolves.toEqual({ ok: true, data: { issues: [
    { variableId: "scope", message: "Value for {{scope}} exceeds the limit." },
    { message: "Signature falls outside the page." },
  ] } });
  expect(mocks.start).not.toHaveBeenCalled();
});

it("renders current source and starts a draft with template provenance and the save folder", async () => {
  const render = { id: "render" };
  mocks.render.mockResolvedValue(render);
  mocks.start.mockResolvedValue({ id: "draft", sourceTemplateId: id });
  await expect(use()).resolves.toEqual({ ok: true, data: { draft: { id: "draft", sourceTemplateId: id } } });
  expect(mocks.render).toHaveBeenCalledWith(auth(), { source, values: input.values }, expect.any(String));
  expect(mocks.start).toHaveBeenCalledWith(auth(), profile, render, input.people, expect.any(Headers),
    { template: markdown, folderId });
});

it("rejects foreign IDs on Use before rendering or writing", async () => {
  await expect(use(foreignId)).resolves.toEqual({ ok: false, error: "Not found." });
  expect(mocks.render).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
});

it("deletes a Markdown template with author scope and leaves storage untouched", async () => {
  await expect(deleteTemplate(auth(), id, 3)).resolves.toBe(id);
  expect(mocks.remove).toHaveBeenCalledWith("templates", { workspace_id: workspace, id, revision: 3, author_id: "author" });
  expect(mocks.storage).not.toHaveBeenCalled();
});

it("refuses deletion by another member or against a foreign template", async () => {
  await expect(deleteTemplate(auth("colleague"), id, 3)).rejects.toMatchObject({ status: 404 });
  await expect(deleteTemplate(auth("admin", "org:admin"), foreignId, 3)).rejects.toMatchObject({ status: 404 });
  expect(mocks.remove).not.toHaveBeenCalled();
});
