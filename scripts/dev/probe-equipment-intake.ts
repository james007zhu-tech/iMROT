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
import { batchProposal, receiveProposals, type Plate } from "../../src/server/equipment-intake";
import { flowBoard, forgetFlow, learnPlaybooks, playbooks, syncSteps, takeBackPlaybook } from "../../src/server/flow";
import type { Proposal } from "../../src/server/intake";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`EQUIPMENT FAIL: ${m}`); console.log("  ok  " + m); };
const has = (p: Proposal, code: string, level?: string) => p.checks.some((c) => c.code === code && (!level || c.level === level));
const press = (p: Proposal, label: string) => p.buttons.find((b) => b.label.startsWith(label) && b.id)?.id;

async function main() {
  const md = await prisma.employee.findUniqueOrThrow({ where: { code: "ETH2611001" } });
  const hr = await prisma.employee.findFirst({ where: { role: "HR", active: true } });
  const stamp = Date.now().toString().slice(-7);
  const mk = (name: string) => prisma.$transaction(async (tx) => tx.customer.create({ data: { code: await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: md.entityId }), entityId: md.entityId, name: `Probe Equipment ${name} ${stamp} Co., Ltd.`, branchCode: "00000", paymentTermDays: 30 } }));
  const [a, b] = [await mk("A"), await mk("B")];
  const oldA = await onboardAsset({ createdByEmployeeCode: md.code, type: "MOTOR", serialNumber: `EQ${stamp}-OLD-A`, customerId: a.id });
  const oldB = await onboardAsset({ createdByEmployeeCode: md.code, type: "VFD", serialNumber: `EQ${stamp}-OLD-B`, customerId: b.id });
  const plate = (n: number, type: string, extra: Partial<Plate> = {}): Plate => ({ type, brand: "SIEMENS", model: type === "MOTOR" ? `1LE1001-1DB${n}` : "6SL3210-1PE23-8UL0", serial: `EQ${stamp}-${n}`, powerKw: 18.5, voltageV: 400, photo: { name: `plate${n}.jpg`, url: `/api/uploads/probe-plate${n}.jpg` }, ...extra });

  console.log("一批铭牌：三台新电机、一台新变频器、一台已有、一台在别家名下、一张读不出、一张重复");
  const plates = [plate(1, "MOTOR"), plate(2, "MOTOR"), plate(3, "MOTOR"), plate(4, "VFD"), { type: "MOTOR", serial: `eq${stamp}-old-a` }, { type: "VFD", serial: oldB.serialNumber! }, { type: "MOTOR", brand: "ABB" }, plate(2, "MOTOR")];
  const card = await batchProposal(plates, md, "");
  assert(card.kind === "EQUIPMENT_BATCH" && card.checks[0].code === "BATCH_COUNT" && card.checks[0].p?.fresh === 4 && card.checks[0].p?.known === 2, "认出 4 台新的、2 台已有");
  assert(has(card, "BATCH_TWICE") && has(card, "BATCH_NO_SERIAL", "warn"), "重复的不重复算；读不出序列号的没有算进去");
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
  const rec = (r1.next as Proposal[])[0];
  assert(rec.kind === "EQUIPMENT_RECEIVE" && rec.machines?.filter((m) => m.state !== "elsewhere").length === 5, "下一张卡：设备到厂了吗——新建的 4 台加上本来就是这家的 1 台");
  assert(has(rec, "OWNER_ELSEWHERE", "warn") && rec.machines?.some((m) => m.code === oldB.code && m.state === "elsewhere") && (await prisma.asset.findUniqueOrThrow({ where: { id: oldB.id } })).customerId === b.id, "别家名下的那台没有带上，归属没有动");
  assert(rec.asks?.map((x) => x.key).join() === "sender,fault,accessories", "只问三样：谁送来的、客户说的故障、随机附件");
  const r2 = await decideAction(press(rec, "RECEIVE_BATCH")!, md.code, true, { sender: "Somchai", fault: "轴承异响", accessories: "端子盒盖 × 1" });
  const erNo = r2.summary.split(" ")[0];
  const er = await prisma.document.findUniqueOrThrow({ where: { no: erNo } });
  const evs = await prisma.assetEvent.findMany({ where: { sourceDocNo: erNo, type: "RECEIVED_WORKSHOP" } });
  assert(er.type === "ER" && er.customerId === a.id && evs.length === 5 && (evs[0].payload as { fault?: string; sender?: string }).fault === "轴承异响", "一张 ERTH，五台，一个客户；故障和送货人记在上面");

  console.log("去向");
  const routes = r2.next as Proposal[];
  const toPartner = routes.find((p) => has(p, "ROUTE_PARTNER") || has(p, "ROUTE_PARTNER_NONE"))!, toBench = routes.find((p) => p.checks.some((c) => c.code.startsWith("ROUTE_REPAIR")))!;
  assert(routes.length === 2 && toPartner.machines?.length === 4 && toBench.machines?.length === 1, "电机 4 台一张卡（合作维修），变频器 1 台一张卡（自己修）");
  assert(toBench.checks.some((c) => (c.code === "ROUTE_REPAIR" || c.code === "ROUTE_REPAIR_LOAD") && c.p?.engineer), "自己修的那张卡提名了工程师");
  const r3 = await decideAction(press(toPartner, "ROUTE_PARTNER")!, md.code, true);
  const po = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: r3.summary.split(" ")[0] }, include: { assets: true, documents: true } });
  assert(po.mode === "PARTNER_REPAIR" && po.assets.length === 4 && po.reportedSymptom === "轴承异响" && r3.href === `/service-orders/${po.no}/partner`, "合作维修单开好，带着 4 台电机和客户说的故障，下一页是交接单");
  const r4 = await decideAction(press(toBench, "ROUTE_REPAIR")!, md.code, true);
  const ro = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: r4.summary.split(" ")[0] }, include: { assets: true } });
  assert(ro.mode === "REPAIR" && ro.assets.length === 1 && (!toBench.checks.some((c) => c.p?.engineer) || ro.assigneeId), "维修单开好并派给了提名的工程师");
  // the ERTH took in machines that now sit on two orders: it stays with the machines (each RECEIVED_WORKSHOP event follows its order)
  const after = await prisma.assetEvent.findMany({ where: { sourceDocNo: erNo, type: "RECEIVED_WORKSHOP" }, select: { serviceOrderId: true } });
  assert(after.filter((e) => e.serviceOrderId === po.id).length === 4 && after.filter((e) => e.serviceOrderId === ro.id).length === 1, "进厂记录跟着各自的业务单");
  const again = await receiveProposals([made[0].code], md);
  assert(again.length === 1, "已在单上的设备再拍一次，不会再建档");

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
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
