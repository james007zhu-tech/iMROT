import { callTool, withAgent } from "@/server/agent-api";

/** Run one tool as the key's 硅基员工. Body: the tool's input as JSON (an empty body = no input). */
export async function POST(req: Request, ctx: { params: Promise<{ name: string }> }) {
  const { name } = await ctx.params;
  return withAgent(req, async (who) => {
    const text = await req.text();
    let input: Record<string, unknown> = {};
    if (text.trim()) { try { input = JSON.parse(text); } catch { throw new Error("AGENT_BAD_JSON"); } }
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("AGENT_BAD_JSON");
    return callTool(who, name, input);
  });
}
