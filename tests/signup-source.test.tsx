import { render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import LandingPage from "@/app/page";
import PricingPage from "@/app/pricing/page";
import SignUpPage from "@/app/sign-up/[[...sign-up]]/page";
import { normalizeSignupSource, signupSource } from "@/lib/auth/signup-source";

const { requestHeaders, redirect } = vi.hoisted(() => ({
  requestHeaders: vi.fn(async () => new Headers()),
  redirect: vi.fn((url: string) => { throw new Error(url); }),
}));
vi.mock("next/headers", () => ({ headers: requestHeaders }));
vi.mock("next/navigation", () => ({ redirect, usePathname: () => "/" }));
vi.mock("@clerk/nextjs", () => ({
  SignUp: ({ fallbackRedirectUrl }: { fallbackRedirectUrl: string }) => <div data-testid="clerk-signup" data-fallback={fallbackRedirectUrl} />,
}));
vi.mock("@/lib/data/real/public-agreement-limits", () => ({ getPublicAgreementLimits: async () => ({ daily: 50, monthly: 500 }) }));

afterEach(() => {
  vi.unstubAllEnvs();
  requestHeaders.mockReset().mockResolvedValue(new Headers());
  redirect.mockClear();
});

it.each([
  [" Newsletter-December ", "https://search.example.test/search?q=private", "newsletter-december"],
  ["signed", "https://inwitness.app/sign/secret", "signed"],
  [undefined, "https://directory.example.test:8443/path?email=person%40example.test#fragment", "directory.example.test"],
  [undefined, "https://inwitness.app/pricing", "direct"],
  [undefined, "https://www.inwitness.app/", "direct"],
  [undefined, null, "direct"],
  ["person@example.test", null, "direct"],
  ["person%40example.test", null, "direct"],
  ["a".repeat(49), "https://search.example.test/q", "search.example.test"],
  [undefined, "https://person@example.test/private", "direct"],
  [undefined, "http://192.0.2.1/path", "direct"],
  [undefined, "https://[2001:db8::1]/path", "direct"],
  [["one", "two"], null, "direct"],
] as const)("resolves campaign %j and referrer %s to %s", (campaign, referrer, expected) => {
  expect(signupSource(Array.isArray(campaign) ? [...campaign] : campaign as string | undefined, referrer)).toBe(expected);
});

it("treats the configured app host as direct and enforces the label alphabet and length", () => {
  vi.stubEnv("APP_BASE_URL", "https://preview.example.test");
  expect(signupSource(undefined, "https://preview.example.test/sign-up")).toBe("direct");
  expect(normalizeSignupSource("a".repeat(48))).toBe("a".repeat(48));
  for (const value of ["a b", "a/b", "a@b", "a?b", "a_b", "a#b", "a💌", "123-456", "a".repeat(49)]) {
    expect(normalizeSignupSource(value)).toBeUndefined();
  }
  for (let code = 0; code < 128; code++) {
    const middle = String.fromCharCode(code);
    const value = `a${middle}b`;
    expect(normalizeSignupSource(value)).toBe(/[a-z0-9.-]/iu.test(middle) ? value.toLowerCase() : undefined);
  }
});

it.each([
  [LandingPage, "newsletter", "https://search.example.test/", "/sign-up?utm_source=newsletter"],
  [LandingPage, undefined, "https://search.example.test/search?q=private", "/sign-up?utm_source=search.example.test"],
  [LandingPage, undefined, null, "/sign-up"],
  [PricingPage, "directory", null, "/sign-up?utm_source=directory"],
  [PricingPage, undefined, "https://inwitness.app/", "/sign-up"],
] as const)("carries the source across all Start free links on the entry page", async (Page, campaign, referrer, href) => {
  document.cookie = "__client_uat=; path=/; max-age=0";
  requestHeaders.mockResolvedValue(new Headers(referrer ? { referer: referrer } : {}));
  render(await Page({ params: Promise.resolve({}), searchParams: Promise.resolve({ utm_source: campaign }) }));
  const links = screen.getAllByRole("link", { name: "Start free" });
  expect(links.length).toBeGreaterThan(1);
  for (const link of links) expect(link).toHaveAttribute("href", href);
});

function signUpPage(query: Record<string, string | string[] | undefined>, steps?: string[]) {
  return SignUpPage({ params: Promise.resolve({ "sign-up": steps }), searchParams: Promise.resolve(query) });
}

it.each([
  [{ utm_source: "signed" }, "https://inwitness.app/", "signed"],
  [{ utm_source: "Newsletter" }, "https://search.example.test/", "newsletter"],
  [{}, "https://directory.example.test/path?private=1", "directory.example.test"],
] as const)("puts the sanitized source in Clerk's post-sign-up redirect URL", async (query, referrer, source) => {
  requestHeaders.mockResolvedValue(new Headers({ referer: referrer }));
  const returnPath = `/agreements?signup_source=${source}`;
  const expected = `/sign-up?redirect_url=${encodeURIComponent(returnPath)}`;
  await expect(signUpPage(query)).rejects.toThrow(expected);
  expect(redirect).toHaveBeenCalledExactlyOnceWith(expected);
  redirect.mockClear();
  // The next render, including Clerk's nested verification or OAuth callback,
  // leaves the continuation intact and uses the existing fallback.
  const canonical = new URL(expected, "https://inwitness.app");
  const continuation = Object.fromEntries(canonical.searchParams);
  expect(continuation.redirect_url).toBe(returnPath);
  render(await signUpPage(continuation, ["verify-email-address"]));
  expect(screen.getByTestId("clerk-signup")).toHaveAttribute("data-fallback", "/agreements");
  expect(redirect).not.toHaveBeenCalled();
});

it.each([{}, { redirect_url: "/agreements/new" }])(
  "keeps Clerk's original fallback and existing redirect for %j", async (query) => {
    render(await signUpPage(query));
    expect(screen.getByTestId("clerk-signup")).toHaveAttribute("data-fallback", "/agreements");
    expect(redirect).not.toHaveBeenCalled();
  },
);

it.each(["sign_up_fallback_redirect_url", "sign_up_force_redirect_url", "after_sign_up_url"])(
  "leaves Clerk's %s in charge and only drops the campaign", async (key) => {
    requestHeaders.mockResolvedValue(new Headers({ referer: "https://directory.example.test/" }));
    const expected = `/sign-up?${key}=%2Fagreements%2Fnew`;
    await expect(signUpPage({ [key]: "/agreements/new", utm_source: "newsletter" })).rejects.toThrow(expected);
    expect(redirect).toHaveBeenCalledExactlyOnceWith(expected);
    redirect.mockClear();
    render(await signUpPage({ [key]: "/agreements/new" }));
    expect(redirect).not.toHaveBeenCalled();
  },
);

it("discards an invalid campaign before rendering Clerk and preserves an existing return URL", async () => {
  await expect(signUpPage({ utm_source: "person@example.test" })).rejects.toThrow("/sign-up?redirect_url=%2Fagreements");
  await expect(signUpPage({ utm_source: "person@example.test", redirect_url: "/agreements/new" }))
    .rejects.toThrow("/sign-up?redirect_url=%2Fagreements%2Fnew");
});
