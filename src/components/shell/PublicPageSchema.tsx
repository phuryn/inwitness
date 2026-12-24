import { t } from "@/i18n";
import { githubDestination } from "@/components/shell/public-destinations";
import { claudeDirectoryListingUrl } from "@/lib/guide-paths";
import { productionSite, type PublicPath } from "@/lib/public-metadata";

// Public listings that describe the product, for the application's sameAs.
const g2ListingUrl = "https://www.g2.com/products/inwitness/reviews";

export function PublicPageSchema({ path, name }: { path: PublicPath; name: string }) {
  const url = productionSite + path;
  const website = { "@id": productionSite + "/#website" };
  const publisher = { "@id": productionSite + "/#organization" };
  const page = { "@type": "WebPage", url, name, inLanguage: "en", isPartOf: website };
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
      publisher, sameAs: [claudeDirectoryListingUrl, g2ListingUrl],
    },
    page,
  ] : [page];
  return <script type="application/ld+json" dangerouslySetInnerHTML={{
    __html: JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replace(/</g, "\\u003c"),
  }} />;
}
