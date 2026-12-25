/**
 * 文件带签名和章导出 (朱总 2026-12-12) against a real database, with invented signatures and an invented stamp.
 * Who may record what; when a paper may be sealed (margin floor / MD approval / approved PO; never an invoice); that a
 * sealed version is kept and handed out again byte for byte; that changed content makes the next version; the
 * verification page's facts; withdrawal.
 *   BUSINESS_CLOSURE=on npx tsx scripts/dev/probe-seal.ts     (needs LibreOffice for the PDF steps)
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { prisma } from "../../src/lib/db";
import { allocateNumber } from "../../src/lib/numbering-db";
import { pngSize, sealDocx, signatureCells } from "../../src/lib/docx/seal";
import { readZip } from "../../src/lib/docx/zip";
import { companyStamp, ownSignature, revokeSeal, sealState, sealedPdf, setCompanyStamp, setOwnSignature, verifySeal } from "../../src/server/seal";
import { createServiceOrder } from "../../src/server/slm";
import { pdfAvailable } from "../../src/server/office";
import { issueTaxInvoice, setQuoteLines } from "./_probe";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`SEAL FAIL: ${m}`); console.log("  ok  " + m); };
const refused = async (f: () => Promise<unknown>, re: RegExp, m: string) => { try { await f(); } catch (e) { assert(re.test((e as Error).message), `${m} (${(e as Error).message.slice(0, 60)})`); return; } throw new Error(`SEAL FAIL: ${m} — was not refused`); };
const ART = process.env.SEAL_ART ?? "/tmp/sealart"; // invented pictures: scripts/dev/make-seal-art.py

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true }, orderBy: { code: "asc" } });
  const entity = await prisma.legalEntity.findUniqueOrThrow({ where: { id: md.entityId } });
  const stamp = Date.now().toString().slice(-6);
  const sales = await prisma.employee.create({ data: { code: `ETH99${stamp.slice(-5)}`, entityId: md.entityId, name: `Probe Seller ${stamp}`, email: `seller${stamp}@example.test`, role: "SALES", passwordHash: "x" } });
  const sig1 = readFileSync(`${ART}/sig1.png`), sig2 = readFileSync(`${ART}/sig2.png`), stampPng = readFileSync(`${ART}/stamp.png`);
  await prisma.employee.update({ where: { id: md.id }, data: { signatureFile: null } });
  await prisma.legalEntity.update({ where: { id: entity.id }, data: { stampFile: null } });

  console.log("1. 模板里的签字栏");
  for (const f of ["30_Sales_Quotation.docx", "04_Repair_Service_Proposal.docx", "06_Order_Confirmation.docx", "31_Sales_Order_Confirmation.docx", "19_Delivery_Note.docx", "25_Purchase_Order.docx"]) {
    const tpl = readFileSync(`templates/word/${f}`);
    const cells = signatureCells(readZip(tpl).find((e) => e.name === "word/document.xml")!.data.toString("utf8"));
    const wantAuth = !f.startsWith("19");
    assert(cells.length >= 2 && cells.some((c) => c.authorised) === wantAuth, `${f}：找到 ${cells.length} 个签字栏${wantAuth ? "，其中有授权签字栏" : "（送货单没有授权签字栏，章跟制单人）"}`);
    const out = readZip(sealDocx(tpl, { preparer: { png: sig1, ...pngSize(sig1)! }, authoriser: { png: sig2, ...pngSize(sig2)! }, stamp: { png: stampPng, ...pngSize(stampPng)! } }));
    const xml = out.find((e) => e.name === "word/document.xml")!.data.toString("utf8");
    assert(out.some((e) => e.name === "word/media/seal_prep.png") && out.some((e) => e.name === "word/media/seal_stamp.png") && out.some((e) => e.name === "word/media/seal_auth.png") === wantAuth && xml.split("<wp:anchor").length - 1 === (wantAuth ? 3 : 2), `${f}：签名和章放进去了，位置数对`);
  }

  console.log("2. 谁能录什么");
  await refused(() => setOwnSignature(sales.code, Buffer.from("not a picture")), /SEAL_IMAGE_NOT_PNG/, "不是图片的东西录不进去");
  await refused(() => setCompanyStamp(sales.code, stampPng), /NO_PERMISSION/, "销售不能上传公司章");
  await refused(() => companyStamp(sales.code), /NO_PERMISSION/, "销售看不到公司章的原图");
  assert((await ownSignature(sales.code)) === null, "没录过签名的人，取出来是空的");

  console.log("3. 什么时候能带签章");
  const c = await prisma.$transaction(async (tx) => tx.customer.create({ data: { code: await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: entity.id }), entityId: entity.id, name: `Probe Seal ${stamp} Co., Ltd.`, taxId: `01055${Date.now().toString().slice(-8)}`, branchCode: "00000", paymentTermDays: 30 } }));
  const part = await prisma.part.create({ data: { binLocation: "T-01", sku: `PS-${stamp}`, vendorPartNo: `PS-${stamp}`, name: "Sample drive", nameLocal: "ไดรฟ์ตัวอย่าง", lastCost: 1000 } });
  const o = await createServiceOrder({ createdByEmployeeCode: sales.code, customerId: c.id, mode: "DOMESTIC_TRADE", replacesEquipment: false, requestLines: [{ sku: part.sku, qty: 1, unit: "pcs" }] });
  const qt = await prisma.document.findFirstOrThrow({ where: { serviceOrderId: o.id, type: "QT" } });
  assert((await sealState(o.no)).ok === false && ((await sealState(o.no)) as { reason: string }).reason === "SEAL_NO_LINES", "还没有报价行：不能带签章");
  const line = (price: number) => [{ partSku: part.sku, description: "Sample drive", descriptionLocal: "ไดรฟ์ตัวอย่าง", qty: 1, unit: "pcs", unitPrice: price, unitCost: 1000 }];
  await setQuoteLines({ serviceOrderNo: o.no, actorCode: sales.code, lines: line(1100) });
  let st = await sealState(o.no);
  assert(!st.ok && st.reason === "SEAL_WAITS_MARGIN", "毛利 9%，没达标：等朱总批准，不带签章");
  await setQuoteLines({ serviceOrderNo: o.no, actorCode: sales.code, lines: line(1500) });
  st = await sealState(o.no);
  assert(!st.ok && st.reason === "SEAL_NO_STAMP", "毛利达标了，但公司章还没上传：不能带");
  await setCompanyStamp(md.code, stampPng);
  assert((await companyStamp(md.code))?.equals(stampPng), "朱总上传公司章，自己看得到");
  st = await sealState(o.no);
  assert(!st.ok && st.reason === "SEAL_NO_SIGNATURE" && st.who === sales.name, "制单人还没录签名：说出是谁");
  await setOwnSignature(sales.code, sig1);
  st = await sealState(o.no);
  assert(!st.ok && st.reason === "SEAL_NO_MD_SIGNATURE", "朱总的签名还没录：不能带授权签字");
  await setOwnSignature(md.code, sig2);
  st = await sealState(o.no);
  assert(st.ok && st.basis === "MARGIN_OK" && st.preparer.code === sales.code && st.authoriser?.code === md.code && qt.createdById === sales.id, "都齐了、毛利达标：自动带——制单人是销售自己，授权签字是朱总");
  assert((await sealState(o.no, "31")).ok, "同一张业务单的订单确认书也能带");
  assert(((await sealState(o.no, "12")) as { reason: string }).reason === "SEAL_NOT_THIS_PAPER", "第 1 步之外的文件（完工单）暂时不带");

  if (!(await pdfAvailable())) { console.log("  (no LibreOffice here: PDF steps skipped)"); console.log("SEAL PROBE OK (without PDF)"); return; }
  console.log("4. 定稿、指纹、验真码");
  const a = await sealedPdf(o.no, sales.code);
  assert(a.made && a.rev === 1 && a.pdf.subarray(0, 4).toString() === "%PDF" && /^[A-Z2-9]{12}$/.test(a.code), `第一次导出：生成第 1 版，验真码 ${a.code}`);
  const b = await sealedPdf(o.no, md.code);
  assert(!b.made && b.code === a.code && b.pdf.equals(a.pdf), "换一个人再导出：拿到的是同一份文件，一个字节不差，没有生成新版");
  let v = (await verifySeal(a.code))!;
  assert(v.state === "VALID" && v.no === o.no && v.total === "1,605.00" && v.currency === "THB" && v.preparedBy === sales.name && v.authorisedBy === md.name && v.sha256 === createHash("sha256").update(a.pdf).digest("hex"), "验真页：有效、单号、含税总额 1,605.00、谁签的、指纹和文件一致");
  assert(!JSON.stringify(v).includes("Probe Seal") && !JSON.stringify(v).includes("Sample drive"), "验真页不带客户名称，也不带文件内容");
  assert((await verifySeal("AAAAAAAAAAAA")) === null && (await verifySeal("../etc")) === null, "不存在的验真码：查无此码");
  await setQuoteLines({ serviceOrderNo: o.no, actorCode: sales.code, lines: line(1600) });
  const c2 = await sealedPdf(o.no, sales.code);
  assert(c2.made && c2.rev === 2 && c2.code !== a.code, "报价改了价：再导出是第 2 版，新的验真码");
  assert((await verifySeal(a.code))!.state === "SUPERSEDED" && (await verifySeal(c2.code))!.state === "VALID", "第 1 版的验真页显示已被新版替代；第 2 版有效");

  console.log("5. 毛利不达标：朱总批准之后才带");
  await setQuoteLines({ serviceOrderNo: o.no, actorCode: sales.code, lines: line(1100) });
  await refused(() => sealedPdf(o.no, md.code), /SEAL_WAITS_MARGIN/, "毛利又掉到线下：朱总自己点导出也不带，要先批准毛利");
  await prisma.serviceOrder.update({ where: { id: o.id }, data: { marginApproval: "APPROVED", marginApprovedById: md.id } });
  const d = await sealedPdf(o.no, sales.code);
  assert(d.made && d.rev === 3 && (await prisma.docSeal.findUniqueOrThrow({ where: { code: d.code } })).basis === "MARGIN_APPROVED", "朱总批准了毛利：带上，记录里写明是批准后带的");

  console.log("6. 撤销；发票不带");
  await refused(() => revokeSeal({ code: d.code, actorCode: sales.code, reason: "wrong" }), /NO_PERMISSION/, "销售不能撤销");
  await refused(() => revokeSeal({ code: d.code, actorCode: md.code, reason: " " }), /SEAL_REVOKE_REASON/, "撤销要写原因");
  await revokeSeal({ code: d.code, actorCode: md.code, reason: "probe" });
  v = (await verifySeal(d.code))!;
  assert(v.state === "REVOKED" && (await prisma.docSeal.count({ where: { documentNo: o.no } })) === 3, "朱总撤销：验真页显示已撤销；三版记录都还在，没有删");
  const again = await sealedPdf(o.no, sales.code);
  assert(again.made && again.rev === 4, "撤销之后再导出：是新的一版，不会把撤销的那份再发出去");
  console.log("7. 询价单 PRTH：不用等批准，默认带签名和章；取消了的不带");
  {
    const part = await prisma.part.create({ data: { binLocation: "T-01", sku: `SEAL-RFQ-${Date.now().toString().slice(-6)}`, vendorPartNo: `RFQ-${Date.now().toString().slice(-6)}`, name: "Probe RFQ part", lastCost: 10 } });
    const { createInquiry } = await import("../../src/server/purchasing");
    const pr = await createInquiry({ actorCode: md.code, lines: [{ partSku: part.sku, description: part.name, qty: 2 }] } as never);
    const st = await sealState(pr.no);
    assert(st.ok && st.basis === "RFQ" && st.template === "24" && st.authoriser?.code === md.code && st.preparer.code === md.code, `询价单 ${pr.no}：制单人签名 + 授权签字 + 公司章，不等任何批准`);
    const p1 = await sealedPdf(pr.no, sales.code);
    const p2 = await sealedPdf(pr.no, md.code);
    assert(p1.made && p1.rev === 1 && !p2.made && p2.code === p1.code && p1.pdf.subarray(0, 4).toString() === "%PDF", "询价单签章版：第一次生成，之后每次是同一份");
    assert((await verifySeal(p1.code))!.kind === "Request for quotation", "验真页写明这是一张询价单");
    await prisma.purchaseInquiry.update({ where: { no: pr.no }, data: { status: "CANCELLED" } });
    assert(((await sealState(pr.no)) as { reason: string }).reason === "SEAL_VOID", "取消了的询价单不再带签章");
  }
  void issueTaxInvoice;
  const ti = await prisma.document.findFirst({ where: { type: "TI" } });
  if (ti) assert(((await sealState(ti.no)) as { reason: string }).reason === "SEAL_NOT_THIS_PAPER", `税务发票 ${ti.no} 不带签章`);
  const audits = await prisma.auditLog.count({ where: { action: { in: ["DOC_SEALED", "DOC_SEAL_REVOKED", "SIGNATURE_RECORDED", "COMPANY_STAMP_SET"] }, at: { gte: new Date(Date.now() - 600_000) } } });
  assert(audits >= 8, `每一步都记进了操作记录（${audits} 条）`);
  console.log("SEAL PROBE OK");
}
main().catch((e) => { console.error(e.message ?? e); process.exit(1); }).finally(() => prisma.$disconnect());
