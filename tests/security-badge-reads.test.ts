// @vitest-environment node
import { expect, it, vi } from "vitest";
import type { Member } from "@/lib/data/types";
import { createAgreementsRepository } from "@/lib/data/real/agreements-client";

it("fetches the counts response for badges without hydrating the agreement list", async () => {
  const expected = { "needs-signature": 2, waiting: 3, completed: 4, drafts: 1, all: 11 };
  const fetch = vi.fn(async (url: string) => Response.json(url.endsWith("?view=counts") ? expected : []));
  vi.stubGlobal("fetch", fetch);
  try {
    const repo = createAgreementsRepository({ orgId: "workspace" } as Member, vi.fn());
    await expect(repo.getViewCounts()).resolves.toEqual(expected);
    expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/agreements?view=counts", {
      headers: { "x-inwitness-workspace": "workspace" }, cache: "no-store",
    });
  } finally { vi.unstubAllGlobals(); }
});

