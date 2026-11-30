/**
 * Pure state machines, shared by server code and tests.
 *  - Asset lifecycle: the only way back to IN_SERVICE is through ACCEPTANCE.
 *  - Service order: the nine words the customer sees, plus CANCELLED and DECLINED (客户拒绝报价, 2026-11-09).
 */

export const ASSET_STATUSES = ["ONBOARDED", "IN_SERVICE", "MAINTENANCE", "REPAIR", "OVERHAUL", "ACCEPTANCE", "SPARE", "RETIRED"] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];

export const ASSET_TRANSITIONS: Record<AssetStatus, readonly AssetStatus[]> = {
  ONBOARDED: ["IN_SERVICE", "SPARE", "RETIRED", "MAINTENANCE", "REPAIR", "OVERHAUL"], // a machine we took over may be reported for service before anyone marks it in service
  IN_SERVICE: ["MAINTENANCE", "REPAIR", "OVERHAUL", "RETIRED"],
  MAINTENANCE: ["ACCEPTANCE"],
  REPAIR: ["ACCEPTANCE"],
  OVERHAUL: ["ACCEPTANCE"],
  ACCEPTANCE: ["IN_SERVICE", "SPARE", "REPAIR"],
  SPARE: ["ONBOARDED", "REPAIR", "RETIRED"],
  RETIRED: [],
};

export function canTransitionAsset(from: AssetStatus, to: AssetStatus): boolean {
  return ASSET_TRANSITIONS[from].includes(to);
}

export const ORDER_STATUSES = ["RECEIVED", "ASSIGNED", "DIAGNOSING", "QUOTE_PENDING", "IN_PROGRESS", "ACCEPTANCE_PENDING", "ACCEPTED", "INVOICED", "CLOSED", "CANCELLED", "DECLINED"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  RECEIVED: ["ASSIGNED", "CANCELLED"],
  ASSIGNED: ["DIAGNOSING", "CANCELLED"],
  DIAGNOSING: ["QUOTE_PENDING", "IN_PROGRESS", "CANCELLED"],
  QUOTE_PENDING: ["IN_PROGRESS", "DECLINED", "CANCELLED"],
  IN_PROGRESS: ["ACCEPTANCE_PENDING"],
  ACCEPTANCE_PENDING: ["ACCEPTED", "DIAGNOSING"],
  ACCEPTED: ["INVOICED", "CLOSED"],
  INVOICED: ["CLOSED"],
  CLOSED: [],
  CANCELLED: [],
  // 客户拒绝报价: undo (only before a DNTH or TITH), the inspection-fee TITH, or close once the machine is back
  DECLINED: ["QUOTE_PENDING", "INVOICED", "CLOSED"],
};

/** Statuses outside the nine-word progress bar. */
export const OFF_TRACK: readonly OrderStatus[] = ["CANCELLED", "DECLINED"];

export function canTransitionOrder(from: OrderStatus, to: OrderStatus): boolean {
  return ORDER_TRANSITIONS[from].includes(to);
}

/** Which asset status an order step implies, by service kind. */
export function assetStatusForWork(kind: "REPAIR" | "MAINTENANCE" | "OVERHAUL" | "CONTRACT" | "PARTS_SALE"): AssetStatus | null {
  switch (kind) {
    case "REPAIR": return "REPAIR";
    case "MAINTENANCE": return "MAINTENANCE";
    case "CONTRACT": return "MAINTENANCE";
    case "OVERHAUL": return "OVERHAUL";
    default: return null;
  }
}

/** The customer-facing progress bar: index of the status among the nine visible words (CANCELLED, DECLINED → -1). */
export function portalStep(status: OrderStatus): number {
  const visible = ORDER_STATUSES.filter((s) => !OFF_TRACK.includes(s));
  return (visible as readonly OrderStatus[]).indexOf(status);
}
/**
 * 贸易业务均不需要派工 (朱总 2026-11-30): a trade order has nobody to dispatch and nothing to diagnose, so its progress bar
 * leaves those two words out — 已受理 → 待确认报价 → 执行中 → … An old trade order that was dispatched reads as 已受理.
 */
export const TRADE_SKIPS: readonly OrderStatus[] = ["ASSIGNED", "DIAGNOSING"];
/** The words of the progress bar for a mode and where the order stands among them (-1: off the track). */
export function progressOf(status: OrderStatus, mode?: string | null): { words: OrderStatus[]; at: number } {
  const trade = mode === "DOMESTIC_TRADE" || mode === "INTERNATIONAL_TRADE";
  const words = ORDER_STATUSES.filter((s) => !OFF_TRACK.includes(s) && !(trade && TRADE_SKIPS.includes(s)));
  if (OFF_TRACK.includes(status)) return { words, at: -1 };
  return { words, at: words.indexOf(trade && TRADE_SKIPS.includes(status) ? "RECEIVED" : status) };
}
