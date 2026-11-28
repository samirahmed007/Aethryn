import { authGateway } from "@/lib/auth";
import { estimateTokens } from "@/lib/router";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const a = await authGateway(req, "anthropic");
  if (!a.ok) return a.response;
  const b = await req.json().catch(() => ({}));
  const text = JSON.stringify([b.system ?? "", b.messages ?? [], b.tools ?? []]);
  return Response.json({ input_tokens: estimateTokens(text) });
}
