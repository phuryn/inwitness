import { t } from "@/i18n";
import { completionFileHref } from "@/lib/data/completion-files";
import { ButtonLink } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";

export function CompletionDownloadLinks({ base, hasCertificate, signedFirst = false, block = false }: {
  base: string; hasCertificate: boolean; signedFirst?: boolean; block?: boolean;
}) {
  const signed = <ButtonLink href={completionFileHref(base, "signed")} prefetch={false} download variant="primary" block={block}>
    <Icon name="download" /><span>{t("proof.signed")}</span>
  </ButtonLink>;
  if (!hasCertificate) return signed;
  return (
    <>
      {signedFirst && signed}
      <ButtonLink href={completionFileHref(base, "combined")} prefetch={false} download
        variant={signedFirst ? "secondary" : "primary"} block={block}>
        <Icon name="download" /><span>{t("proof.combined")}</span>
      </ButtonLink>
      <ButtonLink href={completionFileHref(base, "certificate")} prefetch={false} download block={block}>
        <Icon name="file" /><span>{t("proof.certificate")}</span>
      </ButtonLink>
    </>
  );
}
