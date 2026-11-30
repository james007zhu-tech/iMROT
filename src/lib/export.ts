/**
 * 国际贸易 (international trade, flow 2026-11-09). Pure rules shared by the new-order page, the quote, the shipment step
 * and the reports. The order is quoted in a foreign currency on Incoterms 2020; goods leave on one shipment (DNTH),
 * which carries the packing list (template 34); the commercial invoice is an IVTH (template 33) issued with it.
 *
 * VAT: an export of goods is zero-rated (Revenue Code s.80/1) and no TITH is issued — the export entry stands in for it.
 * That is how the system behaves until the accountant confirms (decision doc 2026-11-09, open point); the rate lives here.
 * No new number prefixes: the commercial invoice uses the IVTH number, the packing list the DNTH number.
 */
export const INCOTERMS = ["EXW", "FCA", "FAS", "FOB", "CFR", "CIF", "CPT", "CIP", "DAP", "DPU", "DDP"] as const;
export type Incoterm = (typeof INCOTERMS)[number];
export const SHIP_MODES = ["SEA", "AIR", "ROAD", "COURIER"] as const;
export type ShipMode = (typeof SHIP_MODES)[number];
export const EXPORT_CURRENCIES = ["USD", "EUR", "CNY", "JPY", "THB"] as const;
export const EXPORT_VAT_RATE = 0;

export interface TradeTerms {
  currency: string; incoterm: Incoterm; place: string; destCountry: string; destPort?: string;
  shipMode: ShipMode; paymentTerms: string; paymentDays: number;
  /** 预付款 (朱总 2026-11-30: 客户确认 → 收预付款并开收据 → 向供应商下采购单): the share of the PFTH paid before we order from the supplier; 0 = none */
  advancePct?: number;
  /** costs of the Incoterm that are not quoted as a line of their own: they are in the price of the goods (the PFTH says so) */
  chargesIncluded?: ChargeKind[];
  /** how many times the PFTH was changed after it was first made out (it keeps its number; the paper prints "Rev. n") */
  pfRev?: number;
}

/**
 * 报价按 Incoterm 调整 (朱总 2026-11-30: PFTH "其中的报价应该根据 incoterm 来调整"). Under each Incoterms 2020 rule the
 * seller bears the costs up to a point; those costs are quoted on the PFTH as lines of their own after the goods, and
 * the total is the price on that term ("TOTAL CIF Shanghai"). This table says which costs belong to which term:
 *   EXW  nothing beyond the goods, packed, at our door
 *   FCA  to the named place, cleared for export
 *   FAS  to the port alongside the vessel, cleared for export
 *   FOB  + loaded on board (origin terminal charges)
 *   CFR  + freight to the port of destination          CIF  + insurance
 *   CPT  FCA + carriage to the named destination        CIP  + insurance
 *   DAP  to the named place at destination, not unloaded, not cleared for import
 *   DPU  + unloaded there                               DDP  DAP + import clearance, duty and taxes
 * A cost of the term is either a line with its amount or ticked "in the price of the goods" — it is never left open.
 */
export const CHARGE_KINDS = ["INLAND", "EXPORT_CLEARANCE", "ORIGIN_CHARGES", "MAIN_CARRIAGE", "INSURANCE", "DEST_DELIVERY", "UNLOADING", "IMPORT_CLEARANCE"] as const;
export type ChargeKind = (typeof CHARGE_KINDS)[number];
const TO_PORT: ChargeKind[] = ["INLAND", "EXPORT_CLEARANCE"];
export const INCOTERM_CHARGES: Record<Incoterm, ChargeKind[]> = {
  EXW: [], FCA: TO_PORT, FAS: TO_PORT, FOB: [...TO_PORT, "ORIGIN_CHARGES"],
  CFR: [...TO_PORT, "ORIGIN_CHARGES", "MAIN_CARRIAGE"], CIF: [...TO_PORT, "ORIGIN_CHARGES", "MAIN_CARRIAGE", "INSURANCE"],
  CPT: [...TO_PORT, "MAIN_CARRIAGE"], CIP: [...TO_PORT, "MAIN_CARRIAGE", "INSURANCE"],
  DAP: [...TO_PORT, "ORIGIN_CHARGES", "MAIN_CARRIAGE", "DEST_DELIVERY"], DPU: [...TO_PORT, "ORIGIN_CHARGES", "MAIN_CARRIAGE", "DEST_DELIVERY", "UNLOADING"],
  DDP: [...TO_PORT, "ORIGIN_CHARGES", "MAIN_CARRIAGE", "DEST_DELIVERY", "IMPORT_CLEARANCE"],
};
export const isChargeKind = (k: unknown): k is ChargeKind => (CHARGE_KINDS as readonly string[]).includes(String(k));
/** The wording of a cost line on the paper (English: the PFTH goes abroad). */
export function chargeLabel(kind: ChargeKind, t: Pick<TradeTerms, "place" | "destPort" | "destCountry" | "shipMode">): string {
  const dest = t.destPort || t.destCountry, sea = t.shipMode === "SEA", air = t.shipMode === "AIR" || t.shipMode === "COURIER";
  switch (kind) {
    case "INLAND": return "Inland transport to port / place of delivery";
    case "EXPORT_CLEARANCE": return "Export customs clearance and documents";
    case "ORIGIN_CHARGES": return sea ? "Origin terminal handling and loading on board" : "Origin terminal handling";
    case "MAIN_CARRIAGE": return `${sea ? "Ocean freight" : air ? "Air freight" : "Freight"} to ${dest}`;
    case "INSURANCE": return "Cargo insurance";
    case "DEST_DELIVERY": return `Destination charges and delivery to ${dest}`;
    case "UNLOADING": return "Unloading at destination";
    case "IMPORT_CLEARANCE": return "Import clearance, duties and taxes";
  }
}
/** A cost in two or three words — for the note on the paper that says what is in the price of the goods. */
export const CHARGE_SHORT: Record<ChargeKind, string> = { INLAND: "inland transport", EXPORT_CLEARANCE: "export clearance", ORIGIN_CHARGES: "origin handling", MAIN_CARRIAGE: "freight", INSURANCE: "insurance", DEST_DELIVERY: "destination delivery", UNLOADING: "unloading", IMPORT_CLEARANCE: "import clearance and duties" };
/**
 * What the term asks for and the quote does not answer: the kinds that are neither a line with an amount nor ticked as
 * included in the goods. `lines` are the quote's cost lines ({charge, amount}).
 */
export function chargesMissing(incoterm: Incoterm, lines: { charge?: string | null; amount: number }[], included: readonly string[] | null | undefined): ChargeKind[] {
  return INCOTERM_CHARGES[incoterm].filter((k) => !(included ?? []).includes(k) && !lines.some((l) => l.charge === k && l.amount > 0));
}
/** The advance on a PFTH total. */
export const advanceOf = (total: number, pct: number | null | undefined): number => Math.round(total * Math.min(100, Math.max(0, Number(pct ?? 0))) ) / 100;
/** "TOTAL CIF Shanghai" */
export const totalLabel = (t: Pick<TradeTerms, "incoterm" | "place">) => `TOTAL ${t.incoterm} ${t.place}`;

/** Validates what the new-order page sent. Errors: TRADE_TERMS_REQUIRED:<field>, BAD_INCOTERM, BAD_CURRENCY. */
export function tradeTermsFrom(raw: Partial<Record<keyof TradeTerms, unknown>>): TradeTerms {
  const s = (k: keyof TradeTerms) => String(raw[k] ?? "").trim();
  const need = (k: keyof TradeTerms) => { const v = s(k); if (!v) throw new Error(`TRADE_TERMS_REQUIRED:${k}`); return v; };
  const incoterm = need("incoterm").toUpperCase();
  if (!(INCOTERMS as readonly string[]).includes(incoterm)) throw new Error(`BAD_INCOTERM:${incoterm}`);
  const currency = need("currency").toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error(`BAD_CURRENCY:${currency}`);
  const mode = (s("shipMode") || "SEA").toUpperCase();
  const days = Math.max(0, Math.round(Number(raw.paymentDays ?? 0)) || 0);
  const adv = Number(raw.advancePct ?? 0);
  if (!(adv >= 0 && adv <= 100)) throw new Error(`BAD_ADVANCE:${String(raw.advancePct)}`);
  return {
    currency, incoterm: incoterm as Incoterm, place: need("place"), destCountry: need("destCountry"), destPort: s("destPort") || undefined,
    shipMode: (SHIP_MODES as readonly string[]).includes(mode) ? (mode as ShipMode) : "SEA", paymentTerms: need("paymentTerms"), paymentDays: days,
    advancePct: Math.round(adv * 100) / 100,
    ...(Array.isArray(raw.chargesIncluded) ? { chargesIncluded: (raw.chargesIncluded as unknown[]).filter(isChargeKind) } : {}),
    ...(Number(raw.pfRev) > 0 ? { pfRev: Math.round(Number(raw.pfRev)) } : {}),
  };
}

/** "FOB Laem Chabang (Incoterms 2020)" — the delivery term as printed. */
export const incotermLine = (t: Pick<TradeTerms, "incoterm" | "place">) => `${t.incoterm} ${t.place} (Incoterms® 2020)`;

/** One line of the shipment: a PO line with what customs and the forwarder need. */
export interface ShipLine {
  key: string; lineNo: number; sku?: string; description: string; hsCode: string; origin: string;
  qty: number; unit: string; packages: number; netKg: number; grossKg: number; unitPrice: number; amount: number;
}
export interface Shipping {
  shipMode: ShipMode; portLoading: string; portDischarge: string; packageKind: string; marks?: string; cbm?: number;
  forwarder?: string; vessel?: string; etd: string; eta?: string; blNo?: string; exportEntryNo?: string; shippedAt?: string;
  lines: ShipLine[];
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
export function shipTotals(lines: Pick<ShipLine, "packages" | "netKg" | "grossKg" | "amount">[]) {
  return {
    packages: lines.reduce((s, l) => s + (l.packages || 0), 0), netKg: r3(lines.reduce((s, l) => s + (l.netKg || 0), 0)),
    grossKg: r3(lines.reduce((s, l) => s + (l.grossKg || 0), 0)), amount: Math.round(lines.reduce((s, l) => s + (l.amount || 0), 0) * 100) / 100,
  };
}

/**
 * What stops the commercial invoice and packing list from being issued. Customs needs, per line, the HS code
 * (6–10 digits), the country of origin and the weights; gross weight is never below net.
 */
export function shipmentProblems(s: Pick<Shipping, "portLoading" | "portDischarge" | "etd" | "lines">): string[] {
  const out: string[] = [];
  if (!s.portLoading?.trim()) out.push("PORT_LOADING");
  if (!s.portDischarge?.trim()) out.push("PORT_DISCHARGE");
  if (!s.etd) out.push("ETD");
  if (!s.lines.length) out.push("NO_LINES");
  for (const l of s.lines) {
    if (!/^\d{4}(\.?\d{2}){1,3}$/.test(l.hsCode.trim())) out.push(`HS_CODE:${l.lineNo}`);
    if (!l.origin.trim()) out.push(`ORIGIN:${l.lineNo}`);
    if (!(l.packages > 0)) out.push(`PACKAGES:${l.lineNo}`);
    if (!(l.netKg > 0) || !(l.grossKg >= l.netKg)) out.push(`WEIGHT:${l.lineNo}`);
  }
  return out;
}

/** What still has to be filled before the shipment counts as gone: the B/L or AWB number and the actual departure. */
export function shippedProblems(s: Pick<Shipping, "blNo" | "shippedAt">): string[] {
  return [...(!s.blNo?.trim() ? ["BL_NO"] : []), ...(!s.shippedAt ? ["SHIPPED_AT"] : [])];
}

/** The carrier document's name by transport mode: bill of lading by sea, air waybill by air, CMR by road. */
export const transportDoc = (m: ShipMode) => (m === "AIR" || m === "COURIER" ? "AWB" : m === "ROAD" ? "CMR" : "B/L");

/**
 * 出口单证 (朱总 2026-11-10): before an export order can be completed the signed/issued copies must be on the order —
 * packing list, B/L (or AWB / CMR) and the export entry; under a D-term (DAP, DPU, DDP) delivery ends at destination,
 * so the consignee's proof of delivery is needed too.
 */
export const EXPORT_DOC_KINDS = ["EXPORT_PACKING_LIST", "EXPORT_BL", "EXPORT_ENTRY", "EXPORT_POD"] as const;
export type ExportDocKind = (typeof EXPORT_DOC_KINDS)[number];
export function requiredExportDocs(incoterm: string | undefined): ExportDocKind[] {
  return ["EXPORT_PACKING_LIST", "EXPORT_BL", "EXPORT_ENTRY", ...(incoterm?.startsWith("D") ? (["EXPORT_POD"] as ExportDocKind[]) : [])];
}
export function missingExportDocs(incoterm: string | undefined, attachments: { kind?: string }[] | null | undefined): ExportDocKind[] {
  const have = new Set((attachments ?? []).map((a) => a.kind));
  return requiredExportDocs(incoterm).filter((k) => !have.has(k));
}
/** What stops "project complete" on an export order: delivery per Incoterm, every payment in, every document uploaded. */
export function exportCloseBlockers(o: { incoterm?: string; shipped: boolean; unpaid: number; attachments: { kind?: string }[] | null | undefined }): string[] {
  return [...(o.shipped ? [] : ["NOT_SHIPPED"]), ...(o.unpaid > 0 ? ["UNPAID"] : []), ...missingExportDocs(o.incoterm, o.attachments)];
}
