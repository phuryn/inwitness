/** PDF.js gives stencil masks no kind. Like monochrome scans, they start each row on a byte boundary. */
export function imageFailed(image, ImageKind) {
  if (!image) return true;
  if (image.bitmap) return false;
  const { width, height, kind, data } = image;
  const rowBytes = kind === ImageKind.RGB_24BPP ? width * 3
    : kind === ImageKind.RGBA_32BPP ? width * 4
    : Math.ceil(width / 8);
  return !data || data.byteLength < rowBytes * height;
}

/** Small images are stored directly in the page or a tiling pattern's operator list. */
export function* inlineImages({ fnArray, argsArray }, OPS) {
  for (let index = 0; index < fnArray.length; index++) {
    const op = fnArray[index];
    const args = argsArray[index];
    if (op === OPS.paintInlineImageXObject || op === OPS.paintInlineImageXObjectGroup) {
      yield args[0];
    } else if ((op === OPS.setFillColorN || op === OPS.setStrokeColorN) && args[0] === "TilingPattern") {
      yield* inlineImages(args[2], OPS);
    }
  }
}
