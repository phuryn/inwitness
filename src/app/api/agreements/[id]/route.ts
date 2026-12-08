import { memberAgreementResponse } from "@/lib/data/real/agreement-reads";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return memberAgreementResponse(request, (await params).id);
}
