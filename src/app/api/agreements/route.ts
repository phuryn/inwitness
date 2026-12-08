import { memberAgreementResponse } from "@/lib/data/real/agreement-reads";

export async function GET(request: Request) {
  return memberAgreementResponse(request);
}
