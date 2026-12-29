// A cancelled PDF.js task still owns its canvas until its promise settles.
// Keep its slot through the image/font check, even across a quick resize.
interface RenderJob {
  canvas: HTMLCanvasElement;
  background: boolean;
  run: (signal: AbortSignal) => Promise<void>;
  controller: AbortController;
}

const pending = new Set<RenderJob>();
const painting = new Set<HTMLCanvasElement>();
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
    painting.add(job.canvas);
    void job.run(job.controller.signal).finally(() => {
      painting.delete(job.canvas);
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
    cancel() {
      pending.delete(job);
      job.controller.abort();
    },
  };
}
