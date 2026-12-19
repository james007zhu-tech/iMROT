/**
 * 业务模式 (朱总 2026-11-09). The mode is picked first when an order is created and never changes; it decides the
 * documents, the margin floor and the inquiry/quote route. Pure — src/server/modes.ts reads the MD's floors.
 */
export const MODES = ["REPAIR", "PARTNER_REPAIR", "MAINTENANCE", "AUTOMATION_PROJECT", "DOMESTIC_TRADE", "INTERNATIONAL_TRADE", "SERVICE_CONSULTING"] as const;
export type Mode = (typeof MODES)[number];
export type Kind = "REPAIR" | "MAINTENANCE" | "OVERHAUL" | "CONTRACT" | "PARTS_SALE";

/** Floors decided 2026-11-09; the MD can change them on /admin (ModeRule). A quote below its floor needs the MD. */
export const DEFAULT_MARGIN_FLOOR: Record<Mode, number> = {
  REPAIR: 0.5, PARTNER_REPAIR: 0.33, MAINTENANCE: 0.5, AUTOMATION_PROJECT: 0.2, DOMESTIC_TRADE: 0.2, INTERNATIONAL_TRADE: 0.1,
  SERVICE_CONSULTING: 0.5, // 服务咨询 (2026-11-27): set like the other labour businesses until the MD decides otherwise on /admin
};

/** Sub-types a mode allows; the first is the default. 维保 is the only mode with a choice. */
export const MODE_KINDS: Record<Mode, Kind[]> = {
  REPAIR: ["REPAIR"], PARTNER_REPAIR: ["REPAIR"], MAINTENANCE: ["MAINTENANCE", "OVERHAUL", "CONTRACT"],
  AUTOMATION_PROJECT: ["REPAIR"], DOMESTIC_TRADE: ["PARTS_SALE"], INTERNATIONAL_TRADE: ["PARTS_SALE"],
  SERVICE_CONSULTING: ["REPAIR"],
};

/** Every mode is open since 2026-11-09 (flows 国际贸易-流程图-v1 and 自动化项目-流程图-v1). */
export const OPEN_MODES: readonly Mode[] = ["REPAIR", "PARTNER_REPAIR", "MAINTENANCE", "AUTOMATION_PROJECT", "DOMESTIC_TRADE", "INTERNATIONAL_TRADE", "SERVICE_CONSULTING"];

/** Trade orders carry SKUs only — no ATH (decided 2026-11-09; the one exception to "every record carries an asset"). */
/** An automation project starts without one too: what it delivers may be registered as an ATH after SAT (open point, 朱总). */
export const modeNeedsAsset = (m: Mode): boolean => m !== "DOMESTIC_TRADE" && m !== "INTERNATIONAL_TRADE" && m !== "AUTOMATION_PROJECT" && m !== "SERVICE_CONSULTING";
export const isProjectMode = (m: string | null | undefined): boolean => m === "AUTOMATION_PROJECT";
/** Orders without a machine (trade, projects): a quote the customer turns down is simply cancelled — no 客户拒绝报价 step. */
export const quoteJustCancels = (m: string | null | undefined): boolean => isTradeMode(m) || isProjectMode(m) || isConsultingMode(m);
export const isPartnerMode = (m: string | null | undefined): boolean => m === "PARTNER_REPAIR";
export const isTradeMode = (m: string | null | undefined): boolean => m === "DOMESTIC_TRADE" || m === "INTERNATIONAL_TRADE";
/**
 * 服务咨询 (朱总 2026-11-27): technical service and consulting — nothing is shipped and no machine is on the order.
 * QTTH → customer PO → the service → the customer's signed confirmation (acceptance sheet) → TITH → IVTH → RCTH.
 * No DNTH, no stock, no purchase for stock; every PO line is a service line.
 */
export const isConsultingMode = (m: string | null | undefined): boolean => m === "SERVICE_CONSULTING";
/**
 * 请款和税票分开 (朱总 2026-11-29): for the service businesses the IVTH goes out first (the request for payment) and the
 * TITH is a step of its own after it — both before the money is recorded. Goods (贸易) keep the two together: there the
 * tax invoice is due with the delivery. Projects invoice per milestone, exports carry no TITH at all.
 */
export const billsBeforeTax = (m: string | null | undefined): boolean => m === "REPAIR" || m === "PARTNER_REPAIR" || m === "MAINTENANCE" || m === "SERVICE_CONSULTING";
/** 简易维修 is offered on our own repairs only: a partner repair, a project and trade keep the customer's PO. */
export const simpleFlowAllowed = (m: string | null | undefined): boolean => m === "REPAIR";
/** 客户确认接受订单 (流程简化 §5.0, 朱总 2026-12-19): one click says the customer agreed — no PO of theirs needed — on our own repairs and on partner repairs alike. */
export const agreeAllowed = (m: string | null | undefined): boolean => m === "REPAIR" || m === "PARTNER_REPAIR";
/** Orders opened as customer + item lines (no machine): trade, and 服务咨询 whose lines are the services asked for. */
export const isItemMode = (m: string | null | undefined): boolean => isTradeMode(m) || isConsultingMode(m);

/** A trade order's QTTH renders as a quotation (30) and order confirmation (31) — no equipment, no findings. */
export const TRADE_QUOTE_TEMPLATE = "30";

/** One line of a customer's trade inquiry, as typed on the new-order page. */
/** 国际贸易 adds the HS code and the country of origin the customs entry needs (they carry over to the shipment). */
export type RequestLine = { sku?: string; description: string; qty: number; unit: string; neededBy?: string; hsCode?: string; origin?: string };
export function requestLinesFrom(rows: { sku?: string; description?: string; qty?: number; unit?: string; neededBy?: string; hsCode?: string; origin?: string }[]): RequestLine[] {
  return rows
    .map((r) => ({ sku: r.sku?.trim() || undefined, description: (r.description ?? "").trim(), qty: Number(r.qty) || 0, unit: r.unit?.trim() || "pcs", neededBy: r.neededBy || undefined, hsCode: r.hsCode?.trim() || undefined, origin: r.origin?.trim().toUpperCase() || undefined }))
    .filter((r) => r.qty > 0 && (r.description || r.sku))
    .map((r) => ({ ...r, description: r.description || r.sku! }));
}

/** The sub-type an order gets: the asked one when the mode allows it, else the mode's default. */
export function kindFor(mode: Mode, asked?: string | null): Kind {
  const allowed = MODE_KINDS[mode];
  return allowed.includes(asked as Kind) ? (asked as Kind) : allowed[0];
}

/** Orders created before modes existed: their kind says which mode they belong to. */
export function modeFromKind(kind: string): Mode {
  if (kind === "MAINTENANCE" || kind === "OVERHAUL" || kind === "CONTRACT") return "MAINTENANCE";
  if (kind === "PARTS_SALE") return "DOMESTIC_TRADE";
  return "REPAIR";
}

/** The MD's floor when one is set, the decided default otherwise. */
export function marginFloorFor(mode: string | null | undefined, rules?: Partial<Record<Mode, number>>): number {
  const m = (MODES as readonly string[]).includes(mode ?? "") ? (mode as Mode) : "REPAIR";
  return rules?.[m] ?? DEFAULT_MARGIN_FLOOR[m];
}

/** 转合作维修: only a REPAIR order, before a quote went out and before the acceptance lock. */
export const REOPEN_STATUSES = ["RECEIVED", "ASSIGNED", "DIAGNOSING", "QUOTE_PENDING"] as const;
export function reopenBlocker(o: { mode: string; status: string; lockedAt: Date | null; quoteSentAt: Date | null; transferredTo?: unknown }): string | null {
  if (o.mode !== "REPAIR") return "NOT_REPAIR_ORDER";
  if (o.transferredTo) return "ALREADY_TRANSFERRED";
  if (o.lockedAt) return "ORDER_LOCKED";
  if (o.quoteSentAt) return "QUOTE_ALREADY_SENT";
  if (!(REOPEN_STATUSES as readonly string[]).includes(o.status)) return "TRANSFER_TOO_LATE";
  return null;
}
