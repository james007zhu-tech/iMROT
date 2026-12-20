/**
 * DCiT 经营综合状态 against a real database (朱总 2026-12-20): the 设备看板 carries no money and nothing of suppliers or
 * people; the 经营看板 is the MD's and finance's only; a bot that keeps the books can read and write the 日记账 through
 * its key (same rule as the page), nobody else's key can; 硅基员工 are opened like 碳基 until the day set.
 *   npx tsx scripts/dev/probe-boards.ts
 */
import { prisma } from "../../src/lib/db";
import { deviceBoard, mayOps, opsBoard } from "../../src/server/boards";
import { issueAgentKey } from "../../src/server/agent-keys";
import { createEmployee } from "../../src/server/opd";
import { openAll, closeAll, OPEN_ROLES } from "../../src/server/open-period";
import { GET as tools } from "../../src/app/api/agent/v1/tools/route";
import { POST as call } from "../../src/app/api/agent/v1/tools/[name]/route";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`BOARDS FAIL: ${m}`); console.log("  ok  " + m); };
const req = (path: string, key: string, body?: unknown) => new Request(`http://localhost${path}`, { method: body === undefined ? "GET" : "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const run = async (name: string, key: string, input: unknown) => { const r = await call(req(`/api/agent/v1/tools/${name}`, key, input), { params: Promise.resolve({ name }) }); return { status: r.status, body: await r.json() }; };

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const fin = await prisma.employee.findFirstOrThrow({ where: { role: "FINANCE", active: true, kind: "CARBON" } });
  const eng = await prisma.employee.findFirstOrThrow({ where: { role: "ENGINEER", active: true, kind: "CARBON" } });
  const th = await prisma.legalEntity.findUniqueOrThrow({ where: { countryCode: "TH" } });
  const stamp = Date.now().toString().slice(-6);

  console.log("1. 设备看板：只有数量");
  const d = await deviceBoard(md);
  assert(d && d.total > 0 && d.byOwner.labels.length > 0 && d.byBrand.labels.length > 0, `machines ${d?.total}, customers ${d?.customerCount}, brands ${d?.byBrand.labels.length}`);
  const keys = new Set<string>(); const walk = (v: unknown) => { if (v instanceof Map) return; if (Array.isArray(v)) return v.forEach(walk); if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { keys.add(k); walk(x); } }; walk(d);
  assert(![...keys].some((k) => /amount|price|subtotal|thb|margin|cost|supplier|salary|sales|contact|phone|email/i.test(k)), `the board gets counts only — fields: ${[...keys].join(", ")}`);
  const c0 = d!.customers[0];
  const d1 = await deviceBoard(md, c0.code);
  assert(d1?.one?.code === c0.code && d1.total <= d!.total && d1.customerCount <= 1, `one customer: ${d1?.total} machines, split by plant (${d1?.byOwner.labels.length})`);
  const sum = [...d!.byType.values()].reduce((a, b) => a + b, 0);
  assert(sum === d!.total && d!.byOwner.values.reduce((a, b) => a + b, 0) === d!.total, "by type and by customer add up to the total");

  console.log("2. 经营看板：MD 和财务");
  assert(mayOps(md) && mayOps(fin) && !mayOps(eng), "the MD and finance may ask for it, an engineer may not");
  assert((await opsBoard(eng)) === null, "no figures for anyone else");
  const o = await opsBoard(md);
  assert(o && o.quarters.length === 4 && Math.abs(o.quarters.reduce((a, b) => a + b, 0) - o.invoiced) <= 4, `invoiced ${o?.year}: ${o?.invoices} tax invoices, the quarters add up`);

  console.log("3. 日记账：管账的 bot 用钥匙读写");
  const bot = await createEmployee({ actorCode: md.code, entityCode: th.code, name: `TEST Probe finance bot ${stamp}`, role: "FINANCE", kind: "SILICON" } as Parameters<typeof createEmployee>[0]);
  const kam = await createEmployee({ actorCode: md.code, entityCode: th.code, name: `TEST Probe KAM bot ${stamp}`, role: "SALES", kind: "SILICON" } as Parameters<typeof createEmployee>[0]);
  const k = (await issueAgentKey({ actorCode: md.code, code: bot.code })).key, k2 = (await issueAgentKey({ actorCode: md.code, code: kam.code })).key;
  const list = (await (await tools(req("/api/agent/v1/tools", k))).json()).tools as { name: string; kind: string }[];
  assert(["ledger_options", "ledger_list", "ledger_book"].every((n) => list.some((t) => t.name === n)), "the tools are listed: ledger_options, ledger_list, ledger_book");
  const opt = await run("ledger_options", k, {});
  const acc = opt.body.result?.accounts as { id: string; currency: string | null }[];
  assert(opt.status === 200 && acc.length > 0 && opt.body.result.categories.length > 0 && !/\d{9,}/.test(JSON.stringify(acc)), `accounts ${acc.length}, categories ${opt.body.result.categories.length}; no full account number handed out`);
  const a = acc.find((x) => x.currency === "THB") ?? acc[0];
  const amount = 1000 + Number(stamp) / 100, day = new Date().toISOString().slice(0, 10);
  const line = { day, direction: "OUT", account: a.id, currency: a.currency ?? "THB", amount, category: opt.body.result.categories[0], payee: `TEST payee ${stamp}`, detail: "probe", handledBy: "TEST person", reimburse: opt.body.result.reimburse.find((x: string) => x !== "NO") ?? "NO" };
  const b1 = await run("ledger_book", k, line);
  assert(b1.status === 200 && b1.body.result.id, `a line is written (${b1.body.result?.amount} ${b1.body.result?.currency})`);
  const row = await prisma.ledgerEntry.findUniqueOrThrow({ where: { id: b1.body.result.id } });
  assert(row.createdBy === bot.code && row.handledBy === "TEST person" && row.reimburse === line.reimburse && row.account === a.id, "in the bot's name, with the account, who handled it and whether it is to be paid back");
  const b2 = await run("ledger_book", k, line);
  assert(b2.status !== 200 && /LEDGER_MAYBE_DUPLICATE/.test(JSON.stringify(b2.body)), `the same money twice is refused (${b2.status})`);
  const b3 = await run("ledger_book", k, { ...line, account: "NOPE-THB-0000" });
  assert(b3.status !== 200 && /LEDGER_ACCOUNT_UNKNOWN/.test(JSON.stringify(b3.body)), "an account that is not ours is refused");
  const l1 = await run("ledger_list", k, { from: day, to: day, text: `payee ${stamp}` });
  assert(l1.status === 200 && l1.body.result.length === 1 && l1.body.result[0].id === row.id, "and it reads back through ledger_list");
  const u1 = await run("ledger_update", k, { id: row.id, reimburse: "DONE", note: "paid back 12-20" });
  const rowU = await prisma.ledgerEntry.findUniqueOrThrow({ where: { id: row.id } });
  assert(u1.status === 200 && rowU.reimburse === "DONE" && rowU.note === "paid back 12-20" && Number(rowU.amount) === Number(row.amount) && rowU.payee === row.payee && rowU.updatedBy === bot.code, "ledger_update changes 是否报销 and 备注 only; amount and payee stay");
  const hist = (rowU.history as { by: string; changes: Record<string, [string, string]> }[]) ?? [];
  assert(hist.length === 1 && hist[0].by === bot.code && hist[0].changes.reimburse?.[1] === "DONE" && (await prisma.auditLog.count({ where: { actorId: bot.id, action: "LEDGER_CORRECTED", target: row.id } })) === 1, "the change is in the line's history and in the audit, under the bot");
  const u2 = await run("ledger_update", k, { id: row.id, reimburse: "MAYBE" });
  assert(u2.status !== 200, `a value that is not one of the three is refused (${u2.status})`);
  const u3 = await run("ledger_update", k, { id: row.id });
  assert(u3.status !== 200 && /LEDGER_NOTHING_TO_CHANGE/.test(JSON.stringify(u3.body)), "nothing sent, nothing changed");
  const u4 = await run("ledger_update", k2, { id: row.id, reimburse: "NO" });
  assert(u4.status !== 200 && /LEDGER_FINANCE_ONLY/.test(JSON.stringify(u4.body)), "a Sales bot's key cannot correct the book");
  for (const n of ["ledger_options", "ledger_list", "ledger_book"]) { const r = await run(n, k2, n === "ledger_book" ? line : {}); assert(r.status !== 200 && /LEDGER_FINANCE_ONLY/.test(JSON.stringify(r.body)), `${n}: a Sales bot's key is refused`); }
  assert((await prisma.auditLog.count({ where: { actorId: bot.id, action: "LEDGER_BOOKED", target: row.id } })) === 1, "the audit has the line under the bot");

  console.log("4. 硅基员工和碳基员工一样全开");
  const had = await prisma.employee.findMany({ where: { openUntil: { not: null } }, select: { id: true, extraRoles: true, openBefore: true, openUntil: true } });
  await openAll(md.code, new Date(Date.now() + 86_400_000));
  const kamNow = await prisma.employee.findUniqueOrThrow({ where: { code: kam.code } }), botNow = await prisma.employee.findUniqueOrThrow({ where: { code: bot.code } });
  assert(OPEN_ROLES.filter((r) => r !== "SALES").every((r) => kamNow.extraRoles.includes(r)) && OPEN_ROLES.every((r) => botNow.extraRoles.includes(r)), `a silicon KAM now also carries ${kamNow.extraRoles.join(", ")}; the finance bot ${botNow.extraRoles.join(", ")}`);
  assert(!kamNow.extraRoles.includes("FINANCE" as never) && !kamNow.extraRoles.includes("MD" as never), "what is a signature is not handed out: no finance, no MD");
  const r = await run("ledger_book", k2, line);
  assert(r.status !== 200, "so the Sales bot still cannot write the book");
  if (!had.length) { await closeAll(md.code); const back = await prisma.employee.findUniqueOrThrow({ where: { code: kam.code } }); assert(back.extraRoles.length === 0 && !back.openUntil, "closing puts the bot back to its own role"); }
  else for (const e of had) await prisma.employee.update({ where: { id: e.id }, data: { openUntil: e.openUntil } });
  console.log("5. 原系统的历史记录算进看板");
  const before = (await deviceBoard(md, c0.code))!, ob = (await opsBoard(md))!;
  const mk = (kind: "INSPECTION" | "REPAIR" | "TAX_INVOICE", i: number, fields: [string, string][], amount?: number) => prisma.legacyDoc.create({ data: { legacyId: `probe-${stamp}-${kind}-${i}`, kind, form: "probe", no: `OLD${stamp}${i}`, docDate: new Date(), customerId: c0.id, amount, currency: amount ? "THB" : null, refs: [], data: { fields } } });
  await mk("INSPECTION", 1, [["检测单号", "x"], ["设备类型", "变频器"], ["品牌", "TESTBRAND"]]); await mk("INSPECTION", 2, [["设备类型", "电机"], ["品牌", "testbrand"]]); await mk("REPAIR", 1, [["维修单号", "x"]]);
  await mk("TAX_INVOICE", 1, [["小计（Total）", "1,000.00"], ["总金额（Total price with VAT）", "1,070.00"], ["业务类型", "国内贸易/Domestic trading"], ["销售（Seller）", "TEST Seller"]], 1070);
  const after = (await deviceBoard(md, c0.code))!, oa = (await opsBoard(md))!;
  assert(after.repair.inth === before.repair.inth + 2 && after.repair.reported === before.repair.reported + 2 && after.repair.rp === before.repair.rp + 1 && after.old.inspections === before.old.inspections + 2, "two old inspection reports and one old repair report are counted for their customer");
  assert(after.repairsByBrand.labels.includes("TESTBRAND") && after.repairsByBrand.values[after.repairsByBrand.labels.indexOf("TESTBRAND")] >= 2 && (after.repairsByType.get("MOTOR") ?? 0) === (before.repairsByType.get("MOTOR") ?? 0) + 1, "by brand (as written there, one spelling) and by kind of machine");
  assert(after.inspectionsPerMonth.values.reduce((a, b) => a + b, 0) === before.inspectionsPerMonth.values.reduce((a, b) => a + b, 0) + 2 && after.total === before.total, "the month's bar grows; no machine file is made from an old record");
  assert(oa.invoiced === ob.invoiced + 1000 && oa.old.count === ob.old.count + 1 && (oa.byMode.get("DOMESTIC_TRADE") ?? 0) - (ob.byMode.get("DOMESTIC_TRADE") ?? 0) === 1000, "an old tax invoice counts with its 小计 (before VAT), under its kind of business");
  assert(oa.quarters.reduce((a, b) => a + b, 0) - oa.invoiced <= 4 && oa.perMonth.values.reduce((a, b) => a + b, 0) - oa.invoiced <= 12, "quarters and months still add up");
  console.log("BOARDS OK");
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
