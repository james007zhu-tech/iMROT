/**
 * Quote lines as a customer paper prints them — one priced row per machine (朱总 2026-12-12, src/lib/quote-group.ts).
 * One place for the quotation, the order confirmation, the invoice and the tax invoice, so they can never disagree.
 */
import { prisma } from "@/lib/db";
import { byMachine, sameTotal, type PrintedLine } from "@/lib/quote-group";

type RowLine = { lineNo: number; assetCode: string | null; description: string; descriptionLocal: string | null; qty: unknown; unit: string; unitPrice: unknown; amount: unknown; leadDays: number | null; customerDocNo: string | null; part?: { sku: string } | null };
type RowAsset = { code: string; type: string; serialNumber: string; model?: { code: string; series: { name: string; brand: { name: string } } } | null };
/** The machine as it heads its row: brand, series and model, and the maker's serial number (never the number we made up for a plate we could not read). */
const machineLabels = (assets: RowAsset[]) => new Map(assets.map((a) => [a.code, { name: a.model ? `${a.model.series.brand.name} ${a.model.series.name} ${a.model.code}`.replace(/\s+/g, " ").trim() : a.type, serial: /^DCiT-/i.test(a.serialNumber) ? null : a.serialNumber }]));
/** Quote lines → the rows a customer paper prints: one per machine (src/lib/quote-group.ts); as typed when grouping would move a total by a cent. */
export function printedRows(lines: RowLine[], assets: RowAsset[]): PrintedLine[] {
  const plain = lines.map((l) => ({ lineNo: l.lineNo, assetCode: l.assetCode, description: l.description, descriptionLocal: l.descriptionLocal, qty: Number(l.qty), unit: l.unit, unitPrice: Number(l.unitPrice), amount: Number(l.amount), leadDays: l.leadDays, customerDocNo: l.customerDocNo, sku: l.part?.sku ?? null }));
  const rows = byMachine(plain, machineLabels(assets));
  return sameTotal(plain, rows) ? rows : byMachine(plain, undefined, false);
}
/** The same rows for the invoice and, at the moment it is issued, the tax invoice. */
export async function orderInvoiceRows(orderId: string): Promise<PrintedLine[]> {
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: orderId }, select: { lines: { orderBy: { lineNo: "asc" }, include: { part: { select: { sku: true } } } }, assets: { select: { asset: { include: { model: { include: { series: { include: { brand: true } } } } } } } } } });
  return printedRows(o.lines, o.assets.map((x) => x.asset));
}
