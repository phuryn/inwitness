export type ActionResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: string; readonly code?: string };

export class ActionError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

/**
 * Client wrapper around every awaited Server Action.
 * Turns unexpected rejections (e.g. edge rate-limit 429 or network drop) into
 * the structured `{ ok: false, error }` shape screens render.
 */
export async function runClientAction<T>(
  call: () => Promise<ActionResult<T>>,
  fallbackError: string
): Promise<ActionResult<T>> {
  try {
    return await call();
  } catch {
    return { ok: false, error: fallbackError };
  }
}
