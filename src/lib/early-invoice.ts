/**
 * 验收前开票 · 带票交付 (朱总 2026-12-15 13:33). Some customers take the invoice with the goods and pay on receipt (美的):
 * for them the IVTH and the TITH may be issued once the customer's PO is confirmed, without waiting for acceptance.
 * Two switches: the customer marked 带票交付 by the MD, or — for any other customer — the MD's own permission on one order,
 * with a reason. Acceptance stays a step of its own and is done as always, on the customer's signed sheet or the portal
 * confirmation; issuing early does not stand in for it. The price is fixed by the invoice (a quote is not changed once an
 * invoice stands); the cost stays open until acceptance and finance's recognition after it.
 */
export const EARLY_STATUSES = ["IN_PROGRESS", "ACCEPTANCE_PENDING"] as const;
/** Modes that bill in a way of their own: projects per milestone, exports on the PFTH and the commercial invoice. */
const OWN_BILLING = ["AUTOMATION_PROJECT", "INTERNATIONAL_TRADE"];

type O = { status: string; mode: string | null; poStaleAt?: Date | null; invoiceEarlyAt?: Date | null; decline?: unknown; customer?: { invoiceWithDelivery?: boolean | null } | null };
/** Why this order may be invoiced before acceptance — the customer's mark or the MD's permission — or null. */
export function earlyInvoice(o: O): null | "CUSTOMER" | "MD" {
  if (!(EARLY_STATUSES as readonly string[]).includes(o.status) || o.decline || o.poStaleAt || OWN_BILLING.includes(o.mode ?? "")) return null;
  return o.customer?.invoiceWithDelivery ? "CUSTOMER" : o.invoiceEarlyAt ? "MD" : null;
}
/** Before acceptance at all (the statuses where the PO is confirmed and the work goes on). */
export const beforeAcceptance = (status: string) => (EARLY_STATUSES as readonly string[]).includes(status);
