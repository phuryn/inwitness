import type { TranslationKey } from "@/i18n";

type PictureFile = `/landing/${string}.webp`;
type PictureVariants = { oneX: PictureFile; twoX: PictureFile };
type LandingPicture = {
  light: PictureVariants;
  dark: PictureVariants;
  width: number;
  height: number;
  alt: TranslationKey;
};

function picture(id: string, width: number, height: number, alt: TranslationKey): LandingPicture {
  return {
    light: { oneX: `/landing/${id}-light.webp`, twoX: `/landing/${id}-light@2x.webp` },
    dark: { oneX: `/landing/${id}-dark.webp`, twoX: `/landing/${id}-dark@2x.webp` },
    width,
    height,
    alt,
  };
}

export type LandingPictureId =
  "hero" | "email" | "consent" | "fields" | "signature" | "finish" | "delivery" | "editor" | "certificate";

export const landingPictures: Partial<Record<LandingPictureId, LandingPicture>> = {
  hero: picture("pic-01-hero-seal", 1200, 960, "landing.pictures.hero"),
  email: picture("pic-02-1-email", 800, 600, "landing.pictures.email"),
  consent: picture("pic-02-2-consent", 800, 600, "landing.pictures.consent"),
  fields: picture("pic-02-3-review", 800, 600, "landing.pictures.fields"),
  signature: picture("pic-02-4-adopt", 800, 600, "landing.pictures.signature"),
  finish: picture("pic-02-5-done", 800, 600, "landing.pictures.finish"),
  delivery: picture("pic-02-6-delivered", 800, 600, "landing.pictures.delivery"),
  editor: picture("pic-03-sender-editor", 1280, 800, "landing.pictures.editor"),
  // The full-size link uses the 2000 × 2666 portrait.
  certificate: picture("pic-04-certificate-proof", 1000, 1333, "landing.pictures.certificate"),
};
