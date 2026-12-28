/**
 * 送货面单 (rule 124): what the label of a DNTH is made of, and the three things a person adds for it — how many
 * packages, the customer's inquiry number (kept on the order) and the customer's goods-receipt number (kept on the
 * delivery note). Reading for the label writes nothing.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import QRCode from "qrcode";
import { prisma } from "@/lib/db";
import { audit } from "@/server/audit";
import { packagesOf, type LabelData, type LabelLine } from "@/lib/delivery-label";

type DnLine = { kind?: string; description: string; assetCode?: string; delivered: number; isService?: boolean };
/** A machine without a model on file is named by its kind, in words a store hand reads. */
const KIND: Record<string, string> = { VFD: "Inverter (VFD)", MOTOR: "Motor", PLC: "PLC", PANEL: "Control panel", SENSOR: "Sensor", DRIVE_TRAIN: "Drive and motor", OTHER: "Equipment" };
const clean = (v: unknown) => { const s = String(v ?? "").replace(/\s+/g, " ").trim(); return s ? s.slice(0, 60) : null; };

/** Packages and the customer's two numbers for the label. Whoever works the delivery note (the page checks the order's access). */
export async function setLabelRefs(input: { no: string; actorCode: string; packages?: unknown; customerRfqNo?: unknown; customerGrNo?: unknown }) {
  const dn = await prisma.deliveryNote.findUnique({ where: { no: input.no }, include: { serviceOrder: { select: { id: true, no: true, customerRfqNo: true } } } });
  if (!dn) throw new Error("DELIVERY_NOT_FOUND");
  if (dn.status === "DRAFT") throw new Error("DELIVERY_NOT_ISSUED");
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  const packages = packagesOf(input.packages ?? dn.packages ?? 1);
  const rfq = input.customerRfqNo === undefined ? dn.serviceOrder.customerRfqNo : clean(input.customerRfqNo);
  const gr = input.customerGrNo === undefined ? dn.customerGrNo : clean(input.customerGrNo);
  const was = { packages: dn.packages, customerRfqNo: dn.serviceOrder.customerRfqNo, customerGrNo: dn.customerGrNo }, now = { packages, customerRfqNo: rfq, customerGrNo: gr };
  if (JSON.stringify(was) === JSON.stringify(now)) return now;
  await prisma.$transaction(async (tx) => {
    await tx.deliveryNote.update({ where: { id: dn.id }, data: { packages, customerGrNo: gr } });
    if (rfq !== dn.serviceOrder.customerRfqNo) await tx.serviceOrder.update({ where: { id: dn.serviceOrder.id }, data: { customerRfqNo: rfq } });
    await audit(actor.id, "DELIVERY_LABEL_SET", dn.no, { was, now }, tx);
  });
  return now;
}

let logoCache: string | null = null;
async function logo(): Promise<string> {
  if (!logoCache) logoCache = "data:image/png;base64," + (await readFile(path.join(process.cwd(), "docs", "brand", "DCiT_Logo_Primary.png"))).toString("base64");
  return logoCache;
}

/** Everything the label prints, read from the delivery note and its order. Null when there is no such issued note. */
export async function deliveryLabel(no: string, packages?: unknown): Promise<LabelData | null> {
  const dn = await prisma.deliveryNote.findUnique({ where: { no }, include: { driver: { select: { name: true } }, serviceOrder: { include: { customer: { include: { entity: true } }, plant: true } } } });
  if (!dn || dn.status === "DRAFT") return null;
  const o = dn.serviceOrder, c = o.customer;
  const [plant, contact] = await Promise.all([
    dn.plantId && dn.plantId !== o.plantId ? prisma.plant.findUnique({ where: { id: dn.plantId } }) : Promise.resolve(o.plant),
    dn.contactId ? prisma.contact.findUnique({ where: { id: dn.contactId }, select: { name: true, phone: true } }) : Promise.resolve(null),
  ]);
  const all = (dn.lines as DnLine[]).filter((l) => l.delivered > 0), goods = all.filter((l) => !l.isService);
  const rows = goods.length ? goods : all; // a note that carries only service lines still says what it is for
  const codes = [...new Set(rows.map((l) => l.assetCode).filter((x): x is string => !!x))];
  const assets = codes.length ? await prisma.asset.findMany({ where: { code: { in: codes } }, select: { code: true, serialNumber: true, type: true, model: { select: { code: true, series: { select: { brand: { select: { name: true } } } } } } } }) : [];
  const serial = new Map(assets.map((a) => [a.code, /^DCiT-/i.test(a.serialNumber) ? undefined : a.serialNumber])); // a serial we made up is never printed (rule 58)
  const what = new Map(assets.map((a) => [a.code, a.model ? `${a.model.series.brand.name} ${a.model.code}` : KIND[a.type] ?? String(a.type)]));
  const lines: LabelLine[] = rows.map((l) => ({ description: l.description, qty: l.delivered, assetCode: l.assetCode, serial: l.assetCode ? serial.get(l.assetCode) : undefined, machine: l.assetCode ? what.get(l.assetCode) : undefined }));
  const base = (process.env.PUBLIC_BASE_URL ?? "https://opth.ducheng-industrial.com").replace(/\/+$/, "");
  const e = c.entity;
  return {
    dnNo: dn.no, orderNo: o.no, deliverOn: dn.deliverOn.toISOString().slice(0, 10), driver: dn.driver?.name ?? undefined,
    customer: c.name, plant: plant?.name ?? undefined, address: dn.address ?? plant?.address ?? c.addressEn ?? c.addressLocal ?? undefined,
    contact: contact?.name ?? undefined, phone: contact?.phone ?? c.phone ?? undefined,
    customerPo: o.customerRef ?? undefined, customerRfq: o.customerRfqNo ?? undefined, customerGr: dn.customerGrNo ?? undefined,
    lines, packages: packagesOf(packages ?? dn.packages ?? 1),
    sender: { name: e.nameEn, address: e.addressEn ?? e.addressLocal ?? "", phone: e.phone ?? "" },
    logo: await logo(), qr: await QRCode.toDataURL(`${base}/service-orders/${o.no}/deliver/${dn.no}`, { margin: 0, width: 300, errorCorrectionLevel: "M" }),
    back: `/service-orders/${o.no}/deliver/${dn.no}`,
  };
}
