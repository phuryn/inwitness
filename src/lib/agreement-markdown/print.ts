import { markdown } from "./markdown";
import type { ExpectedField, ResolvedAgreementMarkdown } from "./model";

export const PRINT_STYLESHEET_VERSION = "print-v1";
export const FIELD_ANCHOR_PREFIX = "https://field.invalid/";
export const FIELD_LABEL_FONT_PX = 11;
const stylesheetName = `${PRINT_STYLESHEET_VERSION}.css`;
const escape = markdown.utils.escapeHtml;

markdown.renderer.rules.link_open = () => "";
markdown.renderer.rules.link_close = (tokens, index) => ` (${escape(tokens[index].content)})`;
markdown.renderer.rules.image = (tokens, index) => escape(tokens[index].content);
markdown.renderer.rules.agreement_value = (tokens, index) =>
  `<span class="value">${escape(tokens[index].content)}</span>`;
markdown.renderer.rules.agreement_keep_open = () => '<div class="keep-together">\n';
markdown.renderer.rules.agreement_keep_close = () => "</div>\n";
markdown.renderer.rules.agreement_page_break = () => '<div class="new-page"></div>\n';
markdown.renderer.rules.agreement_field = (tokens, index, _options, env) => {
  const { id, label, cssWidth, cssHeight } = (env?.expectedFields as ReadonlyMap<string, ExpectedField>).get(tokens[index].content)!;
  return `<span class="field-unit" style="--field-width:${cssWidth}px;--field-height:${cssHeight}px"><span class="field-label">${escape(label)}</span><a class="field" href="${FIELD_ANCHOR_PREFIX}${escape(id)}"></a></span>`;
};

function printStyles(paper: ResolvedAgreementMarkdown["paper"]): string {
  return `@page {
  size: ${paper === "letter" ? "Letter" : "A4"};
  margin: 48px 56px 52px;
}

@font-face {
  font-family: "Agreement Serif";
  src: url("InwitnessSerif-UI.woff2") format("woff2");
  font-weight: 400 600;
}
@font-face {
  font-family: "Agreement Sans";
  src: url("InwitnessSans-UI.woff2") format("woff2");
  font-weight: 400 600;
}

* { box-sizing: border-box; }
body {
  margin: 0;
  color: #20232a;
  background: white;
  font: 16px/24px "Agreement Serif", "Agreement Sans", serif;
  overflow-wrap: anywhere;
}
h1, h2, h3, h4, h5, h6, th, .field-label {
  font-family: "Agreement Sans", sans-serif;
}
h1, h2, h3, h4, h5, h6 { break-after: avoid; }
h1 { margin: 0 0 24px; font-size: 30px; line-height: 36px; }
h2 { margin: 24px 0 12px; font-size: 22px; line-height: 28px; }
h3, h4, h5, h6 { margin: 16px 0 8px; font-size: 18px; line-height: 28px; }
p, ol, ul, pre, table { margin: 0 0 16px; }
ol, ul { padding-inline-start: 24px; }
li > ol, li > ul { margin-block-end: 0; }
blockquote { margin: 0 0 16px; padding-inline-start: 16px; border-inline-start: 2px solid #bcc5cf; }
pre, .value { white-space: pre-wrap; }
hr { border: 0; border-top: 1px solid #bcc5cf; margin: 24px 0; }

.new-page { break-before: page; }
.keep-together, .field-unit { break-inside: avoid; }
.field-unit {
  display: inline-block;
  width: var(--field-width);
  max-width: 100%;
  line-height: 0;
  vertical-align: middle;
}
.field-label {
  display: block;
  margin-block-end: 4px;
  font-size: ${FIELD_LABEL_FONT_PX}px;
  line-height: 14px;
}
.field {
  display: inline-block;
  width: var(--field-width);
  max-width: 100%;
  height: var(--field-height);
  vertical-align: middle;
  background: transparent;
  border: 0;
  box-shadow: inset 0 0 0 1px #bcc5cf;
  text-decoration: none;
}

table { width: 100%; border-collapse: collapse; table-layout: fixed; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
th, td { padding: 8px; border-bottom: 1px solid #bcc5cf; text-align: left; vertical-align: top; }
`;
}

export function toPrintHtml(model: ResolvedAgreementMarkdown) {
  const fields = model.fields.map((field) => ({ ...field }));
  const expectedFields = new Map(fields.map((field) => [field.id, field]));
  const body = markdown.renderer.render([...model.body], markdown.options, { expectedFields });
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escape(model.title)}</title>
<link rel="stylesheet" href="${stylesheetName}">
</head>
<body>
<main>
${body}</main>
</body>
</html>
`;
  return { html, css: printStyles(model.paper), stylesheetName, expectedFields: fields };
}
