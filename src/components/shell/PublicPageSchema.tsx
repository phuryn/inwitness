import { t } from "@/i18n";
import { productionSite, type PublicPath } from "@/lib/public-metadata";

export function PublicPageSchema({ path, name }: { path: PublicPath; name: string }) {
  const url = productionSite + path;
  const website = { "@id": productionSite + "/#website" };
  const page = { "@type": "WebPage", url, name, inLanguage: "en", isPartOf: website };
  const graph = path === "/" ? [
    { ...website, "@type": "WebSite", url, name: t("app.name"), inLanguage: "en" },
    {
      "@type": "SoftwareApplication", "@id": url + "#app", name: t("app.name"), url,
      description: t("app.metaDescription"),
      offers: { "@type": "Offer", price: 0 },
    },
    page,
  ] : [page];
  return <script type="application/ld+json" dangerouslySetInnerHTML={{
    __html: JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replace(/</g, "\\u003c"),
  }} />;
}
