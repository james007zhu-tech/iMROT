/**
 * 供货品类 against a real database (朱总 2026-12-20): tags from one pool, 主力 per tag; only the MD and purchasing write;
 * a search finds by tag in any spelling, 主力 first; a PRTH's lines point at the suppliers for them; a bot finds and tags
 * through its key; candidates are suggestions and write nothing.
 *   npx tsx scripts/dev/probe-supplier-tags.ts
 */
import { prisma } from "../../src/lib/db";
import { createSupplier } from "../../src/server/purchasing";
import { categoryCounts, searchSuppliers, setSupplierCategories, suggestedFor, suppliersFor } from "../../src/server/supplier-tags";
import { issueAgentKey } from "../../src/server/agent-keys";
import { createEmployee } from "../../src/server/opd";
import { POST as call } from "../../src/app/api/agent/v1/tools/[name]/route";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`SUPPLIER-TAGS FAIL: ${m}`); console.log("  ok  " + m); };
async function refused(f: () => Promise<unknown>, re: RegExp, m: string) { try { await f(); } catch (e) { assert(re.test((e as Error).message), `${m} (${(e as Error).message})`); return; } throw new Error(`SUPPLIER-TAGS FAIL: ${m} — was not refused`); }
const run = async (name: string, key: string, input: unknown) => { const r = await call(new Request(`http://localhost/api/agent/v1/tools/${name}`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(input) }), { params: Promise.resolve({ name }) }); return { status: r.status, body: await r.json() }; };

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const eng = await prisma.employee.findFirstOrThrow({ where: { role: "ENGINEER", active: true, kind: "CARBON", extraRoles: { isEmpty: true } } });
  const th = await prisma.legalEntity.findUniqueOrThrow({ where: { countryCode: "TH" } });
  const stamp = Date.now().toString().slice(-6), tag = `测试品类${stamp}`;
  const mk = (n: string, extra: Record<string, string> = {}) => createSupplier({ actorCode: md.code, name: `TEST Tag Supplier ${n} ${stamp}`, ...extra });
  const a = await mk("A", { products: "IGBT modules, capacitors", brands: "Infineon" }), b = await mk("B", { note: "卖轴承和润滑脂" }), c = await mk("C");

  console.log("1. 建议只是建议");
  const sa = suggestedFor({ ...a, categories: [] });
  assert(sa.includes("IGBT/功率模块") && sa.includes("电容") && suggestedFor({ ...b, categories: [] }).includes("轴承"), `read from the file's words: ${sa.join(", ")}`);
  assert((await prisma.supplier.findUniqueOrThrow({ where: { id: a.id } })).categories.length === 0, "nothing is written by reading");

  console.log("2. 谁能写、怎么写");
  await refused(() => setSupplierCategories({ actorCode: eng.code, supplierId: a.id, categories: ["igbt"] }), /PURCHASING_ONLY/, "an engineer cannot tag a supplier");
  const r1 = await setSupplierCategories({ actorCode: md.code, supplierId: a.id, categories: ["igbt", "功率模块", "电容", tag], main: ["IGBT模块", "轴承"] });
  assert(JSON.stringify(r1.categories) === JSON.stringify(["IGBT/功率模块", "电容", tag]) && JSON.stringify(r1.mainCategories) === JSON.stringify(["IGBT/功率模块"]), "spellings fold into one tag; 主力 only among the chosen; a new tag is allowed");
  await setSupplierCategories({ actorCode: md.code, supplierId: b.id, categories: ["IGBT", "bearing"], main: ["bearing"] });
  await setSupplierCategories({ actorCode: md.code, supplierId: c.id, categories: [tag] });
  assert((await prisma.auditLog.count({ where: { action: "SUPPLIER_CATEGORIES", target: a.code! } })) === 1 && !(await setSupplierCategories({ actorCode: md.code, supplierId: c.id, categories: [tag] })).changed, "audited once; saving the same again changes nothing");

  console.log("3. 找 IGBT");
  const mine = (rows: { code: string | null }[]) => rows.filter((x) => [a.code, b.code, c.code].includes(x.code));
  for (const q of ["igbt", "IGBT", "功率模块"]) { const hits = mine(await searchSuppliers({ q, limit: 60 })); assert(hits.length === 2 && hits[0].code === a.code && hits[0].mainFor.includes("IGBT/功率模块"), `"${q}" finds both, the 主力 one first`); }
  const byCat = mine(await searchSuppliers({ category: "igbt模块", limit: 60 }));
  assert(byCat.length === 2 && byCat[0].code === a.code && !("contactName" in byCat[0]) && !("phone" in byCat[0]), "by category in another spelling; no people's contacts in the answer");
  assert(mine(await searchSuppliers({ q: `igbt infineon`, limit: 60 })).length === 1, "a tag word and a file word together narrow it");
  const counts = await categoryCounts();
  const t0 = counts.tags.find((x) => x.tag === tag);
  assert(t0?.n === 2 && t0.main === 0 && counts.tags.findIndex((x) => x.tag === "IGBT/功率模块") < counts.tags.findIndex((x) => x.tag === tag), "counts per tag; pool tags before new ones");

  console.log("4. 询价单按物料推荐");
  const rec = await suppliersFor("IGBT FP40R12KT3 全新 ; ");
  const mineRec = rec.hits.filter((h) => [a.id, b.id, c.id].includes(h.id));
  assert(rec.want.includes("IGBT/功率模块") && mineRec.length === 2 && mineRec[0].id === a.id && mineRec[0].main && !mineRec[1].main, "FP40R12KT3 → IGBT/功率模块 → the tagged suppliers, 主力 first");
  assert((await suppliersFor("FP40R12KT3 x6")).want.includes("IGBT/功率模块") && (await suppliersFor("office chair")).hits.length === 0, "a bare maker's number is enough; nothing to say → no suggestion");

  console.log("5. 钥匙");
  const bot = await createEmployee({ actorCode: md.code, entityCode: th.code, name: `TEST Probe purchasing bot ${stamp}`, role: "PURCHASING", kind: "SILICON" } as Parameters<typeof createEmployee>[0]);
  const kam = await createEmployee({ actorCode: md.code, entityCode: th.code, name: `TEST Probe sales bot ${stamp}`, role: "SALES", kind: "SILICON" } as Parameters<typeof createEmployee>[0]);
  const k = (await issueAgentKey({ actorCode: md.code, code: bot.code })).key, k2 = (await issueAgentKey({ actorCode: md.code, code: kam.code })).key;
  const s1 = await run("search_suppliers", k, { category: "IGBT" });
  assert(s1.status === 200 && mine(s1.body.result).length === 2 && mine(s1.body.result)[0].code === a.code, "search_suppliers by key: the same answer");
  const s0 = await run("search_suppliers", k, {});
  assert(s0.status === 200 && s0.body.result.categories.some((x: { category: string }) => x.category === "IGBT/功率模块") && s0.body.result.pool.length > 20, "with nothing asked it lists the categories in use and the pool");
  const t1 = await run("tag_supplier", k, { supplier: c.code, categories: ["轴承", tag], main: [] });
  assert(t1.status === 200 && t1.body.result.categories.includes("轴承") && (await prisma.supplier.findUniqueOrThrow({ where: { id: c.id } })).categories.length === 2, "tag_supplier by a purchasing bot's key");
  const t2 = await run("tag_supplier", k2, { supplier: c.code, categories: [] });
  assert(t2.status !== 200 && /PURCHASING_ONLY/.test(JSON.stringify(t2.body)), "a Sales bot's key cannot tag");
  console.log("SUPPLIER-TAGS OK");
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
