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

type Waiter = { ready: () => boolean; start: () => void };
type PreparationSlots = {
  active: number;
  activeRenders: number;
  waitingUploads: Set<Waiter>;
  waitingRenders: Set<Waiter>;
  renderingWorkspaces: Set<string>;
  checkingWorkspaces: Set<string>;
};
const webProcess = globalThis as typeof globalThis & { inwitnessPreparationSlots?: PreparationSlots };
const slots = webProcess.inwitnessPreparationSlots ??= {
  active: 0, activeRenders: 0, waitingUploads: new Set(), waitingRenders: new Set(),
  renderingWorkspaces: new Set(), checkingWorkspaces: new Set(),
};

export function reserveWorkspaceRender(workspace: string) {
  if (slots.renderingWorkspaces.has(workspace)) return;
  slots.renderingWorkspaces.add(workspace);
  return () => { slots.renderingWorkspaces.delete(workspace); };
}

async function acquirePreparationSlot(render: boolean, checkingWorkspace?: string) {
  const ready = () => slots.active < MAX_PREPARATIONS && (!render || slots.activeRenders < MAX_RENDER_PREPARATIONS) &&
    (checkingWorkspace === undefined || !slots.checkingWorkspaces.has(checkingWorkspace));
  const occupy = () => {
    slots.active += 1;
    if (render) slots.activeRenders += 1;
    if (checkingWorkspace !== undefined) slots.checkingWorkspaces.add(checkingWorkspace);
  };
  if (ready()) {
    occupy();
    return;
  }
  const waiting = render ? slots.waitingRenders : slots.waitingUploads;
  await new Promise<void>((resolve, reject) => {
    const waiter: Waiter = {
      ready,
      start() {
        clearTimeout(timer);
        waiting.delete(waiter);
        occupy();
        resolve();
      },
    };
    const timer = setTimeout(() => {
      waiting.delete(waiter);
      reject(new UploadBusyError());
    }, render ? RENDER_WAIT_MS : UPLOAD_WAIT_MS);
    waiting.add(waiter);
  });
}

async function withSlot<T>(prepare: () => Promise<T>, render: boolean, checkingWorkspace?: string): Promise<T> {
  await acquirePreparationSlot(render, checkingWorkspace);
  try {
    return await prepare();
  } finally {
    slots.active -= 1;
    if (render) slots.activeRenders -= 1;
    if (checkingWorkspace !== undefined) slots.checkingWorkspaces.delete(checkingWorkspace);
    // Uploads go first. One held back by its own workspace doesn't hold back the rest.
    for (const waiter of [...slots.waitingUploads, ...slots.waitingRenders]) if (waiter.ready()) waiter.start();
  }
}

/** Name the workspace when preparing a PDF that will be checked. Each workspace prepares one at a time. */
export function withPreparationSlot<T>(prepare: () => Promise<T>, checkingWorkspace?: string): Promise<T> {
  return withSlot(prepare, false, checkingWorkspace);
}

export function withRenderPreparationSlot<T>(prepare: () => Promise<T>): Promise<T> {
  return withSlot(prepare, true);
}
