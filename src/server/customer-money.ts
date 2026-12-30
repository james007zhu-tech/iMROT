/**
 * 本客户的开票、回款、应收 — 只读 (朱总 2026-12-30, ruling A; from the 硅基员工's list #7: the bots of six customers could
 * not cross-check invoices against payments because the ledger is finance-only). The ledger STAYS finance-only: this
 * reads what the customer's own orders carry — invoices and what was received against them — and nothing else. No
 * expense, commission, cost, margin or supplier figure is in it. Who: the MD and finance, and Sales for the customers
 * they may open (a 硅基 KAM: its own customers).
 */
import { prisma } from "@/lib/db";
import { hasRole } from "@/lib/caps";
import { localIso } from "@/lib/dates";
import { ownCustomers } from "@/server/scope";

export interface CustomerMoney {
  customer: string; name: string; currency: string; termDays: number;
  totals: { invoiced: number; received: number; withheld: number; outstanding: number; overdue: number; open: number };
  invoices: { no: string; taxInvoice: string | null; order: string; customerRef: string | null; issued: string; due: string | null; amount: number; received: number; withheld: number; outstanding: number; paidOn: string | null; daysLate: number }[];
}

export async function customerMoney(input: { actorCode: string; customerCode: string; since?: string }, now = new Date()): Promise<CustomerMoney> {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD", "FINANCE", "SALES")) throw new Error("NO_PERMISSION");
  const c = await prisma.customer.findFirst({ where: { AND: [{ code: input.customerCode.trim().toUpperCase() }, hasRole(actor, "MD", "FINANCE") ? {} : await ownCustomers({ id: actor.id, role: actor.role })] }, select: { id: true, code: true, name: true, defaultCurrency: true, paymentTermDays: true } });
  if (!c) throw new Error(`CUSTOMER_NOT_YOURS:${input.customerCode}`);
  const since = input.since && /^\d{4}-\d{2}-\d{2}$/.test(input.since) ? new Date(`${input.since}T00:00:00+07:00`) : undefined;
  const rows = await prisma.invoice.findMany({
    where: { cancelledAt: null, serviceOrder: { customerId: c.id }, ...(since ? { issuedAt: { gte: since } } : {}) },
    orderBy: { issuedAt: "desc" }, take: 500,
    select: { no: true, issuedAt: true, dueAt: true, amountDue: true, paidAmount: true, whtAmount: true, paidAt: true, currency: true, taxInvoice: { select: { no: true } }, serviceOrder: { select: { no: true, customerRef: true } } },
  });
  const day = (d: Date | null) => (d ? localIso(d)?.slice(0, 10) ?? null : null), r2 = (n: number) => Math.round(n * 100) / 100;
  const invoices = rows.map((i) => {
    const amount = Number(i.amountDue), received = Number(i.paidAmount ?? 0), withheld = Number(i.whtAmount ?? 0), outstanding = r2(Math.max(0, amount - received - withheld));
    const due = i.dueAt ?? new Date(i.issuedAt.getTime() + c.paymentTermDays * 86_400_000);
    return { no: i.no, taxInvoice: i.taxInvoice?.no ?? null, order: i.serviceOrder.no, customerRef: i.serviceOrder.customerRef, issued: day(i.issuedAt)!, due: day(due), amount, received, withheld, outstanding, paidOn: day(i.paidAt), daysLate: outstanding > 0 ? Math.max(0, Math.floor((now.getTime() - due.getTime()) / 86_400_000)) : 0 };
  });
  const sum = (f: (x: (typeof invoices)[number]) => number) => r2(invoices.reduce((s, x) => s + f(x), 0));
  return {
    customer: c.code, name: c.name, currency: rows[0]?.currency ?? c.defaultCurrency, termDays: c.paymentTermDays,
    totals: { invoiced: sum((x) => x.amount), received: sum((x) => x.received), withheld: sum((x) => x.withheld), outstanding: sum((x) => x.outstanding), overdue: sum((x) => (x.daysLate > 0 ? x.outstanding : 0)), open: invoices.filter((x) => x.outstanding > 0).length },
    invoices,
  };
}
