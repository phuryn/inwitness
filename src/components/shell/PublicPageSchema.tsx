import { t } from "@/i18n";
import { githubDestination } from "@/components/shell/public-destinations";
import { claudeDirectoryListingUrl } from "@/lib/guide-paths";
import { demoFilm, productionSite, type PublicPath } from "@/lib/public-metadata";

// Public listings that describe the product, for the application's sameAs.
const directoryListingUrls = [
  "https://www.g2.com/products/inwitness/reviews",
  "https://www.capterra.com/p/10323265/Inwitness/",
  "https://www.getapp.com/all-software/a/inwitness/",
  "https://www.softwareadvice.com/product/830809-Inwitness/",
  "https://toolradar.com/tools/inwitness",
];

export function PublicPageSchema({ path, name }: { path: PublicPath; name: string }) {
  const url = productionSite + path;
  const website = { "@id": productionSite + "/#website" };
  const publisher = { "@id": productionSite + "/#organization" };
  const page = { "@type": "WebPage", url, name, inLanguage: "en", isPartOf: website };
  const video = { "@id": productionSite + "/#demo-film" };
  const graph = path === "/" ? [
    {
      ...publisher, "@type": "Organization", name: t("legal.companyName"), email: t("legal.contact"),
      sameAs: [githubDestination.href],
    },
    { ...website, "@type": "WebSite", url, name: t("app.name"), inLanguage: "en", publisher },
    {
      "@type": "SoftwareApplication", "@id": url + "#app", name: t("app.name"), url,
      description: t("app.metaDescription"),
      offers: { "@type": "Offer", price: 0 },
      publisher, sameAs: [claudeDirectoryListingUrl, ...directoryListingUrls],
    },
    {
      ...video, "@type": "VideoObject", name: t("landing.hero.heading"),
      description: t("landing.film.description"), thumbnailUrl: productionSite + demoFilm.poster,
      contentUrl: productionSite + demoFilm.src, uploadDate: "2026-12-24", duration: "PT1M20S",
      inLanguage: "en", publisher,
    },
    { ...page, video },
  ] : [page];
  return <script type="application/ld+json" dangerouslySetInnerHTML={{
    __html: JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replace(/</g, "\\u003c"),
  }} />;
}
