"use client";

import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { t } from "@/i18n";

export interface WizardHeaderProps {
  currentStep: 1 | 2 | 3;
  onClose?: () => void;
  saveDraft?: { run: () => void; busy: boolean };
  draftAction?: ReactNode;
}

export function WizardHeader({ currentStep, onClose, saveDraft, draftAction }: WizardHeaderProps) {
  const router = useRouter();

  const steps: Array<{ n: 1 | 2 | 3; label: string }> = [
    { n: 1, label: t("wizard.step1") },
    { n: 2, label: t("wizard.step2") },
    { n: 3, label: t("wizard.step3") },
  ];

  return (
    <div className="hb-wiz-bar">
      <div className="hb-wiz-head">
        <h1 className="hb-h1">{t("wizard.heading")}</h1>
        <div className="hb-row">
          {draftAction}
          {saveDraft && <Button onClick={saveDraft.run} disabled={saveDraft.busy}>{t("library.saveDraft")}</Button>}
          <Button
            variant="icon"
            aria-label={t("wizard.closeAriaLabel")}
            onClick={onClose ?? (() => router.push("/agreements"))}
          >
            <Icon name="close" />
          </Button>
        </div>
      </div>

      <nav className="hb-steps" aria-label={t("wizard.stepsAriaLabel")}>
        {steps.map((step, index) => {
          const isDone = step.n < currentStep;
          const isCurrent = step.n === currentStep;
          return (
            <span key={step.n} className="hb-inline">
              {index > 0 ? (
                <span className="hb-step-sep" aria-hidden="true" />
              ) : null}
              <span
                className={isDone ? "hb-step hb-step-done" : "hb-step"}
                aria-current={isCurrent ? "step" : undefined}
              >
                <span className="hb-step-n">
                  {isDone ? <Icon name="check" size="sm" /> : step.n}
                </span>
                <span>{step.label}</span>
                {isDone ? (
                  <span className="hb-sr">{t("wizard.stepDoneSr")}</span>
                ) : null}
              </span>
            </span>
          );
        })}
      </nav>
    </div>
  );
}
