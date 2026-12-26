# Public metadata

Current implementation, 26 Dec 2026.

Next serves titles and descriptions from the English translation file. The indexed public pages each have a canonical link, Open Graph and Twitter metadata, and JSON-LD in the served HTML. All public page URLs and the shared social image use the production origin.

| Route | Intended discovery | Metadata data source |
|---|---|---|
| `/` | Indexable on production | Product title and description, Organization (the publisher, with the GitHub repository), WebSite and SoftwareApplication (with the Claude directory, G2, Capterra, GetApp and Software Advice listings), and a WebPage linked to the self-hosted demo film's VideoObject |
| `/privacy`, `/terms`, `/dpa`, `/sub-processors`, `/how-signing-works`, `/for-signers`, `/the-law`, `/try` | Indexable on production | Page-specific title, description and WebPage data |
| `/pricing` | Indexable on production and included in the sitemap | Pricing title, description and WebPage data with canonical URL `https://inwitness.app/pricing` |
| `/guides`, `/guides/[slug]` | Indexable on production | The guide registry supplies each title and summary for page and share metadata |
| `/support` | Indexable on production | Support contacts and reporting links |
| `/brand` | Indexable on production | Brand asset downloads and usage notes |
| `/sign-in`, `/sign-up`, member routes, bearer pages and mailbox | Noindex | Shared robots metadata and route-specific titles |

Agreement titles, invitation tokens and recipient data stay out of HTML metadata.


## Launch metadata

The landing title is **Inwitness — Free e-signature for small organizations**. The Open Graph and Twitter cards use the 1200 × 630 [public social image](../public/social-image.png) with the full light logo, product typography and a sample certificate. The render script draws the sender address from the same constant as the email preview. Bearer report, signing and download pages use noindex and no-referrer.

The home page shows **Watch Inwitness in action** after the hero. Its `VideoObject` describes the 80-second English film published on 26 Dec 2026 and uses the production URLs for `/films/inwitness-demo.mp4` and `/films/inwitness-demo-poster.jpg`. The native player uses the same assets and offers `/films/inwitness-demo.en.vtt` from the captions menu.

Next.js serves the SVG tab icon at `/icon.svg`, the 16, 32 and 48 px fallback at `/favicon.ico`, and the opaque 180 px Apple touch icon at `/apple-icon.png`. The HTML head supplies light and dark `theme-color` metadata and links `/manifest.webmanifest`. The manifest advertises the SVG mark, a 192 px PNG and a 512 px maskable PNG. Run `node scripts/render-brand.mjs` to regenerate the icons, brand kit, landing certificate and share image. See the [design kit](../design/README.md#logo-and-icons) for the source artwork.

## Crawling and indexing

The configured `APP_BASE_URL` controls discovery. A configured origin of `https://inwitness.app` enables indexing for the public pages above. The request’s Host header has no effect on that decision.

- Production `/robots.txt` allows `/` and disallows the member prefixes `/agreements`, `/library` and `/templates` and the token prefixes `/sign/`, `/download/` and `/report/`. It also disallows `/api/`, `/sign-in`, `/sign-up`, `/dev`, `/health` and `/ready`. Token pages still serve `noindex, nofollow`.
- The production crawler file points to `https://inwitness.app/sitemap.xml`. The sitemap includes the public page list and every registered guide. Update revision dates when content changes in the corresponding registry, `src/lib/public-metadata.ts` or `src/lib/guides.ts`. When replacing the home page film, keep the home revision date at or after the film’s VideoObject `uploadDate`.
- Preview and development HTML pages serve `noindex, nofollow`, with the same directive in `X-Robots-Tag` on page responses handled by the proxy. The crawler file disallows all URLs and the sitemap is empty. Verify discovery on the deployed host during launch. [Google’s indexing guidance](https://developers.google.com/search/docs/crawling-indexing/block-indexing)
