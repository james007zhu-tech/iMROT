/**
 * 供应商门户, 第二步 (朱总 2026-11-30 设计; 2026-12-02): a partner signs in, sees only the inquiries written for it and
 * nothing of the customer, confirms the hand-over, enters and changes its own quote; accounts are opened by the MD or
 * purchasing and the person sets their own password.
 *   BUSINESS_CLOSURE=on PROBE_DAYS_AHEAD=<n> npx tsx scripts/dev/probe-partner-portal.ts
 */
import { prisma } from "../../src/lib/db";
import { setQuoteLines } from "../../src/server/slm-docs";
import { allocateNumber } from "../../src/lib/numbering-db";
import { verifyPassword } from "../../src/lib/password";
import { onboardAsset } from "../../src/server/alm";
import { receiveEquipment } from "../../src/server/slm-docs";
import { createServiceOrder } from "../../src/server/slm";
import { createSubcontractInquiry, handOverToPartner } from "../../src/server/srm";
import { selectSupplierQuote } from "../../src/server/purchasing";
import { acceptPartnerInvite, ackHandover, closePartnerLogin, openPartnerLogin, partnerInquiries, partnerInquiry, partnerInviteOf, partnerQuotesWaiting, submitPartnerQuote } from "../../src/server/partner-portal";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`PARTNER-PORTAL FAIL: ${m}`); console.log("  ok  " + m); };
const refused = async (run: () => Promise<unknown>) => { try { await run(); return ""; } catch (e) { return (e as Error).message.split(":")[0]; } };

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true }, orderBy: { code: "asc" } });
  const buyer = await prisma.employee.findFirstOrThrow({ where: { role: "PURCHASING", active: true, extraRoles: { isEmpty: true } } });
  const eng = await prisma.employee.findFirstOrThrow({ where: { role: "ENGINEER", active: true, extraRoles: { isEmpty: true } } });
  const stamp = Date.now().toString().slice(-7);
  const sup = (n: string, partner = true) => prisma.$transaction(async (tx) => tx.supplier.create({ data: { code: await allocateNumber(tx, { prefix: "S", createdByEmployeeCode: md.code, entityId: md.entityId }), name: `Probe Rewind ${n} ${stamp} Co., Ltd.`, isPartner: partner, capabilities: partner ? ["MOTOR"] : [], countryCode: "TH" } }));
  const [a, b, plain] = [await sup("A"), await sup("B"), await sup("C", false)];
  const cust = await prisma.$transaction(async (tx) => tx.customer.create({ data: { code: await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: md.entityId }), entityId: md.entityId, name: `Secret Customer ${stamp} Co., Ltd.`, branchCode: "00000", paymentTermDays: 30 } }));

  console.log("账号");
  assert((await refused(() => openPartnerLogin({ actorCode: eng.code, supplierCode: a.code!, name: "X" }))) === "NO_PERMISSION" && (await refused(() => openPartnerLogin({ actorCode: buyer.code, supplierCode: plain.code!, name: "X" }))) === "NOT_A_PARTNER" && (await refused(() => openPartnerLogin({ actorCode: buyer.code, supplierCode: a.code!, name: " " }))) === "PARTNER_LOGIN_NAME", "工程师不能开；不是合作伙伴的供应商不开；要有对方的姓名");
  const acc = await openPartnerLogin({ actorCode: buyer.code, supplierCode: a.code!, name: "Khun Somsak", phone: "081-000-0000" });
  const acc2 = await openPartnerLogin({ actorCode: md.code, supplierCode: a.code!, name: "Khun Nok" });
  const accB = await openPartnerLogin({ actorCode: md.code, supplierCode: b.code!, name: "Khun Lek" });
  assert(acc.login === `${a.code}-1` && acc2.login === `${a.code}-2` && accB.login === `${b.code}-1` && acc.token.length >= 30, "采购和朱总能开；登录名是供应商编号加序号");
  const row = await prisma.supplierLogin.findUniqueOrThrow({ where: { login: acc.login } });
  assert(!row.passwordHash && row.inviteHash !== acc.token && !!(await partnerInviteOf(acc.token)), "系统里没有密码，链接只存了指纹");
  assert((await refused(() => acceptPartnerInvite(acc.token, "short1"))) === "PW_SHORT" && (await refused(() => acceptPartnerInvite("nonsense", "kiln-Blue-42"))) === "PORTAL_LINK_DEAD", "密码太短被拒；乱写的链接没用");
  await acceptPartnerInvite(acc.token, "kiln-Blue-42");
  const me = await prisma.supplierLogin.findUniqueOrThrow({ where: { login: acc.login } });
  assert(verifyPassword("kiln-Blue-42", me.passwordHash) && !me.inviteHash && (await refused(() => acceptPartnerInvite(acc.token, "kiln-Blue-43"))) === "PORTAL_LINK_DEAD", "对方自己设了密码；链接只能用一次");
  await acceptPartnerInvite(accB.token, "kiln-Blue-42");
  const other = await prisma.supplierLogin.findUniqueOrThrow({ where: { login: accB.login } });

  console.log("询价单：只看得到自己的，看不到客户");
  const m1 = await onboardAsset({ createdByEmployeeCode: md.code, type: "MOTOR", serialNumber: `PP${stamp}-1`, customerId: cust.id });
  const m2 = await onboardAsset({ createdByEmployeeCode: md.code, type: "MOTOR", serialNumber: `PP${stamp}-2`, customerId: cust.id });
  const ev = await receiveEquipment({ actorCode: md.code, sender: "Somchai", items: [m1, m2].map((m) => ({ assetCode: m.code, fault: "不转" })) });
  const o = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: cust.id, mode: "PARTNER_REPAIR", assetCodes: [m1.code, m2.code], reportedSymptom: "不转", partnerReason: "MOTOR" });
  const inq = await createSubcontractInquiry({ no: o.no, actorCode: md.code, supplierId: a.id });
  assert((await partnerInquiries(other)).every((x) => x.no !== inq.no) && (await partnerInquiry(other, inq.no)) === null, "另一家合作伙伴看不到这张询价单");
  const seen = (await partnerInquiries(me)).find((x) => x.no === inq.no)!;
  assert(seen.state === "TO_QUOTE" && seen.lines.length === 2 && seen.lines[0].description.includes(`PP${stamp}-1`) && !seen.handover, "自己的询价单：两台设备、序列号、故障；还没交接，等它报价");
  const all = JSON.stringify(await partnerInquiry(me, inq.no));
  assert(!all.includes("Secret Customer") && !all.includes(cust.code) && !all.includes(o.no) && !all.includes(ev.sourceDocNo!), "给合作伙伴的内容里没有客户名、客户编号、我们的业务单号和接收单号");

  console.log("签收");
  assert((await refused(() => ackHandover(me, inq.no))) === "PARTNER_NO_HANDOVER", "没交接不能签收");
  await handOverToPartner({ no: o.no, actorCode: md.code, supplierId: a.id, deliveredBy: "Art", receivedBy: "Khun Somsak", at: new Date(), place: "DCiT workshop", items: [m1, m2].map((m) => ({ assetCode: m.code, photos: [{ name: "p.jpg", url: "/api/uploads/probe-p.jpg" }], accessories: "Fan cover × 1" })) });
  const h1 = (await partnerInquiry(me, inq.no))!;
  assert(h1.state === "TO_CONFIRM" && h1.handover?.items.length === 2 && h1.handover.items[0].serial === `PP${stamp}-1` && !JSON.stringify(h1.handover).includes("/api/uploads"), "交接后合作伙伴看到谁交谁收、每台的序列号和附件；照片地址不给");
  assert((await refused(() => ackHandover(other, inq.no))) === "PARTNER_NO_HANDOVER", "别家不能替它签收");
  const ack = await ackHandover(me, inq.no), ack2 = await ackHandover(me, inq.no);
  assert(ack.by === acc.login && ack2.at === ack.at && (await partnerInquiry(me, inq.no))!.state === "TO_QUOTE", "签收记下是谁、什么时候；只记一次");

  console.log("报价");
  const q0 = { leadTimeDays: 7, warrantyDays: 90, findings: "定子绕组烧毁，重绕" };
  assert((await refused(() => submitPartnerQuote(me, inq.no, { ...q0, lines: [{ lineNo: 1, price: 4500 }] }))) === "PARTNER_QUOTE_LINE" && (await refused(() => submitPartnerQuote(me, inq.no, { ...q0, leadTimeDays: 0, lines: [{ lineNo: 1, price: 4500 }, { lineNo: 2, cannot: true }] }))) === "PARTNER_QUOTE_DAYS" && (await refused(() => submitPartnerQuote(other, inq.no, { ...q0, lines: [{ lineNo: 1, price: 1 }, { lineNo: 2, price: 1 }] }))) === "PARTNER_INQUIRY_UNKNOWN", "每台要有价格或「无法维修」；要有工期；别家不能在这张单上报价");
  const quote = await submitPartnerQuote(me, inq.no, { ...q0, lines: [{ lineNo: 1, price: 4500 }, { lineNo: 2, cannot: true }] });
  assert(Number(quote.subtotal) === 4500 && quote.portalLogin === acc.login && quote.warrantyDays === 90 && quote.solution!.includes("Cannot repair: line 2") && (await partnerInquiry(me, inq.no))!.state === "QUOTED", "报价进了比价表：一台 4500，一台无法维修，记着是谁在门户里填的");
  // 流程简化 第 3 步: the quote is taken as it is entered — nobody of ours confirms it first; the customer's quote is drafted for Sales
  const drafted = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: o.no }, include: { lines: true } });
  assert(!(await partnerQuotesWaiting()).some((x) => x.inquiry.no === inq.no) && drafted.quoteSource === "PRTH" && drafted.lines.length === 1 && Number(drafted.lines[0].unitCost) === 4500 && !drafted.quoteSentAt, "不用我方先确认：报价单已经按它的报价起草好，等销售核验");
  const again = await submitPartnerQuote(me, inq.no, { ...q0, leadTimeDays: 10, lines: [{ lineNo: 1, price: 4200 }, { lineNo: 2, price: 3800 }] });
  const mine = await prisma.supplierQuote.findMany({ where: { inquiryId: inq.id } });
  assert(mine.length === 1 && mine[0].id === again.id && Number(mine[0].subtotal) === 8000, "报价发给客户之前可以改：新的替掉旧的，比价表里只有一份");
  const d2 = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: o.no }, include: { lines: { orderBy: { lineNo: "asc" } } } });
  await setQuoteLines({ serviceOrderNo: o.no, actorCode: md.code, warrantyDays: 90, lines: d2.lines.map((l) => ({ assetCode: l.assetCode ?? undefined, description: l.description, qty: 1, unit: "set", unitPrice: Number(l.unitPrice) })) });
  assert((await refused(() => submitPartnerQuote(me, inq.no, { ...q0, lines: [{ lineNo: 1, price: 1 }, { lineNo: 2, price: 1 }] }))) === "PARTNER_QUOTE_FIXED" && (await partnerInquiry(me, inq.no))!.state === "ACCEPTED" && !(await partnerQuotesWaiting()).some((x) => x.inquiry.no === inq.no), "销售把报价发给客户之后不能再改；合作伙伴看到「已采用」");

  console.log("停用");
  await closePartnerLogin({ actorCode: buyer.code, loginId: me.id });
  assert(!(await prisma.supplierLogin.findUniqueOrThrow({ where: { id: me.id } })).passwordHash && (await prisma.supplierQuote.findUniqueOrThrow({ where: { id: again.id } })).portalLogin === acc.login, "停用后进不来；它填过的报价仍记在它名下");
  console.log(`PARTNER-PORTAL PASSED — ${a.code} · ${inq.no} · ${acc.login}`);
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
