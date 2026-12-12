import "server-only";

import { t } from "@/i18n";
import { AgreementInputError } from "./request";

export class UploadBudgetError extends AgreementInputError {}

export class UploadBusyError extends UploadBudgetError {
  constructor() {
    super(t("b2.uploadBusy"));
  }
}

type PreparationSlots = { active: number; waiting: Set<() => void> };
const webProcess = globalThis as typeof globalThis & { inwitnessPreparationSlots?: PreparationSlots };
const slots = webProcess.inwitnessPreparationSlots ??= { active: 0, waiting: new Set() };

async function acquirePreparationSlot() {
  if (slots.active < 3) {
    slots.active += 1;
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const resume = () => {
      clearTimeout(timer);
      slots.waiting.delete(resume);
      resolve();
    };
    const timer = setTimeout(() => {
      slots.waiting.delete(resume);
      reject(new UploadBusyError());
    }, 20_000);
    slots.waiting.add(resume);
  });
}

export async function withPreparationSlot<T>(prepare: () => Promise<T>): Promise<T> {
  await acquirePreparationSlot();
  try {
    return await prepare();
  } finally {
    const next = slots.waiting.values().next().value;
    if (next) next();
    else slots.active -= 1;
  }
}
