// Shared by the browser viewer and the upload check, so both judge a page's fonts the same way.

/**
 * The fonts a page sets, including inside tiling patterns. Fonts set by Type3 glyphs are left out:
 * PDF.js reads every glyph in such a font, so a fault can sit in one the page never shows.
 * @param {{ fnArray: number[], argsArray: any[] }} operators
 * @param {Record<string, number>} OPS
 * @returns {Generator<string>}
 */
export function* fontsSet({ fnArray, argsArray }, OPS) {
  for (let index = 0; index < fnArray.length; index++) {
    const args = argsArray[index];
    switch (fnArray[index]) {
      case OPS.setFont:
        yield args[0];
        break;
      case OPS.setGState:
        for (const [key, value] of args[0]) if (key === "Font") yield value[0];
        break;
      case OPS.setFillColorN:
      case OPS.setStrokeColorN:
        if (args[0] === "TilingPattern") yield* fontsSet(args[2], OPS);
    }
  }
}

/**
 * PDF.js keeps the error message in place of a font it couldn't load, and that font's text draws nothing.
 * @param {unknown} font
 */
export function fontFailed(font) {
  return !font || typeof font === "string";
}
