import { prisma } from "@/lib/db";
/**
 * /api/agent/v1 — how a 硅基员工 outside the system (a Grok bot) works in DCiT OS with its own key (src/server/agent-keys.ts).
 * It gets exactly what its employee file allows: the assistant's look-ups (scoped and masked by the role, as for a person
 * asking the assistant) and the actions a person may have the assistant do at once (tier "auto"), each run as that
 * employee, written in its name. What needs a person's confirmation (tier "confirm": a tax invoice, money received,
 * batches of machines, a supplier's quote …) is not done by a bot: it gets AGENT_NEEDS_PERSON and says so to a colleague.
 */
import { NextResponse } from "next/server";
import { agentReadTools } from "@/server/ai";
import { ACTION_TOOLS, runAction } from "@/server/ai-actions";
import { agentFromRequest, type AgentWho } from "@/server/agent-keys";
import { errorCode, errorStatus } from "@/lib/errors";

export type AgentTool = { name: string; kind: "read" | "action"; description: string; input_schema: Record<string, unknown>; needsPerson?: boolean };

export function toolList(): AgentTool[] {
  return [
    ...agentReadTools().map((t) => ({ name: t.name, kind: "read" as const, description: t.description, input_schema: t.input_schema })),
    ...ACTION_TOOLS.map((t) => ({ name: t.name, kind: "action" as const, description: t.description, input_schema: t.input_schema, ...(t.tier === "confirm" ? { needsPerson: true } : {}) })),
  ];
}

export async function withAgent(req: Request, run: (who: AgentWho) => Promise<unknown>) {
  const a = await agentFromRequest(req);
  if ("error" in a) return NextResponse.json({ error: a.error }, { status: a.status });
  try { return NextResponse.json(await run(a.who)); }
  catch (e) { const c = errorCode(e); return NextResponse.json({ error: c }, { status: c.startsWith("AGENT_") ? 403 : errorStatus(e) }); }
}

/** One call: a look-up, or an action run now. The input is the tool's own JSON. */
export async function callTool(who: AgentWho, name: string, input: Record<string, unknown>) {
  const read = agentReadTools().find((t) => t.name === name);
  if (read) return { tool: name, result: await read.run(input, { employeeCode: who.code, me: { id: who.id, role: who.role }, locale: "en" }) };
  const act = ACTION_TOOLS.find((t) => t.name === name);
  if (!act) throw new Error(`AGENT_UNKNOWN_TOOL:${name}`);
  if (act.tier === "confirm") { await prisma.auditLog.create({ data: { actorId: who.id, action: "AGENT_NEEDS_PERSON", target: name } }).catch(() => {}); throw new Error(`AGENT_NEEDS_PERSON:${name}`); } // counted on the bot's file (2026-12-19)
  const r = await runAction(name, input, { employeeCode: who.code });
  return { tool: name, result: r };
}
