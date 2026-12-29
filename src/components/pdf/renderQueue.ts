// A cancelled PDF.js task still owns its canvas until its promise settles.
// Keep its slot through the image/font check, even across a quick resize.
interface RenderJob {
  canvas: HTMLCanvasElement;
  background: boolean;
  run: (signal: AbortSignal) => Promise<void>;
  controller: AbortController;
}

const pending = new Set<RenderJob>();
const painting = new Map<HTMLCanvasElement, RenderJob>();
const limit = 2;

function drain() {
  while (painting.size < limit) {
    let next: RenderJob | undefined;
    for (const job of pending) {
      if (painting.has(job.canvas)) continue;
      next ??= job;
      if (!job.background) {
        next = job;
        break;
      }
    }
    if (!next) return;
    const job = next;
    pending.delete(job);
    painting.set(job.canvas, job);
    void job.run(job.controller.signal).finally(() => {
      if (painting.get(job.canvas) === job) painting.delete(job.canvas);
      drain();
    });
  }
}

export function queuePdfRender(canvas: HTMLCanvasElement, background: boolean, run: RenderJob["run"]) {
  const job = { canvas, background, run, controller: new AbortController() };
  pending.add(job);
  // Batch requests from the same commit before choosing the nearest pages.
  queueMicrotask(drain);
  return {
    prioritize(near: boolean) { job.background = !near; },
    dropPending() { return pending.delete(job); },
    cancel() {
      pending.delete(job);
      job.controller.abort();
    },
  };
}

// The owner is gone. A worker that never settles must not block other viewers.
// A late finally may only release its own job, even if React reuses the element.
export function releasePdfCanvas(canvas: HTMLCanvasElement) {
  const job = painting.get(canvas);
  if (job) {
    painting.delete(canvas);
    job.controller.abort();
    queueMicrotask(drain);
  }
  canvas.width = canvas.height = 0;
}
