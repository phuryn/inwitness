import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { PublicPageSchema } from "@/components/shell/PublicPageSchema";
import { PublicShell } from "@/components/shell/PublicShell";
import { Icon } from "@/components/ui/Icon";
import { t } from "@/i18n";
import { brandDownloads } from "@/lib/brand-assets";
import { publicPageMetadata } from "@/lib/public-metadata";

const title = t("brand.title");
const summary = t("brand.summary");
export const metadata = publicPageMetadata("/brand", `${title} · ${t("app.name")}`, summary);

function brandPalette() {
  const tokens = readFileSync(join(process.cwd(), "design", "tokens.css"), "utf8");
  const light = tokens.match(/^:root\s*\{([^}]+)\}/mu)?.[1];
  const dark = tokens.match(/^:root\[data-theme=dark\]\s*\{([^}]+)\}/mu)?.[1];

  function hex(block: string | undefined, color: "bg" | "accent") {
    const value = block?.match(new RegExp(`--hb-color-${color}:\\s*(#[0-9a-f]{6})\\s*;`, "iu"))?.[1];
    if (!value) throw new Error(`Missing brand colour --hb-color-${color}`);
    return value;
  }

  return {
    lightAccent: hex(light, "accent"), darkAccent: hex(dark, "accent"),
    lightGround: hex(light, "bg"), darkGround: hex(dark, "bg"),
  };
}

const fileSize = new Intl.NumberFormat("en", {
  style: "unit", unit: "kilobyte", unitDisplay: "short", maximumFractionDigits: 2,
});

function downloadDetails({ format, href }: (typeof brandDownloads)[number]) {
  return t("brand.fileDetails", {
    format, size: fileSize.format(statSync(join(process.cwd(), "public", href)).size / 1000),
  });
}

export default function BrandPage() {
  const palette = brandPalette();
  const [lightLogo, darkLogo, brandKit] = brandDownloads;
  const tiles = [
    { asset: lightLogo, label: lightLogo.label, caption: "brand.lightPreview", background: palette.lightGround },
    { asset: darkLogo, label: "brand.downloadDarkLogoShort", caption: "brand.darkPreview", background: palette.darkGround },
  ] as const;
  const colourNames = {
    lightAccent: "brand.lightAccent", darkAccent: "brand.darkAccent",
    lightGround: "brand.lightGround", darkGround: "brand.darkGround",
  } as const;

  return <PublicShell>
    <PublicPageSchema path="/brand" name={title} />
    <article className="hb-prose hb-brand" aria-labelledby="brand-title">
      <header className="hb-stack-sm">
        <h1 className="hb-h1" id="brand-title">{title}</h1>
        <p className="hb-sub">{summary}</p>
      </header>
      <section className="hb-brand-download" aria-labelledby="brand-logos">
        <div className="hb-stack-xs">
          <h2 id="brand-logos">{t("brand.previews")}</h2>
          <p className="hb-meta">{downloadDetails(lightLogo)}</p>
        </div>
        <div className="hb-brand-tiles">
          {tiles.map(({ asset, label, caption, background }) => <div className="hb-brand-asset" key={asset.href}>
            <figure>
              <div className="hb-brand-preview" style={{ backgroundColor: background }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={asset.href} alt={t(asset.title)} width={188} height={48} />
              </div>
              <figcaption className="hb-meta">{t(caption)}</figcaption>
            </figure>
            <a className="hb-btn hb-align-start" href={asset.href} download><Icon name="download" />{t(label)}</a>
          </div>)}
        </div>
      </section>
      <section className="hb-brand-download hb-brand-asset" aria-labelledby="brand-kit">
        <div className="hb-stack-xs">
          <h2 id="brand-kit">{t(brandKit.title)}</h2>
          <p className="hb-meta">{downloadDetails(brandKit)}</p>
        </div>
        <p>{t("brand.kitContents")}</p>
        <a className="hb-btn hb-align-start" href={brandKit.href} download><Icon name="download" />{t(brandKit.label)}</a>
      </section>
      <section className="hb-stack-sm" aria-labelledby="brand-colours">
        <h2 id="brand-colours">{t("brand.colours")}</h2>
        <dl className="hb-brand-colours">
          {(Object.keys(colourNames) as (keyof typeof colourNames)[]).map((colour) => <div key={colour}>
            <dt><span className="hb-brand-swatch" style={{ backgroundColor: palette[colour] }} aria-hidden="true" />
              {t(colourNames[colour])}</dt>
            <dd className="hb-mono hb-meta">{palette[colour]}</dd>
          </div>)}
        </dl>
      </section>
      <section className="hb-stack-sm" aria-labelledby="brand-usage">
        <h2 id="brand-usage">{t("brand.usage")}</h2>
        <ul>
          <li>{t("brand.clearSpace")}</li>
          <li>{t("brand.keepShape")}</li>
          <li>{t("brand.chooseDark")}</li>
        </ul>
      </section>
    </article>
  </PublicShell>;
}
