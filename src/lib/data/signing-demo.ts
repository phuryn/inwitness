import { createSampleDataStore } from "./sample/store";
import type { SigningAccess } from "./types";

export const demoSigningAccess = { kind: "token", token: "tok-first-oliver" } as const satisfies SigningAccess;

export function createSigningDemoStore() {
  return createSampleDataStore({ signingDemo: true });
}
