"use client";

import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { t } from "@/i18n";

type TemplatePath = "template" | "template-fields";

export interface WizardHeaderProps {
  currentStep: 1 | 2 | 3;
  templatePath?: TemplatePath;
  onClose?: () => void;
  saveDraft?: { run: () => void; busy: boolean };
  draftAction?: ReactNode;
}

export function WizardHeader({ currentStep, templatePath, onClose, saveDraft, draftAction }: WizardHeaderProps) {
  const router = useRouter();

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

      <WizardSteps currentStep={currentStep} templatePath={templatePath} />
    </div>
  );
}

export function WizardSteps({ currentStep, templatePath }: Pick<WizardHeaderProps, "currentStep" | "templatePath">) {
  const steps = [
    { step: 1, label: t(templatePath ? "templates.peopleAndValues" : "wizard.step1") },
    { step: 2, label: t("wizard.step2") },
    { step: 3, label: t("wizard.step3") },
  ].filter(({ step }) => step !== 2 || templatePath !== "template");

  return (
    <nav className="hb-steps" aria-label={t("wizard.stepsAriaLabel")}>
      {steps.map(({ step, label }, index) => {
        const isDone = step < currentStep;
        const isCurrent = step === currentStep;
        return (
          <span key={step} className="hb-inline">
            {index > 0 && <span className="hb-step-sep" aria-hidden="true" />}
            <span className={isDone ? "hb-step hb-step-done" : "hb-step"} aria-current={isCurrent ? "step" : undefined}>
              <span className="hb-step-n">
                {isDone ? <Icon name="check" size="sm" /> : index + 1}
              </span>
              <span>{label}</span>
              {isDone && <span className="hb-sr">{t("wizard.stepDoneSr")}</span>}
            </span>
          </span>
        );
      })}
    </nav>
  );
}
