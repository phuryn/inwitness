import localFont from "next/font/local";

export const sourceSans3 = localFont({
  src: "../fonts/InwitnessSans-UI.woff2",
  weight: "400 600",
  variable: "--font-inwitness-sans",
  display: "swap",
  adjustFontFallback: "Arial",
});

export const sourceSerif4 = localFont({
  src: "../fonts/InwitnessSerif-UI.woff2",
  weight: "400 600",
  variable: "--font-inwitness-serif",
  display: "swap",
  adjustFontFallback: "Times New Roman",
});

export const fontVariableClasses = `${sourceSans3.variable} ${sourceSerif4.variable}`;
