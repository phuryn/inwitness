import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { AppShell } from "@/components/shell/AppShell";
import { MemberLoading } from "@/components/shell/MemberLoading";
import { ButtonLink } from "@/components/ui/Button";
import { Card, EmptyState } from "@/components/ui/Primitives";
import { MemberDataBridge } from "@/components/auth/MemberDataBridge";
import { PendingOrganizationNotice } from "@/components/auth/PendingOrganizationNotice";
import { formatDateTime, t } from "@/i18n";
import { requireMemberPage } from "@/lib/auth/require-member";
import { readDevelopmentMailbox } from "@/lib/data/real/mailbox";
import { developmentMailboxEnabled } from "@/lib/development-preview";
import { agreementUpdateMessageSchema, signingMessageSchema } from "@/lib/email/signing-message";
import { validateServerEnv } from "@/lib/env";

export const metadata: Metadata = {
  title: `${t("b2.mailbox")} — ${t("app.name")}`,
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function DevelopmentMailboxPage({ searchParams }: {
  searchParams: Promise<{ message?: string }>;
}) {
  const env = validateServerEnv(process.env).data;
  if (!env || !developmentMailboxEnabled(env, (await headers()).get("host"))) notFound();
  const ctx = await requireMemberPage("/dev/mailbox");
  if (ctx.state === "pending-organization") return <PendingOrganizationNotice limitReached={ctx.limitReached} />;
  return (
    <MemberDataBridge member={ctx.member} organization={ctx.organization} capabilities={ctx.capabilities} serverContent>
      <AppShell hideRail>
        <div className="hb-stack">
          <h1 className="hb-h1">{t("b2.mailbox")}</h1>
          <Suspense fallback={<MemberLoading />}>
            <MailboxMessages ctx={ctx} origin={new URL(env.APP_BASE_URL).origin} selected={(await searchParams).message} />
          </Suspense>
        </div>
      </AppShell>
    </MemberDataBridge>
  );
}

async function MailboxMessages({ ctx, origin, selected }: {
  ctx: Extract<Awaited<ReturnType<typeof requireMemberPage>>, { state: "ready" }>;
  origin: string;
  selected?: string;
}) {
  const { delivered, signers, copies } = await readDevelopmentMailbox(ctx.auth);
  const messages = selected ? delivered.filter(({ id }) => id === selected) : delivered;
  function localLink(value: string | undefined, path: RegExp) {
    if (!value) return undefined;
    const url = new URL(value);
    return url.origin === origin && path.test(url.pathname) ? url.href : undefined;
  }

  return (
    <>
      {selected && <Link href="/dev/mailbox" className="hb-link hb-tap-link">{t("b2.mailbox")}</Link>}
      {messages.length === 0 ? (
        <EmptyState icon="mail" title={t("b2.mailboxEmpty")} body={t("b2.mailboxEmptyBody")} />
      ) : null}
      {messages.map((row) => {
        const invitation = signingMessageSchema.safeParse(row.mailbox_message).data;
        const update = agreementUpdateMessageSchema.safeParse(row.mailbox_message).data;
        const message = row.kind === "signing_request" ? invitation : update;
        const signer = signers.find((s) => s.agreement_id === row.agreement_id && s.id === row.signer_id);
        const recipient = message?.recipient_email ?? (row.member_id === ctx.auth.memberId ? ctx.member.email
          : row.copy_recipient_id
            ? copies.find((c) => c.agreement_id === row.agreement_id && c.id === row.copy_recipient_id)?.email
            : signer?.email ?? (signer?.member_id === ctx.auth.memberId ? ctx.member.email : undefined));
        if (!message || !recipient) return null;
        const signing = localLink(message.signing_url, /^\/(?:sign\/[\w-]+|agreements\/[\w-]+\/sign)$/);
        const agreement = localLink(update?.agreement_url, /^\/agreements\/[\w-]+$/);
        const download = localLink(update?.download_url, /^\/download\/[\w-]+$/);
        const signed = localLink(update?.signed_url, /^\/download\/[\w-]+$/) ?? download;
        const certificate = localLink(update?.certificate_url, /^\/download\/[\w-]+$/);
        const hasPreview = row.kind !== "signer_signed";
        return (
          <Card key={row.id} labelledBy={row.id}>
            <div className="hb-stack-sm">
              <h2 className="hb-h2" id={row.id}>{message.subject}</h2>
              <p className="hb-meta">{t("b2.mailboxTo", { recipient })}</p>
              {row.sent_at ? <p className="hb-meta">{formatDateTime(row.sent_at, ctx.organization.timezone)}</p> : null}
              <div className="hb-row">
                {signing ? <ButtonLink href={signing} prefetch={false}>{t("b2.mailboxOpen")}</ButtonLink> : null}
                {agreement ? <ButtonLink href={agreement} prefetch={false}>{t("b3.mailboxAgreement")}</ButtonLink> : null}
                {signed ? <ButtonLink href={signed} prefetch={false} download={update?.attachment_name ?? true}>
                  {t("sign.done.downloadCompleted")}
                </ButtonLink> : null}
                {certificate ? <ButtonLink href={certificate} prefetch={false} download={update?.certificate_attachment_name ?? true}>
                  {t("emails.completed.proofCertificate")}
                </ButtonLink> : null}
                {certificate && download && <ButtonLink href={download} prefetch={false}>{t("emails.completed.proofFiles")}</ButtonLink>}
                {hasPreview && !selected && (
                  <ButtonLink href={`/dev/mailbox?message=${row.id}`} prefetch={false}>
                    {t(row.kind === "completion" ? "proof.previewEmail" : "closure.email.preview")}
                  </ButtonLink>
                )}
              </div>
              {selected && hasPreview && <iframe
                className="hb-mail-preview" title={message.subject} sandbox="" srcDoc={message.html}
              />}
            </div>
          </Card>
        );
      })}
    </>
  );
}
