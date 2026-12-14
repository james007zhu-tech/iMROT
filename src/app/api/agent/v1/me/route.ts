import { withAgent } from "@/server/agent-api";

/** Who this key is: the 硅基员工 it stands for. */
export async function GET(req: Request) {
  return withAgent(req, async (w) => ({ code: w.code, name: w.name, role: w.role, extraRoles: w.extraRoles, position: w.position }));
}
