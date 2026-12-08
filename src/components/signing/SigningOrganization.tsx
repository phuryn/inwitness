"use client";

import Image from "next/image";
import { useState } from "react";
import { OrgMark } from "@/components/ui/Primitives";
import { t } from "@/i18n";
import type { SigningHeaderDetails } from "@/lib/data/types";
import { getInitials } from "@/lib/domain/rules";

type SigningOrganization = SigningHeaderDetails["organization"];

export function SigningOrganizationMark({ organization, fallbackName }: {
  organization: SigningOrganization; fallbackName: string;
}) {
  const [unavailable, setUnavailable] = useState<string>();
  const { logoUrl, name, logoKind } = organization;
  return logoUrl && unavailable !== logoUrl ? (
    <span className="hb-org-mark">
      <Image className="hb-org-mark-image" src={logoUrl} alt={t("common.orgLogoLabel", { name })}
        width={44} height={44} unoptimized referrerPolicy="no-referrer" onError={() => setUnavailable(logoUrl)} />
    </span>
  ) : logoKind === "brightline" ? (
    <OrgMark logoKind={logoKind} initials={getInitials(fallbackName)} name={name} />
  ) : (
    <span className="hb-av" role="img" aria-label={t("common.orgNoLogoLabel", { name })}>
      {getInitials(fallbackName)}
    </span>
  );
}

export function SigningCompanyDetails({ organization }: { organization: SigningOrganization }) {
  return <>
    {organization.companyAddress && <span className="hb-meta hb-org-identity">{organization.companyAddress}</span>}
    {organization.companyNumber && <span className="hb-meta hb-org-identity">
      {t("organization.numberLine", { number: organization.companyNumber })}
    </span>}
  </>;
}
