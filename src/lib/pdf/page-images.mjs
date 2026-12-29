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
