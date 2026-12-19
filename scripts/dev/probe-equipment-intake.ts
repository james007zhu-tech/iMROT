/**
 * 设备进门 + 调度 (朱总 2026-11-30) against a real database: a batch of nameplates becomes files, an ERTH, the right
 * orders — one step leading to the next, each asked with its answer — and the dispatcher then knows where each order
 * stands. The readings are written by hand in the shape the intake passes on (the reading itself is measured on the
 * test set, scripts/dev/intake-read.mjs).
 *   npx tsx scripts/dev/probe-equipment-intake.ts
 */
import { prisma } from "../../src/lib/db";
import { allocateNumber } from "../../src/lib/numbering-db";
import { decideAction } from "../../src/server/ai-actions";
import { onboardAsset } from "../../src/server/alm";
import { correctSerial } from "../../src/server/asset-first";
import { batchProposal, receiveProposals, type Plate } from "../../src/server/equipment-intake";
import { ordersOfDocs } from "../../src/server/doc-orders";
import { flowBoard, forgetFlow, learnPlaybooks, playbooks, syncSteps, takeBackPlaybook } from "../../src/server/flow";
import type { Proposal } from "../../src/server/intake";
import { handOverToPartner } from "../../src/server/srm";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`EQUIPMENT FAIL: ${m}`); console.log("  ok  " + m); };
const has = (p: Proposal, code: string, level?: string) => p.checks.some((c) => c.code === code && (!level || c.level === level));
const press = (p: Proposal, label: string) => p.buttons.find((b) => b.label.startsWith(label) && b.id)?.id;

async function main() {
  const md = await prisma.employee.findUniqueOrThrow({ where: { code: "ECTH26001" } });
  const hr = await prisma.employee.findFirst({ where: { role: "HR", active: true } });
  const stamp = Date.now().toString().slice(-7);
  // 流程简化 第 2 步: the MD's table for this probe — motors to a motor partner; whatever was there is put back by main()'s caller
  const motorShop = await prisma.supplier.findFirst({ where: { isPartner: true, active: true, capabilities: { has: "MOTOR" } } }) ?? await prisma.supplier.create({ data: { name: `Probe Rewind ${stamp} Co., Ltd.`, isPartner: true, capabilities: ["MOTOR"], countryCode: "TH" } });
  await prisma.repairRoutingRule.upsert({ where: { assetType: "MOTOR" }, create: { assetType: "MOTOR", mode: "PARTNER", supplierId: motorShop.id }, update: { mode: "PARTNER", supplierId: motorShop.id } });
  const mk = (name: string) => prisma.$transaction(async (tx) => tx.customer.create({ data: { code: await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: md.entityId }), entityId: md.entityId, name: `Probe Equipment ${name} ${stamp} Co., Ltd.`, branchCode: "00000", paymentTermDays: 30 } }));
  const [a, b] = [await mk("A"), await mk("B")];
  const oldA = await onboardAsset({ createdByEmployeeCode: md.code, type: "MOTOR", serialNumber: `EQ${stamp}-OLD-A`, customerId: a.id });
  const oldB = await onboardAsset({ createdByEmployeeCode: md.code, type: "VFD", serialNumber: `EQ${stamp}-OLD-B`, customerId: b.id });
  const plate = (n: number, type: string, extra: Partial<Plate> = {}): Plate => ({ type, brand: "SIEMENS", model: type === "MOTOR" ? `1LE1001-1DB${n}` : "6SL3210-1PE23-8UL0", serial: `EQ${stamp}-${n}`, powerKw: 18.5, voltageV: 400, photo: { name: `plate${n}.jpg`, url: `/api/uploads/probe-plate${n}.jpg` }, ...extra });

  console.log("一批铭牌：三台新电机、一台新变频器、一台已有、一台在别家名下、一张读不出、一张重复");
  const plates = [plate(1, "MOTOR"), plate(2, "MOTOR"), plate(3, "MOTOR"), plate(4, "VFD"), { type: "MOTOR", serial: `eq${stamp}-old-a` }, { type: "VFD", serial: oldB.serialNumber! }, { type: "MOTOR", brand: "ABB" }, plate(2, "MOTOR")];
  const card = await batchProposal(plates, md, "");
  assert(card.kind === "EQUIPMENT_BATCH" && card.checks[0].code === "BATCH_COUNT" && card.checks[0].p?.fresh === 5 && card.checks[0].p?.known === 2, "认出 5 台要建档的（其中 1 台读不出序列号）、2 台已有");
  assert(has(card, "BATCH_TWICE") && has(card, "BATCH_INTERNAL_SERIAL", "warn") && card.machines?.filter((m) => m.state === "noSerial").length === 1 && !card.buttons.some((x) => x.href === "/assets/new"), "重复的不重复算；读不出序列号的那台不掉队：用内部编号建档，不再甩给手工建档页");
  assert(card.machines?.filter((m) => m.state === "new").length === 4 && card.machines?.some((m) => m.code === oldA.code), "卡片列出每一台：新建档或已有的 ATH");
  assert(card.asks?.[0]?.kind === "customer" && card.asks[0].required && !card.asks[0].value && card.asks[0].options!.some((c) => c.id === a.id), "只问一句：是谁的（两台已有的分属两家，不替人猜）");
  const named = await batchProposal([plate(9, "MOTOR")], md, `这台是 ${a.code} 的`);
  assert(named.asks?.[0]?.value === a.id, "消息里写了客户，卡片带着答案问");
  if (hr) { const no = await batchProposal([plate(8, "MOTOR")], hr, ""); assert(!no.buttons.some((x) => x.id) && has(no, "BATCH_NOT_YOURS"), "HR 看得到判断，没有建档按钮"); }

  console.log("建档 → 进厂");
  const before = await prisma.asset.count({ where: { customerId: a.id } });
  let refused = ""; try { await decideAction(press(await batchProposal([plate(7, "MOTOR")], md, ""), "ONBOARD_BATCH")!, md.code, true, {}); } catch (e) { refused = (e as Error).message; }
  assert(refused === "BATCH_CUSTOMER_REQUIRED" && (await prisma.asset.count({ where: { customerId: a.id } })) === before, "没说是谁的，不建档");
  const r1 = await decideAction(press(card, "ONBOARD_BATCH")!, md.code, true, { customerId: a.id });
  const made = await prisma.asset.findMany({ where: { customerId: a.id, serialNumber: { startsWith: `EQ${stamp}-` }, NOT: { id: oldA.id } }, orderBy: { serialNumber: "asc" } });
  assert(made.length === 4 && made.every((m) => r1.summary.includes(m.code)) && made[0].nameplatePhoto === "/api/uploads/probe-plate1.jpg", "建了 4 个 ATH，铭牌照片挂在档案上");
  assert(made.filter((m) => m.type === "MOTOR").length === 3 && (await prisma.asset.count({ where: { serialNumber: { equals: `EQ${stamp}-2` } } })) === 1, "类型按铭牌；同一序列号只有一个档案");
  const inner = await prisma.asset.findMany({ where: { customerId: a.id, serialSource: "INTERNAL" } });
  const lab = (r1.next as Proposal[])[0];
  assert(inner.length === 1 && inner[0].serialNumber === `DCiT-${inner[0].code}` && inner[0].type === "MOTOR" && r1.summary.includes(inner[0].code), "读不出序列号的那台建了档，序列号是 DCiT 内部编号");
  assert(has(lab, "LABEL_INTERNAL", "warn") && lab.buttons[0].href === `/assets/${inner[0].code}/label`, "第一张后续卡：内部编号的设备要贴标签，标签一键打开");
  const rec = (r1.next as Proposal[]).find((p) => p.kind === "EQUIPMENT_RECEIVE")!;
  assert(rec.kind === "EQUIPMENT_RECEIVE" && rec.machines?.filter((m) => m.state !== "elsewhere").length === 6, "下一张卡：设备到厂了吗——新建的 5 台加上本来就是这家的 1 台");
  assert(has(rec, "OWNER_ELSEWHERE", "warn") && rec.machines?.some((m) => m.code === oldB.code && m.state === "elsewhere") && (await prisma.asset.findUniqueOrThrow({ where: { id: oldB.id } })).customerId === b.id, "别家名下的那台没有带上，归属没有动");
  assert(rec.asks?.map((x) => x.key).join() === "sender,fault,accessories", "只问三样：谁送来的、客户说的故障、随机附件");
  const r2 = await decideAction(press(rec, "RECEIVE_BATCH")!, md.code, true, { sender: "Somchai", fault: "轴承异响", accessories: "端子盒盖 × 1" });
  const erNo = r2.summary.split(" ")[0];
  const er = await prisma.document.findUniqueOrThrow({ where: { no: erNo } });
  const evs = await prisma.assetEvent.findMany({ where: { sourceDocNo: erNo, type: "RECEIVED_WORKSHOP" } });
  assert(er.type === "ER" && er.customerId === a.id && evs.length === 6 && (evs[0].payload as { fault?: string; sender?: string }).fault === "轴承异响", "一张 ERTH，六台，一个客户；故障和送货人记在上面");

  console.log("去向：不再问，系统按维修方式表自己往下走（流程简化 第 2 步，朱总 2026-12-19）");
  const routes = r2.next as Proposal[];
  const toPartner = routes.find((p) => has(p, "ROUTE_DONE_PARTNER"))!, toBench = routes.find((p) => has(p, "ROUTE_DONE_SELF") || has(p, "ROUTE_DONE_SELF_NOLEAD", "warn"))!;
  const waits = routes.find((p) => has(p, "ROUTE_NEEDS_PHOTO", "warn"));
  assert(routes.length === 3 && toPartner?.machines?.length === 3 && toBench?.machines?.length === 1 && routes.every((p) => !p.asks?.length && p.buttons.every((b) => !b.id)), "有铭牌照片的 3 台电机一张卡（合作维修）、变频器 1 台一张卡（自修）：都是已经办好的回执，没有要按的按钮，也不再问派给谁");
  assert(waits?.checks.length === 2 && waits.checks.some((c) => c.p?.code === oldA.code) && waits.buttons[0].href === `/doc/${erNo}`, "没有照片的 2 台电机（本来就在档的那台在内）：留在原地，卡片请人到接收单上补照片");
  const po = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: String(toPartner.checks[0].p?.order) }, include: { assets: true } });
  const pr = await prisma.purchaseInquiry.findFirst({ where: { serviceOrderId: po.id, kind: "SUBCONTRACT" } });
  assert(po.mode === "PARTNER_REPAIR" && po.assets.length === 3 && po.reportedSymptom === "轴承异响" && !!pr?.supplierId && (pr.lines as unknown[]).length === 3 && !JSON.stringify(pr.lines).includes("Probe Equipment") && r2.summary.includes(pr.no) && r2.summary.includes(po.no), "合作维修单和给默认合作伙伴的询价单已开好（一台一行，不带客户名），单号在回执里");
  const ro = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: String(toBench.checks[0].p?.order) }, include: { assets: true, inspections: true } });
  assert(ro.mode === "REPAIR" && ro.assets.length === 1 && (has(toBench, "ROUTE_DONE_SELF") ? ro.inspections.length === 1 && ro.inspections[0].draft && !!ro.assigneeId : ro.inspections.length === 0 && !ro.assigneeId), "维修单已开好：设了维修主管就带着检测单草稿派给他，没设就不派人");
  assert((await ordersOfDocs([erNo])).get(erNo)?.length === 2, "一张 ERTH 进了两张业务单：两张都连得上");
  // the ERTH took in machines that now sit on two orders: it stays with the machines (each RECEIVED_WORKSHOP event follows its order)
  const after = await prisma.assetEvent.findMany({ where: { sourceDocNo: erNo, type: "RECEIVED_WORKSHOP" }, select: { serviceOrderId: true } });
  assert(after.filter((e) => e.serviceOrderId === po.id).length === 3 && after.filter((e) => e.serviceOrderId === ro.id).length === 1 && after.filter((e) => !e.serviceOrderId).length === 2, "进厂记录跟着各自的业务单");
  const again = await receiveProposals([made[0].code], md);
  assert(again.length === 1, "已在单上的设备再拍一次，不会再建档");

  console.log("推进维修：一句话，按一次，办到给合作伙伴出询价单（朱总 2026-12-02）");
  const adv = await batchProposal([{ type: "MOTOR", brand: "WEIYE", model: "YE4-132S2-2", powerKw: 7.5, voltageV: 380, currentA: 14, photo: { name: "weiye.jpg", url: "/api/uploads/probe-weiye.jpg" } }], md, `${a.code} 的一台电机。推进维修。`);
  assert(!!press(adv, "ADVANCE_BATCH") && adv.buttons[0].label.startsWith("ADVANCE_BATCH") && adv.buttons[0].primary && has(adv, "PLAN_ADVANCE") && has(adv, "PLAN_PARTNER") && has(adv, "BATCH_INTERNAL_SERIAL", "warn") && adv.asks?.[0]?.value === a.id, "说了「推进维修」和客户：一张卡，主按钮是一次办到底，卡上写明会做哪几步、交给谁");
  const plain = await batchProposal([plate(11, "MOTOR")], md, `这台是 ${a.code} 的`);
  assert(!press(plain, "ADVANCE_BATCH") && !!press(plain, "ONBOARD_BATCH"), "没说要修：只建档，不替人往下办");
  const r5 = await decideAction(press(adv, "ADVANCE_BATCH")!, md.code, true, { customerId: a.id, fault: "不转" });
  const m5 = (await prisma.asset.findMany({ where: { customerId: a.id, serialSource: "INTERNAL" }, orderBy: { createdAt: "desc" } }))[0];
  const o5 = await prisma.serviceOrder.findFirstOrThrow({ where: { assets: { some: { assetId: m5.id } } }, include: { assets: true } });
  const er5 = await prisma.assetEvent.findFirst({ where: { assetId: m5.id, type: "RECEIVED_WORKSHOP" } });
  const pr5 = await prisma.purchaseInquiry.findFirstOrThrow({ where: { serviceOrderId: o5.id, kind: "SUBCONTRACT" } });
  assert(m5.serialNumber === `DCiT-${m5.code}` && m5.nameplatePhoto === "/api/uploads/probe-weiye.jpg" && !!er5?.sourceDocNo && o5.mode === "PARTNER_REPAIR" && o5.reportedSymptom === "不转", "按一次：内部编号建档 → 接收单 → 合作维修单");
  assert(!!pr5.supplierId && !pr5.handover && [m5.code, er5!.sourceDocNo!, o5.no, pr5.no].every((n) => r5.summary.includes(n)) && r5.href === `/purchasing/inquiries/${pr5.no}` && !JSON.stringify(pr5.lines).includes("Probe Equipment"), "…→ 给合作伙伴的询价单；四个单号都在回执里，打开的是询价单；询价单上没有客户名");
  assert((r5.next as Proposal[]).some((p) => has(p, "LABEL_INTERNAL", "warn")), "回执后面跟着一张卡：打印标签贴到设备上");
  const again5 = await decideAction(press(adv, "ONBOARD_BATCH")!, md.code, true, { customerId: a.id }).then(() => "ran", (e) => (e as Error).message.split(":")[0]);
  const ho5 = await handOverToPartner({ no: o5.no, actorCode: md.code, supplierId: pr5.supplierId!, deliveredBy: "Art", receivedBy: "Khun Somsak", at: new Date(), place: "DCiT workshop", items: [{ assetCode: m5.code, photos: [{ name: "weiye.jpg", url: "/api/uploads/probe-weiye.jpg" }] }] });
  assert(ho5.no === pr5.no && (await prisma.purchaseInquiry.count({ where: { serviceOrderId: o5.id, kind: "SUBCONTRACT" } })) === 1 && !!(await prisma.purchaseInquiry.findUniqueOrThrow({ where: { id: pr5.id } })).handover, "设备交给合作伙伴时，交接登记在同一张询价单上，不另开一张");
  assert(again5 === "AI_ACTION_CANCELLED" && (await prisma.asset.count({ where: { customerId: a.id, serialSource: "INTERNAL" } })) === 2, "同一张卡上的「只建档」之后再按也不会重复建档");
  // 朱总 2026-12-02 16:06: the nameplate's number found afterwards replaces the internal one — also on the open partner inquiry
  await correctSerial({ assetCode: m5.code, actorCode: md.code, serialNumber: `WY${stamp}-5` });
  const pr5b = await prisma.purchaseInquiry.findUniqueOrThrow({ where: { id: pr5.id } });
  assert(JSON.stringify(pr5b.lines).includes(`S/N WY${stamp}-5`) && !JSON.stringify(pr5b.lines).includes(`DCiT-${m5.code}`) && (pr5b.handover as { items: { serial: string }[] }).items[0].serial === `WY${stamp}-5`, "后来补上铭牌序列号：还开着的合作询价单和交接登记上也跟着换");

  console.log("一批全是已有档案、分属两家 → 一家一张 ERTH");
  const xA = await onboardAsset({ createdByEmployeeCode: md.code, type: "MOTOR", serialNumber: `EQ${stamp}-XA`, customerId: a.id });
  const xB = await onboardAsset({ createdByEmployeeCode: md.code, type: "MOTOR", serialNumber: `EQ${stamp}-XB`, customerId: b.id });
  const split = await receiveProposals([xA.code, xB.code], md);
  assert(split.length === 2 && split.every((p) => p.machines?.length === 1 && has(p, "RECEIVE_SPLIT")), "两家客户，两张卡，各开各的 ERTH");

  console.log("调度：这两张单现在停在哪一步");
  forgetFlow();
  const rows = await flowBoard(md);
  const rp = rows.find((r) => r.no === po.no)!, rr = rows.find((r) => r.no === ro.no)!;
  assert(rp?.playbook === "PARTNER_REPAIR" && rp.step === "handover" && rp.holder === "LOGISTICS" && rp.cat === 1, "合作维修单：设备已进厂，停在「等送到合作伙伴」，线下的事");
  assert(rr?.playbook === "REPAIR" && rr.step === (ro.assigneeId ? "inspect" : "assign"), "维修单：已派工，停在「检测」");
  const s1 = await syncSteps();
  const ent = await prisma.flowEvent.findFirst({ where: { kind: "ENTER", serviceOrderId: po.id, endedAt: null } });
  assert(s1.entered >= 2 && ent?.step === "handover" && Number(ent.expectedDays) > 0, "调度记下它进入这一步，以及这一步预计几天");
  const s2 = await syncSteps();
  assert(s2.entered === 0 && s2.left === 0, "再跑一次，没有变化就什么都不写");

  console.log("剧本：从单据里学，学到的可以退回");
  const pb0 = (await playbooks()).PARTNER_REPAIR;
  await learnPlaybooks();
  const pb1 = (await playbooks()).PARTNER_REPAIR;
  assert(pb1.version >= pb0.version && pb1.steps.length === pb0.steps.length, "学习只改天数，不改步骤");
  if (pb1.by === "SYSTEM" && pb1.changes?.length) {
    const v = await takeBackPlaybook("PARTNER_REPAIR", md.code);
    const pb2 = (await playbooks()).PARTNER_REPAIR, c = pb1.changes[0];
    assert(pb2.version === v && pb2.steps.find((s) => s.key === c.step)?.days === c.from && pb2.steps.find((s) => s.key === c.step)?.held, "MD 退回上一版：天数回到原来，这一步不再自动学");
    await learnPlaybooks();
    assert((await playbooks()).PARTNER_REPAIR.version === v, "退回之后，系统不会又把它改回去");
  } else console.log("  --  (这一轮没有学到新的天数，退回不测)");

  console.log("EQUIPMENT INTAKE PASSED");
}
const tableBefore = prisma.repairRoutingRule.findMany();
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => { const was = await tableBefore; await prisma.repairRoutingRule.deleteMany({}); for (const r of was) await prisma.repairRoutingRule.create({ data: { assetType: r.assetType, mode: r.mode, supplierId: r.supplierId, updatedBy: r.updatedBy } }); await prisma.$disconnect(); });
