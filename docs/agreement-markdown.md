# Inwitness Markdown

```markdown
---
title: Mutual NDA
paper: a4
signing_order: false
roles:
  - { id: discloser, label: Disclosing party }
  - { id: recipient, label: Receiving party }
  - { id: counsel, label: Counsel, kind: copy }
variables:
  effective_date: { label: Effective date }
  special_terms: { label: Special terms, multiline: true, required: false, default: "" }
---

# Mutual Non-Disclosure Agreement

This Agreement is effective {{effective_date}}. {{special_terms}}

[[page-break]]

:::keep-together
The parties agree to be bound by the terms above and sign below.

| Disclosing party | Receiving party |
|---|---|
| [[signature role=discloser id=discloser-signature]] | [[signature role=recipient id=recipient-signature]] |
| [[full_name role=discloser id=discloser-name]] | [[full_name role=recipient id=recipient-name]] |
| [[date_signed role=discloser id=discloser-date]] | [[date_signed role=recipient id=recipient-date]] |
:::
```

Supply values as a separate object, for example `{"effective_date":"2 Dec 2026","special_terms":"Email notices are allowed."}`. Use `parse(source)`, then `applyValues(model, values)`, then `toPrintHtml(model)` with the model returned by `applyValues`. Fix errors before proceeding. A warning still returns a model.

In an [MCP client](mcp.md), call `render_document` with the source and values. Review the report and PNG previews, fix reported issues and render again. Request additional PNGs with `preview_pages` using the same source and values. Give the person `preview_url` when they ask to see the pages and include the link and recipients when asking them to confirm a send. The creator can open the link while signed in, until the render is sent or expires after 30 minutes. Send copies the previewed signing PDF and uses the rendered field geometry.

Call `save_template` to keep Markdown for reuse. The source's title names the template, and saving checks the source syntax and reports warnings. To edit, use `get_template_source` to read the latest or a selected version, then call `save_template` with the template ID and revised source. Inwitness keeps up to 50 saved versions. `list_templates` shows variables as `sender_fields`. Use their IDs to supply `values` when calling `send_from_template`. The send renders the latest saved source with those values and returns issues before draft creation if the values or printed fields need correction.

In the web app, open a template marked **Markdown** to view the latest version with variable labels in brackets and role-marked signer fields. Choose **Download .md** to save that version’s source, or choose **Use** to enter people and values and make a draft for review. The web page is read-only. Ask your agent to read the source and save a new version to make changes.

## Frontmatter

Begin on line 1 with `---`, write a YAML mapping, and close with `---` on its own line. Keep the YAML between the delimiters to 65,536 UTF-8 bytes after line ending normalization and at most eight nested mappings or lists, including the root. Use YAML 1.2 strings, booleans, mappings and lists. Quote text that YAML might read as a number or boolean. Omit anchors, aliases and explicit tags. Use only these keys.

| Key | Rule |
|---|---|
| `title` | Required. Nonblank single-line text up to 255 characters. Leave out web links because the title appears in signing invitations. Bare domain names such as `acme.com` are allowed. The title is not printed on the pages, so keep the agreement's own heading in the body. |
| `paper` | `a4` (default) or `letter`. |
| `signing_order` | Boolean. Default `false`. When `true`, signer roles follow declaration order. |
| `roles` | List of 1–100 roles with `id` (a lowercase letter, then up to 31 lowercase letters, digits or underscores), `label` and optional `kind`. Kind is `signer` (default) or `copy`. Include 1–50 signers and at most 50 copy roles. Every signer needs a required signature. |
| `variables` | Optional mapping of up to 50 variable ids to objects with `label`, `multiline` (default `false`), `required` (default `true`) and optional string `default`. |

Role and variable ids match `[a-z][a-z0-9_]{0,31}` and are unique within their own list or mapping. Labels are nonblank single-line text up to 255 characters. Supply variable values by id. Required variables referenced in the body need a nonblank value or default. An omitted optional variable with no default becomes empty text. An explicit value takes precedence over a default. Keep single-line values to 255 characters and multiline values to 4,000. Remove control characters and use LF or CRLF for multiline breaks. The MCP values object accepts up to 50 entries, keys from 1 to 32 characters and strings up to 8,000 UTF-16 code units before normalization. The raw limit allows CRLF and supplementary characters within the 4,000-character limit.

## Body

- Use CommonMark headings, paragraphs, emphasis, lists, quotes, rules, code and pipe tables. Use at most 12 columns per table. Match each table row to the header's columns and escape literal cell pipes as `\|`. Put fields in body rows because table headers repeat on subsequent pages.
- Links print as `label (URL)`. Bare URLs stay plain text. Raw HTML prints as text. Replace images with descriptions.
- Use `{{id}}` in body text, including headings and table cells. Values are literal text, including line breaks for multiline values. Write headings, Markdown and field tags in the source itself. Frontmatter, field attributes, link destinations and code are literal with respect to placeholders. Escape an opening brace or bracket with a backslash to print a literal marker in body text.
- Short bracketed phrases such as `[Party A Name]`, `[Effective Date]` and `[State]` warn that text may still need a value. Use a `{{variable}}` with a value or ask the person what belongs there. Get their approval before sending any literal bracket placeholders. Field tags, escaped brackets, links, code and numeric references such as `[1]` do not trigger this warning.
- Put `:::keep-together` and its closing `:::` on their own top-level lines. Use it for short groups such as a signature table. Put `[[page-break]]` on its own top-level line outside these groups.
- Keep the source within 102,400 UTF-8 bytes and 100 fields. Use at most six levels of nesting, counting lists and block quotes together. Each list or block quote adds one level.
- Use at most 1,000 placeholder occurrences and 100 explicit page breaks. After substitution the body may have at most 524,288 UTF-8 bytes of text and 5,000 line breaks. Repeated values count each time they appear. Line breaks in the source body and each substituted value count toward the same limit, including Unicode line and paragraph separators.

## Fields

Write `[[type role=signer_id id=field-id label="Field label" required=true size=md]]`. Separate attributes with spaces and keep each tag on one line. Only `role` is required. Assign fields to signer roles. `required` defaults to `true`. Signature and initials fields are always required and are filled when the signer finishes. `label` defaults to the field type's display name. Double-quote a custom label and escape `"` and `\` with a backslash inside it.

Explicit field ids match `[a-z][a-z0-9_-]{0,63}` and must be unique. Omitted ids are allocated in body order as `field_1`, `field_2`, and so on, skipping explicit ids. Set explicit ids to preserve field identity across edits that add or reorder fields.

Dimensions are fixed CSS pixel widths × heights. Use `full` in a wide block with enough room. A checkbox keeps the same dimensions for every size.

| Type | Default size | `sm` | `md` | `lg` | `full` |
|---|---|---:|---:|---:|---:|
| `signature` | `md` | 160 × 48 | 264 × 60 | 320 × 72 | 632 × 72 |
| `initials` | `sm` | 88 × 36 | 104 × 44 | 144 × 52 | 632 × 52 |
| `full_name`, `email`, `company`, `job_title`, `text` | `md` | 184 × 40 | 240 × 40 | 312 × 48 | 632 × 48 |
| `date_signed`, `date` | `sm` | 184 × 40 | 240 × 40 | 312 × 48 | 632 × 48 |
| `checkbox` | `sm` | 36 × 36 | 36 × 36 | 36 × 36 | 36 × 36 |

`toPrintHtml` returns `html`, `css`, `stylesheetName` (`print-v1.css`), and `expectedFields`. Each expected field includes `id`, `type`, `role`, `label`, `required`, `size`, `cssWidth` and `cssHeight`. The print request includes the stylesheet and `InwitnessSerif-UI.woff2` and `InwitnessSans-UI.woff2` from `src/fonts/` under those filenames. Only field boxes have anchor URLs, in the form `https://field.invalid/<id>`.

## PDF and previews

On the server, pass the model from `applyValues` to `renderAgreement` in `src/lib/agreement-markdown/render.ts`. If it succeeds, `pdf` contains the bytes to sign, with the link annotations removed. `pages` gives each PDF MediaBox's width and height in points. Chromium's A4 page is approximately 594.96 × 841.92 pt and Letter is 612 × 792 pt. Each entry in `fields` includes the expected field and a `rect` with a 1-based page number and bottom-left origin, in PDF points. Field dimensions use 0.75 points per CSS pixel with a 0.5 pt tolerance. On failure, the result contains the issues to resolve.

`renderPreviews(pdf, { pages, width })` in `src/lib/agreement-markdown/previews.ts` returns `{ page, width, height, png }` for each of the first three pages at 816 px wide by default. Pass one-based page numbers to select specific pages. The images show the same printed field boxes and labels as the stripped signing PDF. The orphaned-signature warning checks a required signature that is the only field on the final page of a multipage document. It warns if the field begins in the top quarter and no agreement text appears above it.

To run the Chromium compatibility tests, set `AGREEMENT_RENDER_GOTENBERG_URL` to an unauthenticated local Gotenberg 8.38 endpoint and run `npm test -- tests/agreement-render.gotenberg.test.ts`.

## Issues

Issues include `code`, `severity`, `message` and a 1-based `line` when the source has a corresponding location. A line for a value issue points to the placeholder or its declaration. PDF layout issues name the affected fields where available. MCP reports up to 20 issues or warnings. For a longer list it shows the first 19 and a count of the remainder, and keeps at least one error visible when the render fails. Each message is capped at 512 UTF-16 code units.

| Code | Severity | Fix |
|---|---|---|
| `FRONTMATTER_MISSING` | Error | Start with `---` and add the YAML frontmatter. |
| `FRONTMATTER_INVALID` | Error | Correct the YAML or the named metadata value, shorten the frontmatter to 65,536 UTF-8 bytes, or reduce collection nesting to eight levels. |
| `TITLE_HAS_LINK` | Error | Remove web links from the title. |
| `MARKDOWN_INVALID` | Error | Correct or simplify the Markdown body. |
| `TABLE_COLUMN_LIMIT` | Error | Remove columns or split the table to stay within 12 columns per table. The line points to the table header. |
| `BLOCK_NESTING_LIMIT` | Error | Flatten the list or block quote to stay within six combined levels. The line points to where the nesting exceeds the limit. |
| `PLACEHOLDER_LIMIT` | Error | Remove repeated placeholders or split the agreement to stay within 1,000 occurrences. |
| `EXPANDED_TEXT_LIMIT` | Error | Shorten the body or substituted values, or split the agreement to stay within 524,288 UTF-8 bytes of text. |
| `EXPANDED_LINE_BREAK_LIMIT` | Error | Remove line breaks from the body or multiline values, or split the agreement to stay within 5,000 line breaks. |
| `PAGE_BREAK_LIMIT` | Error | Remove explicit page breaks or split the agreement to stay within 100 explicit page breaks. |
| `ISSUES_TRUNCATED` | Warning | Fix the displayed issues and render again to see any remaining issues. |
| `BRACKET_PLACEHOLDER` | Warning | Shows the source line and literal bracketed `text`. Replace it with a populated variable or ask the person. The parser reports the first five occurrences. |
| `UNKNOWN_KEY` | Error | Remove the named key or use a supported key. |
| `LIMIT_EXCEEDED` | Error | Reduce source size, field count, role count or variable count as indicated. |
| `DUPLICATE_ROLE_ID` | Error | Give the role a unique id and update its field tags. |
| `SIGNER_ROLE_REQUIRED` | Error | Declare at least one signer role. |
| `UNDECLARED_ROLE` | Error | Declare the role or use a declared signer id. |
| `COPY_ROLE_FIELD` | Error | Assign the field to a signer. |
| `SIGNER_MISSING_REQUIRED_SIGNATURE` | Error | Give the signer a signature field. |
| `UNDECLARED_VARIABLE` | Error | Declare the variable or remove the extra placeholder or supplied value. |
| `UNUSED_VARIABLE` | Warning | Use the placeholder in the body or remove the declaration. |
| `MISSING_VALUE` | Error | Supply nonblank text for the required variable. |
| `INVALID_VALUE` | Error | Supply text that follows the variable's line and character rules. |
| `VALUE_TOO_LONG` | Error | Shorten the supplied value or default to the stated limit. |
| `UNKNOWN_FIELD_TYPE` | Error | Replace the type with one from the field table. |
| `UNKNOWN_FIELD_ATTRIBUTE` | Error | Remove the attribute or use a supported attribute. |
| `INVALID_FIELD_TAG` | Error | Correct the field syntax or place the page break on its own top-level line. |
| `FIELD_CANNOT_BE_OPTIONAL` | Error | Omit `required` or set `required=true` on a signature or initials field. Move optional content to a separate agreement or use a `checkbox` or `text` field. |
| `DUPLICATE_FIELD_ID` | Error | Change or omit one of the repeated ids. |
| `IMAGE_NOT_SUPPORTED` | Error | Remove the image or replace it with text. |
| `INVALID_KEEP_TOGETHER` | Error | Match the opener and closer, put groups on top-level lines, and move any page break outside the group. |
| `INVALID_TABLE_ROW` | Error | Match the header's column count or escape literal pipes as `\|`. |
| `FIELD_IN_TABLE_HEADER` | Error | Move the field to a table body row. |
| `FIELD_MISSING` | Error | Move the field into a visible, wider part of the page. |
| `UNEXPECTED_FIELD` | Error | Check the field tags and render again. |
| `FIELD_OUT_OF_BOUNDS` | Error | Place the field inside the page margins. |
| `FIELD_TOO_SMALL` | Error | Give the field enough space to meet the app's minimum dimensions. |
| `FIELD_SPLIT_ACROSS_PAGE` | Error | Use `:::keep-together`, shorten the table, or insert `[[page-break]]` before the field. |
| `FIELD_OVERLAP` | Error | Separate the fields or reduce their sizes. |
| `FIELD_CLIPPED` | Error | Use a smaller size or a wider column, or move the field away from the page break. |
| `SIGNATURE_ALONE_ON_LAST_PAGE` | Warning | Keep the signature with related agreement text on the same page. |
| `RENDER_BUSY` | Error | Retry shortly. |
| `RENDER_FAILED` | Error | Retry and contact support if it keeps failing. |
| `PDF_INVALID` | Error | Retry and contact support if the PDF remains unusable. |
| `PDF_PAGE_LIMIT` | Error | Shorten the PDF to at most 500 pages. |
| `PDF_TOO_LARGE` | Error | Shorten the agreement so the PDF fits within 18 MB. |
| `PREVIEW_PAGE_OUT_OF_RANGE` | Error | Request preview pages within the reported page count. |
