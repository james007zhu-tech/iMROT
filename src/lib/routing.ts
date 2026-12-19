/**
 * 自修还是合作维修 — the built-in default per machine type (流程简化 §2.3, 朱总 2026-12-19: "电机、数控、伺服走合作，其余自修";
 * of these only MOTOR is a machine type of its own here). The MD's table (RepairRoutingRule) overrides it type by type.
 */
export type Route = "SELF" | "PARTNER";
export const ASSET_TYPES = ["VFD", "MOTOR", "PLC", "PANEL", "DRIVE_TRAIN", "SENSOR", "OTHER"] as const;
export const DEFAULT_ROUTE: Record<string, Route> = { VFD: "SELF", MOTOR: "PARTNER", PLC: "SELF", PANEL: "SELF", DRIVE_TRAIN: "SELF", SENSOR: "SELF", OTHER: "SELF" };
/** Why the receiver went against the table (a choice, plus a note when it is OTHER). */
export const ROUTE_REASONS = ["CUSTOMER_ASKED", "WE_CAN", "WE_CANNOT", "PARTNER_BUSY", "OTHER"] as const;

export function routeOf(type: string, table: Record<string, { mode: Route } | undefined>): Route {
  return table[type]?.mode ?? DEFAULT_ROUTE[type] ?? "SELF";
}
/** A choice differs from the table when the way differs, or the partner differs from the table's own partner. */
export function isOverride(def: { mode: Route; partnerId?: string | null }, chosen: { mode: Route; partnerId?: string | null }): boolean {
  return def.mode !== chosen.mode || (chosen.mode === "PARTNER" && !!def.partnerId && !!chosen.partnerId && def.partnerId !== chosen.partnerId);
}
