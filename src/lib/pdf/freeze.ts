import { PDFArray, PDFDocument, PDFName, type PDFPage, degrees } from "pdf-lib";

export const MAX_PDF_PAGES = 500;
export class PdfPageLimitError extends Error {}

export async function loadPdfWithinPageLimit(bytes: Uint8Array, updateMetadata = true) {
  const pdf = await PDFDocument.load(bytes, { ignoreEncryption: false, updateMetadata });
  if (pdf.getPageCount() > MAX_PDF_PAGES) throw new PdfPageLimitError();
  return pdf;
}

export interface FrozenPdfResult {
  bytes: Uint8Array;
  pageCount: number;
  sha256: string;
}

async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  if (
    typeof globalThis.crypto !== "undefined" &&
    globalThis.crypto.subtle &&
    typeof globalThis.crypto.subtle.digest === "function"
  ) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const digest = await globalThis.crypto.subtle.digest("SHA-256", copy.buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  // Deterministic non-cryptographic fallback only when WebCrypto subtle is absent.
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < bytes.length; i += 1) {
    const ch = bytes[i];
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  return (
    (h1 >>> 0).toString(16).padStart(8, "0") +
    (h2 >>> 0).toString(16).padStart(8, "0")
  ).repeat(4);
}

function pageHasContentStream(page: PDFPage): boolean {
  const contents = page.node.Contents();
  if (!contents) return false;
  if (contents instanceof PDFArray) {
    return contents.size() > 0;
  }
  return true;
}

/**
 * Produces one immutable, sanitized PDF for both the signer's view and final delivery:
 * 1. Flattens AcroForm widgets into their visual page appearances so filled form values
 *    are visible identically to signers (even with AnnotationMode.DISABLE) and in downloads.
 * 2. Re-embeds every page's visible CropBox upright (/Rotate 0, origin [0, 0]) into a
 *    brand-new PDFDocument, stripping document-level and page-level active content
 *    (/JavaScript, /OpenAction, /AA, /AcroForm, /Annots) and normalizing rotation and
 *    offset CropBox coordinates so overlays and stamps align identically.
 * 3. Preserves valid blank pages (pages without a /Contents stream) at their exact
 *    normalized upright dimensions.
 */
export async function freezePdfDocument(
  rawBytes: Uint8Array,
  digest: (bytes: Uint8Array) => string | Promise<string> = computeSha256Hex
): Promise<FrozenPdfResult> {
  const srcDoc = await loadPdfWithinPageLimit(rawBytes);

  // Flatten AcroForm fields into page content streams before re-embedding.
  try {
    const form = srcDoc.getForm();
    if (form.getFields().length > 0) {
      try {
        form.flatten();
      } catch {
        form.flatten({ updateFieldAppearances: false });
      }
    }
  } catch {
    // Document has no AcroForm or form could not be read; re-embedding drops /AcroForm regardless.
  }

  // Flush embedded assets without serializing and parsing a second input PDF.
  await srcDoc.flush();

  const outDoc = await PDFDocument.create();
  const title = srcDoc.getTitle();
  if (title) outDoc.setTitle(title);
  const author = srcDoc.getAuthor();
  if (author) outDoc.setAuthor(author);

  const srcPages = srcDoc.getPages();
  for (const srcPage of srcPages) {
    const mediaBox = srcPage.getMediaBox();
    const rawCrop = srcPage.getCropBox();

    // Clamp CropBox to MediaBox per ISO 32000 § 14.11.2.1.
    const left = Math.max(mediaBox.x, rawCrop.x);
    const bottom = Math.max(mediaBox.y, rawCrop.y);
    const right = Math.min(
      mediaBox.x + mediaBox.width,
      rawCrop.x + rawCrop.width
    );
    const top = Math.min(
      mediaBox.y + mediaBox.height,
      rawCrop.y + rawCrop.height
    );

    const box =
      right > left && top > bottom
        ? { left, bottom, right, top }
        : {
            left: mediaBox.x,
            bottom: mediaBox.y,
            right: mediaBox.x + mediaBox.width,
            top: mediaBox.y + mediaBox.height,
          };

    const cw = box.right - box.left;
    const ch = box.top - box.bottom;
    const rawAngle = srcPage.getRotation().angle;
    const rotation = (((Math.round(rawAngle / 90) * 90) % 360) + 360) % 360;
    const outWidth = rotation === 90 || rotation === 270 ? ch : cw;
    const outHeight = rotation === 90 || rotation === 270 ? cw : ch;

    const outPage = outDoc.addPage([outWidth, outHeight]);

    // Blank pages with no /Contents stream cannot be passed to pdf-lib's embedPage;
    // preserve them directly as blank pages of the normalized upright size.
    if (pageHasContentStream(srcPage)) {
      let embedded = null;
      try {
        // embedPage creates a static Form XObject of the page's content stream only:
        // page /Annots, /AA, catalog /OpenAction, /JavaScript, and /AcroForm are dropped.
        embedded = await outDoc.embedPage(srcPage, box);
      } catch (err) {
        const message = err instanceof Error ? err.message : "";
        if (!/missing\s+contents/i.test(message)) {
          throw err;
        }
      }

      if (embedded) {
        if (rotation === 90) {
          outPage.drawPage(embedded, {
            x: 0,
            y: cw,
            rotate: degrees(-90),
          });
        } else if (rotation === 180) {
          outPage.drawPage(embedded, {
            x: cw,
            y: ch,
            rotate: degrees(180),
          });
        } else if (rotation === 270) {
          outPage.drawPage(embedded, {
            x: ch,
            y: 0,
            rotate: degrees(90),
          });
        } else {
          outPage.drawPage(embedded, {
            x: 0,
            y: 0,
          });
        }
      }
    }

    outPage.node.delete(PDFName.of("Annots"));
  }

  const bytes = await outDoc.save();
  const sha256 = await digest(bytes);

  return {
    bytes,
    pageCount: outDoc.getPageCount(),
    sha256,
  };
}
