import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { applyValues, parse, toPrintHtml, type AgreementMarkdown, type IssueCode } from "@/lib/agreement-markdown";
import { templateDefinitionSchema } from "@/lib/domain/templates";
import { MIN_FIELD_DIMENSIONS_PT } from "@/lib/pdf/geometry";

const nda = readFileSync(resolve(import.meta.dirname, "fixtures/agreement-markdown/nda.md"), "utf8");
const header = "---\ntitle: Agreement\nroles:\n  - { id: x, label: Signer }\n---\n";
const signature = "[[signature role=x]]";
const source = (body: string = signature, variables = "") => `${header.slice(0, -4)}${variables}---\n${body}`;

function parsed(input: string): AgreementMarkdown {
  const result = parse(input);
  expect(result.issues.filter(({ severity }) => severity === "error")).toEqual([]);
  if (!result.model) throw new Error("Expected valid agreement Markdown");
  return result.model;
}

function printed(model: AgreementMarkdown, values?: Record<string, unknown>) {
  const result = applyValues(model, values);
  expect(result.issues).toEqual([]);
  if (!result.model) throw new Error("Expected agreement with resolved values");
  return toPrintHtml(result.model);
}

function expectIssue(input: string, code: IssueCode, line?: number) {
  const result = parse(input);
  expect(result.model === null).toBe(true);
  expect(result.issues).toContainEqual({ code, severity: "error", line, message: expect.any(String) });
}

it("reports a few literal bracket placeholders at their source lines", () => {
  const result = parse(source([
    "Between [Party A Name] and us.",
    "On [Effective Date] under the laws of [State].",
    String.raw`See [1], \[Escaped] and [Also escaped\], and [the appendix](https://example.test).`,
    signature,
    "| Term |",
    "| --- |",
    "| [Place of signing] |",
  ].join("\n") + "\n\n" + "[Another name]\n".repeat(200)));
  expect(result.model).not.toBeNull();
  const warnings = result.issues.filter(({ code }) => code === "BRACKET_PLACEHOLDER");
  expect(warnings.slice(0, 4)).toMatchObject([
    { severity: "warning", line: 6, text: "[Party A Name]" },
    { severity: "warning", line: 7, text: "[Effective Date]" },
    { severity: "warning", line: 7, text: "[State]" },
    { severity: "warning", line: 12, text: "[Place of signing]" },
  ]);
  expect(warnings).toHaveLength(5);
  expect(warnings[0].message).toContain("{{variable}}");
});

describe("valid agreement Markdown", () => {
  it("prints a Letter NDA with ordered signing, a copy role, tables, values, and page directives", () => {
    const model = parsed(nda);
    expect(model).toMatchObject({ title: "Mutual NDA", paper: "letter", signInOrder: true });
    expect(model.roles).toEqual([
      { id: "discloser", label: "Disclosing party", kind: "signer" },
      { id: "recipient", label: "Receiving party", kind: "signer" },
      { id: "counsel", label: "Counsel", kind: "copy" },
    ]);
    const { html, css, stylesheetName, expectedFields } = printed(model, {
      effective_date: "13 Dec 2026",
      special_terms: "Łąka & Ĭĭ Ĳĳ Ŧŧ\r\nAll rights reserved.",
    });
    expect(stylesheetName).toBe("print-v1.css");
    expect(css).toContain("size: Letter;");
    expect(css).toContain('"Agreement Serif", "Agreement Sans", serif');
    expect(css).toContain('url("InwitnessSerif-UI.woff2")');
    expect(css).toContain('url("InwitnessSans-UI.woff2")');
    expect(css).toContain("break-inside: avoid");
    expect(css).toContain("break-before: page");
    expect(css).toContain("table-header-group");
    expect(html).toMatchSnapshot();
    expect(expectedFields.map(({ id }) => id)).toEqual(["studio-signature", "field_1", "field_2", "field_3", "field_4", "field_5"]);
    expect(expectedFields[0]).toEqual({
      id: "studio-signature", type: "signature", role: "discloser", label: "Signature", required: true,
      size: "md", cssWidth: 264, cssHeight: 60,
    });
    expect(templateDefinitionSchema.safeParse({
      roles: model.roles, signInOrder: model.signInOrder, values: [],
      fields: expectedFields.map(({ id, type, role, label, required, cssWidth, cssHeight }) => ({
        id, type, signerId: role, label, required, rect: { page: 1, x: 0, y: 0, width: cssWidth * 0.75, height: cssHeight * 0.75 },
      })),
    }).success).toBe(true);
  });

  it("defaults to A4, parallel signing, and the declared dimensions for all ten field types", () => {
    const types = ["signature", "initials", "full_name", "email", "company", "job_title", "date_signed", "date", "text", "checkbox"];
    const fields = types.map((type, index) => `[[${type} role=x required=${index < 2}]]`);
    const model = parsed(source(fields.join("\n\n")));
    const print = printed(model);
    expect(model.signInOrder).toBe(false);
    expect(print.css).toContain("size: A4;");
    expect(print.expectedFields.map(({ type, size, cssWidth, cssHeight }) => [type, size, cssWidth, cssHeight])).toEqual([
      ["signature", "md", 264, 60], ["initials", "sm", 88, 36], ["full_name", "md", 240, 40], ["email", "md", 240, 40],
      ["company", "md", 240, 40], ["job_title", "md", 240, 40], ["date_signed", "sm", 184, 40], ["date", "sm", 184, 40],
      ["text", "md", 240, 40], ["checkbox", "sm", 36, 36],
    ]);
    expect(print.expectedFields.every(({ required }, index) => required === (index < 2))).toBe(true);
  });

  it("renders both signatures as required when their tags omit required", () => {
    const { expectedFields } = printed(parsed(source(`${signature}\n${signature}`)));
    expect(expectedFields.map(({ type, required }) => ({ type, required }))).toEqual([
      { type: "signature", required: true }, { type: "signature", required: true },
    ]);
  });

  it("assigns stable ids in order and skips explicit ids declared later", () => {
    const input = source(`${signature}\n[[initials role=x id=field_1 size=lg]]\n[[text role=x size=full]]\n[[checkbox role=x size=full]]`);
    const print = printed(parsed(input));
    expect(printed(parsed(input))).toEqual(print);
    expect(print.expectedFields.map(({ id, cssWidth, cssHeight }) => [id, cssWidth, cssHeight])).toEqual([
      ["field_2", 264, 60], ["field_1", 144, 52], ["field_3", 632, 48], ["field_4", 36, 36],
    ]);
  });

  it("meets the app's minimum dimensions for every field type and size", () => {
    const tags = Object.keys(MIN_FIELD_DIMENSIONS_PT).flatMap((type) =>
      ["sm", "md", "lg", "full"].map((size) => `[[${type} role=x size=${size}]]`),
    );
    const fields = parsed(source(tags.join("\n\n"))).fields;
    expect(fields).toHaveLength(40);
    for (const field of fields) {
      const minimum = MIN_FIELD_DIMENSIONS_PT[field.type];
      expect(field.cssWidth * 0.75, `${field.type} ${field.size} width`).toBeGreaterThanOrEqual(minimum.width);
      expect(field.cssHeight * 0.75, `${field.type} ${field.size} height`).toBeGreaterThanOrEqual(minimum.height);
    }
  });

  it("keeps CommonMark headings, emphasis, lists, quotes, rules, and code", () => {
    const { html } = printed(parsed(source([
      "# Heading", "", "Paragraph with *emphasis* and `[[signature role=ghost]] {{unknown}}`.", "",
      "> Quoted **text**", "", "- First", "  - Nested", "", "---", "", "```html", "<a>[[signature role=ghost]]</a>",
      ":::keep-together", "[[page-break]]", "![alt](image.png)", "```", "", "    [[signature role=ghost]]", "", signature,
    ].join("\n"))));
    expect(html).toContain("<h1>Heading</h1>");
    expect(html).toContain("<em>emphasis</em>");
    expect(html).toContain("<code>[[signature role=ghost]] {{unknown}}</code>");
    expect(html).toContain("<blockquote>");
    expect(html).toContain("<ul>\n<li>First\n<ul>");
    expect(html).toMatch(/<hr\s*\/?>/);
    expect(html).toContain("&lt;a&gt;[[signature role=ghost]]&lt;/a&gt;");
    expect(html).toContain("<pre><code>[[signature role=ghost]]\n</code></pre>");
    expect(html).not.toContain('class="new-page"');
    expect(html.match(/<a class="field"/g)).toHaveLength(1);
  });

  it("accepts CRLF, escaped markers and a quoted label with a pipe in a table cell", () => {
    const input = source([
      "\\[[signature role=ghost]] and \\{{unknown}}", "", "| A | B |", "|--|--|",
      '| [[signature role=x label="Sign \\"here\\" \\| now ]] and \\\\ later"]] | X |',
    ].join("\n")).replace(/\n/g, "\r\n");
    const print = printed(parsed(input));
    expect(print.html).toContain("[[signature role=ghost]] and {{unknown}}");
    expect(print.expectedFields[0].label).toBe('Sign "here" | now ]] and \\ later');
  });
});

describe("Markdown render limits", () => {
  const variables = "variables:\n  text: { label: Text, multiline: true }\n";

  it("limits the number of substituted placeholders and reports the source line", () => {
    expectIssue(source(`${signature}\n\n${"{{text}} ".repeat(1001)}`, variables), "PLACEHOLDER_LIMIT", 10);
  });

  it.each([
    ["expanded text", "é".repeat(4000), 66, "EXPANDED_TEXT_LIMIT"],
    ["expanded line breaks", "Text\n".repeat(500), 11, "EXPANDED_LINE_BREAK_LIMIT"],
    ["expanded Unicode line breaks", "Text\u2028".repeat(500), 11, "EXPANDED_LINE_BREAK_LIMIT"],
  ] as const)("refuses %s before producing a model for HTML", (_name, text, count, code) => {
    const model = parsed(source(`${signature}\n\n${"{{text}} ".repeat(count)}`, variables));
    const result = applyValues(model, { text });
    expect(result.model === null).toBe(true);
    expect(result.issues).toMatchObject([{ code, severity: "error" }]);
  });

  it("limits line breaks in the source body", () => {
    expectIssue(source(`${signature}${"\nClause".repeat(5001)}`), "EXPANDED_LINE_BREAK_LIMIT");
  });

  it("limits explicit page breaks in the source body", () => {
    expectIssue(source(`${signature}\n${"[[page-break]]\n".repeat(101)}`), "PAGE_BREAK_LIMIT", 107);
  });

  it("prints tables up to 12 columns and refuses wider tables on the header line", () => {
    const table = (columns: number) => ["Column", "---", "Text"]
      .map((cell) => `|${`${cell}|`.repeat(columns)}`).join("\n");
    expect(printed(parsed(source(`${signature}\n\n${table(12)}`))).html).toContain("<table>");
    expectIssue(source(`${signature}\n\n${table(13)}`), "TABLE_COLUMN_LIMIT", 8);
  });

  it.each([
    ["> ".repeat(6), "> ".repeat(7)],
    ["- ".repeat(6), "- ".repeat(7)],
    ["> > > > > - ", "> > > > > - - "],
  ])("prints six list or block quote levels and refuses seven (%s)", (allowed, refused) => {
    expect(printed(parsed(source(`${signature}\n\n${allowed}Clause`))).html).toContain("Clause");
    expectIssue(source(`${signature}\n\n${refused}Clause`), "BLOCK_NESTING_LIMIT", 8);
  });

  it("accepts a source at the byte limit with a full-length multiline value", () => {
    const paragraph = "The parties agree to the terms in this agreement. ".repeat(15).trimEnd() + "\n\n";
    const input = source(`${signature}\n\n{{text}}\n\n`, variables);
    const fullSource = input + paragraph.repeat(200).slice(0, 102_400 - Buffer.byteLength(input));
    const result = applyValues(parsed(fullSource), { text: "Party terms.\n".repeat(307) + "End here." });
    expect(result.model).not.toBeNull();
    expect(result.issues).toEqual([]);
  });

  it("caps frontmatter bytes before interpreting YAML", () => {
    expectIssue(source(signature, "#" + "x".repeat(65_536) + "\n"), "FRONTMATTER_INVALID", 1);
  });

  it.each([9, 4000])("reports deeply nested frontmatter (%s levels) without throwing", (depth) => {
    const result = parse(source(signature, `variables: ${"[".repeat(depth)}text${"]".repeat(depth)}\n`));
    expect(result.model).toBeNull();
    expect(result.issues).toMatchObject([
      { code: "FRONTMATTER_INVALID", line: 5, message: expect.stringContaining("nesting") },
    ]);
  });
});

it.each(["https://example.com", "www.example.com", "example.com/terms", "192.0.2.1/terms", "example.xn--p1ai/terms"])(
  "refuses links in invitation titles on the frontmatter line (%s)",
  (link) => expectIssue(header.replace("Agreement", `Agreement at ${link}`) + signature, "TITLE_HAS_LINK", 2),
);

it("keeps a bare company domain in the title", () => {
  expect(parsed(header.replace("Agreement", "Acme.com Agreement") + signature).title).toBe("Acme.com Agreement");
});

it("rejects a nested keep-together opener on its source line", () => {
  const result = parse(source(`:::keep-together\n\n:::keep-together\n${signature}\n:::\n\n:::`));
  expect(result.model).toBeNull();
  expect(result.issues).toContainEqual({
    severity: "error", code: "INVALID_KEEP_TOGETHER", line: 8, message: "Keep-together blocks cannot be nested.",
  });
});

it.each(["рау.com/verify", "żółć.pl/login", "пример.рф/login", "acme.com:8080"])(
  "refuses international or port-only links in invitation titles (%s)",
  (link) => expectIssue(header.replace("Agreement", `Agreement at ${link}`) + signature, "TITLE_HAS_LINK", 2),
);

it.each(["Proszę podpisać umowę do środy.", "Пожалуйста, подпишите договор до среды."])(
  "keeps ordinary international prose in invitation titles (%s)",
  (title) => expect(parsed(header.replace("Agreement", title) + signature).title).toBe(title),
);

describe("source issues", () => {
  it.each(["signature", "initials"])("refuses an optional %s on its source line even with a required signature", (type) => {
    const result = parse(source(`${signature}\n[[${type} role=x required=false]]`));
    expect(result.model).toBeNull();
    expect(result.issues).toEqual([{
      code: "FIELD_CANNOT_BE_OPTIONAL", severity: "error", line: 7,
      message: expect.stringMatching(/always filled when the signer finishes.*separate agreement.*checkbox or text/),
    }]);
  });

  it.each<{ name: string; input: string; code: IssueCode; line: number }>([
    { name: "missing frontmatter", input: `# Agreement\n${signature}`, code: "FRONTMATTER_MISSING", line: 1 },
    { name: "unclosed frontmatter", input: "---\ntitle: Agreement", code: "FRONTMATTER_INVALID", line: 1 },
    { name: "non-string title", input: source().replace("Agreement", "123"), code: "FRONTMATTER_INVALID", line: 2 },
    { name: "unknown top-level key", input: source().replace("roles:", "other: true\nroles:"), code: "UNKNOWN_KEY", line: 3 },
    { name: "unknown role key", input: source().replace("label: Signer", "label: Signer, email: x"), code: "UNKNOWN_KEY", line: 4 },
    { name: "unknown variable key", input: source(signature, "variables:\n  ref: { label: Ref, value: no }\n"), code: "UNKNOWN_KEY", line: 6 },
    { name: "duplicate role", input: source().replace("}\n---", "}\n  - { id: x, label: Other }\n---"), code: "DUPLICATE_ROLE_ID", line: 5 },
    { name: "copy-only document", input: source().replace("label: Signer", "label: Signer, kind: copy"), code: "SIGNER_ROLE_REQUIRED", line: 3 },
    { name: "undeclared role", input: source(`Preamble\n[[text role=ghost]]\n${signature}`), code: "UNDECLARED_ROLE", line: 7 },
    { name: "field for a copy role", input: source(`${signature}\n[[text role=c]]`).replace("}\n---", "}\n  - { id: c, label: Counsel, kind: copy }\n---"), code: "COPY_ROLE_FIELD", line: 8 },
    { name: "missing required signature", input: source("[[initials role=x]]"), code: "SIGNER_MISSING_REQUIRED_SIGNATURE", line: 4 },
    { name: "undeclared variable", input: source(`Preamble\n{{unknown}}\n${signature}`), code: "UNDECLARED_VARIABLE", line: 7 },
    { name: "unknown field type", input: source(`${signature}\n[[dropdown role=x]]`), code: "UNKNOWN_FIELD_TYPE", line: 7 },
    { name: "unknown field attribute", input: source("[[signature role=x width=300]]"), code: "UNKNOWN_FIELD_ATTRIBUTE", line: 6 },
    { name: "duplicate field id", input: source("[[signature role=x id=sign]]\n[[initials role=x id=sign]]"), code: "DUPLICATE_FIELD_ID", line: 7 },
    { name: "unclosed field", input: source("[[signature role=x"), code: "INVALID_FIELD_TAG", line: 6 },
    { name: "missing role", input: source("[[signature]]"), code: "INVALID_FIELD_TAG", line: 6 },
    { name: "inline page break", input: source(`${signature}\nInline [[page-break]].`), code: "INVALID_FIELD_TAG", line: 7 },
    { name: "unclosed keep-together", input: source(`:::keep-together\n${signature}`), code: "INVALID_KEEP_TOGETHER", line: 6 },
    { name: "unmatched closer", input: source(`:::\n${signature}`), code: "INVALID_KEEP_TOGETHER", line: 6 },
    { name: "page break in a kept block", input: source(`:::keep-together\n${signature}\n[[page-break]]\n:::`), code: "INVALID_KEEP_TOGETHER", line: 8 },
    { name: "image on a continuation line", input: source(`${signature}\n![alt](javascript:bad)`), code: "IMAGE_NOT_SUPPORTED", line: 7 },
    { name: "referenced image in a table", input: source(`| A |\n|--|\n| ![alt][asset] |\n\n${signature}\n\n[asset]: photo.png`), code: "IMAGE_NOT_SUPPORTED", line: 8 },
    { name: "field in a table", input: source(`| A | B |\n|--|--|\n| ${signature} | [[text role=ghost]] |`), code: "UNDECLARED_ROLE", line: 8 },
    { name: "field in a table header", input: source(`| ${signature} | B |\n|--|--|\n| ${signature} | Text |`), code: "FIELD_IN_TABLE_HEADER", line: 6 },
    { name: "field in a quoted table header", input: source(`> | ${signature} |\n> |--|\n> | Text |\n\n${signature}`), code: "FIELD_IN_TABLE_HEADER", line: 6 },
    { name: "surplus cell in a quoted table", input: source(`> | A |\n> |--|\n> | Body | ${signature} |`), code: "INVALID_TABLE_ROW", line: 8 },
    { name: "variable in a multiline link label", input: source(`> [one\n> {{unknown}}](https://example.test)\n\n${signature}`), code: "UNDECLARED_VARIABLE", line: 7 },
    { name: "duplicate YAML key", input: source().replace("roles:", "title: Other\nroles:"), code: "FRONTMATTER_INVALID", line: 3 },
    { name: "YAML anchor", input: source().replace("title: Agreement", "title: &name Agreement"), code: "FRONTMATTER_INVALID", line: 2 },
    { name: "YAML alias", input: source().replace("title: Agreement", "title: *name"), code: "FRONTMATTER_INVALID", line: 2 },
    { name: "YAML tag", input: source().replace("title: Agreement", "title: !!str Agreement"), code: "FRONTMATTER_INVALID", line: 2 },
  ])("reports $name at its source line", ({ input, code, line }) => expectIssue(input, code, line));

  it.each(["id=../../x", "role=x", "label=Unsigned", "label=\"\"", "size=wide", "required=yes", "size =sm"])(
    "rejects malformed attribute %s", (attribute) => expectIssue(source(`[[signature role=x ${attribute}]]`), "INVALID_FIELD_TAG", 6),
  );

  it("warns about a declaration used only in code and still allows rendering", () => {
    const result = parse(source(`\`{{unused}}\`\n\n${signature}`, "variables:\n  unused: { label: Unused }\n"));
    expect(result.issues).toEqual([{ code: "UNUSED_VARIABLE", severity: "warning", line: 6, message: expect.any(String) }]);
    expect(result.model && printed(result.model).html).toContain("<code>{{unused}}</code>");
  });
});

describe("document limits", () => {
  it("accepts 100 KiB and rejects one additional UTF-8 byte", () => {
    const start = source(`${signature}\n\n`);
    const padding = 100 * 1024 - new TextEncoder().encode(start).length;
    const input = start + "ą".repeat(Math.floor(padding / 2)) + "a".repeat(padding % 2);
    expect(parsed(input).fields).toHaveLength(1);
    expectIssue(`${input}a`, "LIMIT_EXCEEDED");
  });

  it("accepts 100 fields and reports the 101st", () => {
    const input = source(Array.from({ length: 100 }, () => signature).join("\n"));
    expect(parsed(input).fields).toHaveLength(100);
    expectIssue(`${input}\n${signature}`, "LIMIT_EXCEEDED", 106);
  });

  const roleRow = (id: string, kind: string) => `  - { id: ${id}, label: Role, kind: ${kind} }`;
  const roleRows = (count: number, kind: string) => Array.from({ length: count }, (_, i) => roleRow(`${kind}_${i}`, kind));

  it("enforces the signer, copy, total role and variable caps", () => {
    const withRoles = (roles: string[]) => `---\ntitle: Agreement\nroles:\n${roles.join("\n")}\n---\n${signature}`;
    const vars = Array.from({ length: 51 }, (_, i) => `  v${i}: { label: Variable }\n`).join("");
    expectIssue(withRoles(roleRows(51, "signer")), "LIMIT_EXCEEDED", 54);
    expectIssue(withRoles([roleRow("x", "signer"), ...roleRows(51, "copy")]), "LIMIT_EXCEEDED", 55);
    expectIssue(withRoles([...roleRows(51, "signer"), ...roleRows(50, "copy")]), "LIMIT_EXCEEDED", 104);
    expectIssue(source(signature, `variables:\n${vars}`), "LIMIT_EXCEEDED", 56);
  });

  it("returns a limit issue for deeply nested lists instead of silently dropping content", () => {
    const deepList = Array.from({ length: 200 }, (_, i) => `${"  ".repeat(i)}- Level ${i}`).join("\n");
    expectIssue(source(`${signature}\n\n${deepList}`), "BLOCK_NESTING_LIMIT", 14);
  });
});

describe("value application and safe rendering", () => {
  const variables = "variables:\n  ref: { label: Ref }\n  notes: { label: Notes, multiline: true, required: false }\n";
  const model = parsed(source(`${signature}\n\nRef {{ref}}\nNotes {{notes}}`, variables));

  it.each([
    [{}, "MISSING_VALUE", 11], [{ ref: "   " }, "MISSING_VALUE", 11], [{ ref: 123 }, "INVALID_VALUE", 11],
    [{ ref: "a\nb" }, "INVALID_VALUE", 11], [{ ref: "a\u2028b" }, "INVALID_VALUE", 11],
    [{ ref: "a\t" }, "INVALID_VALUE", 11], [{ ref: "x", notes: "A\0B" }, "INVALID_VALUE", 12],
    [{ ref: "x", notes: "A\rB" }, "INVALID_VALUE", 12], [{ ref: "a".repeat(256) }, "VALUE_TOO_LONG", 11],
    [{ ref: "x", notes: "ą".repeat(4001) }, "VALUE_TOO_LONG", 12], [{ ref: "x", other: 1 }, "UNDECLARED_VARIABLE", undefined],
  ] as const)("reports invalid values %#", (values, code, line) => {
    const result = applyValues(model, values);
    expect(result.model).toBeNull();
    expect(result.issues).toContainEqual({ code, severity: "error", line, message: expect.any(String) });
  });

  it("validates defaults at their declaration and uses defaults only for missing values", () => {
    expectIssue(source(`${signature} {{ref}}`, "variables:\n  ref: { label: Ref, default: 42 }\n"), "INVALID_VALUE", 6);
    expectIssue(source(`${signature} {{ref}}`, `variables:\n  ref: { label: Ref, default: ${"a".repeat(256)} }\n`), "VALUE_TOO_LONG", 6);
    const defaults = parsed(source(`${signature} {{ref}}`, 'variables:\n  ref: { label: Ref, default: "NDA" }\n'));
    expect(printed(defaults).html).toContain(">NDA</span>");
    expect(printed(defaults, { ref: "Contract" }).html).toContain(">Contract</span>");
    expect(applyValues(defaults, { ref: "" }).issues[0]?.code).toBe("MISSING_VALUE");
    expect(printed(model, { ref: "😀".repeat(255), notes: "ą".repeat(4000) }).expectedFields).toHaveLength(1);
  });

  it("escapes raw HTML, title and labels and emits only exact field anchors", () => {
    const input = source([
      "<script>document.write('bad')</script>", "", '<a href="javascript:bad">raw</a>', "",
      "[**unsafe**](javascript:alert(1)) [reference][ref] <https://auto.test> https://bare.test", "",
      '[ref]: https://example.test/?x=1&y=2', "", '[[signature role=x label="<b> & \\"sign\\" </b>"]]', "", "{{ref}} {{notes}}",
    ].join("\n"), variables).replace("title: Agreement", `title: '<title> & "quoted"'`);
    const agreement = parsed(input);
    const ref = '[[signature role=x]] {{other}} <script>alert(1)</script> [link](https://fake.test)';
    const notes = 'first <img src="https://fake.test">\r\nsecond & third';
    const { html, expectedFields } = printed(agreement, { ref, notes });
    const page = new DOMParser().parseFromString(html, "text/html");
    expect(page.title).toBe('<title> & "quoted"');
    expect(page.querySelectorAll("script, img, iframe, b")).toHaveLength(0);
    expect(page.querySelector(".field-label")?.textContent).toBe('<b> & "sign" </b>');
    expect([...page.querySelectorAll("a")].map((anchor) => [anchor.getAttribute("href"), anchor.innerHTML])).toEqual([
      ["https://field.invalid/field_1", ""],
    ]);
    expect(page.querySelectorAll("[src], [onload], [onclick]")).toHaveLength(0);
    expect(page.body.textContent).toContain("<script>document.write('bad')</script>");
    expect(page.body.textContent).toContain('<a href="javascript:bad">raw</a>');
    expect(page.body.textContent).toContain("unsafe (javascript:alert(1)) reference (https://example.test/?x=1&y=2)");
    expect(page.body.textContent).toContain("https://auto.test (https://auto.test) https://bare.test");
    expect(page.querySelector(".value")?.textContent).toBe(ref);
    expect(page.querySelectorAll(".value")[1]?.textContent).toBe(notes.replace("\r\n", "\n"));
    expect(expectedFields).toHaveLength(1);
    expect(printed(agreement, { ref: "Second use" }).html).toContain(">Second use</span>");
  });
});
