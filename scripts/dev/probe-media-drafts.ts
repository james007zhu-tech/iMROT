/**
 * 2026-12-03 的五条 against a real database: each machine's own intake photos (ERTH) and nothing else go out with it to
 * the repair partner, one to one; the partner reads exactly those files; the drafts box keeps a person's unsaved forms.
 *   BUSINESS_CLOSURE=on PROBE_DAYS_AHEAD=<n> npx tsx scripts/dev/probe-media-drafts.ts
 */
import { prisma } from "../../src/lib/db";
import { allocateNumber } from "../../src/lib/numbering-db";
import { mediaOf } from "../../src/lib/media";
import { onboardAsset } from "../../src/server/alm";
import { amendReceiving } from "../../src/server/amend";
import { draftBox, draftCount, dropFormDraft, formDraftsOn, saveFormDraft } from "../../src/server/drafts";
import { partnerInquiry, partnerMayRead } from "../../src/server/partner-portal";
import { intakeMediaOf, receiveEquipment } from "../../src/server/slm-docs";
import { createServiceOrder } from "../../src/server/slm";
import { createSubcontractInquiry, handOverToPartner, type Handover } from "../../src/server/srm";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`MEDIA-DRAFTS FAIL: ${m}`); console.log("  ok  " + m); };
const refused = async (run: () => Promise<unknown>) => { try { await run(); return ""; } catch (e) { return (e as Error).message.split(":")[0]; } };

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true }, orderBy: { code: "asc" } });
  const eng = await prisma.employee.findFirstOrThrow({ where: { role: "ENGINEER", active: true, extraRoles: { isEmpty: true } } });
  const stamp = Date.now().toString().slice(-7);
  const sup = (n: string) => prisma.$transaction(async (tx) => tx.supplier.create({ data: { code: await allocateNumber(tx, { prefix: "S", createdByEmployeeCode: md.code, entityId: md.entityId }), name: `Probe Media ${n} ${stamp} Co., Ltd.`, isPartner: true, capabilities: ["MOTOR"], countryCode: "TH" } }));
  const [a, b] = [await sup("A"), await sup("B")];
  const cust = await prisma.$transaction(async (tx) => tx.customer.create({ data: { code: await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: md.entityId }), entityId: md.entityId, name: `Probe Media Customer ${stamp} Co., Ltd.`, branchCode: "00000", paymentTermDays: 30 } }));
  const url = (n: string) => `/api/uploads/probe-${stamp}-${n}`;

  console.log("接收单：每台设备自己的照片");
  const [m1, m2, m3] = [await onboardAsset({ createdByEmployeeCode: md.code, type: "MOTOR", serialNumber: `MD${stamp}-1`, customerId: cust.id }), await onboardAsset({ createdByEmployeeCode: md.code, type: "MOTOR", serialNumber: `MD${stamp}-2`, customerId: cust.id }), await onboardAsset({ createdByEmployeeCode: md.code, type: "MOTOR", serialNumber: `MD${stamp}-3`, customerId: cust.id })];
  const ev = await receiveEquipment({ actorCode: md.code, sender: "Somchai", attachments: [{ name: "customer-slip.jpg", url: url("slip.jpg"), kind: "DELIVERY_SLIP" }], items: [
    { assetCode: m1.code, fault: "不转", attachments: [{ name: "a.jpg", url: url("m1-a.jpg") }, { name: "run.mp4", url: url("m1-run.mp4") }, { name: "sheet.pdf", url: url("m1-sheet.pdf") }] },
    { assetCode: m2.code, fault: "异响", attachments: [{ name: "b.jpg", url: url("m2-b.jpg") }] },
    { assetCode: m3.code, fault: "过热" }] });
  const erNo = ev.sourceDocNo!;
  const o = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: cust.id, mode: "PARTNER_REPAIR", assetCodes: [m1.code, m2.code, m3.code], reportedSymptom: "不转", partnerReason: "MOTOR" });
  const media = await intakeMediaOf(prisma, [m1.id, m2.id, m3.id], o.id);
  const urls = (id: string) => (media.get(id)?.files ?? []).map((f) => f.url).join();
  assert(urls(m1.id) === [url("m1-a.jpg"), url("m1-run.mp4")].join() && urls(m2.id) === url("m2-b.jpg") && media.get(m1.id)?.erNo === erNo, "每台只带自己的照片和视频：1 号两个，2 号一个；PDF 不算照片");
  assert(urls(m3.id) === "" && ![...media.values()].some((x) => x.files.some((f) => f.url.includes("slip"))), "3 号没拍；整张单的客户送货单不算任何一台的照片");
  await amendReceiving({ no: erNo, actorCode: md.code, items: [{ assetCode: m2.code, fault: "异响", attachments: [{ name: "b2.jpg", url: url("m2-b2.jpg") }] }] });
  const media2 = await intakeMediaOf(prisma, [m1.id, m2.id], o.id);
  assert((media2.get(m2.id)?.files ?? []).length === 2 && (media2.get(m1.id)?.files ?? []).length === 2, "接收单开出后给 2 号补一张：只加到 2 号名下，1 号不变");

  console.log("合作维修：带着接收时的照片出去，一一对应");
  const inq = await createSubcontractInquiry({ no: o.no, actorCode: md.code, supplierId: a.id });
  const loginA = await prisma.supplierLogin.create({ data: { supplierId: a.id, name: "Khun A", login: `${a.code}-9${stamp.slice(-3)}`, passwordHash: "x" } });
  const meA = { id: loginA.id, login: loginA.login, name: loginA.name, supplierId: a.id };
  const before = (await partnerInquiry(meA, inq.no))!;
  assert(before.photos[m1.code].length === 2 && before.photos[m2.code].length === 2 && before.photos[m3.code].length === 0, "询价单先开、还没交接：合作方已经按台看到接收时的照片");
  assert((await refused(() => handOverToPartner({ no: o.no, actorCode: md.code, supplierId: a.id, deliveredBy: "Art", receivedBy: "Khun A", at: new Date(), place: "DCiT workshop", items: [m1, m2, m3].map((m) => ({ assetCode: m.code, photos: [] })) }))) === "HANDOVER_NEEDS_PHOTO", "3 号接收时没照片、交接时也不拍：不能交出去");
  await handOverToPartner({ no: o.no, actorCode: md.code, supplierId: a.id, deliveredBy: "Art", receivedBy: "Khun A", at: new Date(), place: "DCiT workshop", items: [{ assetCode: m1.code, photos: [] }, { assetCode: m2.code, photos: [] }, { assetCode: m3.code, photos: [{ name: "now.jpg", url: url("m3-now.jpg") }] }] });
  const h = (await prisma.purchaseInquiry.findUniqueOrThrow({ where: { id: inq.id } })).handover as unknown as Handover;
  const ph = (code: string) => h.items.find((i) => i.assetCode === code)!.photos.map((p) => p.url).join();
  assert(ph(m1.code) === [url("m1-a.jpg"), url("m1-run.mp4")].join() && ph(m2.code) === [url("m2-b.jpg"), url("m2-b2.jpg")].join() && ph(m3.code) === url("m3-now.jpg"), "交接时不用再拍：1、2 号自动带上各自接收时的照片；3 号带交接时拍的");
  assert(!JSON.stringify(h).includes("slip") && !JSON.stringify(h).includes("sheet.pdf"), "客户的送货单、PDF 不随设备出去");
  const name = (u: string) => u.split("/").pop()!;
  assert((await partnerMayRead(meA, name(url("m1-a.jpg")))) && (await partnerMayRead(meA, name(url("m3-now.jpg")))) && !(await partnerMayRead(meA, name(url("slip.jpg")))) && !(await partnerMayRead(meA, name(url("m1-sheet.pdf")))), "合作方能看自己询价单上设备的照片；送货单和别的文件看不了");
  assert(!(await partnerMayRead({ supplierId: b.id }, name(url("m1-a.jpg")))), "另一家合作方看不了");
  const all = JSON.stringify(await partnerInquiry(meA, inq.no));
  assert(!all.includes("Probe Media Customer") && !all.includes(cust.code) && !all.includes(erNo), "给合作方的内容里仍然没有客户名、客户编号和接收单号");

  console.log("附件框交来的文件");
  assert(mediaOf(JSON.stringify([{ name: "ok.jpg", url: "/api/uploads/m-1-abcd.jpg" }, { name: "evil", url: "https://example.com/x.jpg" }, { name: "up", url: "/api/uploads/../secret" }])).length === 1 && mediaOf("not json").length === 0, "只收系统自己存的文件地址，外面的地址和乱写的不收");

  console.log("草稿箱");
  const key = `dcit-draft:/receiving/new:probe-${stamp}`;
  const n0 = await draftCount(md);
  await saveFormDraft(md.id, { key, path: "/receiving/new?asset=X", title: "设备接收", values: { sender: "Somchai", password: "nope", ok: true, n: 3 } });
  await saveFormDraft(md.id, { key, path: "/receiving/new?asset=X", title: "设备接收", values: { sender: "Somchai 2" } });
  const box = await draftBox(md), mine = box.forms.find((f) => f.key === key)!;
  assert((await draftCount(md)) === n0 + 1 && mine.href === "/receiving/new?asset=X" && mine.title === "设备接收", "填了一半的表单进草稿箱：同一张表只有一条，点回原来的页面");
  const back = await formDraftsOn(md.id, "/receiving/new");
  assert(back.length >= 1 && (back.find((d) => d.key === key)!.values as Record<string, unknown>).sender === "Somchai 2" && !("password" in (back.find((d) => d.key === key)!.values as object)), "换一台设备打开这一页能拿回内容；密码之类不存");
  assert((await formDraftsOn(eng.id, "/receiving/new")).every((d) => d.key !== key) && (await draftBox(eng)).forms.every((f) => f.key !== key), "别人看不到我的草稿");
  assert((await refused(() => saveFormDraft(md.id, { key: "something-else", path: "/x", values: {} }))) === "DRAFT_BAD" && (await refused(() => saveFormDraft(md.id, { key, path: "https://evil", values: {} }))) === "DRAFT_BAD", "乱写的键和外面的地址不收");
  await dropFormDraft(eng.id, key);
  assert((await draftCount(md)) === n0 + 1, "别人丢不掉我的草稿");
  await dropFormDraft(md.id, key);
  assert((await draftCount(md)) === n0, "保存成功或自己丢掉后，草稿没了");
  console.log("MEDIA-DRAFTS PROBE OK");
}
main().catch((e) => { console.error(e.message ?? e); process.exit(1); }).finally(() => prisma.$disconnect());
