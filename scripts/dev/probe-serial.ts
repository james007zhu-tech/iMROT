/**
 * 序列号可以手动改正 (朱总 2026-12-02 16:06) against a real database: a machine filed with a DCiT internal number gets the
 * nameplate's number typed in afterwards; the 芒果 batch card asks for the number of a plate the reading got none from.
 *   npx tsx scripts/dev/probe-serial.ts
 */
import { prisma } from "../../src/lib/db";
import { allocateNumber } from "../../src/lib/numbering-db";
import { decideAction } from "../../src/server/ai-actions";
import { onboardAsset } from "../../src/server/alm";
import { confirmSerial, correctSerial } from "../../src/server/asset-first";
import { batchProposal } from "../../src/server/equipment-intake";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`SERIAL FAIL: ${m}`); console.log("  ok  " + m); };
const err = async (f: () => Promise<unknown>) => { try { await f(); return ""; } catch (e) { return (e as Error).message; } };

async function main() {
  const md = (await prisma.employee.findUnique({ where: { code: "ECTH26001" } })) ?? (await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true }, orderBy: { code: "asc" } }));
  const eng = (await prisma.employee.findUnique({ where: { code: "ETH2611002" } })) ?? (await prisma.employee.findFirstOrThrow({ where: { role: "ENGINEER", active: true, kind: "CARBON" } }));
  const buyer = await prisma.employee.findFirst({ where: { role: "PURCHASING", active: true } });
  const stamp = Date.now().toString().slice(-7);
  const c = await prisma.$transaction(async (tx) => tx.customer.create({ data: { code: await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: md.entityId }), entityId: md.entityId, name: `Probe Serial ${stamp} Co., Ltd.`, branchCode: "00000", paymentTermDays: 30 } }));

  console.log("内部编号的设备，补上铭牌上的序列号");
  const m = await onboardAsset({ createdByEmployeeCode: md.code, type: "OTHER", noSerial: true, customerId: c.id });
  const other = await onboardAsset({ createdByEmployeeCode: md.code, type: "MOTOR", serialNumber: `SN${stamp}-TAKEN`, customerId: c.id });
  assert(m.serialSource === "INTERNAL" && m.serialNumber === `DCiT-${m.code}`, "先用内部编号建档");
  assert((await err(() => correctSerial({ assetCode: m.code, actorCode: eng.code, serialNumber: "  " }))) === "SERIAL_REQUIRED", "空的不收");
  assert((await err(() => correctSerial({ assetCode: m.code, actorCode: eng.code, serialNumber: "dcit-ATH1" }))) === "SERIAL_NOT_INTERNAL", "不能改成另一个内部编号");
  assert((await err(() => correctSerial({ assetCode: m.code, actorCode: eng.code, serialNumber: `sn${stamp}-taken` }))) === `ASSET_SERIAL_EXISTS:${other.code}`, "已经有档案的序列号改不了，说出是哪一台");
  if (buyer) assert((await err(() => correctSerial({ assetCode: m.code, actorCode: buyer.code, serialNumber: `SN${stamp}-X` }))) === "NO_PERMISSION", "采购不改设备档案");
  const r = await correctSerial({ assetCode: m.code, actorCode: eng.code, serialNumber: ` 2409-${stamp} ` });
  const after = await prisma.asset.findUniqueOrThrow({ where: { code: m.code }, include: { events: { where: { type: "SERIAL_CORRECTED" } } } });
  assert(r.code === m.code && after.serialNumber === `2409-${stamp}` && after.serialSource === "NAMEPLATE" && after.serialVerifiedById === eng.id && !!after.serialVerifiedAt, "工程师填上铭牌上的序列号：ATH 不变，来源变成铭牌，记下谁核对的");
  assert(after.events.length === 1 && after.events[0].summary?.includes(`DCiT-${m.code}`) && after.events[0].summary.includes(`2409-${stamp}`), "时间线上有一条，新旧两个号都在");
  assert((await prisma.auditLog.count({ where: { action: "SERIAL_CORRECTED", target: m.code } })) === 1, "留了审计记录");
  assert((await err(() => correctSerial({ assetCode: m.code, actorCode: eng.code, serialNumber: `2409-${stamp}` }))) === "SERIAL_SAME", "和现在一样的不算改");

  console.log("已经核对过的序列号");
  assert((await err(() => correctSerial({ assetCode: m.code, actorCode: eng.code, serialNumber: `2409-${stamp}-B` }))) === "SERIAL_CONFIRM_NEEDS_MANAGER", "核对过的，工程师不能再改");
  assert((await err(() => correctSerial({ assetCode: m.code, actorCode: md.code, serialNumber: `2409-${stamp}-B` }))) === "SERIAL_REASON_REQUIRED", "MD 改也要写原因");
  await correctSerial({ assetCode: m.code, actorCode: md.code, serialNumber: `2409-${stamp}-B`, reason: "上次少看了一位" });
  assert((await prisma.asset.findUniqueOrThrow({ where: { code: m.code } })).serialNumber === `2409-${stamp}-B`, "MD 写了原因，改成");
  const fresh = await onboardAsset({ createdByEmployeeCode: md.code, type: "MOTOR", serialNumber: `SN${stamp}-TYPO`, customerId: c.id });
  await correctSerial({ assetCode: fresh.code, actorCode: eng.code, serialNumber: `SN${stamp}-TYP0` });
  assert((await prisma.asset.findUniqueOrThrow({ where: { code: fresh.code } })).serialNumber === `SN${stamp}-TYP0`, "还没核对过的铭牌序列号，建档的人自己能改错字");
  const inner = await onboardAsset({ createdByEmployeeCode: md.code, type: "OTHER", noSerial: true, customerId: c.id });
  await confirmSerial({ assetCode: inner.code, actorCode: md.code });
  await correctSerial({ assetCode: inner.code, actorCode: eng.code, serialNumber: `SN${stamp}-LATE` });
  assert((await prisma.asset.findUniqueOrThrow({ where: { code: inner.code } })).serialSource === "NAMEPLATE", "MD 确认过的内部编号，后来找到铭牌号照样能换");

  console.log("芒果的卡片：读不出序列号的那台，卡上直接问");
  const card = await batchProposal([{ type: "OTHER", brand: "GSD", model: "RSV-100", powerKw: 11 }, { type: "MOTOR", brand: "ABB" }], md, `这两台是 ${c.code} 的`);
  const asks = (card.asks ?? []).filter((a) => a.key.startsWith("serial_"));
  assert(asks.length === 2 && asks[0].key === "serial_0" && asks[0].label?.includes("RSV-100") && !asks[0].required, "两台都没读出序列号：卡上各问一句，带着机型，不是必填");
  const id = card.buttons.find((b) => b.label.startsWith("ONBOARD_BATCH"))!.id!;
  await decideAction(id, md.code, true, { customerId: c.id, serial_0: `sn${stamp}-taken` });
  const twin = await prisma.asset.count({ where: { serialNumber: { equals: `SN${stamp}-TAKEN`, mode: "insensitive" } } });
  assert(twin === 1, "填的序列号已经有档案：不重复建档");
  const card2 = await batchProposal([{ type: "OTHER", brand: "GSD", model: "RSV-100", powerKw: 11 }, { type: "MOTOR", brand: "ABB" }], md, `这两台是 ${c.code} 的`);
  const id2 = card2.buttons.find((b) => b.label.startsWith("ONBOARD_BATCH"))!.id!;
  const before = await prisma.asset.count({ where: { customerId: c.id } });
  await decideAction(id2, md.code, true, { customerId: c.id, serial_0: `GSD${stamp}-77` });
  const made = await prisma.asset.findMany({ where: { customerId: c.id }, orderBy: { createdAt: "desc" }, take: 2 });
  const typed = made.find((x) => x.serialNumber === `GSD${stamp}-77`), blind = made.find((x) => x.serialSource === "INTERNAL");
  assert((await prisma.asset.count({ where: { customerId: c.id } })) === before + 2 && typed?.serialSource === "NAMEPLATE" && !!blind && blind.serialNumber === `DCiT-${blind.code}`, "填了的那台用铭牌序列号建档，留空的那台才用内部编号");
  const card3 = await batchProposal([{ type: "MOTOR", brand: "ABB" }, { type: "MOTOR", brand: "WEG" }], md, `这两台是 ${c.code} 的`);
  const id3 = card3.buttons.find((b) => b.label.startsWith("ONBOARD_BATCH"))!.id!;
  assert((await err(() => decideAction(id3, md.code, true, { customerId: c.id, serial_0: `DUP${stamp}`, serial_1: `dup${stamp}` }))).startsWith("BATCH_SERIAL_TWICE"), "两台填了同一个序列号：不建，请人看清");
  console.log("硅基员工也能更正（2026-12-30）：correct_asset_serial");
  const { callTool } = await import("../../src/server/agent-api");
  const who = { id: md.id, code: md.code, role: md.role, name: md.name } as Parameters<typeof callTool>[0];
  assert((await err(() => callTool(who, "correct_asset_serial", { assetCode: blind!.code, serialNumber: `AG${stamp}-1` }))) === "AGENT_MISSING_FIELD:reason", "不写原因不收");
  const fixed = (await callTool(who, "correct_asset_serial", { assetCode: blind!.code, serialNumber: `AG${stamp}-1`, reason: "nameplate photo reads AG…-1" })) as { result: { before: string; serialNumber: string } };
  assert(fixed.result.before === `DCiT-${blind!.code}` && fixed.result.serialNumber === `AG${stamp}-1` && (await prisma.assetEvent.count({ where: { assetId: blind!.id, type: "SERIAL_CORRECTED" } })) === 1, "改好了：回答旧号和新号，设备履历里留着两个号");
  assert((await err(() => callTool(who, "correct_asset_serial", { assetCode: typed!.code, serialNumber: `AG${stamp}-1`, reason: "same plate" }))).startsWith("ASSET_SERIAL_EXISTS"), "别的设备已经用了这个号：不收，报出来");
  assert((await err(() => callTool(who, "correct_asset_serial", { assetCode: "ATH00000000", serialNumber: "X1", reason: "x" }))).startsWith("ASSET_NOT_FOUND"), "看不到的设备改不了");
  console.log("SERIAL PROBE OK");
}
main().catch((e) => { console.error(e.message ?? e); process.exit(1); }).finally(() => prisma.$disconnect());
