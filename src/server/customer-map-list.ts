/** The drill-down list of the customer map (开发说明 §13.5): the same rows for the page and for the Excel export. */
import { prisma } from "@/lib/db";
import { customersOf, devices, periodOf, type Device, type MapState } from "@/server/customer-map";

type Me = { id: string; code: string; role: string; extraRoles?: string[] | null };
export type ListRow = Omit<Device, "state" | "since"> & { state: MapState; since: Date | null };

export async function deviceRows(me: Me, q: Record<string, string | undefined> & { state: MapState }) {
  const period = periodOf(q.period, q.from, q.to);
  const site = q.site || undefined;
  let title = "";
  if (site) {
    const scope = await customersOf(me, {});
    if (site.startsWith("cust:")) title = (await prisma.customer.findFirst({ where: { AND: [{ id: site.slice(5) }, scope] }, select: { name: true } }))?.name ?? "";
    else if (site.startsWith("c:")) title = (await prisma.customer.findFirst({ where: { AND: [{ id: site.slice(2) }, scope] }, select: { name: true } }))?.name ?? "";
    else { const p = await prisma.plant.findFirst({ where: { id: site, customer: scope }, select: { name: true, customer: { select: { name: true } } } }); title = p ? `${p.customer.name} · ${p.name}` : ""; }
  }
  if (q.state === "drives") {
    const scope = await customersOf(me, { salesId: q.sales || undefined });
    const where = { type: (q.type || "VFD") as never, status: "IN_SERVICE" as const, customer: scope, ...(site ? (site.startsWith("cust:") ? { customerId: site.slice(5) } : site.startsWith("c:") ? { customerId: site.slice(2), plantId: null } : { plantId: site }) : {}) };
    const as = await prisma.asset.findMany({ where, orderBy: { code: "asc" }, take: 2000, select: { code: true, serialNumber: true, type: true, location: true, customerId: true, plantId: true, installedAt: true, model: { select: { code: true } }, customer: { select: { code: true, name: true } }, plant: { select: { name: true } } } });
    const rows: ListRow[] = as.map((a) => ({ state: "drives", assetCode: a.code, serial: a.serialNumber, type: a.type, model: a.model?.code ?? null, location: a.location, customerId: a.customerId ?? "", customerCode: a.customer?.code ?? "", customerName: a.customer?.name ?? "", site: a.plantId ?? `c:${a.customerId}`, siteName: a.plant?.name ?? "", holder: "SITE", since: a.installedAt, days: 0, late: false, orderNo: null, step: null, docs: {} }));
    return { rows, title, period };
  }
  const all = await devices(me, { salesId: q.sales || undefined, type: q.type || undefined, from: period.from, to: period.to, site });
  const rows: ListRow[] = all.filter((d) => d.state === q.state).sort((a, b) => (q.state === "done" ? b.since.getTime() - a.since.getTime() : b.days - a.days));
  return { rows, title, period };
}
