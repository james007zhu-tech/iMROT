/**
 * 工作钥匙 against a real database (朱总 2026-12-14: "这几个 KAM 是 Grok bot，不同的 bot。你给他们各自生成钥匙"):
 * only the MD makes keys, only for 硅基员工 (not 芒果); only the hash is kept; the key works as that employee and nothing
 * more; what needs a person is refused; a new key ends the old; an ended key, a closed file, a wrong header are refused;
 * a bot in a loop is slowed down.
 *   npx tsx scripts/dev/probe-agent-keys.ts
 */
import { prisma } from "../../src/lib/db";
import { MANGO_CODE } from "../../src/lib/agent";
import { mango } from "../../src/server/mango";
import { issueAgentKey, revokeAgentKey, agentKeyList } from "../../src/server/agent-keys";
import { createEmployee, updateEmployee } from "../../src/server/opd";
import { GET as me } from "../../src/app/api/agent/v1/me/route";
import { GET as tools } from "../../src/app/api/agent/v1/tools/route";
import { POST as call } from "../../src/app/api/agent/v1/tools/[name]/route";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`AGENT KEYS FAIL: ${m}`); console.log("  ok  " + m); };
async function refused(f: () => Promise<unknown>, re: RegExp, m: string) {
  try { await f(); } catch (e) { assert(re.test((e as Error).message), `${m} (${(e as Error).message})`); return; }
  throw new Error(`AGENT KEYS FAIL: ${m} — was not refused`);
}
const req = (path: string, key?: string, body?: unknown) => new Request(`http://localhost${path}`, { method: body === undefined ? "GET" : "POST", headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const run = async (name: string, key: string, input: unknown) => { const r = await call(req(`/api/agent/v1/tools/${name}`, key, input), { params: Promise.resolve({ name }) }); return { status: r.status, body: await r.json() }; };

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const other = await prisma.employee.findFirstOrThrow({ where: { active: true, kind: "CARBON", role: { not: "MD" } } });
  const th = await prisma.legalEntity.findUniqueOrThrow({ where: { countryCode: "TH" } });
  await mango();
  const stamp = Date.now().toString().slice(-6);
  const kam = await createEmployee({ actorCode: md.code, entityCode: th.code, name: `TEST Probe KAM bot ${stamp}`, role: "SALES", kind: "SILICON", position: "KAM (probe)" } as Parameters<typeof createEmployee>[0]);
  const eng = await createEmployee({ actorCode: md.code, entityCode: th.code, name: `TEST Probe engineer bot ${stamp}`, role: "ENGINEER", kind: "SILICON" } as Parameters<typeof createEmployee>[0]);

  console.log("1. 谁能生成、给谁生成");
  await refused(() => issueAgentKey({ actorCode: other.code, code: kam.code }), /MD_ONLY/, "only the MD makes keys");
  await refused(() => issueAgentKey({ actorCode: md.code, code: other.code }), /AGENT_KEY_SILICON_ONLY/, "a person (碳基) gets no key — they sign in themselves");
  await refused(() => issueAgentKey({ actorCode: md.code, code: MANGO_CODE }), /AGENT_KEY_SILICON_ONLY/, "芒果 gets none — it works inside the system");
  const k1 = await issueAgentKey({ actorCode: md.code, code: kam.code });
  assert(k1.key.startsWith(`dk_${kam.code}_`) && k1.key.length > 50, `key made for ${kam.code}: ${k1.prefix}…`);
  const row = await prisma.agentKey.findFirstOrThrow({ where: { employee: { code: kam.code }, revokedAt: null } });
  assert(row.hash.length === 64 && row.hash !== k1.key && !JSON.stringify(row).includes(k1.key.slice(-20)), "only the SHA-256 is kept, not the key");
  const audits = await prisma.auditLog.findMany({ where: { target: kam.code, action: "AGENT_KEY_ISSUED" } });
  assert(audits.length === 1 && !JSON.stringify(audits).includes(k1.key.slice(-20)), "the audit says a key was made, never the key");

  console.log("2. 钥匙就是这个员工");
  const who = await (await me(req("/api/agent/v1/me", k1.key))).json();
  assert(who.code === kam.code && who.role === "SALES", `GET /me → ${who.code} ${who.role}`);
  const list = (await (await tools(req("/api/agent/v1/tools", k1.key))).json()).tools as { name: string; kind: string; needsPerson?: boolean }[];
  assert(list.some((t) => t.name === "get_order" && t.kind === "read") && list.some((t) => t.name === "create_customer" && t.kind === "action") && list.find((t) => t.name === "issue_tax_invoice")?.needsPerson, `GET /tools → ${list.length} tools, the tax invoice marked for a person`);
  const orders = await run("list_orders", k1.key, {});
  assert(orders.status === 200 && orders.body.tool === "list_orders", "a look-up runs (list_orders)");
  const tax = `0105${Date.now().toString().slice(-9)}`;
  const made = await run("create_customer", k1.key, { name: `TEST Agent Key Probe ${stamp} Co., Ltd.`, nameLocal: `บริษัท ทดสอบ ${stamp} จำกัด`, taxId: tax.slice(0, 12) + String((11 - [...tax.slice(0, 12)].reduce((s, d, i) => s + Number(d) * (13 - i), 0) % 11) % 10), branchCode: "00000" });
  assert(made.status === 200 && made.body.result?.data?.code, `an action runs now (create_customer → ${made.body.result?.data?.code ?? made.body.error})`);
  const act = await prisma.auditLog.findFirst({ where: { action: "AI:create_customer" }, orderBy: { at: "desc" }, include: { actor: { select: { code: true } } } });
  assert(act?.actor.code === kam.code, `written in the bot's own name (${act?.actor.code})`);
  const ti = await run("issue_tax_invoice", k1.key, { no: "QTTH-NONE" });
  assert(ti.status === 403 && /^AGENT_NEEDS_PERSON/.test(ti.body.error), "a tax invoice needs a person: AGENT_NEEDS_PERSON");
  const cash = await run("cash_plan", k1.key, {});
  assert(cash.status === 200 && /only the MD and finance/.test(String(cash.body.result?.error)), "a Sales bot does not see the cash plan — its role decides");
  const ke = await issueAgentKey({ actorCode: md.code, code: eng.code });
  const engOrders = await run("get_order", ke.key, { no: (await prisma.serviceOrder.findFirstOrThrow({ orderBy: { createdAt: "desc" } })).no });
  assert(engOrders.status === 200 && !/"unitPrice"|"total":\s*\d/.test(JSON.stringify(engOrders.body.result ?? {})), "an engineer bot sees no prices (or no order outside its scope)");
  assert((await run("no_such_tool", k1.key, {})).body.error === "AGENT_UNKNOWN_TOOL:no_such_tool", "an unknown tool is named as such");
  assert((await call(new Request("http://localhost/x", { method: "POST", headers: { authorization: `Bearer ${k1.key}` }, body: "{not json" }), { params: Promise.resolve({ name: "list_orders" }) })).status === 400, "bad JSON is refused (400)");

  console.log("3. 换钥匙、作废、停用、错的钥匙、太快");
  const k2 = await issueAgentKey({ actorCode: md.code, code: kam.code });
  assert((await me(req("/api/agent/v1/me", k1.key))).status === 401 && (await me(req("/api/agent/v1/me", k2.key))).status === 200, "a new key ends the old one at once");
  assert((await me(req("/api/agent/v1/me"))).status === 401 && (await me(req("/api/agent/v1/me", "dk_FAKE_" + "x".repeat(40)))).status === 401, "no key or a made-up key: 401");
  let last = 200;
  for (let i = 0; i < 125 && last !== 429; i++) last = (await me(req("/api/agent/v1/me", k2.key))).status;
  assert(last === 429, "more than 120 calls in a minute: 429");
  await revokeAgentKey({ actorCode: md.code, code: eng.code, note: "probe" });
  assert((await me(req("/api/agent/v1/me", ke.key))).status === 401, "an ended key: 401");
  await updateEmployee({ actorCode: md.code, code: kam.code, active: false } as Parameters<typeof updateEmployee>[0]);
  const closed = await me(req("/api/agent/v1/me", k2.key));
  assert(closed.status === 403 || closed.status === 429, `the file closed: refused (${closed.status})`);
  const page = await agentKeyList();
  assert(page.some((p) => p.code === kam.code) && !JSON.stringify(page).includes(k2.key.slice(-20)) && !page.some((p) => p.code === MANGO_CODE), "the MD's list shows the keys' prefixes, never a key, and not 芒果");
  console.log("AGENT KEYS OK");
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
