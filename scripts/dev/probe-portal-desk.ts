/**
 * 客户门户: 自助注册 and 报修 by nameplate (朱总 2026-12-02) against a real database, without the model (the reading of
 * company papers and nameplates is the intake's own and has its test set): what is filed at once and what waits for a
 * colleague, that nobody gets into a customer on file by its papers, and a repair from request to receiving note.
 * Invented companies and machines only.   npx tsx scripts/dev/probe-portal-desk.ts
 */
import { prisma } from "../../src/lib/db";
import { thaiTaxIdFrom } from "../../src/lib/supplier";
import { hashPassword, verifyPassword } from "../../src/lib/password";
import { answerRequest, cancelRequest, closeRequest, confirmSignup, decideSignup, deskOpen, linkMachine, myRequest, myRequests, receiveRequest, reviewSelfRegistered, sendFiles, setPickup, startRepairRequest, startSignup, submitRepairRequest, type ReqMachine } from "../../src/server/portal-desk";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`PORTAL-DESK FAIL: ${m}`); console.log("  ok  " + m); };
const refused = async (run: () => Promise<unknown>) => { try { await run(); return ""; } catch (e) { return (e as Error).message.split(":")[0]; } };
const file = (name: string, kind?: "DBD" | "PP20" | "BANK") => ({ name, url: `/api/uploads/probe-${name}`, mediaType: "image/png", bytes: Buffer.from("x"), ...(kind ? { kind } : {}) });

async function main() {
  delete process.env.ANTHROPIC_API_KEY; // the probe never calls the model
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true }, orderBy: { code: "asc" } });
  const sales = await prisma.employee.findFirstOrThrow({ where: { role: "SALES", active: true, extraRoles: { isEmpty: true } } });
  const eng = await prisma.employee.findFirstOrThrow({ where: { role: "ENGINEER", active: true, extraRoles: { isEmpty: true } } });
  const fin = await prisma.employee.findFirstOrThrow({ where: { role: "FINANCE", active: true, extraRoles: { isEmpty: true } } });
  const stamp = Date.now().toString().slice(-7), tax = thaiTaxIdFrom(`01056${stamp}`), mail = (n: string) => `${n}${stamp}@example.com`;
  const sign = (n: string, files = [file("dbd.png", "DBD"), file("pp20.png", "PP20"), file("bank.png", "BANK")]) => startSignup({ files: files as never, contactName: `Probe ${n}`, phone: "081-000-0000", email: mail(n), password: "kiln-Blue-42", locale: "th" });

  console.log("注册");
  assert((await refused(() => startSignup({ files: [file("bank.png", "BANK")] as never, contactName: "X", email: mail("x"), password: "kiln-Blue-42" }))) === "SIGNUP_PAPER_MISSING" && (await refused(() => startSignup({ files: [file("d.png", "DBD")] as never, contactName: "X", email: "not-mail", password: "kiln-Blue-42" }))) === "EMAIL_BAD" && (await refused(() => startSignup({ files: [file("d.png", "DBD")] as never, contactName: "X", email: mail("x"), password: "short" }))) === "PW_SHORT", "没有公司文件、邮箱不对、密码太短：拒绝");
  const a = await sign("a");
  // the papers were read (what the model would have returned), the person confirms what was read
  const company = { name: `Probe Register ${stamp} Co., Ltd.`, nameLocal: `บริษัท โพรบ ${stamp} จำกัด`, taxId: tax, branchCode: "00000", address: "99 Sample Rd, Rayong" };
  await prisma.portalSignup.update({ where: { token: a.token }, data: { reading: company, company } });
  assert((await refused(() => confirmSignup(a.token, { ...company, taxId: "0105556000001" }))) === "TAX_ID_NOT_THAI", "税号校验位不对：拒绝");
  const before = await prisma.customer.count();
  const done = await confirmSignup(a.token, company);
  const c = await prisma.customer.findUniqueOrThrow({ where: { code: done.customerCode! }, include: { contacts: true } });
  assert(done.status === "DONE" && c.code.startsWith("C") && c.taxId === tax && c.selfRegisteredAt && !c.reviewedAt && (c.files as object[]).length === 3 && (await prisma.customer.count()) === before + 1, `新公司、税号和文件一致：当场建档 ${c.code}，三份文件挂在客户档案上，标记为待核对`);
  assert(c.contacts.length === 1 && c.contacts[0].portalLogin === mail("a") && verifyPassword("kiln-Blue-42", c.contacts[0].portalPasswordHash), "登录账号 = 邮箱 + 自己设的密码");
  assert((await refused(() => confirmSignup(a.token, company))) === "SIGNUP_GONE" && (await refused(() => sign("a"))) === "SIGNUP_EMAIL_TAKEN", "同一条注册不能确认两次；同一个邮箱不能再注册");

  console.log("已有档案的公司不能凭文件进来");
  const b = await sign("b");
  await prisma.portalSignup.update({ where: { token: b.token }, data: { reading: company, company } });
  const pend = await confirmSignup(b.token, company);
  assert(pend.status === "PENDING" && (await prisma.contact.count({ where: { portalLogin: mail("b") } })) === 0 && (await prisma.customer.count()) === before + 1, "第二个人拿同一家公司的文件注册：不建档、不开账号，等同事核对");
  const cc = await sign("c");
  const pend2 = await confirmSignup(cc.token, { name: `Probe Unread ${stamp} Ltd`, taxId: thaiTaxIdFrom(`01057${stamp}`) });
  const d2 = await sign("d");
  await prisma.portalSignup.update({ where: { token: d2.token }, data: { reading: { taxId: thaiTaxIdFrom(`01058${stamp}`) } } });
  const pend3 = await confirmSignup(d2.token, { name: `Probe Differs ${stamp} Ltd`, taxId: thaiTaxIdFrom(`01059${stamp}`) });
  const rows = await prisma.portalSignup.findMany({ where: { email: { in: [mail("b"), mail("c"), mail("d")] } }, orderBy: { email: "asc" } });
  assert(pend2.status === "PENDING" && pend3.status === "PENDING" && rows.map((r) => r.note).join() === "ON_FILE,NOT_READ,TAX_ID_DIFFERS", "文件没读出来、填的税号和文件不一致：也等同事核对，并写明原因");
  assert((await deskOpen(sales)).signups.filter((s) => rows.some((r) => r.id === s.id)).length === 3 && (await deskOpen(eng)).signups.length === 0 && (await deskOpen(sales)).newCustomers.some((x) => x.code === c.code), "销售的门户申请里有这三条注册和那家待核对的新客户；工程师看不到注册");
  assert((await refused(() => decideSignup({ id: rows[0].id, actorCode: eng.code, approve: true }))) === "NO_PERMISSION" && (await refused(() => decideSignup({ id: rows[1].id, actorCode: sales.code, approve: false }))) === "REASON_REQUIRED", "工程师不能批；不通过必须写原因");
  const joined = await decideSignup({ id: rows[0].id, actorCode: sales.code, approve: true });
  const fresh = await decideSignup({ id: rows[1].id, actorCode: sales.code, approve: true });
  await decideSignup({ id: rows[2].id, actorCode: md.code, approve: false, note: "税号对不上" });
  const c2 = await prisma.customer.findUniqueOrThrow({ where: { code: fresh.customerCode! } });
  assert(joined.customerCode === c.code && (await prisma.contact.count({ where: { customerId: c.id } })) === 2 && c2.salesId === sales.id && c2.reviewedAt && (await prisma.contact.count({ where: { portalLogin: mail("d") } })) === 0, "批准：已有档案的加一位联系人；没档案的由批准的销售建档并成为负责销售；不通过的什么都不建");
  await reviewSelfRegistered({ customerCode: c.code, actorCode: sales.code });
  assert((await prisma.customer.findUniqueOrThrow({ where: { id: c.id } })).salesId === sales.id && !(await deskOpen(sales)).newCustomers.some((x) => x.code === c.code), "销售点「已核对」：成为这家客户的负责销售，不再提醒");

  console.log("报修");
  const k = await prisma.contact.findFirstOrThrow({ where: { portalLogin: mail("a") } });
  const me = { id: k.id, customerId: c.id, customerIds: [c.id] };
  const otherMe = { id: (await prisma.contact.findFirstOrThrow({ where: { portalLogin: mail("c") } })).id, customerId: c2.id, customerIds: [c2.id] };
  assert((await refused(() => startRepairRequest(me, { files: [], pickup: {} }))) === "REQUEST_NO_MACHINE", "一张铭牌也没有：拒绝");
  const id = await startRepairRequest(me, { files: [file("plate1.png"), file("plate2.png")], note: "E.OC1 无法启动", pickup: { place: "99 Sample Rd", wish: "明天上午", who: "Probe a", phone: "081-000-0000" } });
  const draft = await myRequest(me, id);
  assert(draft?.status === "DRAFT" && (draft.machines as unknown as ReqMachine[]).every((m) => m.state === "noSerial" && m.doubt) && (await myRequests(me)).length === 0 && (await deskOpen(sales)).requests.every((r) => r.id !== id), "铭牌没读出来：两台都标「取件时建档」，申请是草稿，DCiT 这边还看不到");
  assert((await myRequest(otherMe, id)) === null, "别家客户打不开这张申请");
  const sn1 = `PRB${stamp}A`, sn2 = `PRB${stamp}B`;
  const sent = await submitRepairRequest(me, id, [{ line: 1, serial: sn1, brand: "Mitsubishi", model: "FR-A840-00170" }, { line: 2, serial: "" }]);
  const a1 = await prisma.asset.findFirstOrThrow({ where: { serialNumber: sn1 } });
  assert(sent[0].state === "ours" && sent[0].assetCode === a1.code && a1.customerId === c.id && sent[1].state === "noSerial", `客户补上序列号的那台：提交时建档 ${a1.code}，归这家客户；没有序列号的那台留到取件时`);
  assert((await refused(() => submitRepairRequest(me, id, []))) === "REQUEST_GONE" && (await deskOpen(eng)).requests.some((r) => r.id === id) && (await deskOpen(fin)).requests.length === 0, "提交后不能再改；工程师和销售的门户申请里出现了，财务看不到");
  // a machine whose serial is on file under another customer is named "to be checked" and not moved
  const id2 = await startRepairRequest(otherMe, { files: [file("plate3.png")], note: "x", pickup: { place: "y" } });
  const m2 = await submitRepairRequest(otherMe, id2, [{ line: 1, serial: sn1 }]);
  assert(m2[0].state === "check" && !m2[0].assetCode && (await prisma.asset.findUniqueOrThrow({ where: { id: a1.id } })).customerId === c.id, "别家客户报了同一个序列号：标「需要核对」，不告诉他是谁的，档案不动");
  assert((await refused(() => linkMachine({ id: id2, actorCode: eng.code, line: 1, assetCode: a1.code }))) === "ASSET_OTHER_CUSTOMER", "同事也不能把别家客户的设备挂到这张申请上");

  console.log("取件到接收单");
  assert((await refused(() => setPickup({ id, actorCode: fin.code, when: "12-03 09:30" }))) === "NO_PERMISSION" && (await refused(() => setPickup({ id, actorCode: eng.code, when: " " }))) === "PICKUP_WHEN_REQUIRED", "财务不能安排取件；时间必填");
  await setPickup({ id, actorCode: eng.code, when: "12-03 09:30", by: "Fluke" });
  assert((await myRequest(me, id))?.status === "PICKUP_SET" && ((await myRequest(me, id))?.pickup as { when?: string; by?: string }).when === "12-03 09:30", "安排好取件，客户在门户上看到时间和谁来");
  assert((await refused(() => receiveRequest({ id, actorCode: eng.code }))) === "REQUEST_UNFILED_MACHINES", "还有一台没建档：不能出接收单");
  // at the door the engineer files the second machine (here: directly) and links it
  const a2 = await prisma.asset.create({ data: { code: `ATHP${stamp}`, entityId: a1.entityId, type: a1.type, serialNumber: sn2, customerId: c.id, status: a1.status, origin: a1.origin } });
  await linkMachine({ id, actorCode: eng.code, line: 2, assetCode: a2.code });
  const erNo = await receiveRequest({ id, actorCode: eng.code, sender: "Probe a", accessories: "操作面板 1 个" });
  const got = await myRequest(me, id);
  assert(/^ERTH/.test(erNo) && got?.status === "RECEIVED" && got.erNo === erNo && (await prisma.assetEvent.count({ where: { sourceDocNo: erNo } })) >= 2, `两台都有档案后出接收单 ${erNo}，客户看到「已取回」和单号`);
  assert((await refused(() => cancelRequest(me, id))) === "REQUEST_GONE", "取回之后客户不能撤回");

  console.log("文件");
  const fid = await sendFiles(me, { files: [file("po.pdf")], note: "订单，请尽快交货" });
  assert((await deskOpen(sales)).requests.some((r) => r.id === fid) && (await deskOpen(eng)).requests.every((r) => r.id !== fid), "询价 / 订单文件：到销售手里，工程师不看");
  assert((await refused(() => closeRequest({ id: id2, actorCode: sales.code }))) === "REASON_REQUIRED", "没取回设备就办结的报修必须写原因");
  await closeRequest({ id: fid, actorCode: sales.code, note: "已报价 QTTH…" });
  await cancelRequest(otherMe, id2);
  assert((await myRequest(me, fid))?.status === "CLOSED" && (await myRequest(otherMe, id2))?.status === "CANCELLED", "办结和撤回都留在客户的记录里");
  console.log("三个场景的入口（朱总 2026-12-02）");
  assert((await refused(() => sendFiles(me, { files: [file("po.pdf")], topic: "PO" }))) === "PO_NO_REQUIRED", "订单必须有订单号");
  // a second company handled by the same account, each with its order-number prefix
  const sister = await prisma.customer.create({ data: { code: `CTP${stamp}`, entityId: c.entityId, name: `Probe Sister ${stamp} Co., Ltd.`, portalWithId: c.id, poPrefixes: ["212"] } });
  await prisma.customer.update({ where: { id: c.id }, data: { poPrefixes: ["213"] } });
  const both = { ...me, customerIds: [c.id, sister.id] };
  const po = await prisma.portalRequest.findUniqueOrThrow({ where: { id: await sendFiles(both, { files: [file("po.pdf")], topic: "PO", refNo: " 2120004417 ", companyId: c.id }) } });
  assert(po.customerId === sister.id && po.refNo === "2120004417" && po.topic === "PO", "订单号 212 开头：记在泰鼎立那样的代办公司名下，不管下拉框选了谁；订单号原样保存");
  const rfq = await sendFiles(both, { files: [file("list.png")], topic: "rfq", note: "接触器 20 个" });
  assert((await prisma.portalRequest.findUniqueOrThrow({ where: { id: rfq } })).topic === "RFQ" && (await prisma.portalRequest.findUniqueOrThrow({ where: { id: await sendFiles(both, { files: [file("x.png")], topic: "whatever" }) } })).topic === "OTHER", "物料询价记为询价；不认识的类别记为其他");
  assert((await refused(() => answerRequest({ id: rfq, actorCode: sales.code }))) === "ANSWER_EMPTY" && (await refused(() => answerRequest({ id: rfq, actorCode: fin.code, reply: "x" }))) === "NO_PERMISSION" && (await refused(() => answerRequest({ id: rfq, actorCode: sales.code, orderNo: "NOSUCH1" }))) === "ORDER_UNKNOWN", "答复不能是空的；财务不能答复；不存在的业务单挂不上");
  const foreign = await prisma.serviceOrder.findFirst({ where: { customerId: { notIn: [c.id, sister.id] } }, select: { no: true, customerId: true } });
  if (foreign) {
    assert((await refused(() => answerRequest({ id: rfq, actorCode: sales.code, orderNo: foreign.no }))) === "ORDER_OTHER_CUSTOMER", "别家客户的业务单挂不上");
    const k = (await prisma.contact.findFirst({ where: { customerId: foreign.customerId } })) ?? (await prisma.contact.create({ data: { customerId: foreign.customerId, name: `Probe ${stamp}` } }));
    const theirs = await prisma.portalRequest.create({ data: { customerId: foreign.customerId, contactId: k.id, kind: "FILES", topic: "RFQ", status: "NEW" } });
    await answerRequest({ id: theirs.id, actorCode: sales.code, orderNo: foreign.no.toLowerCase() });
    const t2 = await prisma.portalRequest.findUniqueOrThrow({ where: { id: theirs.id } });
    assert(t2.orderNo === foreign.no && t2.status === "IN_HAND", "自己客户的业务单挂得上，客户从申请跟到这张单");
    await prisma.portalRequest.delete({ where: { id: theirs.id } });
  }
  await answerRequest({ id: rfq, actorCode: sales.code, reply: "已收到，明天上午回报价" });
  const r3 = await myRequest(both, rfq);
  assert(r3?.status === "IN_HAND" && r3.reply === "已收到，明天上午回报价" && (await deskOpen(sales)).requests.some((r) => r.id === rfq), "答复后客户立刻看到「我们在办」和我们的话；申请留在门户申请页直到办结");
  assert((await refused(() => cancelRequest(both, rfq))) === "REQUEST_GONE", "我们答复之后客户不能撤回");
  await closeRequest({ id: rfq, actorCode: sales.code, note: "报价已发" });
  console.log(`PORTAL-DESK PASSED — ${c.code} · ${a1.code} · ${erNo}`);
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
