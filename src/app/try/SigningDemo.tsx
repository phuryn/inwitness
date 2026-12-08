"use client";

import { useState } from "react";
import { SigningExperience } from "@/components/signing/SigningExperience";
import { DataProvider, type SigningSession } from "@/lib/data";
import { createSigningDemoStore, demoSigningAccess } from "@/lib/data/signing-demo";

export function SigningDemo({ initialSession }: { initialSession: SigningSession }) {
  const [store] = useState(createSigningDemoStore);
  return <DataProvider store={store}>
    <SigningExperience access={demoSigningAccess} initialSession={initialSession} demo />
  </DataProvider>;
}
