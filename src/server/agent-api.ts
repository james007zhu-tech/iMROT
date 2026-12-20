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

/**
 * 日记账 for a bot that keeps the books (朱总 2026-12-20: 小六 had a good key and no tool to read or write the 日记账).
 * The same functions and the same rule as the page: the MD and finance only (ledger.bookEntry checks the role of the
 * key's employee); a line is written in the bot's name, with the account it was paid from, who handled it and whether
 * it is to be reimbursed — nothing is booked to the bot itself.
 */
type OwnTool = AgentTool & { run: (who: AgentWho, input: Record<string, unknown>) => Promise<unknown> };
const OWN_TOOLS: OwnTool[] = [
  { name: "ledger_options", kind: "read", description: "日记账: the accounts money can be booked on (id, name, currency), the categories, and the values of `reimburse`. Call this before ledger_book.", input_schema: { type: "object", properties: {} },
    run: async (who) => { const me = await bookkeeperOf(who); const { payAccounts } = await import("@/server/pay"); const { LEDGER_CATEGORIES, REIMBURSE } = await import("@/lib/ledger"); const { accountCurrency } = await import("@/lib/ledger"); /* the id carries the bank, the currency and the last four digits — the full account number is not handed out */ return { accounts: (await payAccounts(me.entityId)).map((a) => ({ id: a.id, currency: accountCurrency(a.id) })), categories: LEDGER_CATEGORIES, reimburse: REIMBURSE, directions: ["IN", "OUT"], currencies: ["THB", "CNY", "USD", "EUR", "JPY"] }; } },
  { name: "ledger_list", kind: "read", description: "日记账: the lines of the book between two days (newest first, at most 300). Filters: from / to (YYYY-MM-DD), direction (IN | OUT), account, text (in payee, detail, item, voucher no.).",
    input_schema: { type: "object", properties: { from: { type: "string" }, to: { type: "string" }, direction: { type: "string", enum: ["IN", "OUT"] }, account: { type: "string" }, text: { type: "string" }, limit: { type: "number" } } },
    run: async (who, i) => { const me = await bookkeeperOf(who); const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00Z`) : undefined); const text = typeof i.text === "string" && i.text.trim() ? i.text.trim() : null;
      const rows = await prisma.ledgerEntry.findMany({ where: { entityId: me.entityId, voidedAt: null, day: { gte: day(i.from), lte: day(i.to) }, direction: i.direction === "IN" || i.direction === "OUT" ? i.direction : undefined, account: typeof i.account === "string" && i.account ? i.account : undefined,
        ...(text ? { OR: [{ payee: { contains: text, mode: "insensitive" } }, { detail: { contains: text, mode: "insensitive" } }, { item: { contains: text, mode: "insensitive" } }, { voucherNo: { contains: text, mode: "insensitive" } }] } : {}) }, orderBy: [{ day: "desc" }, { createdAt: "desc" }], take: Math.min(300, Math.max(1, Number(i.limit) || 100)) });
      return rows.map((r) => ({ id: r.id, day: r.day.toISOString().slice(0, 10), direction: r.direction, account: r.account, currency: r.currency, amount: Number(r.amount), category: r.category, sub: r.sub, item: r.item, payee: r.payee, detail: r.detail, voucherNo: r.voucherNo, handledBy: r.handledBy, reimburse: r.reimburse, note: r.note, source: r.source, createdBy: r.createdBy })); } },
  { name: "ledger_book", kind: "action", description: "日记账: write one line of the book. Required: day (YYYY-MM-DD), direction (IN | OUT), account (an id from ledger_options), amount (> 0), category (from ledger_options). Optional: currency (default THB), sub, item, payee, detail, voucherNo, handledBy (who paid or handled it — a person's name, not you), reimburse (from ledger_options: is it to be paid back to that person), note. The same account, amount and day within reach of another line or paper is refused as LEDGER_MAYBE_DUPLICATE:<what> — look, and send notDuplicate: true only if it really is another payment.",
    input_schema: { type: "object", properties: { day: { type: "string" }, direction: { type: "string", enum: ["IN", "OUT"] }, account: { type: "string" }, currency: { type: "string" }, amount: { type: "number" }, category: { type: "string" }, sub: { type: "string" }, item: { type: "string" }, payee: { type: "string" }, detail: { type: "string" }, voucherNo: { type: "string" }, handledBy: { type: "string" }, reimburse: { type: "string" }, note: { type: "string" }, notDuplicate: { type: "boolean" } }, required: ["day", "direction", "account", "amount", "category"] },
    run: async (who, i) => { const { bookEntry } = await import("@/server/ledger"); const e = await bookEntry({ ...(i as never as import("@/server/ledger").LedgerInput), actorCode: who.code, notDuplicate: i.notDuplicate === true }); return { id: e.id, day: e.day.toISOString().slice(0, 10), direction: e.direction, account: e.account, amount: Number(e.amount), currency: e.currency, category: e.category }; } },
];
async function bookkeeperOf(who: AgentWho) {
  const me = await prisma.employee.findUniqueOrThrow({ where: { id: who.id }, select: { entityId: true, role: true, extraRoles: true } });
  if (me.role !== "MD" && me.role !== "FINANCE" && !me.extraRoles.includes("FINANCE")) throw new Error("LEDGER_FINANCE_ONLY");
  return me;
}

export function toolList(): AgentTool[] {
  return [
    ...OWN_TOOLS.map(({ run: _run, ...t }) => t),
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
  const own = OWN_TOOLS.find((t) => t.name === name);
  if (own) return { tool: name, result: await own.run(who, input) };
  const act = ACTION_TOOLS.find((t) => t.name === name);
  if (!act) throw new Error(`AGENT_UNKNOWN_TOOL:${name}`);
  if (act.tier === "confirm") { await prisma.auditLog.create({ data: { actorId: who.id, action: "AGENT_NEEDS_PERSON", target: name } }).catch(() => {}); throw new Error(`AGENT_NEEDS_PERSON:${name}`); } // counted on the bot's file (2026-12-19)
  const r = await runAction(name, input, { employeeCode: who.code });
  return { tool: name, result: r };
}
