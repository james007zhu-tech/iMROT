import { toolList, withAgent } from "@/server/agent-api";

/** What a bot can call: name, kind (read / action), description, JSON schema of the input; needsPerson = a colleague does it. */
export async function GET(req: Request) {
  return withAgent(req, async () => ({ tools: toolList() }));
}
