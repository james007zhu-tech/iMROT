/**
 * 贸易单替换现场设备 (开发说明 §14, 朱总 2026-12-19; 起因：一张贸易单给客户换掉一台变频器，系统里没有记被换下来的那台).
 * A trade order says whether it replaces a machine on the customer's site. When it does, every goods line of the quote
 * names the machine(s) it takes the place of — an ATH on file, or one opened on the spot — and the customer's PO cannot
 * be confirmed before (slm.confirmCustomerPo). When the DNTH is issued, the old machine is retired (已被替换, with the
 * order and the date) and a new ATH is opened for the goods at the same customer, plant and position; the two are linked.
 * 否 (plain spare parts) leaves the order as trade orders always were: no machine on it.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { hasRole } from "@/lib/caps";
import { isTradeMode } from "@/lib/modes";
import { audit } from "@/server/audit";
import { onboardAsset } from "@/server/alm";
import { assetBySerial } from "@/server/asset-first";
import { ownCustomers } from "@/server/scope";

const BEFORE_PO = ["RECEIVED", "ASSIGNED", "DIAGNOSING", "QUOTE_PENDING"];
type Actor = { id: string; code: string; role: string; extraRoles?: string[] | null };

async function open(no: string, actorCode: string) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: actorCode } });
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, select: { id: true, no: true, mode: true, status: true, lockedAt: true, customerId: true, plantId: true, replacesEquipment: true } });
  if (!isTradeMode(o.mode)) throw new Error(`REPLACE_TRADE_ONLY:${o.no}`);
  if (!hasRole(actor, "MD", "SALES")) throw new Error("NO_PERMISSION");
  if (!hasRole(actor, "MD") && !(await prisma.customer.count({ where: { AND: [{ id: o.customerId }, await ownCustomers(actor as never)] } }))) throw new Error("NO_PERMISSION");
  if (o.lockedAt || ["CANCELLED", "CLOSED"].includes(o.status)) throw new Error(`ORDER_LOCKED:${o.no}`);
  return { actor: actor as Actor, o };
}

/** The goods lines of the quote: what is sold, not a charge borne under an Incoterm. */
const goodsLines = (orderId: string) => prisma.quoteLine.findMany({ where: { serviceOrderId: orderId, charge: null, qty: { gt: 0 } }, orderBy: { lineNo: "asc" }, select: { lineNo: true, description: true, qty: true, unit: true } });

/** Line numbers of a replacing order that name no machine yet (empty when there is no quote line at all: then there is nothing to confirm either). */
export async function replacementGaps(orderId: string): Promise<number[]> {
  const [lines, rows] = await Promise.all([goodsLines(orderId), prisma.equipmentReplacement.findMany({ where: { serviceOrderId: orderId }, select: { lineNo: true } })]);
  const have = new Set(rows.map((r) => r.lineNo));
  return lines.filter((l) => !have.has(l.lineNo)).map((l) => l.lineNo);
}

/** 是 / 否. Before the customer's PO anyone who runs the order answers; afterwards only the MD changes it, and never once a machine was replaced. */
export async function setReplaces(input: { no: string; actorCode: string; replaces: boolean }) {
  const { actor, o } = await open(input.no, input.actorCode);
  if (o.replacesEquipment === input.replaces) return o;
  if (!BEFORE_PO.includes(o.status) && !hasRole(actor, "MD")) throw new Error("REPLACE_CHANGE_MD_ONLY");
  const rows = await prisma.equipmentReplacement.findMany({ where: { serviceOrderId: o.id }, select: { id: true, replacedAt: true, oldAsset: { select: { code: true } } } });
  if (rows.some((r) => r.replacedAt)) throw new Error(`REPLACE_ALREADY_DONE:${o.no}`);
  await prisma.$transaction(async (tx) => {
    await tx.serviceOrder.update({ where: { id: o.id }, data: { replacesEquipment: input.replaces } });
    if (!input.replaces && rows.length) await tx.equipmentReplacement.deleteMany({ where: { serviceOrderId: o.id } }); // links only — the machines' files stay
    await audit(actor.id, "REPLACES_EQUIPMENT_SET", o.no, { replaces: input.replaces, was: o.replacesEquipment, unlinked: input.replaces ? [] : rows.map((r) => r.oldAsset.code) }, tx);
  });
  return prisma.serviceOrder.findUniqueOrThrow({ where: { id: o.id } });
}

/** Name the machine a quote line replaces: an ATH of this customer, in use, not already named on an open order. As many per line as the line sells. */
export async function attachReplaced(input: { no: string; actorCode: string; lineNo: number; assetCode: string }) {
  const { actor, o } = await open(input.no, input.actorCode);
  if (!o.replacesEquipment) throw new Error(`REPLACE_NOT_ASKED:${o.no}`);
  const line = (await goodsLines(o.id)).find((l) => l.lineNo === input.lineNo);
  if (!line) throw new Error(`REPLACE_LINE_UNKNOWN:${input.lineNo}`);
  const a = await prisma.asset.findUnique({ where: { code: input.assetCode.trim() }, select: { id: true, code: true, customerId: true, status: true } });
  if (!a) throw new Error(`ASSET_UNKNOWN:${input.assetCode}`);
  if (a.customerId !== o.customerId) throw new Error(`ASSET_NOT_OF_CUSTOMER:${a.code}`);
  if (a.status === "RETIRED") throw new Error(`REPLACE_ALREADY_RETIRED:${a.code}`);
  const taken = await prisma.equipmentReplacement.findFirst({ where: { oldAssetId: a.id, replacedAt: null, serviceOrder: { status: { notIn: ["CANCELLED"] } } }, select: { lineNo: true, serviceOrder: { select: { no: true } } } });
  if (taken) throw new Error(`REPLACE_ALREADY_NAMED:${a.code} → ${taken.serviceOrder.no}`);
  const onLine = await prisma.equipmentReplacement.count({ where: { serviceOrderId: o.id, lineNo: line.lineNo } });
  if (onLine >= Math.max(1, Math.ceil(Number(line.qty)))) throw new Error(`REPLACE_LINE_FULL:${line.lineNo}`);
  const row = await prisma.equipmentReplacement.create({ data: { serviceOrderId: o.id, lineNo: line.lineNo, oldAssetId: a.id, createdById: actor.id } });
  await audit(actor.id, "REPLACED_ASSET_NAMED", o.no, { line: line.lineNo, asset: a.code });
  return row;
}

/** Not on file: the machine being replaced is opened as an ATH right here (customer, plant, type, serial; photo optional) — the rule of an ERTH — and named on the line. A serial already on file is that machine. */
export async function createAndAttach(input: { no: string; actorCode: string; lineNo: number; type: string; serialNumber?: string; noSerial?: boolean; plantId?: string; location?: string; modelText?: string; nameplatePhoto?: string }) {
  const { o } = await open(input.no, input.actorCode);
  if (!o.replacesEquipment) throw new Error(`REPLACE_NOT_ASKED:${o.no}`);
  // checked before a file is opened: no ATH is left behind for a line that cannot take it
  const line = (await goodsLines(o.id)).find((l) => l.lineNo === input.lineNo);
  if (!line) throw new Error(`REPLACE_LINE_UNKNOWN:${input.lineNo}`);
  if ((await prisma.equipmentReplacement.count({ where: { serviceOrderId: o.id, lineNo: line.lineNo } })) >= Math.max(1, Math.ceil(Number(line.qty)))) throw new Error(`REPLACE_LINE_FULL:${line.lineNo}`);
  const serial = (input.serialNumber ?? "").trim();
  if (!serial && !input.noSerial) throw new Error("SERIAL_REQUIRED");
  const twin = serial ? await assetBySerial(prisma, serial) : null;
  const code = twin?.code ?? (await onboardAsset({ createdByEmployeeCode: input.actorCode, type: input.type as never, serialNumber: serial || undefined, noSerial: !serial && !!input.noSerial, customerId: o.customerId, plantId: input.plantId || o.plantId || undefined, location: input.location?.trim() || undefined, origin: "TAKEOVER", initialStatus: "IN_SERVICE", nameplatePhoto: input.nameplatePhoto, configuration: input.modelText?.trim() ? { modelText: input.modelText.trim() } : undefined })).code;
  return attachReplaced({ no: input.no, actorCode: input.actorCode, lineNo: input.lineNo, assetCode: code });
}

/** Take a name off again — while the machine has not been replaced. */
export async function detachReplaced(input: { no: string; actorCode: string; id: string }) {
  const { actor, o } = await open(input.no, input.actorCode);
  const row = await prisma.equipmentReplacement.findFirst({ where: { id: input.id, serviceOrderId: o.id }, include: { oldAsset: { select: { code: true } } } });
  if (!row) return null;
  if (row.replacedAt) throw new Error(`REPLACE_ALREADY_DONE:${o.no}`);
  if (!BEFORE_PO.includes(o.status) && !hasRole(actor, "MD")) throw new Error("REPLACE_CHANGE_MD_ONLY");
  await prisma.equipmentReplacement.delete({ where: { id: row.id } });
  await audit(actor.id, "REPLACED_ASSET_UNNAMED", o.no, { line: row.lineNo, asset: row.oldAsset.code });
  return row;
}

/** What the order page and the delivery form show. */
export async function replacementsOf(orderId: string) {
  const [lines, rows] = await Promise.all([goodsLines(orderId), prisma.equipmentReplacement.findMany({ where: { serviceOrderId: orderId }, orderBy: [{ lineNo: "asc" }, { createdAt: "asc" }], include: { oldAsset: { select: { code: true, serialNumber: true, type: true, status: true, location: true, model: { select: { code: true } }, configuration: true } }, newAsset: { select: { code: true, serialNumber: true } } } })]);
  return { lines: lines.map((l) => ({ lineNo: l.lineNo, description: l.description, qty: Number(l.qty), unit: l.unit })), rows, gaps: lines.filter((l) => !rows.some((r) => r.lineNo === l.lineNo)).map((l) => l.lineNo) };
}

/** Before a DNTH is issued: the serial numbers typed for the new machines are not on file already (one ATH, one serial). */
export async function checkNewSerials(serials: Record<string, string> | undefined) {
  const seen = new Set<string>();
  for (const s of Object.values(serials ?? {}).map((x) => x.trim()).filter(Boolean)) {
    const k = s.replace(/\s+/g, "").toUpperCase();
    if (seen.has(k)) throw new Error(`ASSET_SERIAL_TWICE:${s}`);
    seen.add(k);
    const twin = await assetBySerial(prisma, s);
    if (twin) throw new Error(`ASSET_SERIAL_EXISTS:${twin.code}`);
  }
}

/**
 * The DNTH is issued: each machine named on a delivered line is retired — 已被替换, with this order and the date — and a
 * new ATH is opened for the goods (in service, same customer, plant and position, serial as typed at delivery or an
 * internal one to be corrected from the nameplate), linked to the one it replaces. A split delivery replaces only the
 * lines it carries. Runs once per machine.
 */
export async function applyReplacements(input: { orderId: string; deliveryNo: string; actorCode: string; deliverOn: Date; deliveredPoLines?: number[]; serials?: Record<string, string> }) {
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: input.orderId }, select: { id: true, no: true, mode: true, replacesEquipment: true, customerId: true } });
  if (!isTradeMode(o.mode) || !o.replacesEquipment) return [];
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  const lines = await goodsLines(o.id);
  const rows = (await prisma.equipmentReplacement.findMany({ where: { serviceOrderId: o.id, replacedAt: null }, orderBy: [{ lineNo: "asc" }, { createdAt: "asc" }], include: { oldAsset: true } }))
    .filter((r) => !input.deliveredPoLines || input.deliveredPoLines.includes(r.lineNo));
  const done: { old: string; new: string }[] = [];
  for (const r of rows) {
    const old = r.oldAsset, serial = input.serials?.[r.id]?.trim();
    const modelText = lines.find((l) => l.lineNo === r.lineNo)?.description.slice(0, 200);
    const fresh = await onboardAsset({ createdByEmployeeCode: actor.code, type: old.type, serialNumber: serial || undefined, noSerial: !serial, customerId: o.customerId, plantId: old.plantId ?? undefined, location: old.location ?? undefined, responsibleEmployeeId: old.responsibleId ?? undefined, origin: "NEW_INSTALL", initialStatus: "IN_SERVICE", installedAt: input.deliverOn, configuration: { modelText, replaces: old.code, order: o.no } });
    await prisma.$transaction(async (tx) => {
      await tx.equipmentReplacement.update({ where: { id: r.id }, data: { newAssetId: fresh.id, deliveryNo: input.deliveryNo, replacedAt: input.deliverOn } });
      await tx.asset.update({ where: { id: old.id }, data: { status: "RETIRED" } });
      await tx.assetRelation.create({ data: { fromAssetId: fresh.id, toAssetId: old.id, relation: "REPLACES", validFrom: input.deliverOn } });
      await tx.assetEvent.create({ data: { assetId: old.id, type: "RETIRED", actorId: actor.id, serviceOrderId: o.id, sourceDocNo: input.deliveryNo, occurredAt: input.deliverOn, summary: `Replaced by ${fresh.code} · ${o.no}`, payload: { replacedBy: fresh.code, order: o.no, delivery: input.deliveryNo, from: old.status, to: "RETIRED" } as Prisma.InputJsonValue } });
      await tx.assetEvent.create({ data: { assetId: fresh.id, type: "RELATION_CHANGED", actorId: actor.id, serviceOrderId: o.id, sourceDocNo: input.deliveryNo, occurredAt: input.deliverOn, summary: `Replaces ${old.code} · ${o.no}`, payload: { replaces: old.code, order: o.no, delivery: input.deliveryNo } as Prisma.InputJsonValue } });
    });
    done.push({ old: old.code, new: fresh.code });
  }
  if (done.length) await audit(actor.id, "EQUIPMENT_REPLACED", o.no, { delivery: input.deliveryNo, machines: done });
  return done;
}

/** For a machine's page: what replaced it, or what it replaced. */
export async function replacementLinks(assetId: string) {
  const [as, by] = await Promise.all([
    prisma.equipmentReplacement.findFirst({ where: { oldAssetId: assetId, replacedAt: { not: null } }, select: { replacedAt: true, deliveryNo: true, serviceOrder: { select: { no: true } }, newAsset: { select: { code: true, serialNumber: true } } } }),
    prisma.equipmentReplacement.findFirst({ where: { newAssetId: assetId }, select: { replacedAt: true, deliveryNo: true, serviceOrder: { select: { no: true } }, oldAsset: { select: { code: true, serialNumber: true } } } }),
  ]);
  return { replacedBy: as, replaces: by };
}
