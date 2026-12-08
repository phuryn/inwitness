import { notFound } from "next/navigation";
import { AuthzError } from "@/lib/auth/errors";

export function templatePageError(error: unknown): never {
  if (error instanceof AuthzError && error.status === 404) notFound();
  throw error;
}
