"use client";

import { useSyncExternalStore } from "react";
import { Icon } from "@/components/ui/Icon";
import { signingClosureCopy, type SigningClosure } from "@/lib/domain/agreement-closure";
import { SignerFooter, SignerFrame } from "./SignerFrame";

const subscribeToTimeZone = () => () => undefined;
const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const serverTimeZone = () => undefined;

export function SigningClosedNotice({ closure = { status: "completed" } }: {
  closure?: SigningClosure;
}) {
  const viewerTimeZone = useSyncExternalStore<string | undefined>(subscribeToTimeZone, browserTimeZone, serverTimeZone);
  const copy = signingClosureCopy({ ...closure, timeZone: closure.timeZone ?? viewerTimeZone });
  return (
    <SignerFrame title={closure.title} senderName={closure.senderName} organization={closure.organization}>
      <main className="hb-done">
        <span className="hb-sign-status-icon" data-state={closure.status === "expired" ? "warn"
          : closure.status === "completed" ? undefined : "bad"} aria-hidden="true">
          <Icon name={closure.status === "expired" ? "clock" : closure.status === "completed" ? "check" : "close"} />
        </span>
        <h1 className="hb-h1">{copy.title}</h1>
        <p className="hb-sub">{copy.body}</p>
      </main>
      <SignerFooter />
    </SignerFrame>
  );
}
