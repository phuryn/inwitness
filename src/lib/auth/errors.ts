import { signingClosureCopy, type SigningClosure } from "@/lib/domain/agreement-closure";

export type AuthzErrorCode =
  | "UNAUTHENTICATED"
  | "PENDING_ORGANIZATION"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "SIGNING_TURN_PENDING"
  | "AGREEMENT_CLOSED";

export class AuthzError extends Error {
  readonly code: AuthzErrorCode;
  readonly status: 401 | 403 | 404 | 410 | 423;

  constructor(
    code: AuthzErrorCode,
    status: 401 | 403 | 404 | 410 | 423,
    message: string
  ) {
    super(message);
    this.name = "AuthzError";
    this.code = code;
    this.status = status;
  }
}

export class AgreementClosedError extends AuthzError {
  readonly sender?: { workspace_id: string; sender_id: string };

  constructor(readonly closure: SigningClosure, row?: { workspace_id: string; sender_id: string }) {
    super("AGREEMENT_CLOSED", 410, signingClosureCopy(closure).title);
    if (row) this.sender = { workspace_id: row.workspace_id, sender_id: row.sender_id };
  }
}

export function createNotFoundAuthzError(): AuthzError {
  return new AuthzError("NOT_FOUND", 404, "Not found.");
}
