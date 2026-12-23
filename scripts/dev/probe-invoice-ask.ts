/**
 * 发起开票 → 确认开票 (朱总 2026-12-16): Sales ask, finance or the MD issue with one click, never the one who asked.
 *   npx tsx scripts/dev/probe-invoice-ask.ts
 */
import { prisma } from "../../src/lib/db";
import { onboardAsset } from "../../src/server/alm";
import { createServiceOrder } from "../../src/server/slm";
import { setQuoteLines } from "./_probe";
import { createEmployee } from "../../src/server/opd";
import { allocateNumber } from "../../src/lib/numbering-db";
import { issueTaxInvoice } from "../../src/server/to";
import { askInvoice, decideInvoiceAsk, withdrawInvoiceAsk } from "../../src/server/invoice-ask";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`ASK FAIL: ${m}`); console.log("  ok  " + m); };
const refused = async (fn: () => Promise<unknown>, re: RegExp, m: string) => { try { await fn(); assert(false, m); } catch (e) { assert(re.test((e as Error).message), `${m} (${(e as Error).message.split("\n")[0].slice(0, 110)})`); } };

async function main() {
  const md = await prisma.employee.findUniqueOrThrow({ where: { code: "ECTH26001" } });
  const entity = await prisma.legalEntity.findUniqueOrThrow({ where: { countryCode: "TH" } });
  const stamp = Date.now().toString().slice(-6);
  const mk = (n: string, role: "FINANCE" | "SALES" | "ENGINEER") => createEmployee({ actorCode: md.code, entityCode: "DCiT", name: `Ask Probe ${n} ${stamp}`, role, email: `ask${n}${stamp}@dcit.test`, password: "probe123" });
  const [sales, fin, eng] = [await mk("sales", "SALES"), await mk("fin", "FINANCE"), await mk("eng", "ENGINEER")];
  const c = await prisma.$transaction(async (tx) => { const code = await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: entity.id }); return tx.customer.create({ data: { code, entityId: entity.id, name: `Ask Probe Co ${stamp}`, taxId: `01055${Date.now().toString().slice(-8)}`, branchCode: "00000", paymentTermDays: 30 } }); });
  const model = await prisma.model.findFirstOrThrow();
  const mkOrder = async (tag: string, kind: "REPAIR" | "TRADE_LIKE", th: string) => {
    const a = await onboardAsset({ createdByEmployeeCode: md.code, type: "VFD", serialNumber: `ASK-${tag}-${stamp}`, modelId: model.id, customerId: c.id, origin: "TAKEOVER" });
    const o = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: c.id, assetCodes: [a.code], kind: "MAINTENANCE", reportedSymptom: "ask probe" });
    await setQuoteLines({ serviceOrderNo: o.no, actorCode: md.code, lines: [{ assetCode: a.code, description: "Maintenance of drive", descriptionLocal: th, qty: 1, unitPrice: 10000, unitCost: 4000 }] });
    await prisma.serviceOrder.update({ where: { no: o.no }, data: { status: "ACCEPTED", lockedAt: new Date(), marginApproval: "NOT_NEEDED", salesId: sales.id, acceptSheet: { sheetId: "p", files: [{ name: "signed.pdf", url: "/uploads/p.pdf" }], by: md.code, at: new Date().toISOString(), orders: [o.no] } } });
    void kind; return o.no;
  };

  console.log("1. 销售不能开票，只能发起");
  const a = await mkOrder("A", "REPAIR", "บำรุงรักษา");
  await refused(() => issueTaxInvoice({ serviceOrderNo: a, actorCode: sales.code, lines: [{ descriptionLocal: "x", descriptionEn: "x", qty: 1, unitPrice: 10000 }] }), /NO_PERMISSION/, "Sales cannot issue a tax invoice");
  await refused(() => askInvoice({ no: a, actorCode: eng.code, kind: "BILL_FIRST", th: [] }), /NO_PERMISSION/, "an engineer cannot ask");
  const ask = await askInvoice({ no: a, actorCode: sales.code, kind: "BILL_FIRST", th: [] });
  assert(ask.status === "ASKED", "Sales asked for the IVTH");
  await refused(() => askInvoice({ no: a, actorCode: sales.code, kind: "BILL_FIRST", th: [] }), /INVOICE_ASK_OPEN/, "one open ask per order");
  await refused(() => decideInvoiceAsk({ id: ask.id, actorCode: sales.code, issue: true }), /NO_PERMISSION/, "Sales cannot confirm it");
  assert((await prisma.invoice.count({ where: { serviceOrder: { no: a }, cancelledAt: null } })) === 0, "nothing issued until it is confirmed");

  console.log("2. 财务一键确认：成本一起认可，按申请的内容开出");
  const nos = await decideInvoiceAsk({ id: ask.id, actorCode: fin.code, issue: true });
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: a } });
  const done = await prisma.invoiceAsk.findUniqueOrThrow({ where: { id: ask.id } });
  assert(nos.length === 1 && /IVTH/.test(nos[0]) && o.status === "INVOICED", `finance's one click issued ${nos[0]}, the order is INVOICED`);
  assert(!o.costConfirmedAt && done.status === "ISSUED" && done.decidedBy === fin.code, "the cost is not part of the click any more (recognised before the close, 2026-12-18); the ask records who issued it");
  const ask2 = await askInvoice({ no: a, actorCode: sales.code, kind: "TAX", th: [] });
  const nos2 = await decideInvoiceAsk({ id: ask2.id, actorCode: md.code, issue: true });
  assert(nos2.some((n) => /TITH/.test(n)), `the MD confirmed the TITH ask: ${nos2.join(" · ")}`);

  console.log("3. 发起人不能自己确认；退回要原因；可以撤回");
  const b = await mkOrder("B", "REPAIR", "บำรุงรักษา");
  const own = await askInvoice({ no: b, actorCode: fin.code, kind: "BILL_FIRST", th: [] });
  await refused(() => decideInvoiceAsk({ id: own.id, actorCode: fin.code, issue: true }), /INVOICE_ASK_SAME_PERSON/, "finance who asked cannot confirm its own ask");
  await refused(() => decideInvoiceAsk({ id: own.id, actorCode: md.code, issue: false, note: " " }), /REASON_REQUIRED/, "returning needs a reason");
  await decideInvoiceAsk({ id: own.id, actorCode: md.code, issue: false, note: "probe: 日期不对" });
  assert((await prisma.invoiceAsk.findUniqueOrThrow({ where: { id: own.id } })).status === "RETURNED", "the MD returned it");
  const again = await askInvoice({ no: b, actorCode: sales.code, kind: "BILL_FIRST", th: [] });
  await withdrawInvoiceAsk({ id: again.id, actorCode: sales.code });
  assert((await prisma.invoiceAsk.findUniqueOrThrow({ where: { id: again.id } })).status === "WITHDRAWN", "Sales withdrew their own ask");

  console.log("4. 泰文品名：报价里没有、芒果也翻译不了时，申请时就说出来");
  const cNo = await mkOrder("C", "REPAIR", "");
  const ivAsk = await askInvoice({ no: cNo, actorCode: sales.code, kind: "BILL_FIRST", th: [] });
  await decideInvoiceAsk({ id: ivAsk.id, actorCode: fin.code, issue: true });
  const withTh = await askInvoice({ no: cNo, actorCode: sales.code, kind: "TAX", th: ["บำรุงรักษาไดรฟ์"] }).catch((e) => e as Error);
  assert(!(withTh instanceof Error), "a Thai name typed by Sales is taken");
  console.log("6. 开票时选买方营业地（朱总 2026-12-23）");
  {
    const { buildFields } = await import("../../src/server/reports");
    const branchOf = async (no: string) => String(((await buildFields(no)).values as Record<string, unknown>).CUSTOMER_BRANCH);
    // the ask of step 5 carries the branch Sales chose; finance confirms exactly that
    await withdrawInvoiceAsk({ id: (withTh as { id: string }).id, actorCode: sales.code });
    const chosen = await askInvoice({ no: cNo, actorCode: sales.code, kind: "TAX", th: ["บำรุงรักษาไดรฟ์"], buyerBranch: "00003" });
    const [tiNo] = await decideInvoiceAsk({ id: chosen.id, actorCode: fin.code, issue: true });
    assert((await prisma.taxInvoice.findUniqueOrThrow({ where: { no: tiNo } })).buyerBranch === "00003" && (await branchOf(tiNo)) === "สาขาที่ 00003  Branch No. 00003", `销售选了分公司 00003，财务确认后税票 ${tiNo} 就印这个`);
    const d1 = await mkOrder("D", "REPAIR", "บำรุงรักษา"), d2 = await mkOrder("E", "REPAIR", "บำรุงรักษา"), d3 = await mkOrder("F", "REPAIR", "บำรุงรักษา");
    const { issueNow } = await import("../../src/server/invoice-ask");
    for (const no of [d1, d2, d3]) { const [iv] = await issueNow({ no, actorCode: fin.code, kind: "BILL_FIRST" }); void iv; }
    const [h] = await issueNow({ no: d1, actorCode: fin.code, kind: "TAX", th: ["บำรุงรักษา"], buyerBranch: "00000" });
    const [n] = await issueNow({ no: d2, actorCode: fin.code, kind: "TAX", th: ["บำรุงรักษา"], buyerBranch: "-" });
    const [dflt] = await issueNow({ no: d3, actorCode: fin.code, kind: "TAX", th: ["บำรุงรักษา"] });
    assert((await branchOf(h)) === "สำนักงานใหญ่  Head Office (00000)", "选总公司：印 สำนักงานใหญ่ Head Office (00000)");
    assert((await branchOf(n)) === "", "选不印：这一行是空的，即使客户资料里有分支号");
    const cust = await prisma.customer.findUniqueOrThrow({ where: { id: c.id }, select: { branchCode: true } });
    assert((await prisma.taxInvoice.findUniqueOrThrow({ where: { no: dflt } })).buyerBranch === cust.branchCode, "没选（比如旧的入口）：照客户资料里的分支号");
    // 朱总 2026-12-23 "不要拦，但是默认是Head office (00000)": no branch on the file and none chosen → the head office
    await prisma.customer.update({ where: { id: c.id }, data: { branchCode: null } }); await prisma.taxInvoice.update({ where: { no: dflt }, data: { buyerBranch: null } });
    assert((await branchOf(dflt)) === "สำนักงานใหญ่  Head Office (00000)", "客户资料没有分支号、开票也没选：默认印总公司 Head Office (00000)");
    await prisma.customer.update({ where: { id: c.id }, data: { branchCode: cust.branchCode } }); await prisma.taxInvoice.update({ where: { no: dflt }, data: { buyerBranch: cust.branchCode } });
  }
  if (!process.env.ANTHROPIC_API_KEY) console.log("  (no AI key here: 芒果's translation is checked on the server)");
  console.log("ALL OK");
}
main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
