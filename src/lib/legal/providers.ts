export const providers = [
  { id: "clerk", name: "Clerk", detail: "processors.clerk", transfer: "processors.clerkTransfer", role: "processor" },
  { id: "google", name: "Google", detail: "processors.google", transfer: "processors.googleTransfer", role: "independent" },
  { id: "google-workspace", name: "Google Workspace", detail: "processors.googleWorkspace", role: "processor" },
  { id: "supabase", name: "Supabase", detail: "processors.supabase", transfer: "processors.supabaseTransfer", role: "processor" },
  { id: "railway", name: "Railway", detail: "processors.railway", transfer: "processors.railwayTransfer", role: "processor" },
  { id: "cloudflare", name: "Cloudflare", detail: "processors.cloudflare", transfer: "processors.cloudflareTransfer", role: "processor" },
  { id: "postmark", name: "Postmark", detail: "processors.postmark", transfer: "processors.postmarkTransfer", role: "processor" },
  { id: "digicert", name: "DigiCert", detail: "processors.digicert", role: "timestamp" },
  { id: "freetsa", name: "FreeTSA", detail: "processors.freetsa", role: "timestamp" },
] as const;
