// Runs as its own process, started by prepare-upload.ts. An upload is a
// stranger's file, and parsing or decoding it here keeps its CPU time and
// memory away from the web server. The PDF arrives on stdin. The answer on
// stdout is one line of JSON, followed by the frozen PDF when it is accepted.
import { Console } from "node:console";
import { writeSync } from "node:fs";
import { constants, setPriority } from "node:os";
import { buffer } from "node:stream/consumers";
import { isMainThread, Worker, workerData } from "node:worker_threads";

class Refusal extends Error {
  constructor(status, detail) {
    super(status);
    this.answer = { status, ...detail };
  }
}

async function main(limits) {
  // Reserve stdout for the answer, including while dependencies initialize.
  globalThis.console = new Console(process.stderr);
  // The web server goes first when they share a core.
  if (process.platform !== "win32") setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
  new Worker(new URL(import.meta.url), { workerData: limits }).unref();
  try {
    const { freezePdfDocument, PdfPageLimitError } = await import("./freeze.ts");
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const frozen = await freezePdfDocument(await buffer(process.stdin), () => "").catch((error) => {
      throw new Refusal(error instanceof PdfPageLimitError ? "pages" : "unreadable");
    });
    if (frozen.pageCount === 0) throw new Refusal("unreadable");
    if (frozen.bytes.byteLength > limits.maxBytes) throw new Refusal("size");
    await checkPages(pdfjs, frozen.bytes, limits.maxImagePixels);
    await answer({ status: "ok", pageCount: frozen.pageCount }, frozen.bytes);
  } catch (error) {
    // Messages can quote the document. The name and our own stack frames can't.
    await answer(error instanceof Refusal ? error.answer : {
      status: "fault", error: error?.code ?? error?.name,
      at: String(error?.stack).split("\n").filter((line) => /^\s+at /.test(line)).slice(0, 3).map((line) => line.trim()),
    });
  }
}

async function answer(header, bytes) {
  const line = Buffer.from(JSON.stringify(header) + "\n");
  await new Promise((resolve, reject) => {
    process.stdout.write(bytes ? Buffer.concat([line, bytes]) : line, (error) => error ? reject(error) : resolve());
  });
  process.exit(0);
}

// PDF.js runs with the browser viewer's tolerance. Some omissions surface
// only as warnings. Match the specific ones that lose ink.
// Missing fonts, glyph outlines and graphics states still show something, so they pass.
// A font that fails to load shows nothing. checkPages looks for those itself.
const DROPPED = {
  drawing: /^getOperatorList - ignoring (?:XObject|errors during)|^getContentStream - ignoring sub-stream|^Filter "[^"]+" is not supported\.$/,
  image: /^Unable to decode (?:inline )?image|^Image dimensions are missing/,
  pattern: /^getOperatorList - ignoring Shading|^parseShading - ignoring shading|^handleTilingType - ignoring pattern/,
  // Later colours are read as grey, which can turn text white.
  colour: /^_handleColorSpace - ignoring ColorSpace/,
  // Text shown before any font is chosen is skipped.
  text: /^ensureStateFont:/,
};

function readWarnings(warnings, page, hasImage) {
  for (const warning of warnings) {
    // The JavaScript decoder did not load. That's our build, not the file.
    if (warning.startsWith("#getJsInstance:")) throw new Error("Image decoder unavailable");
  }
  for (const warning of warnings) {
    if (warning.startsWith("Image exceeded maximum allowed size")) throw new Refusal("heavy", { reason: "image", page });
    // Colour conversion can fill a full-size buffer even when the stream is invalid.
    // The parser doesn't name the object, so only apply this warning on image pages.
    if (hasImage && /^(?:Invalid stream:|Empty "[^"]+" stream\.)/.test(warning)) {
      throw new Refusal("incomplete", { reason: "image", page });
    }
    const reason = Object.keys(DROPPED).find((key) => DROPPED[key].test(warning));
    if (reason) throw new Refusal("incomplete", { reason, page });
  }
}

const loaded = (store, id) => new Promise((resolve, reject) => store.get(id, resolve, reject));

/** Reads every page the way the browser viewer does, without painting it. */
async function checkPages(pdfjs, bytes, maxImagePixels) {
  const { pdfJsServerOptions } = await import("./pdfjs-server-options.mjs");
  const { fontFailed, fontsSet } = await import("./page-fonts.mjs");
  const { imageFailed, inlineImages } = await import("./page-images.mjs");
  const { AnnotationMode, getDocument, OPS } = pdfjs;
  // Only collect here. PDF.js would swallow anything thrown from its own warning.
  let warnings = [];
  console.warn = (message) => { warnings.push(String(message).replace(/^Warning: /, "")); };

  const loading = getDocument({ ...pdfJsServerOptions(), data: new Uint8Array(bytes), maxImageSize: maxImagePixels });
  const document = await loading.promise.catch((error) => {
    throw error?.name === "InvalidPDFException" ? new Refusal("incomplete", { reason: "document" }) : error;
  });
  for (let number = 1; number <= document.numPages; number++) {
    warnings = [];
    const page = await document.getPage(number);
    const operators = await page.getOperatorList({ annotationMode: AnnotationMode.DISABLE });
    const { fnArray, argsArray } = operators;
    // Small inline images are painted directly. Other images are still decoding.
    let hasImage = false;
    let missing = false;
    for (const image of inlineImages(operators, OPS)) {
      hasImage = true;
      if (imageFailed(image, pdfjs.ImageKind)) missing = true;
    }
    for (let index = 0; index < fnArray.length; index++) {
      if (fnArray[index] !== OPS.dependency) continue;
      for (const id of argsArray[index]) {
        if (!/(?:^|_)(?:img|mask)_/.test(id)) continue;
        hasImage = true;
        const store = id.startsWith("g_") ? page.commonObjs : page.objs;
        const image = await loaded(store, id);
        // PDF.js draws an image at its attached mask's size when that is larger, and the limit is checked before it knows.
        if (image && image.width * image.height > maxImagePixels) throw new Refusal("heavy", { reason: "image", page: number });
        if (imageFailed(image, pdfjs.ImageKind)) missing = true;
      }
    }
    readWarnings(warnings, number, hasImage);
    // Pattern.parseShading warns with the underlying exception, which can vary.
    // Its placeholder is unambiguous and belongs to this page.
    for (const [id, data] of page.objs) {
      if (id.startsWith("pattern_") && data?.[0] === "Dummy") {
        throw new Refusal("incomplete", { reason: "pattern", page: number });
      }
    }
    for (const id of new Set(fontsSet(operators, OPS))) {
      const font = await loaded(page.commonObjs, id);
      if (!fontFailed(font)) continue;
      // The character maps are our files. An unknown map name is the PDF's fault and reads differently.
      if (/^Unable to load CMap/.test(font)) throw new Error("Character map unavailable");
      throw new Refusal("incomplete", { reason: "font", page: number });
    }
    if (missing) throw new Refusal("incomplete", { reason: "image", page: number });
    page.cleanup();
  }
}

// Last, once everything above is defined.
if (isMainThread) {
  await main(JSON.parse(process.argv[2]));
} else {
  // A decoder can hold the main thread for seconds, so memory is watched from here.
  // V8's own limits don't count the buffers that images are decoded into.
  setInterval(() => {
    if (process.memoryUsage.rss() < workerData.maxMemoryBytes) return;
    writeSync(1, JSON.stringify({ status: "heavy", reason: "memory" }) + "\n");
    process.kill(process.pid, "SIGKILL");
  }, 25);
}
