import { createHash } from "node:crypto";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import fontkit from "@pdf-lib/fontkit";
import { demoFields } from "../src/lib/data/sample/demo-signature-layout.mjs";
import {
  PDFDocument,
  StandardFonts,
  clip,
  endPath,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  rgb,
} from "pdf-lib";

const A4_WIDTH = 595.28;
const A4_HEIGHT = 841.89;
const MARGIN_X = 56;
const CONTENT_WIDTH = A4_WIDTH - MARGIN_X * 2;

const INK = rgb(0.118, 0.141, 0.173); // #1E242C
const MUTED = rgb(0.349, 0.38, 0.431); // #59616E
const LINE = rgb(0.835, 0.855, 0.882); // #D5DAE1

function wrapText(text, font, size, maxWidth) {
  const words = text.split(/\s+/);
  const lines = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function drawHeaderAndFooter(page, headerText, pageNum, totalPages, fontRegular) {
  page.drawText(headerText, {
    x: MARGIN_X,
    y: A4_HEIGHT - 40,
    size: 9.5,
    font: fontRegular,
    color: MUTED,
  });
  page.drawLine({
    start: { x: MARGIN_X, y: A4_HEIGHT - 48 },
    end: { x: A4_WIDTH - MARGIN_X, y: A4_HEIGHT - 48 },
    thickness: 0.75,
    color: LINE,
  });
  page.drawLine({
    start: { x: MARGIN_X, y: 48 },
    end: { x: A4_WIDTH - MARGIN_X, y: 48 },
    thickness: 0.75,
    color: LINE,
  });
  const footer = `Page ${pageNum} of ${totalPages}`;
  const footerW = fontRegular.widthOfTextAtSize(footer, 9.5);
  page.drawText(footer, {
    x: A4_WIDTH - MARGIN_X - footerW,
    y: 34,
    size: 9.5,
    font: fontRegular,
    color: MUTED,
  });
  page.drawText("Sample contract document for Inwitness preview", {
    x: MARGIN_X,
    y: 34,
    size: 9.5,
    font: fontRegular,
    color: MUTED,
  });
}

function drawClauses(page, title, clauses, fonts) {
  let y = A4_HEIGHT - 84;
  if (title) {
    page.drawText(title, {
      x: MARGIN_X,
      y,
      size: 18,
      font: fonts.bold,
      color: INK,
    });
    y -= 28;
  }

  for (const clause of clauses) {
    if (clause.heading) {
      page.drawText(clause.heading, {
        x: MARGIN_X,
        y,
        size: 12,
        font: fonts.bold,
        color: INK,
      });
      y -= 18;
    }
    for (const para of clause.paragraphs) {
      const lines = wrapText(para, fonts.regular, 10.5, CONTENT_WIDTH);
      for (const line of lines) {
        page.drawText(line, {
          x: MARGIN_X,
          y,
          size: 10.5,
          font: fonts.regular,
          color: INK,
        });
        y -= 15.5;
      }
      y -= 8;
    }
    y -= 6;
  }
  return y;
}

function drawSignatureColumns(page, leftBlock, rightBlock, fonts) {
  const leftX = MARGIN_X;
  const rightX = 320;
  const colW = 215;
  const signatureLineY = 182;

  // Left party header
  page.drawText(leftBlock.party, {
    x: leftX,
    y: 300,
    size: 10.5,
    font: fonts.bold,
    color: INK,
  });
  page.drawText("Full name", {
    x: leftX,
    y: 282,
    size: 9,
    font: fonts.sans,
    color: MUTED,
  });
  page.drawText("Signature", {
    x: leftX,
    y: 236,
    size: 9,
    font: fonts.sans,
    color: MUTED,
  });
  page.drawLine({
    start: { x: leftX, y: signatureLineY },
    end: { x: leftX + colW, y: signatureLineY },
    thickness: 0.9,
    color: INK,
  });
  if (leftBlock.caption) page.drawText(leftBlock.caption, {
    x: leftX,
    y: 169,
    size: 9.5,
    font: fonts.regular,
    color: MUTED,
  });
  page.drawText("Title / Date", {
    x: leftX,
    y: 130,
    size: 9,
    font: fonts.sans,
    color: MUTED,
  });

  // Right party header
  page.drawText(rightBlock.party, {
    x: rightX,
    y: 300,
    size: 10.5,
    font: fonts.bold,
    color: INK,
  });
  page.drawText("Signature", {
    x: rightX,
    y: 236,
    size: 9,
    font: fonts.sans,
    color: MUTED,
  });
  page.drawLine({
    start: { x: rightX, y: signatureLineY },
    end: { x: rightX + colW, y: signatureLineY },
    thickness: 0.9,
    color: INK,
  });
  page.drawText(rightBlock.caption, {
    x: rightX,
    y: 169,
    size: 9.5,
    font: fonts.regular,
    color: MUTED,
  });
  page.drawText("Full name / Date", {
    x: rightX,
    y: 130,
    size: 9,
    font: fonts.sans,
    color: MUTED,
  });
}

function drawDemoSignatureColumns(page, fonts) {
  const label = (text, field) => page.drawText(text, {
    x: field.x, y: field.y + field.height + 5, size: 9, font: fonts.sans, color: MUTED,
  });
  const party = (text, field) => page.drawText(text, {
    x: field.x, y: demoFields.name.y + demoFields.name.height + 28,
    size: 10.5, font: fonts.bold, color: INK,
  });

  party("Demo signer", demoFields.name);
  party("For Julia Wrona Design", demoFields.designerSignature);
  label("Full name", demoFields.name);
  label("Company", demoFields.company);
  for (const field of [demoFields.visitorSignature, demoFields.designerSignature]) {
    label("Signature", field);
    const y = field.y - 1;
    page.drawLine({
      start: { x: field.x, y },
      end: { x: field.x + field.width, y },
      thickness: 0.9,
      color: INK,
    });
  }
  page.drawText("Julia Wrona", {
    x: demoFields.designerSignature.x, y: demoFields.designerSignature.y - 22,
    size: 9.5, font: fonts.regular, color: MUTED,
  });
  label("Date", demoFields.visitorDate);
  label("Date", demoFields.designerDate);
}

async function generateNordhavnServicesPdf(outPath) {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle("Services agreement - Nordhavn Logistics");
  pdfDoc.setAuthor("Brightline Software sp. z o.o.");

  const fonts = {
    regular: await pdfDoc.embedFont(StandardFonts.TimesRoman),
    bold: await pdfDoc.embedFont(StandardFonts.TimesRomanBold),
    sans: await pdfDoc.embedFont(StandardFonts.Helvetica),
  };

  const header =
    "Nordhavn Logistics AB and Brightline Software sp. z o.o. - Services agreement 2027";

  // Page 1
  const p1 = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
  drawHeaderAndFooter(p1, header, 1, 3, fonts.sans);
  drawClauses(
    p1,
    "Services Agreement",
    [
      {
        heading: "Parties",
        paragraphs: [
          'This Services Agreement ("Agreement") is entered into between Brightline Software sp. z o.o., ul. Swidnicka 18, Wroclaw, Poland ("Brightline"), and Nordhavn Logistics AB, Lindholmspiren 5, Gothenburg, Sweden ("Nordhavn").',
        ],
      },
      {
        heading: "1. Services",
        paragraphs: [
          "Brightline designs, builds, and maintains the route-planning integration described in Annex A and supports it on working days between 08:00 and 17:00 CET.",
          "Both parties designate a single delivery contact responsible for accepting milestones, approving release windows, and coordinating technical changes.",
        ],
      },
      {
        heading: "2. Term",
        paragraphs: [
          "This Agreement runs from 1 Jan 2027 through 31 Dec 2027 unless terminated earlier in accordance with Clause 10. Either party may propose a written renewal no later than 30 days prior to the end date.",
        ],
      },
      {
        heading: "3. Fees and Payment",
        paragraphs: [
          "Brightline invoices monthly in arrears for services delivered in the preceding calendar month. Nordhavn pays each undisputed invoice within 30 calendar days of receipt by bank transfer in EUR.",
          "Any expenses outside the agreed monthly retainer require prior written confirmation from Nordhavn's procurement lead.",
        ],
      },
    ],
    fonts
  );

  // Page 2
  const p2 = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
  drawHeaderAndFooter(p2, header, 2, 3, fonts.sans);
  drawClauses(
    p2,
    null,
    [
      {
        heading: "4. Intellectual Property",
        paragraphs: [
          "Upon receipt of full payment for a deliverable, Nordhavn receives a perpetual, worldwide licence to operate and modify the custom integration code built specifically for Nordhavn under this Agreement.",
          "Brightline retains ownership of its pre-existing libraries, tooling, and general-purpose software components used during delivery.",
        ],
      },
      {
        heading: "5. Confidentiality",
        paragraphs: [
          "Each party keeps the other party's non-public commercial, technical, and operational information confidential and uses it solely to perform its obligations under this Agreement.",
          "Confidentiality obligations survive termination of this Agreement for a period of three years.",
        ],
      },
      {
        heading: "6. Data Protection",
        paragraphs: [
          "Where Brightline processes personal data on Nordhavn's behalf, processing stays within the European Economic Area and follows the written instructions set out in Annex B.",
        ],
      },
      {
        heading: "7. Governing Law",
        paragraphs: [
          "This Agreement is governed by the laws of Poland, without regard to conflict-of-law rules. Disputes not resolved amicably within 30 days are referred to the competent courts in Wroclaw.",
        ],
      },
    ],
    fonts
  );

  // Page 3 (Signatures)
  const p3 = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
  drawHeaderAndFooter(p3, header, 3, 3, fonts.sans);
  drawClauses(
    p3,
    null,
    [
      {
        heading: "14. Signatures",
        paragraphs: [
          "This Agreement is signed electronically by the authorised representatives of both parties. Each party and every listed copy recipient receives the finalized signed PDF upon completion.",
          "By signing below, each representative confirms authority to bind their respective organization to the terms of this Agreement.",
        ],
      },
    ],
    fonts
  );
  drawSignatureColumns(
    p3,
    {
      party: "For Nordhavn Logistics AB",
      caption: "Sofia Lindqvist, Procurement lead",
    },
    {
      party: "For Brightline Software sp. z o.o.",
      caption: "Tomasz Kowalczyk, CEO",
    },
    fonts
  );

  const bytes = await pdfDoc.save();
  fs.writeFileSync(outPath, bytes);
  console.log(`Generated ${outPath} (${bytes.length} bytes, 3 pages)`);
}

async function generateFernhillRedesignPdf(outPath, demo = false) {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle("Website redesign contract - Fernhill Studio");
  pdfDoc.setAuthor("Julia Wrona Design");

  const fonts = {
    regular: await pdfDoc.embedFont(StandardFonts.TimesRoman),
    bold: await pdfDoc.embedFont(StandardFonts.TimesRomanBold),
    sans: await pdfDoc.embedFont(StandardFonts.Helvetica),
  };

  const header =
    "Julia Wrona Design and Fernhill Studio Ltd - Website redesign contract";

  // Page 1
  const p1 = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
  drawHeaderAndFooter(p1, header, 1, 2, fonts.sans);
  drawClauses(
    p1,
    "Website Redesign Contract",
    [
      {
        heading: "Parties",
        paragraphs: [
          'Between Julia Wrona Design, Krakow ("the Designer"), and Fernhill Studio Ltd ("the Client").',
        ],
      },
      {
        heading: "1. Scope of Work",
        paragraphs: [
          "The Designer redesigns the Client's public website across discovery, visual design, responsive page templates, and handover of production design assets as outlined in Annex A.",
        ],
      },
      {
        heading: "2. Schedule and Term",
        paragraphs: [
          "Work begins on 7 Dec 2026 and concludes on or before 30 Jun 2027. The Client reviews each stage within five working days so milestones stay on schedule.",
        ],
      },
      {
        heading: "3. Fees and Payment",
        paragraphs: [
          "The Designer invoices each stage upon delivery: 40% after discovery, 40% after design approval, and 20% at final asset handover. The Client pays each invoice within 14 calendar days.",
        ],
      },
    ],
    fonts
  );

  // Page 2 (Signatures)
  const p2 = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
  drawHeaderAndFooter(p2, header, 2, 2, fonts.sans);
  drawClauses(
    p2,
    null,
    [
      {
        heading: "4. Signatures",
        paragraphs: [
          "Both parties sign below to confirm this contract. Once both signatures are complete, every signer and copy recipient receives the signed PDF.",
        ],
      },
    ],
    fonts
  );
  if (demo) {
    drawDemoSignatureColumns(p2, fonts);
  } else {
    drawSignatureColumns(
      p2,
      { party: "For Fernhill Studio Ltd", caption: "Oliver Grant, Director" },
      { party: "For Julia Wrona Design", caption: "Julia Wrona" },
      fonts
    );
  }

  const bytes = await pdfDoc.save();
  fs.writeFileSync(outPath, bytes);
  console.log(`Generated ${outPath} (${bytes.length} bytes, 2 pages)`);
}

async function generateSimpleTwoPagePdf(outPath, spec) {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(spec.docTitle);
  pdfDoc.setAuthor(spec.author);

  const fonts = {
    regular: await pdfDoc.embedFont(StandardFonts.TimesRoman),
    bold: await pdfDoc.embedFont(StandardFonts.TimesRomanBold),
    sans: await pdfDoc.embedFont(StandardFonts.Helvetica),
  };

  const p1 = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
  drawHeaderAndFooter(p1, spec.header, 1, 2, fonts.sans);
  drawClauses(p1, spec.heading, spec.page1Clauses, fonts);

  const p2 = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
  drawHeaderAndFooter(p2, spec.header, 2, 2, fonts.sans);
  drawClauses(p2, null, spec.page2Clauses, fonts);
  drawSignatureColumns(p2, spec.leftBlock, spec.rightBlock, fonts);

  const bytes = await pdfDoc.save();
  fs.writeFileSync(outPath, bytes);
  console.log(`Generated ${outPath} (${bytes.length} bytes, 2 pages)`);
}

async function generatePracticeSamplePdf(outPath) {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle("Sample agreement - Practice copy");
  pdfDoc.setAuthor("Inwitness");

  const fonts = {
    regular: await pdfDoc.embedFont(StandardFonts.TimesRoman),
    bold: await pdfDoc.embedFont(StandardFonts.TimesRomanBold),
    sans: await pdfDoc.embedFont(StandardFonts.Helvetica),
  };

  const header = "Sample agreement - Practice copy only (not legally binding)";
  const p1 = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
  drawHeaderAndFooter(p1, header, 1, 1, fonts.sans);
  drawClauses(
    p1,
    "Sample Agreement (Practice Only)",
    [
      {
        heading: "About this practice copy",
        paragraphs: [
          "This one-page sample lets you walk through the exact signing experience your recipients see on a phone or computer, with no account and no access code.",
          "Nothing signed here is legally binding. The signing email goes only to you. Try tapping Next field, choosing a signature style, and downloading the stamped PDF.",
        ],
      },
      {
        heading: "1. Electronic signing walkthrough",
        paragraphs: [
          "Fields placed on a document stay anchored in PDF points so signatures and dates land in the exact same spot on every device and zoom level.",
        ],
      },
    ],
    fonts
  );

  // Single signer block on the left
  p1.drawText("For practice signer", {
    x: MARGIN_X,
    y: 260,
    size: 10.5,
    font: fonts.bold,
    color: INK,
  });
  p1.drawText("Signature", {
    x: MARGIN_X,
    y: 236,
    size: 9,
    font: fonts.sans,
    color: MUTED,
  });
  p1.drawLine({
    start: { x: MARGIN_X, y: 182 },
    end: { x: MARGIN_X + 215, y: 182 },
    thickness: 0.9,
    color: INK,
  });
  p1.drawText("Signer name (filled on adopt)", {
    x: MARGIN_X,
    y: 169,
    size: 9.5,
    font: fonts.regular,
    color: MUTED,
  });
  p1.drawText("Date signed", {
    x: MARGIN_X,
    y: 130,
    size: 9,
    font: fonts.sans,
    color: MUTED,
  });

  const bytes = await pdfDoc.save();
  fs.writeFileSync(outPath, bytes);
  console.log(`Generated ${outPath} (${bytes.length} bytes, 1 page)`);
}

const outDir = path.resolve(import.meta.dirname, "..", "public", "samples");
const completedDir = path.join(outDir, "completed");
if (process.argv.includes("--demo-only")) {
  await generateFernhillRedesignPdf(path.join(outDir, "website-redesign-fernhill-demo.pdf"), true);
  process.exit(0);
}
const certificateOnly = process.argv.includes("--certificate-only");
const regenerateAll = !certificateOnly && !process.argv.includes("--fernhill-only");
fs.mkdirSync(completedDir, { recursive: true });

if (!certificateOnly) {
  await generateFernhillRedesignPdf(path.join(outDir, "website-redesign-fernhill.pdf"));
  await generateFernhillRedesignPdf(path.join(outDir, "website-redesign-fernhill-demo.pdf"), true);
}

if (regenerateAll) {
await generateNordhavnServicesPdf(
  path.join(outDir, "services-agreement-nordhavn.pdf")
);
await generateSimpleTwoPagePdf(path.join(outDir, "mutual-nda-fernhill.pdf"), {
  docTitle: "Mutual NDA - Fernhill Studio",
  author: "Brightline Software sp. z o.o.",
  header: "Brightline Software sp. z o.o. and Fernhill Studio Ltd - Mutual NDA",
  heading: "Mutual Non-Disclosure Agreement",
  page1Clauses: [
    {
      heading: "Parties",
      paragraphs: [
        'This Mutual Non-Disclosure Agreement ("Agreement") is entered into between Brightline Software sp. z o.o., Wroclaw, Poland ("Brightline"), and Fernhill Studio Ltd, Bristol, United Kingdom ("Fernhill").',
      ],
    },
    {
      heading: "1. Purpose",
      paragraphs: [
        "The parties intend to share product specifications, architecture notes, and commercial estimates to evaluate a joint software and design engagement.",
      ],
    },
    {
      heading: "2. Confidential Information",
      paragraphs: [
        "Each party keeps non-public technical, financial, and client information received from the other party confidential and uses it solely to evaluate and perform the proposed engagement.",
      ],
    },
    {
      heading: "3. Duration",
      paragraphs: [
        "Obligations under this Agreement apply for three years from the date of last signature below.",
      ],
    },
  ],
  page2Clauses: [
    {
      heading: "4. Signatures",
      paragraphs: [
        "Each party signs below through its authorised representative to confirm acceptance of this Mutual Non-Disclosure Agreement.",
      ],
    },
  ],
  leftBlock: {
    party: "For Fernhill Studio Ltd",
    caption: "Oliver Grant, Director",
  },
  rightBlock: {
    party: "For Brightline Software sp. z o.o.",
    caption: "Agnieszka Marciniak, Operations Lead",
  },
});

await generateSimpleTwoPagePdf(path.join(outDir, "b2b-contract-natalia.pdf"), {
  docTitle: "B2B contract - Natalia Szymanska",
  author: "Brightline Software sp. z o.o.",
  header: "Brightline Software sp. z o.o. and Natalia Szymanska - B2B Contract 2027",
  heading: "B2B Services Contract",
  page1Clauses: [
    {
      heading: "Parties",
      paragraphs: [
        'This B2B Services Contract ("Contract") is entered into between Brightline Software sp. z o.o., ul. Swidnicka 18, Wroclaw ("Client"), and Natalia Szymanska, sole proprietor ("Contractor").',
      ],
    },
    {
      heading: "1. Services",
      paragraphs: [
        "The Contractor provides frontend engineering, accessibility auditing, and design-system maintenance for Client web applications on an independent contractor basis.",
      ],
    },
    {
      heading: "2. Term and Billing",
      paragraphs: [
        "This Contract runs from 1 Jan 2027 to 31 Dec 2027. The Contractor issues monthly VAT invoices payable within 14 calendar days by bank transfer.",
      ],
    },
    {
      heading: "3. Intellectual Property",
      paragraphs: [
        "Economic copyrights to deliverables created specifically for the Client transfer to the Client upon settlement of the corresponding monthly invoice.",
      ],
    },
  ],
  page2Clauses: [
    {
      heading: "8. Signatures",
      paragraphs: [
        "Both parties sign below to execute this B2B Services Contract electronically.",
      ],
    },
  ],
  leftBlock: {
    party: "Contractor",
    caption: "Natalia Szymanska",
  },
  rightBlock: {
    party: "For Brightline Software sp. z o.o.",
    caption: "Tomasz Kowalczyk, CEO",
  },
});

await generateSimpleTwoPagePdf(path.join(outDir, "office-lease-addendum.pdf"), {
  docTitle: "Office lease addendum",
  author: "Brightline Software sp. z o.o.",
  header: "Odra Office Park sp. z o.o. and Brightline Software sp. z o.o. - Suite 4B Addendum",
  heading: "Office Lease Addendum (Suite 4B)",
  page1Clauses: [
    {
      heading: "Parties",
      paragraphs: [
        'This Addendum modifies the Office Lease Agreement dated 15 Mar 2025 between Odra Office Park sp. z o.o., ul. Legnicka 48, Wroclaw ("Landlord"), and Brightline Software sp. z o.o. ("Tenant") for Suite 4B.',
      ],
    },
    {
      heading: "1. Underground Parking Spaces",
      paragraphs: [
        "Effective 1 Dec 2026, Landlord allocates two additional reserved underground parking spaces (B1-14 and B1-15) to Tenant under the same access-card terms as the main lease.",
      ],
    },
    {
      heading: "2. Basement Storage Room",
      paragraphs: [
        "Tenant receives exclusive use of lockable storage room S-09 (12 sq m) for archival equipment and exhibition materials at the monthly service fee listed in Schedule 1.",
      ],
    },
    {
      heading: "3. Unchanged Terms",
      paragraphs: [
        "All remaining clauses of the original Office Lease Agreement remain in full force and effect.",
      ],
    },
  ],
  page2Clauses: [
    {
      heading: "4. Signatures",
      paragraphs: [
        "Signed electronically by the authorised representatives of Tenant and Landlord to incorporate this Addendum into the Suite 4B Office Lease Agreement.",
      ],
    },
  ],
  leftBlock: {
    party: "For Brightline Software sp. z o.o. (Tenant)",
    caption: "Agnieszka Marciniak",
  },
  rightBlock: {
    party: "For Odra Office Park sp. z o.o. (Landlord)",
    caption: "Marek Kowalski",
  },
});

await generateSimpleTwoPagePdf(path.join(outDir, "support-renewal-baltic.pdf"), {
  docTitle: "Support services renewal - Baltic Freight",
  author: "Brightline Software sp. z o.o.",
  header: "Brightline Software sp. z o.o. and Baltic Freight ApS - Support Renewal 2027",
  heading: "Support Services Renewal 2027",
  page1Clauses: [
    {
      heading: "Parties",
      paragraphs: [
        'This Support Services Renewal ("Renewal") extends the Support Agreement between Brightline Software sp. z o.o., Wroclaw, Poland ("Brightline"), and Baltic Freight ApS, Aarhus, Denmark ("Baltic Freight").',
      ],
    },
    {
      heading: "1. Renewal Period",
      paragraphs: [
        "The support term is renewed for twelve months from 1 Jan 2027 through 31 Dec 2027 with the same response-time commitments and named escalation contacts.",
      ],
    },
    {
      heading: "2. Annual Fee",
      paragraphs: [
        "The annual support fee remains unchanged from 2026 and is invoiced quarterly in advance, payable within 30 calendar days.",
      ],
    },
  ],
  page2Clauses: [
    {
      heading: "3. Signatures",
      paragraphs: [
        "Each party signs below electronically to confirm renewal of the Support Services Agreement for 2027.",
      ],
    },
  ],
  leftBlock: {
    party: "For Brightline Software sp. z o.o.",
    caption: "Tomasz Kowalczyk, CEO",
  },
  rightBlock: {
    party: "For Baltic Freight ApS",
    caption: "Henrik Holm",
  },
});

await generatePracticeSamplePdf(
  path.join(outDir, "sample-practice-agreement.pdf")
);
}

async function stampCompletedSamplePdf(sourcePath, outPath, spec) {
  const fontsDir = path.resolve(import.meta.dirname, "..", "src", "fonts");
  const sourceBytes = new Uint8Array(fs.readFileSync(sourcePath));
  const pdfDoc = await PDFDocument.load(sourceBytes);
  pdfDoc.registerFontkit(fontkit);

  const [scriptFont, serifItalicFont, sansFont] = await Promise.all([
    pdfDoc.embedFont(
      new Uint8Array(
        fs.readFileSync(path.join(fontsDir, "HerrVonMuellerhoff-Regular.ttf"))
      ),
      { subset: true }
    ),
    pdfDoc.embedFont(
      new Uint8Array(
        fs.readFileSync(
          path.join(fontsDir, "SourceSerif4-Italic[opsz,wght].ttf")
        )
      ),
      { subset: true }
    ),
    pdfDoc.embedFont(
      new Uint8Array(
        fs.readFileSync(path.join(fontsDir, "SourceSans3[wght].ttf"))
      ),
      { subset: true }
    ),
  ]);

  const scriptCharset = new Set(scriptFont.getCharacterSet());
  const serifCharset = new Set(serifItalicFont.getCharacterSet());
  const sansCharset = new Set(sansFont.getCharacterSet());
  const pages = pdfDoc.getPages();

  function drawRuns(page, text, opts) {
    const runs = [];
    for (const ch of text) {
      const cp = ch.codePointAt(0);
      let font = opts.primaryFont;
      let scale = 1;
      if (!opts.primaryCharset.has(cp)) {
        if (opts.fallbackCharset.has(cp)) {
          font = opts.fallbackFont;
          scale = opts.fallbackScale;
        } else if (sansCharset.has(cp)) {
          font = sansFont;
          scale = opts.fallbackScale;
        } else {
          continue;
        }
      }
      const last = runs[runs.length - 1];
      if (last && last.font === font && last.scale === scale) {
        last.text += ch;
      } else {
        runs.push({ text: ch, font, scale });
      }
    }
    const measure = (sz) =>
      runs.reduce((t, r) => t + r.font.widthOfTextAtSize(r.text, sz * r.scale), 0);
    let size = opts.size;
    const nat = measure(size);
    if (opts.maxWidth > 0 && nat > opts.maxWidth) {
      size = Math.max(8, size * (opts.maxWidth / nat));
    }
    let cx = opts.x;
    for (const run of runs) {
      const rs = size * run.scale;
      page.drawText(run.text, {
        x: cx,
        y: opts.y,
        size: rs,
        font: run.font,
        color: INK,
      });
      cx += run.font.widthOfTextAtSize(run.text, rs);
    }
  }

  for (const field of spec.fields) {
    const page = pages[field.rect.page - 1];
    if (!page) continue;
    page.pushOperators(
      pushGraphicsState(),
      rectangle(field.rect.x, field.rect.y, field.rect.width, field.rect.height),
      clip(),
      endPath()
    );
    try {
      const innerWidth = Math.max(16, field.rect.width - 8);
      if (field.type === "signature") {
        const style = field.style ?? "script";
        const primaryFont =
          style === "serif"
            ? serifItalicFont
            : style === "print"
              ? sansFont
              : scriptFont;
        const primaryCharset =
          style === "serif"
            ? serifCharset
            : style === "print"
              ? sansCharset
              : scriptCharset;
        const baseSize =
          style === "script"
            ? Math.min(30, Math.max(18, field.rect.height * 0.66))
            : Math.min(19, Math.max(12, field.rect.height * 0.44));
        drawRuns(page, field.value, {
          x: field.rect.x + 4,
          y: field.rect.y + Math.max(11, field.rect.height * 0.34),
          size: baseSize,
          maxWidth: innerWidth,
          primaryFont,
          primaryCharset,
          fallbackFont: style === "print" ? sansFont : serifItalicFont,
          fallbackCharset: style === "print" ? sansCharset : serifCharset,
          fallbackScale: style === "script" ? 0.68 : 1,
        });
        page.drawText(`Signed with Inwitness · ${spec.code}`, {
          x: field.rect.x + 4,
          y: Math.max(3, field.rect.y + 2.5),
          size: 7.5,
          font: sansFont,
          color: MUTED,
        });
      } else {
        const baseSize = Math.min(11, Math.max(8.5, field.rect.height * 0.42));
        drawRuns(page, field.value, {
          x: field.rect.x + 4,
          y: field.rect.y + Math.max(4, (field.rect.height - baseSize) / 2),
          size: baseSize,
          maxWidth: innerWidth,
          primaryFont: sansFont,
          primaryCharset: sansCharset,
          fallbackFont: sansFont,
          fallbackCharset: sansCharset,
          fallbackScale: 1,
        });
      }
    } finally {
      page.pushOperators(popGraphicsState());
    }
  }

  for (const page of pages) {
    page.drawRectangle({
      x: 56,
      y: 12,
      width: 210,
      height: 14,
      borderColor: LINE,
      borderWidth: 0.75,
    });
    page.drawText(`Signed with Inwitness · ${spec.code}`, {
      x: 62,
      y: 16,
      size: 7.5,
      font: sansFont,
      color: MUTED,
    });
  }

  const stampedBytes = await pdfDoc.save();
  fs.writeFileSync(outPath, stampedBytes);
  console.log(
    `Generated stamped ${outPath} (${stampedBytes.length} bytes, ${pages.length} pages)`
  );
}

if (regenerateAll) {
await stampCompletedSamplePdf(
  path.join(outDir, "office-lease-addendum.pdf"),
  path.join(completedDir, "office-lease-addendum-signed.pdf"),
  {
    code: "AGR-2H7C-88WD",
    fields: [
      {
        type: "signature",
        style: "script",
        value: "Agnieszka Marciniak",
        rect: { page: 2, x: 56, y: 185, width: 210, height: 46 },
      },
      {
        type: "signature",
        style: "print",
        value: "Marek Kowalski",
        rect: { page: 2, x: 320, y: 185, width: 210, height: 46 },
      },
    ],
  }
);

await stampCompletedSamplePdf(
  path.join(outDir, "services-agreement-nordhavn.pdf"),
  path.join(completedDir, "services-agreement-nordhavn-signed.pdf"),
  {
    code: "AGR-7K2M-94QX",
    fields: [
      {
        type: "full_name",
        value: "Sofia Lindqvist",
        rect: { page: 3, x: 56, y: 248, width: 210, height: 30 },
      },
      {
        type: "signature",
        style: "serif",
        value: "Sofia Lindqvist",
        rect: { page: 3, x: 56, y: 185, width: 210, height: 46 },
      },
      {
        type: "job_title",
        value: "Procurement lead",
        rect: { page: 3, x: 56, y: 96, width: 210, height: 28 },
      },
      {
        type: "date",
        value: "3 Dec 2026",
        rect: { page: 3, x: 56, y: 60, width: 150, height: 28 },
      },
      {
        type: "signature",
        style: "serif",
        value: "Tomasz Kowalczyk",
        rect: { page: 3, x: 320, y: 185, width: 210, height: 46 },
      },
      {
        type: "full_name",
        value: "Tomasz Kowalczyk",
        rect: { page: 3, x: 320, y: 96, width: 210, height: 28 },
      },
    ],
  }
);
}

let tsHooksRegistered = false;

function ensureSrcTsHooks() {
  if (tsHooksRegistered) return;
  tsHooksRegistered = true;
  const srcRoot = path.resolve(import.meta.dirname, "..", "src");
  registerHooks({
    resolve(specifier, context, next) {
      let candidate;
      if (specifier.startsWith("@/")) {
        candidate = path.join(srcRoot, specifier.slice(2));
      } else if (
        (specifier.startsWith("./") || specifier.startsWith("../")) &&
        context.parentURL?.startsWith("file:")
      ) {
        const parent = fileURLToPath(context.parentURL);
        if (parent.startsWith(srcRoot + path.sep)) {
          candidate = path.resolve(path.dirname(parent), specifier);
        }
      }
      if (candidate) {
        for (const filePath of [
          candidate,
          `${candidate}.ts`,
          `${candidate}.tsx`,
          path.join(candidate, "index.ts"),
        ]) {
          if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
            return next(pathToFileURL(filePath).href, context);
          }
        }
      }
      return next(specifier, context);
    },
  });
}

async function generateFernhillCompletionPdfs(sourcePath, signedPath, certificatePath) {
  ensureSrcTsHooks();
  const [
    { createStandaloneSigningSeeds },
    { drawAgreementPdf },
    { drawCompletionCertificate },
    { createNodePdfStampFontLoader, loadNodeCertificateDocumentFont },
  ] = await Promise.all([
    import("@/lib/data/sample/fixtures"),
    import("@/lib/pdf/stamp"),
    import("@/lib/pdf/certificate"),
    import("@/lib/pdf/fonts-node"),
  ]);
  const sample = createStandaloneSigningSeeds().find(({ agreement }) => agreement.id === "agr-first-fernhill-completed");
  if (!sample) throw new Error("Missing the completed Fernhill sample fixture.");
  const { agreement, organization } = sample;

  const sourceBytes = new Uint8Array(fs.readFileSync(sourcePath));
  const loadFonts = createNodePdfStampFontLoader();
  if (!certificateOnly) {
    const pdf = await drawAgreementPdf(sourceBytes, agreement, loadFonts);
    const bytes = await pdf.save();
    fs.writeFileSync(signedPath, bytes);
    console.log(`Generated signed sample ${signedPath} (${bytes.length} bytes, ${pdf.getPageCount()} pages)`);
  }
  const signedBytes = new Uint8Array(fs.readFileSync(signedPath));
  const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

  const julia = {
    id: "mem-julia",
    name: "Julia Wrona",
    email: "julia@wronadesign.example",
  };
  const oliver = {
    id: "sig-first-done-oliver",
    name: "Oliver Grant",
    email: "o.grant@fernhill.example",
  };
  const juliaActor = { ...julia, identification: "member" };
  const oliverActor = { ...oliver, identification: "email_link" };
  const systemActor = { id: null, name: "Inwitness", email: null, identification: "system" };
  const juliaContext = { ip: "192.0.2.41", device: "Chrome on macOS" };
  const oliverContext = { ip: "198.51.100.27", device: "Safari 18 on iPhone" };
  const systemContext = { ip: null, device: "—" };

  const chronologicalEvents = [
    {
      id: "ev-fernhill-1",
      kind: "created",
      at: "2026-12-01T16:18:00Z",
      signerId: null,
      actor: juliaActor,
      ...juliaContext,
    },
    {
      id: "ev-fernhill-2",
      kind: "sent",
      at: "2026-12-01T16:20:00Z",
      signerId: null,
      actor: juliaActor,
      ...juliaContext,
    },
    {
      id: "ev-fernhill-3",
      kind: "emailed",
      at: "2026-12-01T16:20:03Z",
      signerId: oliver.id,
      actor: systemActor,
      email: {
        receiptId: "rcpt-fernhill-invite",
        kind: "signing_request",
        recipient: { ...oliver, role: "signer" },
        providerMessageId: null,
      },
      ...systemContext,
    },
    {
      id: "ev-fernhill-4",
      kind: "opened",
      at: "2026-12-01T16:21:00Z",
      signerId: "sig-first-done-julia",
      actor: juliaActor,
      ...juliaContext,
    },
    {
      id: "ev-fernhill-5",
      kind: "consented",
      at: "2026-12-01T16:22:00Z",
      signerId: "sig-first-done-julia",
      actor: juliaActor,
      consentVersion: 1,
      ...juliaContext,
    },
    {
      id: "ev-fernhill-6",
      kind: "field_filled",
      at: "2026-12-01T16:22:45Z",
      signerId: "sig-first-done-julia",
      actor: juliaActor,
      field: { id: "fld-first-done-jw-sig", type: "signature", label: null, page: 2, source: "save" },
      ...juliaContext,
    },
    {
      id: "ev-fernhill-7",
      kind: "field_filled",
      at: "2026-12-01T16:23:00Z",
      signerId: "sig-first-done-julia",
      actor: juliaActor,
      field: { id: "fld-first-done-jw-date", type: "date_signed", label: null, page: 2, source: "finish" },
      ...juliaContext,
    },
    {
      id: "ev-fernhill-8",
      kind: "signed",
      at: "2026-12-01T16:23:00Z",
      signerId: "sig-first-done-julia",
      actor: juliaActor,
      signatureAdoption: { kind: "typed", style: "script" },
      ...juliaContext,
    },
    {
      id: "ev-fernhill-9",
      kind: "opened",
      at: "2026-12-04T17:01:00Z",
      signerId: oliver.id,
      actor: oliverActor,
      ...oliverContext,
    },
    {
      id: "ev-fernhill-10",
      kind: "consented",
      at: "2026-12-04T17:02:00Z",
      signerId: oliver.id,
      actor: oliverActor,
      consentVersion: 1,
      ...oliverContext,
    },
    {
      id: "ev-fernhill-11",
      kind: "field_filled",
      at: "2026-12-04T17:04:42Z",
      signerId: oliver.id,
      actor: oliverActor,
      field: { id: "fld-first-done-og-sig", type: "signature", label: null, page: 2, source: "save" },
      ...oliverContext,
    },
    {
      id: "ev-fernhill-12",
      kind: "field_filled",
      at: "2026-12-04T17:05:00Z",
      signerId: oliver.id,
      actor: oliverActor,
      field: { id: "fld-first-done-og-date", type: "date_signed", label: null, page: 2, source: "finish" },
      ...oliverContext,
    },
    {
      id: "ev-fernhill-13",
      kind: "signed",
      at: "2026-12-04T17:05:00Z",
      signerId: oliver.id,
      actor: oliverActor,
      signatureAdoption: { kind: "typed", style: "script" },
      ...oliverContext,
    },
    {
      id: "ev-fernhill-14",
      kind: "completed",
      at: "2026-12-04T17:05:04Z",
      signerId: null,
      actor: systemActor,
      ...systemContext,
    },
  ];

  const evidence = {
    agreementId: agreement.id,
    reference: agreement.code,
    title: agreement.title,
    organization,
    sender: julia,
    createdAt: "2026-12-01T16:18:00Z",
    sentAt: "2026-12-01T16:20:00Z",
    completedAt: "2026-12-04T17:05:04Z",
    files: {
      original: {
        id: "doc-first-fernhill",
        fileName: "Fernhill_Website_Redesign_Contract.pdf",
        originalFileName: "Fernhill_Website_Redesign_Contract.docx",
        pageCount: 2,
        fileSizeLabel: "3 KB",
        sha256: sha256(sourceBytes),
      },
      signed: {
        fileName: "website-redesign-fernhill-signed.pdf",
        byteSize: signedBytes.length,
        sha256: sha256(signedBytes),
      },
    },
    signers: [
      {
        id: "sig-first-done-julia",
        name: julia.name,
        email: julia.email,
        initials: "JW",
        colorSlot: 1,
        isOrgMember: true,
        status: "signed",
        identification: "member",
        adoptedStyle: "script",
        openedAt: "2026-12-01T16:21:00Z",
        consentedAt: "2026-12-01T16:22:00Z",
        consentVersion: 1,
        signedAt: "2026-12-01T16:23:00Z",
        ...juliaContext,
      },
      {
        id: oliver.id,
        name: oliver.name,
        email: oliver.email,
        initials: "OG",
        colorSlot: 2,
        isOrgMember: false,
        status: "signed",
        identification: "email_link",
        adoptedStyle: "script",
        sentAt: "2026-12-01T16:20:03Z",
        openedAt: "2026-12-04T17:01:00Z",
        consentedAt: "2026-12-04T17:02:00Z",
        consentVersion: 1,
        signedAt: "2026-12-04T17:05:00Z",
        ...oliverContext,
      },
    ],
    copyRecipients: [
      {
        id: "copy-first-done-piotr",
        name: "Piotr Nowicki",
        email: "piotr@nowicki-ksiegowosc.example",
        initials: "PN",
      },
    ],
    // Real agreement evidence stores events newest-first; certificateContent reverses them chronologically.
    events: [...chronologicalEvents].reverse(),
  };

  const [fonts, document] = await Promise.all([
    loadFonts(evidence.signers.map(({ adoptedStyle }) => adoptedStyle)),
    loadNodeCertificateDocumentFont(),
  ]);
  const pdf = await drawCompletionCertificate(
    evidence,
    "https://inwitness.app/how-signing-works",
    { ...fonts, document }
  );
  const bytes = await pdf.save();
  fs.writeFileSync(certificatePath, bytes);
  console.log(
    `Generated certificate ${certificatePath} (${bytes.length} bytes, ${pdf.getPageCount()} pages)`
  );
}

await generateFernhillCompletionPdfs(
  path.join(outDir, "website-redesign-fernhill.pdf"),
  path.join(completedDir, "website-redesign-fernhill-signed.pdf"),
  path.join(completedDir, "website-redesign-fernhill-certificate.pdf")
);
