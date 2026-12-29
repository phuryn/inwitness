import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, PDFString, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { t } from "@/i18n";
import type { DrawingStrokes } from "@/lib/domain/drawn-signature";
import { certificateContent, type CertificateEvidence } from "./certificate-content";
import { strokeMarks } from "./drawn-mark";
import { drawCertificateIssuer, loadCertificateIssuer } from "./certificate-issuer";
import type { PdfStampFontBytes } from "./fonts";
import { A4_PAGE_SIZE_PT } from "./geometry";
import { fontRuns, readOutlineFont, readSignatureFonts, signatureFontOrder } from "./signature-layout";

const { width, height } = A4_PAGE_SIZE_PT;
const margin = 44;
const contentWidth = width - 2 * margin;
const bodySize = 10.5;
const leading = 13.5;
const bottom = 60;

// Light Paper and ink tokens. The PDF remains paper in either browser theme.
const paperInk = rgb(30 / 255, 36 / 255, 44 / 255);
const paperMuted = rgb(89 / 255, 97 / 255, 110 / 255);
const paperLine = rgb(213 / 255, 218 / 255, 225 / 255);
const paperAccent = rgb(36 / 255, 71 / 255, 194 / 255);

type CertificateFace = keyof PdfStampFontBytes | "document";
type CertificateLine = { runs: { face: CertificateFace; text: string; width: number }[]; width: number };
const bodyFonts: readonly CertificateFace[] = ["document", "sans", "serifItalic", "script"];

function wrapText(value: string, fits: (text: string) => boolean) {
  return value.toWellFormed().normalize("NFC").split(/\r?\n/u).flatMap((paragraph) => {
    const words = paragraph.trim().split(/\s+/u);
    const lines: string[] = [];
    let line = "";
    for (const word of words) {
      const joined = line ? `${line} ${word}` : word;
      if (fits(joined)) {
        line = joined;
        continue;
      }
      if (line) lines.push(line);
      line = "";
      if (fits(word)) {
        line = word;
        continue;
      }
      // Hashes, addresses and some names have no natural break points.
      const letters = Array.from(word);
      let offset = 0;
      while (offset < letters.length) {
        let low = offset + 1;
        let high = letters.length;
        while (low < high) {
          const middle = Math.ceil((low + high) / 2);
          if (fits(letters.slice(offset, middle).join(""))) low = middle;
          else high = middle - 1;
        }
        line = letters.slice(offset, low).join("");
        offset = low;
        if (offset < letters.length) lines.push(line);
      }
    }
    lines.push(line);
    return lines;
  });
}

export async function drawCompletionCertificate(
  evidence: CertificateEvidence, contact: string, fontBytes: PdfStampFontBytes & { document: Uint8Array },
  logo?: Uint8Array,
) {
  const pdf = await PDFDocument.create();
  const drawStrokeMark = strokeMarks(pdf, paperInk);
  const issuer = await loadCertificateIssuer();
  const orgLogo = logo && await pdf.embedPng(logo).catch(() => undefined);
  pdf.setTitle(t("certificate.heading"));
  pdf.setAuthor(t("app.name"));
  pdf.setSubject(evidence.reference);
  pdf.registerFontkit(fontkit);
  const fonts = Object.assign(readSignatureFonts(fontBytes), { document: readOutlineFont(fontBytes.document) });
  // Wrapping tests the same fragments of long names and addresses across rows.
  // Limit how many intermediate measurements we retain for one certificate.
  const measured = new Map<string, CertificateLine>();
  const hasGlyph = (face: CertificateFace, codePoint: number) => fonts[face]?.hasGlyphForCodePoint(codePoint) ?? false;
  const layout = (value: string, size: number, order: readonly CertificateFace[]): CertificateLine => {
    const key = `${order.join(",")}:${size}:${value}`;
    const cached = measured.get(key);
    if (cached) return cached;
    const runs = fontRuns(value, order, hasGlyph, () => ({
      face: order.find((face) => hasGlyph(face, 0xfffd)) ?? order[0], text: "�",
    })).map((run) => {
      const font = fonts[run.face]!;
      const advance = font.layout(run.text).glyphs.reduce((sum, glyph) => sum + glyph.advanceWidth, 0);
      return { ...run, width: advance * size / font.unitsPerEm };
    });
    const line = { runs, width: runs.reduce((sum, run) => sum + run.width, 0) };
    if (measured.size < 1024) measured.set(key, line);
    return line;
  };
  const wrapped = new Map<string, CertificateLine[]>();
  const wrap = (value: string, size: number, available: number, order = bodyFonts) => {
    const key = `${order[0]}:${size}:${available}:${value}`;
    const found = wrapped.get(key);
    if (found) return found;
    const measure = (value: string) => layout(value, size, order);
    const lines = wrapText(value, (text) => measure(text).width <= available).map(measure);
    wrapped.set(key, lines);
    return lines;
  };
  const pages: PDFPage[] = [];
  const textRuns: {
    page: PDFPage; face: CertificateFace; text: string; x: number; y: number; size: number; color: typeof paperInk;
  }[] = [];
  let page: PDFPage;
  let y = height - margin;
  const text = (line: CertificateLine, x: number, baseline: number, size: number, color: typeof paperInk) => {
    for (const run of line.runs) {
      textRuns.push({ page, face: run.face, text: run.text, x, y: baseline, size, color });
      x += run.width;
    }
  };
  const rule = (at: number) => page.drawLine({
    start: { x: margin, y: at }, end: { x: width - margin, y: at }, thickness: 0.6, color: paperLine,
  });
  let boxTop: number | undefined;
  const boxBorder = () => {
    if (boxTop === undefined) return;
    rule(y);
    for (const x of [margin, width - margin]) {
      page.drawLine({ start: { x, y: boxTop }, end: { x, y }, thickness: 0.6, color: paperLine });
    }
  };
  const pageBreak = () => {
    const carriesBox = boxTop !== undefined;
    if (carriesBox) boxBorder();
    page = pdf.addPage([width, height]);
    pages.push(page);
    drawCertificateIssuer(page, issuer, margin, height - margin + 3);
    const organization = wrap(evidence.organization.name, 10, contentWidth - issuer.width - 16);
    organization.forEach((line, index) => {
      text(line, width - margin - line.width, height - margin - index * 12, 10, paperMuted);
    });
    y = height - margin - 14 - 12 * (organization.length - 1);
    rule(y);
    y -= 18;
    if (carriesBox) {
      boxTop = y;
      rule(y);
      y -= 8;
    }
  };
  const ensure = (space: number) => { if (y - space < bottom) pageBreak(); };
  const paragraph = (value: string, options: {
    x?: number; available?: number; fonts?: readonly CertificateFace[]; size?: number; color?: typeof paperInk; link?: string;
  } = {}) => {
    const { x = margin, available = contentWidth, fonts = bodyFonts, size = bodySize, color = paperInk, link } = options;
    const step = Math.max(leading, size * 1.25);
    for (const line of wrap(value, size, available, fonts)) {
      ensure(step);
      text(line, x, y - size, size, color);
      if (link && line.runs.length) {
        const annotation = pdf.context.obj({
          Type: "Annot", Subtype: "Link", Border: [0, 0, 0],
          Rect: [x, y - step, x + line.width, y],
          A: { S: "URI", URI: PDFString.of(link) },
        });
        page.node.addAnnot(pdf.context.register(annotation));
      }
      y -= step;
    }
  };
  function row(cells: string[], widths: number[], { table = false, header = false, repeatedHeader }: {
    table?: boolean; header?: boolean; repeatedHeader?: () => void;
  } = {}) {
    const size = table ? 9 : bodySize;
    const step = table ? 12 : leading;
    const padding = table ? 5 : 1.5;
    const lines = cells.map((cell, index) => wrap(cell, size, widths[index] - 2 * padding));
    const total = Math.max(...lines.map((cell) => cell.length));
    const heightNeeded = total * step + 2 * padding;
    if (y - heightNeeded < bottom && (heightNeeded <= 200 || y - step - 2 * padding < bottom)) {
      pageBreak();
      repeatedHeader?.();
    }
    for (let first = 0; first < total;) {
      const count = Math.min(total - first, Math.floor((y - bottom - 2 * padding) / step));
      if (count < 1) {
        pageBreak();
        repeatedHeader?.();
        continue;
      }
      let x = margin;
      lines.forEach((cell, index) => {
        cell.slice(first, first + count).forEach((line, lineIndex) => {
          text(line, x + padding, y - padding - size - step * lineIndex, size,
            header ? paperAccent : paperInk);
        });
        x += widths[index];
      });
      y -= count * step + 2 * padding;
      if (table) rule(y);
      first += count;
    }
  }

  pageBreak();
  if (orgLogo) {
    const size = Math.min(42 / orgLogo.width, 42 / orgLogo.height);
    page!.drawImage(orgLogo, {
      x: width - margin - orgLogo.width * size, y: y - orgLogo.height * size,
      width: orgLogo.width * size, height: orgLogo.height * size,
    });
  }
  const headingWidth = orgLogo ? contentWidth - 58 : contentWidth;
  paragraph(t("certificate.heading"), { size: 25, available: headingWidth });
  paragraph(evidence.title, { color: paperMuted, available: headingWidth });
  for (const block of certificateContent(evidence, contact)) {
    switch (block.kind) {
      case "heading":
        ensure(68);
        y -= 8;
        paragraph(block.text, { size: 13 });
        y -= 3;
        break;
      case "text":
        paragraph(block.text, { color: paperMuted });
        break;
      case "link":
        paragraph(block.text, { color: paperAccent, link: block.text });
        break;
      case "pair":
        row([block.label, block.text], [161, contentWidth - 161]);
        break;
      case "fingerprint":
        ensure(leading * 4);
        row([block.label, block.file], [161, contentWidth - 161]);
        paragraph(block.sha256, { x: margin + 162, available: contentWidth - 167, size: 9 });
        break;
      case "signature": {
        const fonts = [...new Set([...signatureFontOrder(block.style), ...bodyFonts])];
        ensure(60);
        text(layout(t("certificate.signature"), bodySize, bodyFonts), margin + 2, y - bodySize, bodySize, paperMuted);
        paragraph(block.name, { x: margin + 162, available: contentWidth - 167, fonts, size: 20 });
        if (block.initials) {
          ensure(25);
          text(layout(t("editor.fieldType.initials"), bodySize, bodyFonts), margin + 2, y - bodySize, bodySize, paperMuted);
          paragraph(block.initials, { x: margin + 162, available: contentWidth - 167, fonts, size: 20 });
        }
        paragraph(block.text, { x: margin + 162, available: contentWidth - 167, color: paperMuted });
        y -= 4;
        break;
      }
      case "drawn-signature": {
        ensure(block.drawing.initials ? 94 : 55);
        const x = margin + 162;
        const draw = (label: string, strokes: DrawingStrokes, caption: string, height: number, width: number) => {
          text(layout(label, bodySize, bodyFonts), margin + 2, y - bodySize, bodySize, paperMuted);
          drawStrokeMark(page, strokes, { x, y: y - height, width, height });
          y -= height;
          paragraph(caption, { x, available: contentWidth - 167, color: paperMuted });
        };
        draw(t("certificate.signature"), block.drawing.signature.strokes, block.text, 29, 106);
        if (block.drawing.initials && block.initialsText) {
          draw(t("editor.fieldType.initials"), block.drawing.initials.strokes, block.initialsText, 25, 48);
        }
        y -= 4;
        break;
      }
      case "box":
        const needed = block.paragraphs.reduce((space, value) =>
          space + wrap(value, bodySize, contentWidth - 20).length * leading + 3, 54);
        ensure(needed <= 235 ? needed : 70);
        y -= 8;
        boxTop = y;
        rule(y);
        y -= 8;
        paragraph(block.title, { x: margin + 10, available: contentWidth - 20, size: 13 });
        for (const value of block.paragraphs) {
          paragraph(value, { x: margin + 10, available: contentWidth - 20 });
          y -= 3;
        }
        boxBorder();
        boxTop = undefined;
        y -= 10;
        break;
      case "events": {
        const columns = [82, contentWidth - 82 - 99 - 100 - 84, 99, 100, 84];
        const header = () => row(block.headers, columns, { table: true, header: true });
        header();
        for (const cells of block.rows) row(cells, columns, { table: true, repeatedHeader: header });
        break;
      }
    }
  }
  pages.forEach((current, index) => {
    page = current;
    rule(49);
    const footer = t("certificate.footer", { reference: evidence.reference, page: index + 1, total: pages.length });
    text(layout(footer, 9.5, bodyFonts), margin, 33, 9.5, paperMuted);
  });

  // Embed only the faces used by the layout. Allura needs full embedding to retain its strokes in PDF.js.
  const embedded: Partial<Record<CertificateFace, PDFFont>> = {};
  for (const { page, face, text, ...options } of textRuns) {
    const font = embedded[face] ??= await pdf.embedFont(fontBytes[face]!, { subset: face !== "script" });
    page.drawText(text, { ...options, font });
  }
  return pdf;
}
