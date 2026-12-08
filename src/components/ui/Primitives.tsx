import type { ReactNode } from "react";
import { t } from "@/i18n";
import type { OrgLogoKind, SignerColorSlot } from "@/lib/data";
import { Icon, type IconName } from "./Icon";

export function Tag({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span className={["hb-tag", className].filter(Boolean).join(" ")}>
      {children}
    </span>
  );
}

export function SampleDataTag({ visible = true }: { visible?: boolean }) {
  if (!visible) return null;
  return <Tag>{t("app.sampleDataTag")}</Tag>;
}

export type StateTone = "good" | "wait" | "bad" | "warn" | "draft";

const STATE_ICONS: Record<StateTone, IconName> = {
  good: "check",
  wait: "hourglass",
  bad: "alertCircle",
  warn: "alertCircle",
  draft: "pen",
};

export function StateTag({
  state,
  icon,
  children,
}: {
  state: StateTone;
  icon?: IconName;
  children: ReactNode;
}) {
  return (
    <span className="hb-tag hb-state" data-state={state}>
      <Icon name={icon ?? STATE_ICONS[state]} size="sm" />
      {children}
    </span>
  );
}

export function Avatar({
  initials,
  signerSlot,
  ariaLabel,
}: {
  initials: string;
  signerSlot?: SignerColorSlot;
  ariaLabel?: string;
}) {
  return (
    <span
      className="hb-av"
      data-signer={signerSlot ? String(signerSlot) : undefined}
      role={ariaLabel ? "img" : undefined}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? undefined : true}
    >
      {initials}
    </span>
  );
}

export function OrgMark({
  logoKind,
  initials,
  name,
  large,
  decorative,
}: {
  logoKind: OrgLogoKind;
  initials: string;
  name: string;
  large?: boolean;
  decorative?: boolean;
}) {
  const classes = ["hb-org-mark", large ? "hb-org-mark-lg" : ""]
    .filter(Boolean)
    .join(" ");
  const label =
    logoKind === "brightline"
      ? t("common.orgLogoLabel", { name })
      : t("common.orgNoLogoLabel", { name });

  return (
    <span
      className={classes}
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : label}
      aria-hidden={decorative ? true : undefined}
    >
      {logoKind === "brightline" ? (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 16.5h18" />
          <path d="M8 16.5a4 4 0 0 1 8 0" />
          <path d="M12 8.5V6M6.6 10.6L5 9M17.4 10.6L19 9" />
        </svg>
      ) : (
        <span className="hb-org-mark-text">{initials}</span>
      )}
    </span>
  );
}

export function Card({
  children,
  className,
  labelledBy,
}: {
  children: ReactNode;
  className?: string;
  labelledBy?: string;
}) {
  return (
    <section
      className={["hb-card", className].filter(Boolean).join(" ")}
      aria-labelledby={labelledBy}
    >
      {children}
    </section>
  );
}

export function CardHead({ children }: { children: ReactNode }) {
  return <div className="hb-card-head">{children}</div>;
}

export function Banner({
  tone = "neutral",
  icon,
  title,
  children,
  actions,
  className,
}: {
  tone?: "neutral" | "good" | "warn" | "bad";
  icon?: IconName;
  title?: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  const defaultIcon: IconName =
    tone === "good"
      ? "checkCircle"
      : tone === "warn" || tone === "bad"
        ? "alertCircle"
        : "info";

  return (
    <div
      className={["hb-banner", className].filter(Boolean).join(" ")}
      data-state={tone === "neutral" ? undefined : tone}
      role={tone === "bad" || tone === "warn" ? "status" : undefined}
    >
      <Icon name={icon ?? defaultIcon} />
      <div className="hb-banner-text">
        {title ? <span className="hb-strong">{title}</span> : null}
        <span>{children}</span>
      </div>
      {actions ? <div className="hb-banner-actions">{actions}</div> : null}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  body,
  action,
}: {
  icon: IconName;
  title: string;
  body?: string;
  action?: ReactNode;
}) {
  return (
    <div className="hb-empty">
      <Icon name={icon} size="lg" />
      <p className="hb-strong hb-ink">{title}</p>
      {body && <p className="hb-meta">{body}</p>}
      {action ? <div className="hb-row">{action}</div> : null}
    </div>
  );
}

export function DocThumb({ size = "sm" }: { size?: "sm" | "md" | "lg" }) {
  const sizeClass =
    size === "md" ? "hb-thumb-md" : size === "lg" ? "hb-thumb-lg" : "";
  return (
    <span
      className={["hb-thumb", sizeClass].filter(Boolean).join(" ")}
      aria-hidden="true"
    >
      <i />
      <i />
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}
