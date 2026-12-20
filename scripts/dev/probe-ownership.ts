/**
 * 客户归属 against a real database (朱总 2026-12-20): one 碳基 person and one 硅基 KAM per customer; a KAM reaches its own
 * customers' orders, machines, papers and old records and nobody else's — whoever opened the order, whatever roles the
 * open period added; plus what the bots asked for the same day (customer look-up, history, missing fields named,
 * papers as files, uploads).
 *   npx tsx scripts/dev/probe-ownership.ts
 */
import { prisma } from "../../src/lib/db";
import { orderScope, ownCustomers, assetScope, mayOpenOrder, seesAllOrders } from "../../src/server/scope";
import { issueAgentKey } from "../../src/server/agent-keys";
import { createEmployee } from "../../src/server/opd";
import { POST as call } from "../../src/app/api/agent/v1/tools/[name]/route";
import { GET as paper } from "../../src/app/api/agent/v1/documents/[no]/route";
import { POST as upload } from "../../src/app/api/agent/v1/files/route";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`OWNERSHIP FAIL: ${m}`); console.log("  ok  " + m); };
const run = async (name: string, key: string, input: unknown) => { const r = await call(new Request(`http://localhost/api/agent/v1/tools/${name}`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(input) }), { params: Promise.resolve({ name }) }); return { status: r.status, body: await r.json() }; };

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const th = await prisma.legalEntity.findUniqueOrThrow({ where: { countryCode: "TH" } });
  const stamp = Date.now().toString().slice(-6);
  const bot = (n: string) => createEmployee({ actorCode: md.code, entityCode: th.code, name: `TEST Probe KAM ${n} ${stamp}`, role: "SALES", kind: "SILICON" } as Parameters<typeof createEmployee>[0]);
  const A = await bot("A"), B = await bot("B");
  // two customers that have orders; give one to each KAM
  const withOrders = await prisma.customer.findMany({ where: { serviceOrders: { some: {} }, siliconId: null }, take: 2, orderBy: { code: "desc" }, include: { serviceOrders: { take: 1, orderBy: { createdAt: "desc" } } } });
  assert(withOrders.length === 2, "two customers with orders to give out");
  const [ca, cb] = withOrders, oa = ca.serviceOrders[0], ob = cb.serviceOrders[0];
  const alias = `别名${stamp}`;
  await prisma.customer.update({ where: { id: ca.id }, data: { salesId: md.id, siliconId: A.id, aliases: [alias] } });
  await prisma.customer.update({ where: { id: cb.id }, data: { salesId: md.id, siliconId: B.id } });
  // the old way a KAM got another's order: it opened it / was its Sales
  await prisma.serviceOrder.update({ where: { id: ob.id }, data: { createdById: A.id, salesId: A.id } });
  try {
    console.log("1. 归属决定范围");
    const meA = { id: A.id, role: "SALES" }, meAopen = { id: A.id, role: "SALES", extraRoles: ["ENGINEER", "PURCHASING"] };
    const mine = await prisma.serviceOrder.findMany({ where: await orderScope(meA), select: { customerId: true } });
    assert(mine.length > 0 && mine.every((o) => o.customerId === ca.id), `KAM A sees ${mine.length} orders, all of its own customer`);
    assert(!(await mayOpenOrder(meA, ob.id)) && (await mayOpenOrder(meA, oa.id)), "an order of B's customer that A itself opened is not A's any more");
    const open = await prisma.serviceOrder.findMany({ where: await orderScope(meAopen), select: { customerId: true } });
    assert(open.every((o) => o.customerId === ca.id) && !(await seesAllOrders(meAopen)) && !(await mayOpenOrder(meAopen, ob.id)), "the open period's extra roles (purchasing, engineer) do not widen whose orders it reaches");
    assert((await prisma.customer.count({ where: await ownCustomers(meAopen) })) === 1 && (await prisma.asset.count({ where: { AND: [await assetScope(meAopen), { customerId: cb.id }] } })) === 0, "its customers: one; none of B's machines");
    assert(Object.keys(await orderScope({ id: md.id, role: "MD" })).length === 0, "the MD still sees everything");

    console.log("2. 钥匙：订单和客户");
    const kA = (await issueAgentKey({ actorCode: md.code, code: A.code })).key, kB = (await issueAgentKey({ actorCode: md.code, code: B.code })).key;
    const lo = await run("list_orders", kA, { limit: 50 });
    assert(lo.status === 200 && lo.body.result.length > 0 && lo.body.result.every((o: { customer: { name: string } }) => o.customer.name === ca.name), "list_orders by key: only A's customer");
    assert((await run("list_orders", kA, { customer: alias })).body.result.length === lo.body.result.length && (await run("list_orders", kB, { customer: alias })).body.result.length === 0, "the customer is found by its alias; B gets nothing for it");
    const go = await run("get_order", kA, { no: ob.no });
    assert(typeof go.body.result === "string" && /not in your scope/.test(go.body.result), "get_order of B's order: not in A's scope");
    const miss = await run("get_order", kA, {});
    assert(miss.status === 400 && miss.body.error === "AGENT_MISSING_FIELD:no" && miss.body.missing[0] === "no", "a field left out is named: 400 AGENT_MISSING_FIELD:no");
    const sc = await run("search_customers", kA, { q: alias });
    assert(sc.status === 200 && sc.body.result.length === 1 && sc.body.result[0].mine === true && sc.body.result[0].silicon.startsWith(A.code) && sc.body.result[0].carbon.startsWith(md.code), "search_customers: found by alias, mine, with its two owners");
    const scB = await run("search_customers", kA, { q: cb.code });
    assert(scB.body.result.length === 1 && scB.body.result[0].mine === false && !("contacts" in scB.body.result[0]) && !("addressEn" in scB.body.result[0]), "another KAM's customer: public details only, not mine");
    assert((await run("search_customers", kA, {})).body.result.length === 1, "with no word: my own customers");
    const gc = await run("get_customer", kA, { customer: alias });
    assert(gc.status === 200 && gc.body.result.code === ca.code && Array.isArray(gc.body.result.contacts) && "billingAddress" in gc.body.result, "get_customer: the file of my customer");
    const gcB = await run("get_customer", kA, { customer: cb.code });
    assert(gcB.status === 403 && /CUSTOMER_NOT_YOURS/.test(gcB.body.error), "get_customer of B's customer is refused (403)");

    console.log("3. 原系统记录");
    const mk = (cid: string, i: number) => prisma.legacyDoc.create({ data: { legacyId: `own-${stamp}-${i}`, kind: "REPAIR", form: "probe", no: `RPOLD${stamp}${i}`, docDate: new Date("2026-06-01"), title: `old repair ${i}`, customerId: cid, refs: [], data: { fields: [] } } });
    await mk(ca.id, 1); await mk(cb.id, 2);
    const lh = await run("list_history", kA, { q: `RPOLD${stamp}` });
    assert(lh.status === 200 && lh.body.result.length === 1 && lh.body.result[0].no === `RPOLD${stamp}1`, "list_history: my customer's old record, not B's");

    console.log("4. 正式单据和上传");
    const doc = await prisma.document.findFirst({ where: { serviceOrderId: ob.id }, select: { no: true } });
    const pB = await paper(new Request(`http://localhost/api/agent/v1/documents/${doc?.no ?? ob.no}`, { headers: { authorization: `Bearer ${kA}` } }), { params: Promise.resolve({ no: doc?.no ?? ob.no }) });
    assert(pB.status === 403 && (await pB.json()).error === "AGENT_NOT_YOUR_DOCUMENT", "a paper of B's customer is refused to A (403)");
    const pNone = await paper(new Request("http://localhost/x", { headers: { authorization: `Bearer ${kA}` } }), { params: Promise.resolve({ no: "QTTH99010199" }) });
    assert(pNone.status === 404, "a number that does not exist: 404");
    const pNoKey = await paper(new Request("http://localhost/x"), { params: Promise.resolve({ no: oa.no }) });
    assert(pNoKey.status === 401, "no key, no paper");
    const pA = await paper(new Request(`http://localhost/x?format=docx`, { headers: { authorization: `Bearer ${kA}` } }), { params: Promise.resolve({ no: oa.no }) });
    assert(pA.status === 200 ? /attachment; filename=/.test(pA.headers.get("content-disposition") ?? "") : pA.status !== 403 && pA.status !== 401, `the paper of my own order is allowed (${pA.status}${pA.status === 200 ? ", a file with its name" : ": " + (await pA.json()).error})`);
    const up = await upload(new Request("http://localhost/api/agent/v1/files", { method: "POST", headers: { authorization: `Bearer ${kA}`, "x-file-name": encodeURIComponent("PO 测试.pdf"), "content-type": "application/pdf" }, body: new Blob(["%PDF-1.4\n%probe\n"]), duplex: "half" } as RequestInit));
    const upj = await up.json();
    assert(up.status === 200 && upj.name === "PO 测试.pdf" && /^\/api\/uploads\//.test(upj.url), `upload answers {name, url}: ${upj.url ?? upj.error}`);
    const up2 = await upload(new Request("http://localhost/api/agent/v1/files", { method: "POST", headers: { authorization: `Bearer ${kA}` }, body: new Blob(["x"]), duplex: "half" } as RequestInit));
    assert(up2.status === 400 && (await up2.json()).missing[0] === "x-file-name", "an upload without a file name says so (400)");
    console.log("5. 除了开税票都放开");
    const tl = (await (await (await import("../../src/app/api/agent/v1/tools/route")).GET(new Request("http://localhost/api/agent/v1/tools", { headers: { authorization: `Bearer ${kA}` } }))).json()).tools as { name: string; needsPerson?: boolean }[];
    assert(tl.filter((t) => t.needsPerson).map((t) => t.name).join() === "issue_tax_invoice", "only the tax invoice is marked for a person");
    const ti = await run("issue_tax_invoice", kA, { no: oa.no });
    assert(ti.status === 403 && /^AGENT_NEEDS_PERSON/.test(ti.body.error), "a tax invoice still needs a person");
    const po = await run("confirm_customer_po", kA, { no: ob.no, customerRef: "PO-X" });
    assert(po.status === 403 && po.body.error === `AGENT_NOT_YOUR_ORDER:${ob.no}`, "confirming the PO of another KAM's order is refused");
    const rb = await run("receive_batch", kA, {});
    assert(!/AGENT_NEEDS_PERSON/.test(JSON.stringify(rb.body)), `receive_batch is no longer sent back to a person (${rb.status} ${String(rb.body.error ?? "ran").slice(0, 60)})`);
    console.log("6. 修改客户档案、新增工厂");
    const was = await prisma.customer.findUniqueOrThrow({ where: { id: ca.id }, include: { plants: true } });
    try {
      const u = await run("update_customer", kA, { customer: ca.code, addressLocal: `ที่อยู่ทดสอบ ${stamp}`, phone: "038-000-000", notes: `probe ${stamp}` });
      assert(u.status === 200 && u.body.result.changed.addressLocal?.[1] === `ที่อยู่ทดสอบ ${stamp}` && !("name" in u.body.result.changed), "update_customer changes what was sent and says what it was before");
      const now = await prisma.customer.findUniqueOrThrow({ where: { id: ca.id } });
      assert(now.name === was.name && now.taxId === was.taxId && now.phone === "038-000-000" && now.siliconId === A.id, "name, tax number and ownership are untouched");
      assert((await prisma.auditLog.count({ where: { actorId: A.id, action: "CUSTOMER_UPDATED", target: ca.code } })) === 1, "audited under the bot");
      const again = await run("update_customer", kA, { customer: ca.code, phone: "038-000-000" });
      assert(again.status === 200 && again.body.result.nothingToChange === true, "the same again changes nothing");
      const badTax = await run("update_customer", kA, { customer: ca.code, taxId: "1234567890123" });
      assert(badTax.status === 400 && /TAX_ID_BAD/.test(badTax.body.error), "a Thai tax number that fails its check is refused (400)");
      if (cb.taxId) { const dup = await run("update_customer", kA, { customer: ca.code, taxId: cb.taxId, branchCode: cb.branchCode ?? "00000" }); assert((dup.status === 409 && /CUSTOMER_EXISTS/.test(dup.body.error)) || (dup.status === 400 && /TAX_ID_BAD/.test(dup.body.error)), `another customer's tax number is refused (${dup.status} ${dup.body.error})`); }
      { const { thaiTaxIdFrom } = await import("../../src/lib/supplier"); const good = thaiTaxIdFrom(`0105${stamp}00`.slice(0, 12)); await prisma.customer.update({ where: { id: cb.id }, data: { taxId: good, branchCode: "00000" } });
        const dup2 = await run("update_customer", kA, { customer: ca.code, taxId: good, branchCode: "00000" }); await prisma.customer.update({ where: { id: cb.id }, data: { taxId: cb.taxId, branchCode: cb.branchCode } });
        assert(dup2.status === 409 && /CUSTOMER_EXISTS/.test(dup2.body.error), "a valid tax number that is another customer's is refused (409)"); }
      const other = await run("update_customer", kA, { customer: cb.code, phone: "x" });
      assert(other.status === 403 && /CUSTOMER_NOT_YOURS/.test(other.body.error), "another KAM's customer cannot be changed");
      const p1 = await run("add_plant", kA, { customer: ca.code, name: `TEST Plant ${stamp}`, address: "Rayong" });
      assert(p1.status === 200 && /^P\d+$/.test(p1.body.result.plantCode) && !was.plants.some((p) => p.code === p1.body.result.plantCode), `add_plant gives the next free code (${p1.body.result?.plantCode ?? p1.body.error})`);
      const p2 = await run("add_plant", kA, { customer: ca.code, name: `test plant ${stamp}` });
      assert(p2.status === 409 && /PLANT_EXISTS/.test(p2.body.error), "the same plant name twice is refused (409)");
      assert((await run("add_plant", kA, { customer: cb.code, name: "x" })).status === 403, "no plant on another KAM's customer");
      const back = await run("get_customer", kA, { customer: ca.code });
      assert(back.body.result.plants.some((p: { name: string; code: string }) => p.name === `TEST Plant ${stamp}` && p.code === p1.body.result.plantCode) && back.body.result.notes === `probe ${stamp}`, "get_customer reads the change and the new plant back");
    } finally {
      await prisma.plant.deleteMany({ where: { customerId: ca.id, name: `TEST Plant ${stamp}` } });
      await prisma.customer.update({ where: { id: ca.id }, data: { addressLocal: was.addressLocal, phone: was.phone, notes: was.notes } });
    }
    console.log("OWNERSHIP OK");
  } finally {
    await prisma.customer.update({ where: { id: ca.id }, data: { siliconId: null, salesId: ca.salesId, aliases: ca.aliases } });
    await prisma.customer.update({ where: { id: cb.id }, data: { siliconId: null, salesId: cb.salesId } });
    await prisma.serviceOrder.update({ where: { id: ob.id }, data: { createdById: ob.createdById, salesId: ob.salesId } });
  }
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
