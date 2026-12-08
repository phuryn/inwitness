export const abuseReasons = ["unexpected", "phishing", "harassment", "other"] as const;
export type AbuseReason = (typeof abuseReasons)[number];
