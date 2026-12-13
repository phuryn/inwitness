import "server-only";

import { t } from "@/i18n";
import { AgreementInputError } from "./request";

export class UploadBudgetError extends AgreementInputError {}

export class UploadBusyError extends UploadBudgetError {
  constructor() {
    super(t("b2.uploadBusy"));
  }
}

const MAX_PREPARATIONS = 3;
const MAX_RENDER_PREPARATIONS = 2;
const UPLOAD_WAIT_MS = 20_000;
const RENDER_WAIT_MS = 1_000;

type PreparationSlots = {
  active: number;
  activeRenders: number;
  waitingUploads: Set<() => void>;
  waitingRenders: Set<() => void>;
  renderingWorkspaces: Set<string>;
};
const webProcess = globalThis as typeof globalThis & { inwitnessPreparationSlots?: PreparationSlots };
const slots = webProcess.inwitnessPreparationSlots ??= {
  active: 0, activeRenders: 0, waitingUploads: new Set(), waitingRenders: new Set(), renderingWorkspaces: new Set(),
};

export function reserveWorkspaceRender(workspace: string) {
  if (slots.renderingWorkspaces.has(workspace)) return;
  slots.renderingWorkspaces.add(workspace);
  return () => { slots.renderingWorkspaces.delete(workspace); };
}

async function acquirePreparationSlot(render: boolean) {
  const occupy = () => {
    slots.active += 1;
    if (render) slots.activeRenders += 1;
  };
  if (slots.active < MAX_PREPARATIONS && (!render || slots.activeRenders < MAX_RENDER_PREPARATIONS)) {
    occupy();
    return;
  }
  const waiting = render ? slots.waitingRenders : slots.waitingUploads;
  await new Promise<void>((resolve, reject) => {
    const resume = () => {
      clearTimeout(timer);
      waiting.delete(resume);
      occupy();
      resolve();
    };
    const timer = setTimeout(() => {
      waiting.delete(resume);
      reject(new UploadBusyError());
    }, render ? RENDER_WAIT_MS : UPLOAD_WAIT_MS);
    waiting.add(resume);
  });
}

async function withSlot<T>(prepare: () => Promise<T>, render: boolean): Promise<T> {
  await acquirePreparationSlot(render);
  try {
    return await prepare();
  } finally {
    slots.active -= 1;
    if (render) slots.activeRenders -= 1;
    const upload = slots.waitingUploads.values().next().value;
    if (upload) upload();
    else if (slots.activeRenders < MAX_RENDER_PREPARATIONS) slots.waitingRenders.values().next().value?.();
  }
}

export function withPreparationSlot<T>(prepare: () => Promise<T>): Promise<T> {
  return withSlot(prepare, false);
}

export function withRenderPreparationSlot<T>(prepare: () => Promise<T>): Promise<T> {
  return withSlot(prepare, true);
}
