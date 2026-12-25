"use client";

import Link from "next/link";
import { useState } from "react";
import { ButtonLink } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Avatar, StateTag } from "@/components/ui/Primitives";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { t } from "@/i18n";
import { buildSampleP1Emails } from "@/lib/email/sample-data";
import type { P1EmailId, RenderedP1Email } from "@/lib/email/templates";

type OrgVariant = "brightline" | "first-run";
type DeliveryVariant = "attached" | "large-file";
type ViewportMode = "phone" | "desktop";
type SourceMode = "rendered" | "html" | "text";

const EMAIL_TABS: ReadonlyArray<{
  id: P1EmailId;
  labelKey:
    | "emails.tab.signRequest"
    | "emails.tab.signed"
    | "emails.tab.completedSender"
    | "emails.tab.completionCopy";
}> = [
  { id: "sign-request", labelKey: "emails.tab.signRequest" },
  { id: "signer-signed", labelKey: "emails.tab.signed" },
  { id: "completed-sender", labelKey: "emails.tab.completedSender" },
  { id: "completion-copy", labelKey: "emails.tab.completionCopy" },
];

function toDevPreviewHref(href: string, appBaseUrl: string): string {
  const normalizedBase = appBaseUrl.replace(/\/+$/, "");
  if (href.startsWith(`${normalizedBase}/`)) {
    const localPath = href.slice(normalizedBase.length);
    if (
      localPath === "/agreements/agr-first-fernhill" ||
      localPath === "/agreements/agr-first-fernhill-completed"
    ) {
      return `${localPath}?workspace=first-run`;
    }
    return localPath;
  }
  return href;
}

export function EmailPreviewWorkbench({ abuseReportEmail }: { abuseReportEmail?: string } = {}) {
  const bundle = buildSampleP1Emails(undefined, abuseReportEmail);

  const [activeTab, setActiveTab] = useState<P1EmailId>("sign-request");
  const [orgVariant, setOrgVariant] = useState<OrgVariant>("brightline");
  const [deliveryVariant, setDeliveryVariant] =
    useState<DeliveryVariant>("attached");
  const [viewport, setViewport] = useState<ViewportMode>("phone");
  const [sourceMode, setSourceMode] = useState<SourceMode>("rendered");

  let activeEmail: RenderedP1Email;
  if (activeTab === "sign-request") {
    activeEmail =
      orgVariant === "first-run"
        ? bundle.signRequestFirstRun
        : bundle.signRequestBrightline;
  } else if (activeTab === "signer-signed") {
    activeEmail = bundle.signerSigned;
  } else if (activeTab === "completed-sender") {
    if (orgVariant === "first-run") {
      activeEmail =
        deliveryVariant === "large-file"
          ? bundle.completedSenderFirstRunLargeFile
          : bundle.completedSenderFirstRun;
    } else {
      activeEmail =
        deliveryVariant === "large-file"
          ? bundle.completedSenderBrightlineLargeFile
          : bundle.completedSenderBrightline;
    }
  } else {
    activeEmail =
      deliveryVariant === "large-file"
        ? bundle.completionCopyLargeFile
        : bundle.completionCopyAttached;
  }

  return (
    <div className="hb-site">
      <header className="hb-site-head">
        <div className="hb-site-head-inner">
          <Link href="/" className="hb-product">
            <Icon name="brand" />
            <span className="hb-product-name">{t("app.name")}</span>
          </Link>

          <div className="hb-topbar-end">
            <span className="hb-tag hb-tag-dashed hb-desktop-only">{t("emails.devTag")}</span>
            <ThemeToggle />
            <ButtonLink href="/agreements" variant="secondary">
              {t("detail.breadcrumbHome")}
            </ButtonLink>
          </div>
        </div>
      </header>

      <main className="hb-mail-shell">
        <div className="hb-stack-sm">
          <div className="hb-inline">
            <h1 className="hb-h1">{t("emails.pageTitle")}</h1>
            <span className="hb-tag">{t("app.sampleDataTag")}</span>
          </div>
          <p className="hb-sub">{t("emails.pageSubtitle")}</p>
        </div>

        {/* 4 P1 email selector */}
        <div
          className="hb-seg hb-seg-fill"
          role="group"
          aria-label={t("emails.tabAriaLabel")}
        >
          {EMAIL_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className="hb-seg-item"
              aria-pressed={activeTab === tab.id}
              onClick={() => setActiveTab(tab.id)}
            >
              {t(tab.labelKey)}
            </button>
          ))}
        </div>

        {/* Secondary controls: variant, delivery mode, viewport frame, rendered/HTML/plain-text */}
        <div className="hb-mail-controls">
          <div className="hb-row">
            {activeTab === "sign-request" || activeTab === "completed-sender" ? (
              <div
                className="hb-seg"
                role="group"
                aria-label={t("emails.variantAriaLabel")}
              >
                <button
                  type="button"
                  className="hb-seg-item"
                  aria-pressed={orgVariant === "brightline"}
                  onClick={() => setOrgVariant("brightline")}
                >
                  {t("emails.variant.brightline")}
                </button>
                <button
                  type="button"
                  className="hb-seg-item"
                  aria-pressed={orgVariant === "first-run"}
                  onClick={() => setOrgVariant("first-run")}
                >
                  {t("emails.variant.firstRun")}
                </button>
              </div>
            ) : null}

            {activeTab === "completed-sender" ||
            activeTab === "completion-copy" ? (
              <div
                className="hb-seg"
                role="group"
                aria-label={t("emails.deliveryAriaLabel")}
              >
                <button
                  type="button"
                  className="hb-seg-item"
                  aria-pressed={deliveryVariant === "attached"}
                  onClick={() => setDeliveryVariant("attached")}
                >
                  {t("emails.variant.attached")}
                </button>
                <button
                  type="button"
                  className="hb-seg-item"
                  aria-pressed={deliveryVariant === "large-file"}
                  onClick={() => setDeliveryVariant("large-file")}
                >
                  {t("emails.variant.largeFile")}
                </button>
              </div>
            ) : null}
          </div>

          <div className="hb-row">
            <div
              className="hb-seg"
              role="group"
              aria-label={t("emails.viewport.phone")}
            >
              <button
                type="button"
                className="hb-seg-item"
                aria-pressed={viewport === "phone"}
                onClick={() => setViewport("phone")}
              >
                <Icon name="smartphone" size="sm" />
                <span>{t("emails.viewport.phone")}</span>
              </button>
              <button
                type="button"
                className="hb-seg-item"
                aria-pressed={viewport === "desktop"}
                onClick={() => setViewport("desktop")}
              >
                <Icon name="monitor" size="sm" />
                <span>{t("emails.viewport.desktop")}</span>
              </button>
            </div>

            <div
              className="hb-seg"
              role="group"
              aria-label={t("emails.source.rendered")}
            >
              <button
                type="button"
                className="hb-seg-item"
                aria-pressed={sourceMode === "rendered"}
                onClick={() => setSourceMode("rendered")}
              >
                {t("emails.source.rendered")}
              </button>
              <button
                type="button"
                className="hb-seg-item"
                aria-pressed={sourceMode === "html"}
                onClick={() => setSourceMode("html")}
              >
                <Icon name="code" size="sm" />
                <span>{t("emails.source.html")}</span>
              </button>
              <button
                type="button"
                className="hb-seg-item"
                aria-pressed={sourceMode === "text"}
                onClick={() => setSourceMode("text")}
              >
                {t("emails.source.text")}
              </button>
            </div>
          </div>
        </div>

        {sourceMode === "rendered" ? (
          <section
            className={
              viewport === "phone"
                ? "hb-mail-frame hb-mail-frame-phone"
                : "hb-mail-frame"
            }
            aria-label={activeEmail.subject}
          >
            {/* Mail envelope header */}
            <div className="hb-mail-header">
              <h2 className="hb-h2">{activeEmail.subject}</h2>
              <div className="hb-mail-from">
                <Avatar initials={activeEmail.fromInitials} />
                <div className="hb-mail-from-text">
                  <p className="hb-strong">{activeEmail.fromDisplay}</p>
                  <p className="hb-meta">{activeEmail.fromAddress}</p>
                  {activeEmail.replyTo ? (
                    <p className="hb-meta">
                      {t("emails.meta.replyTo", { email: activeEmail.replyTo })}
                    </p>
                  ) : null}
                  <p className="hb-meta">
                    {t("emails.meta.toAt", {
                      recipient: activeEmail.toDisplay,
                      dateTime: activeEmail.sentAtLabel,
                    })}
                  </p>
                </div>
              </div>

              {activeEmail.attachments.length > 0 ? (
                <div
                  className="hb-attachs"
                  role="list"
                  aria-label={t("emails.meta.attachmentsAria")}
                >
                  {activeEmail.attachments.map((att) => (
                    <a
                      key={att.fileName}
                      href={toDevPreviewHref(att.href, activeEmail.appBaseUrl)}
                      download
                      className="hb-attach"
                      role="listitem"
                    >
                      <Icon name="file" />
                      <span className="hb-attach-text">
                        <span className="hb-strong">{att.fileName}</span>
                        <span className="hb-meta">{att.meta}</span>
                      </span>
                      <Icon name="download" />
                    </a>
                  ))}
                </div>
              ) : null}
            </div>

            {/* Rendered email body */}
            <article
              className="hb-email"
              aria-label={t("emails.meta.messageAria")}
            >
              {activeEmail.brandKind === "sender-org" ? (
                <p className="hb-email-brand">
                  {activeEmail.orgLogoKind === "brightline" ? (
                    <span
                      className="hb-org-mark hb-email-logo-lg"
                      role="img"
                      aria-label={t("common.orgLogoLabel", {
                        name: activeEmail.orgName,
                      })}
                    >
                      <Icon name="brightlineLogo" />
                    </span>
                  ) : null}
                  <span>{activeEmail.orgName}</span>
                </p>
              ) : (
                <p className="hb-email-brand">
                  <Icon name="brand" size="lg" />
                  <span>{t("app.name")}</span>
                  <span className="hb-meta">
                    {t("emails.brandFor", { orgName: activeEmail.orgName })}
                  </span>
                </p>
              )}

              <p className="hb-email-lead">{activeEmail.lead}</p>

              {activeEmail.note ? (
                <blockquote className="hb-email-note">
                  <p>{activeEmail.note.text}</p>
                  <p className="hb-meta">{activeEmail.note.author}</p>
                </blockquote>
              ) : null}

              {activeEmail.signers && activeEmail.signers.length > 0 ? (
                <ul
                  className="hb-mail-signers"
                  aria-label={t("emails.completed.whoSignedAria")}
                >
                  {activeEmail.signers.map((row) => (
                    <li key={row.name}>
                      <span className="hb-person">
                        <Avatar
                          initials={row.initials}
                          signerSlot={row.colorSlot}
                        />
                        <span>{row.name}</span>
                      </span>
                      {activeEmail.id === "signer-signed" ? (
                        <StateTag
                          state={row.status === "signed" ? "good" : "wait"}
                          icon={row.status === "signed" ? "check" : "hourglass"}
                        >
                          {row.statusLabel}
                        </StateTag>
                      ) : (
                        <span className="hb-meta hb-token">
                          {row.statusLabel}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              ) : null}

              {activeEmail.bodyLines.map((line) => (
                <p key={line}>{line}</p>
              ))}

              {activeEmail.primaryCta ? (
                <ButtonLink
                  href={toDevPreviewHref(
                    activeEmail.primaryCta.href,
                    activeEmail.appBaseUrl
                  )}
                  variant="primary"
                  block={viewport === "phone"}
                >
                  {activeEmail.primaryCta.isDownload ? (
                    <Icon name="download" />
                  ) : null}
                  <span>{activeEmail.primaryCta.label}</span>
                </ButtonLink>
              ) : null}

              {activeEmail.secondaryCta ? (
                <ButtonLink
                  href={toDevPreviewHref(
                    activeEmail.secondaryCta.href,
                    activeEmail.appBaseUrl
                  )}
                  variant="secondary"
                  block={viewport === "phone"}
                >
                  <span>{activeEmail.secondaryCta.label}</span>
                </ButtonLink>
              ) : null}

              {activeEmail.infoLine ? (
                <p className="hb-act">
                  <Icon name="user" size="sm" />
                  <span>{activeEmail.infoLine}</span>
                </p>
              ) : null}

              {activeEmail.downloadLinks?.map((link) => (
                <a key={link.href} className="hb-link hb-tap-link" href={toDevPreviewHref(link.href, activeEmail.appBaseUrl)}>{link.label}</a>
              ))}

              {activeEmail.expiryLine ? (
                <p className="hb-act">
                  <Icon name="clock" size="sm" />
                  <span>{activeEmail.expiryLine}</span>
                </p>
              ) : null}

              <footer className="hb-email-foot">
                <p>{activeEmail.footerReason}</p>
                {activeEmail.showHowSigningWorks &&
                activeEmail.howSigningWorksHref ? (
                  <p>
                    <Link
                      href={toDevPreviewHref(
                        activeEmail.howSigningWorksHref,
                        activeEmail.appBaseUrl
                      )}
                      className="hb-link hb-tap-link"
                    >
                      {t("emails.footer.howSigningWorks")}
                    </Link>
                  </p>
                ) : null}
                <p>
                  {t("emails.footer.notExpecting")}{" "}
                  <a
                    href={`mailto:${activeEmail.abuseReportEmail}`}
                    className="hb-link hb-tap-link"
                  >
                    {t("emails.footer.report")}
                  </a>
                </p>
                <p className="hb-email-sent">
                  <Icon name="brand" size="sm" />
                  <span>{t("emails.footer.sentBy")}</span>
                </p>
              </footer>
            </article>
          </section>
        ) : sourceMode === "html" ? (
          <pre className="hb-code-block">{activeEmail.html}</pre>
        ) : (
          <pre className="hb-code-block">{activeEmail.text}</pre>
        )}
      </main>
    </div>
  );
}
