import { PublicPageSchema } from "@/components/shell/PublicPageSchema";
import { t } from "@/i18n";
import { createSigningDemoStore, demoSigningAccess } from "@/lib/data/signing-demo";
import { publicPageMetadata } from "@/lib/public-metadata";
import { SigningDemo } from "./SigningDemo";

const title = t("demo.title");
export const metadata = publicPageMetadata("/try", title, t("demo.description"));

export default async function TryPage() {
  const demo = await createSigningDemoStore().signing.getSession(demoSigningAccess);
  if (demo.state !== "active") throw new Error("Missing fictional signing agreement.");
  return <>
    <PublicPageSchema path="/try" name={title} />
    <SigningDemo initialSession={demo.session} />
  </>;
}
