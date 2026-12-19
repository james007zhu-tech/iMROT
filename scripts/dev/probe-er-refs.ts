/**
 * 流程简化 第 1 步 (开发说明 §2.2, 验收 5 / 5a): 客户申请单号、询价单号 on the ERTH, 客户料号 per machine — saved as fields of
 * their own, written back to the machine's file, found by the search's queries, carried to the order and onto the papers
 * the customer gets, and absent from what a supplier is sent. The reading itself (the model) is not exercised here;
 * the placing of read lines is checked in the browser.
 *   set -a && . ./.env && set +a && BUSINESS_CLOSURE=on npx tsx scripts/dev/probe-er-refs.ts
 */
import { prisma } from "../../src/lib/db";
import { onboardAsset } from "../../src/server/alm";
import { receiveEquipment } from "../../src/server/slm-docs";
import { createServiceOrder } from "../../src/server/slm";
import { inquiryPapers, orderCustomerRefs, saveErRefs, setCustomerPartNo } from "../../src/server/er-refs";
import { buildFields } from "../../src/server/reports";
import { createSubcontractInquiry } from "../../src/server/srm";

const assert = (ok: unknown, what: string) => { if (!ok) throw new Error(`ER-REFS FAIL: ${what}`); console.log(`  ok  ${what}`); };
const stamp = String(Date.now()).slice(-6);

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const customer = await prisma.customer.findFirstOrThrow({ where: { assets: { some: {} } } });
  const REQ = `SQ${stamp}-0457`, INQ = `XJ-${stamp}-0083`, PN1 = `ZC-BL-${stamp}-017`, PN2 = `ZC-PM-${stamp}-112`;
  const a1 = await onboardAsset({ createdByEmployeeCode: md.code, type: "VFD", serialNumber: `REF${stamp}-1`, customerId: customer.id });
  const a2 = await onboardAsset({ createdByEmployeeCode: md.code, type: "MOTOR", serialNumber: `REF${stamp}-2`, customerId: customer.id });

  console.log("接收单：两个单号、每台的料号、询价文件");
  const at = new Date().toISOString();
  const ev = await receiveEquipment({ actorCode: md.code, sender: "Probe Sender", items: [{ assetCode: a1.code, fault: "转不动" }, { assetCode: a2.code }],
    attachments: [{ name: "customer-inquiry.jpg", url: `/api/uploads/probe-inq-${stamp}.jpg`, kind: "INQUIRY", by: md.name, at }, { name: "delivery-slip.jpg", url: `/api/uploads/probe-slip-${stamp}.jpg`, kind: "RECEIVING" }] });
  const er = ev.sourceDocNo!;
  await saveErRefs({ docNo: er, actorId: md.id, actorName: md.name, customerRequestNo: REQ, customerInquiryNo: ` ${INQ} `, partNos: { [a1.code]: PN1, [a2.code]: PN2 }, read: ["customerInquiryNo", `customerPartNo:${a2.code}`] });
  const doc = await prisma.document.findUniqueOrThrow({ where: { no: er } });
  const meta = doc.refMeta as Record<string, { how: string; by: string; at: string }>;
  assert(doc.customerRequestNo === REQ && doc.customerInquiryNo === INQ, "两个单号存成接收单自己的字段（去掉首尾空格）");
  assert(meta.customerRequestNo.how === "typed" && meta.customerInquiryNo.how === "read" && meta.customerInquiryNo.by === md.name && !!meta.customerInquiryNo.at, "记下每个单号是手填的还是识别的，谁、什么时间");
  const evs = await prisma.assetEvent.findMany({ where: { sourceDocNo: er, type: "RECEIVED_WORKSHOP" }, include: { asset: true } });
  const p = (code: string) => (evs.find((e) => e.asset.code === code)!.payload ?? {}) as { customerPartNo?: string; customerPartNoHow?: { how: string } };
  assert(p(a1.code).customerPartNo === PN1 && p(a1.code).customerPartNoHow?.how === "typed" && p(a2.code).customerPartNo === PN2 && p(a2.code).customerPartNoHow?.how === "read", "料号记在每台设备自己的进厂记录上，各记手填还是识别");
  assert(evs.every((e) => e.asset.customerPartNo === (e.asset.code === a1.code ? PN1 : PN2)), "料号写回设备档案：下次进门自动带出");
  const papers = inquiryPapers(evs.map((e) => ({ sourceDocNo: e.sourceDocNo, attachments: e.attachments })));
  assert(papers.length === 1 && papers[0].name === "customer-inquiry.jpg" && papers[0].by === md.name && !!papers[0].at && papers[0].erNo === er, "询价文件随接收单存档：一份只列一次，记有上传人和时间；送货单不算询价文件");

  console.log("搜索用的查询");
  const like = (q: string) => ({ contains: q, mode: "insensitive" as const });
  assert((await prisma.document.findMany({ where: { type: "ER", OR: [{ customerRequestNo: like(REQ.toLowerCase().slice(0, 9)) }, { customerInquiryNo: like(REQ.toLowerCase().slice(0, 9)) }] } })).some((d) => d.no === er), "按申请单号的一段（不分大小写）找到这张接收单");
  assert((await prisma.document.findMany({ where: { type: "ER", OR: [{ customerRequestNo: like(INQ) }, { customerInquiryNo: like(INQ) }] } })).some((d) => d.no === er), "按询价单号找到这张接收单");
  assert((await prisma.asset.findMany({ where: { customerPartNo: like(PN1.toLowerCase()) } })).some((x) => x.code === a1.code), "按料号找到设备");

  console.log("业务单和给客户的单据");
  const order = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: customer.id, mode: "REPAIR", assetCodes: [a1.code], reportedSymptom: "转不动" });
  const refs = await orderCustomerRefs(order.id);
  assert(refs.requestNos[0] === REQ && refs.inquiryNos[0] === INQ && refs.partNo[a1.code] === PN1 && !refs.partNo[a2.code], "业务单带出接收单的两个单号和自己那台的料号（不带别的设备的）");
  assert((await prisma.serviceOrder.findMany({ where: { assets: { some: { asset: { customerPartNo: like(PN1) } } } } })).some((o) => o.no === order.no), "按料号找到业务单");
  const erPrint = await buildFields(er);
  assert(String(erPrint.values.CUSTOMER_REF).includes(`Request No. ${REQ}`) && String(erPrint.values.CUSTOMER_REF).includes(`Inquiry No. ${INQ}`), "接收单打印件上印两个单号");
  const plain = await receiveEquipment({ actorCode: md.code, items: [{ assetCode: (await onboardAsset({ createdByEmployeeCode: md.code, type: "PLC", serialNumber: `REF${stamp}-3`, customerId: customer.id })).code }] });
  assert(!String((await buildFields(plain.sourceDocNo!)).values.CUSTOMER_REF).includes("No."), "没填的不印，不留空行");

  console.log("供应商看不到");
  const o2 = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: customer.id, mode: "PARTNER_REPAIR", assetCodes: [a2.code], reportedSymptom: "轴承异响", partnerReason: "MOTOR" });
  const partner = await prisma.supplier.findFirst({ where: { isPartner: true, active: true } }) ?? await prisma.supplier.create({ data: { name: `Probe Rewind ${stamp} Co., Ltd.`, isPartner: true, capabilities: ["MOTOR"], countryCode: "TH" } });
  const pr = await createSubcontractInquiry({ no: o2.no, actorCode: md.code, supplierId: partner.id });
  const sent = JSON.stringify(await prisma.purchaseInquiry.findUniqueOrThrow({ where: { no: pr.no } }));
  assert(![REQ, INQ, PN1, PN2, "customer-inquiry"].some((x) => sent.includes(x)), "给合作伙伴的询价单里没有客户的单号、料号，也没有询价文件");

  console.log("改正");
  await saveErRefs({ docNo: er, actorId: md.id, actorName: md.name, customerRequestNo: REQ, customerInquiryNo: INQ, partNos: { [a1.code]: "", [a2.code]: PN2 } });
  assert(((await prisma.assetEvent.findFirstOrThrow({ where: { sourceDocNo: er, assetId: a1.id } })).payload as { customerPartNo?: string | null }).customerPartNo == null && (await prisma.asset.findUniqueOrThrow({ where: { id: a1.id } })).customerPartNo === PN1, "接收单上清空料号：这张单上没有了，设备档案里的不被抹掉");
  await setCustomerPartNo({ assetCode: a1.code, actorCode: md.code, customerPartNo: `${PN1}-B` });
  assert((await prisma.asset.findUniqueOrThrow({ where: { id: a1.id } })).customerPartNo === `${PN1}-B` && (await prisma.auditLog.count({ where: { action: "ASSET_PART_NO", target: a1.code } })) === 1, "在设备档案上直接改料号，留痕");
  assert((await prisma.auditLog.count({ where: { action: "ER_REFS", target: er } })) === 2, "接收单上的每次改动留痕");
  console.log("ER-REFS PROBE PASSED");
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
