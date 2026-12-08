export function logSignerResponse(response) {
  if (response.status() >= 400) {
    console.log("signer response", response.status(), new URL(response.url()).host, "signing");
  }
}

/**
 * @param {{ kind: string, ip: string | null }[]} events
 * @param {string[]} forged
 */
export function checkSignerIps(events, forged) {
  const requiredKinds = ["consented", "signed"];
  const signingEvents = events.filter((event) => requiredKinds.includes(event.kind));
  if (requiredKinds.some((kind) => !signingEvents.some((event) => event.kind === kind)) ||
      signingEvents.some((event) => !event.ip?.trim())) {
    throw new Error("Signer IP evidence is missing.");
  }
  if (signingEvents.some((event) => forged.includes(event.ip))) {
    throw new Error("Signer IP evidence accepted a forged value.");
  }
  console.log("signer event IPs recorded:", signingEvents.length, "forged accepted: false");
}
/** @param {string} text */
export function redactBearerUrls(text) {
  return text
    .replace(/((?:\/|%2f|\\\/)(?:sign|download)(?:\/|%2f|\\\/))(?:(?!%2f|%3f|%23|%26)[^\s/\\?#&"'<>()[\],;])+/gi, "$1…")
    .replace(/((?:[?&#]|%3f|%26|%23)(?:(?:[\w-]*[_-])?token|__clerk_ticket)(?:=|%3d))(?:(?!%26|%23)[^\s&#"'<>()[\],;])+/gi, "$1…");
}

/** @param {unknown} error */
export function reportLookFailure(error) {
  const message = error instanceof Error ? error.message : String(error);
  console.log("failed:", redactBearerUrls(message).split("\n")[0].slice(0, 300));
  process.exitCode = 1;
}
