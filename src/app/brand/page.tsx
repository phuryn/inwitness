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

export default function BrandPage() {
  const palette = brandPalette();
  const tiles = [
    { label: "brand.lightPreview", background: palette.lightGround },
    { label: "brand.darkPreview", background: palette.darkGround },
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
      <section className="hb-stack-sm" aria-labelledby="brand-logos">
        <h2 id="brand-logos">{t("brand.previews")}</h2>
        {brandDownloads.map(({ href, label, title: assetTitle, format }) => <div className="hb-brand-asset" key={href}>
          <div className="hb-stack-sm">
            <h3 className="hb-h2">{t(assetTitle)}</h3>
            <p className="hb-meta">{t("brand.fileDetails", {
              format, size: fileSize.format(statSync(join(process.cwd(), "public", href)).size / 1000),
            })}</p>
          </div>
          {format === "SVG" ? <div className="hb-brand-tiles">
            {tiles.map(({ label: tileLabel, background }) => <figure key={tileLabel}>
              <div className="hb-brand-preview" style={{ backgroundColor: background }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={href} alt={t(assetTitle)} width={188} height={48} />
              </div>
              <figcaption className="hb-meta">{t(tileLabel)}</figcaption>
            </figure>)}
          </div> : <p>{t("brand.kitContents")}</p>}
          <a className="hb-btn hb-align-start" href={href} download><Icon name="download" />{t(label)}</a>
        </div>)}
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
