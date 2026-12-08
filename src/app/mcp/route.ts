import { handleMcp } from "@/lib/mcp/transport";

export const runtime = "nodejs";

export {
  handleMcp as POST, handleMcp as GET, handleMcp as OPTIONS, handleMcp as HEAD,
  handleMcp as DELETE, handleMcp as PUT, handleMcp as PATCH,
};
