import { partHref } from "@/lib/part-href";
import { fifoOf } from "@/server/fifo";
import { can } from "@/lib/caps";
import { currentEmployee } from "@/server/auth";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { btnGhost, inputCls, PAGE_SIZE, PageHeader, Pager, Table, Tag } from "@/components/ui";

export const dynamic = "force-dynamic";

import { sortOf } from "@/lib/sort";
import { localIso } from "@/lib/dates";
import type { Prisma } from "@prisma/client";
import { NavTitle } from "@/components/NavTitle";
import { Flash } from "@/components/Flash";
import { areaOf, byBin, inBin } from "@/lib/bin";
import { setBinAction } from "./actions";
import { partIdsMatching } from "@/server/scm";
export default async function Parts({ searchParams }: { searchParams: Promise<{ q?: string; movement?: string; order?: string; page?: string; sort?: string; loc?: string; ok?: string; error?: string }> }) {
  const { q, movement, order, page, sort, loc, ok, error } = await searchParams;
  const so = sortOf<Prisma.PartOrderByWithRelationInput>(sort, { sku: (d) => ({ sku: d }), name: (d) => ({ name: d }), brand: (d) => ({ brand: { name: d } }), cost: (d) => ({ lastCost: { sort: d, nulls: "last" } }),
    received: () => ({ sku: "asc" }), onhand: () => ({ sku: "asc" }), loc: () => ({ sku: "asc" }) }, "sku", { q, movement, order, loc }); // received / onhand are worked out from the stock movements, below
  const pg = Math.max(1, Number(page) || 1);
  const [t, u, me] = await Promise.all([getTranslations("common"), getTranslations("ui"), currentEmployee()]);
  const seeCost = can.cost(me);
  // 料号检索容错 (2026-12-23): `SKKT570` finds `DAN-SKKT 570/16 E` — spaces and punctuation do not stand between a search and its part
  const where = q ? { id: { in: await partIdsMatching(q) } } : undefined;
  // 库位 (朱总 2026-12-02): filter by area or shelf ("A", "A-03", "-" = no place yet); the places in use are offered as chips
  const places = await prisma.part.findMany({ where: { binLocation: { not: null } }, select: { binLocation: true } });
  const areas = [...places.reduce((m, p) => m.set(areaOf(p.binLocation), (m.get(areaOf(p.binLocation)) ?? 0) + 1), new Map<string, number>())].sort((a, b) => a[0].localeCompare(b[0], "en", { numeric: true }));
  const noPlace = await prisma.part.count({ where: { binLocation: null } });
  let total = await prisma.part.count({ where });
  const qs = (n: number) => `?${new URLSearchParams({ ...(q ? { q } : {}), ...(movement ? { movement } : {}), ...(order ? { order } : {}), ...(loc ? { loc } : {}), ...(so.key ? { sort: so.key } : {}), page: String(n) })}`;
  // 按入库时间 / 库存数量排序 (朱总 2026-11-28): neither is a column of the part — the last receipt and the quantity on hand come from the movements
  const lastIn = new Map((await prisma.stockMovement.groupBy({ by: ["partId"], where: { direction: "IN", partId: { not: null }, reversalOf: null, reversedBy: null }, _max: { movedAt: true } })).map((g) => [g.partId!, g._max.movedAt]));
  let pageIds: string[] | null = null;
  if (so.field === "received" || so.field === "onhand" || so.field === "loc" || loc) {
    let ids = (await prisma.part.findMany({ where, select: { id: true, sku: true, binLocation: true }, orderBy: { sku: "asc" } }));
    if (loc) { ids = ids.filter((x) => inBin(x.binLocation, loc)); total = ids.length; }
    // by shelf (the way one walks the store): asked for, or whenever a place is filtered and no other order was chosen
    if (so.field === "loc" || (loc && !so.key)) { ids.sort(byBin); if (so.field === "loc" && so.desc) { const placed = ids.filter((x) => x.binLocation).reverse(); ids = [...placed, ...ids.filter((x) => !x.binLocation)]; } pageIds = ids.slice((pg - 1) * PAGE_SIZE, pg * PAGE_SIZE).map((x) => x.id); }
    else if (so.field !== "received" && so.field !== "onhand") pageIds = ids.slice((pg - 1) * PAGE_SIZE, pg * PAGE_SIZE).map((x) => x.id);
    else {
    const qty = so.field === "onhand" ? new Map<string, number>() : null;
    if (qty) for (const g of await prisma.stockMovement.groupBy({ by: ["partId", "direction"], where: { partId: { not: null } }, _sum: { qty: true } })) qty.set(g.partId!, (qty.get(g.partId!) ?? 0) + (g.direction === "IN" ? 1 : -1) * Number(g._sum.qty ?? 0));
    const val = (id: string) => (qty ? qty.get(id) ?? 0 : lastIn.get(id)?.getTime() ?? null);
    ids.sort((a, b) => { const x = val(a.id), y = val(b.id); if (x == null || y == null) return x == null && y == null ? 0 : x == null ? 1 : -1; return so.desc ? y - x : x - y; }); // never received: last, either way
    pageIds = ids.slice((pg - 1) * PAGE_SIZE, pg * PAGE_SIZE).map((x) => x.id);
    }
  }
  const found = await prisma.part.findMany({ where: pageIds ? { id: { in: pageIds } } : where, ...(pageIds ? {} : { skip: (pg - 1) * PAGE_SIZE, take: PAGE_SIZE, orderBy: so.orderBy }), include: { brand: true, movements: { select: { direction: true, qty: true, warehouse: true } }, _count: { select: { bomLines: true } } } });
  const parts = pageIds ? pageIds.map((id) => found.find((x) => x.id === id)!).filter(Boolean) : found;
  const fifo = seeCost ? await fifoOf(parts.map((p) => p.id)) : new Map(); // N-41: 库存金额 = what is left in the batches at their own costs — the same figure as the report and the part page
  const onHand = (p: (typeof parts)[number]) => p.movements.reduce((s, m) => s + (m.direction === "IN" ? 1 : -1) * Number(m.qty), 0);
  // more than one warehouse holding the part: say where it lies (the figure itself is the sum — the same one every page shows)
  const where2 = (p: (typeof parts)[number]) => { const by = new Map<string, number>(); for (const m of p.movements) by.set(m.warehouse, (by.get(m.warehouse) ?? 0) + (m.direction === "IN" ? 1 : -1) * Number(m.qty)); const live = [...by].filter(([, n]) => Math.abs(n) > 1e-9); return live.length > 1 ? live.map(([w, n]) => `${w} ${n}`).join(" · ") : ""; };
  const mayBin = can.stock(me), here = `/parts${qs(pg)}`;
  const mvHref = `/parts/movement${movement || order ? `?${new URLSearchParams({ ...(movement ? { direction: movement } : {}), ...(order ? { order } : {}) })}` : ""}`;
  return (
    <div className="space-y-4">
      <PageHeader title={<NavTitle k="stock" />} badge={<Tag>{total}</Tag>} actions={<><Link href="/purchasing/inquiries" className="text-sm text-blue hover:underline">PRTH →</Link>{can.purchasing(me) && <><Link href="/purchasing/orders" className="text-sm text-blue hover:underline">POTH →</Link><Link href="/suppliers" className="text-sm text-blue hover:underline">{u("suppliers")} →</Link></>}<Link href={mvHref} className={btnGhost}>{u("newMovement")}</Link></>} newHref="/parts/new" newLabel={u("newPart")} />
      <Flash ok={ok} error={error} />
      <form className="flex flex-wrap items-center gap-2">{so.key && <input type="hidden" name="sort" value={so.key} />}<input name="q" defaultValue={q} placeholder={u("searchParts")} className={`${inputCls} max-w-sm`} /><input name="loc" defaultValue={loc} placeholder={u("binFilterPh")} className={`${inputCls} !w-40 font-mono uppercase`} /><button className={btnGhost}>{t("search")}</button>
        <a href={`/api/parts/stocktake?${new URLSearchParams({ ...(q ? { q } : {}), ...(loc ? { loc } : {}) })}`} className={`${btnGhost} ml-auto`}>{u("binSheet")}</a>
      </form>
      <div className="flex flex-wrap items-center gap-1.5 text-sm">
        <span className="text-navy/65">{u("binLabel")}</span>
        <Link href={`/parts?${new URLSearchParams({ ...(q ? { q } : {}), sort: "loc" })}`} className={`whitespace-nowrap rounded-full border px-3 py-1 ${!loc ? "border-navy bg-navy text-white" : "border-navy/25 text-navy/75 hover:border-navy"}`}>{u("binAll")}</Link>
        {areas.map(([a, n]) => <Link key={a} href={`/parts?${new URLSearchParams({ ...(q ? { q } : {}), loc: a })}`} className={`whitespace-nowrap rounded-full border px-3 py-1 font-mono ${loc?.toUpperCase() === a ? "border-navy bg-navy text-white" : "border-navy/25 text-navy/75 hover:border-navy"}`}>{a} <span className="font-sans text-xs opacity-75">{n}</span></Link>)}
        {noPlace > 0 && <Link href={`/parts?${new URLSearchParams({ ...(q ? { q } : {}), loc: "-" })}`} className={`whitespace-nowrap rounded-full border px-3 py-1 ${loc === "-" ? "border-alert bg-alert text-white" : "border-alert/60 text-alert-ink hover:border-alert"}`}>{u("binNone")} <span className="text-xs opacity-75">{noPlace}</span></Link>}
      </div>
      <div className="rounded-xl border bg-white p-2">
        <Table head={[so.th("loc", u("binLabel")), so.th("sku", t("sku")), so.th("name", t("name")), so.th("brand", t("brand")), so.th("onhand", t("onHand")), so.th("received", u("lastReceived")), t("inBoms"), ...(seeCost ? [so.th("cost", t("lastCost")), u("stockValue")] : [])]}>
          {parts.map((p) => { const n = onHand(p); return <tr key={p.id}><td className="whitespace-nowrap">{mayBin ? <form action={setBinAction.bind(null, p.sku, here)} data-nodraft className="flex items-center gap-1"><input name="binLocation" defaultValue={p.binLocation ?? ""} aria-label={u("binLabel")} placeholder="—" className={`h-9 w-24 rounded-md border px-2 font-mono text-sm uppercase ${p.binLocation ? "border-navy/25" : "border-alert/60 bg-alert/5"}`} /><button className="h-9 rounded-md border border-navy/35 px-2 text-xs font-semibold text-navy hover:bg-navy/5">{t("save")}</button></form> : <span className="font-mono">{p.binLocation ?? "—"}</span>}</td><td><Link href={partHref(p.sku)} className="font-mono text-blue hover:underline">{p.sku}</Link></td><td>{p.name}{p.nameLocal ? <span className="block text-xs text-navy/70">{p.nameLocal}</span> : null}</td><td>{p.brand?.name ?? ""}</td><td>{p.safetyStock != null && n < p.safetyStock ? <Tag hot>{n}</Tag> : n}{where2(p) ? <span className="block text-xs text-navy/60">{where2(p)}</span> : null}</td><td className="whitespace-nowrap">{lastIn.get(p.id) ? localIso(lastIn.get(p.id)!)!.slice(0, 10) : "—"}</td><td>{p._count.bomLines}</td>{seeCost && <td>{p.lastCost != null ? `${p.lastCostCurrency} ${Number(p.lastCost).toFixed(2)}` : ""}</td>}{seeCost && <td className="whitespace-nowrap text-right tabular-nums">{fifo.get(p.id)?.value ? fifo.get(p.id)!.value.toFixed(2) : ""}</td>}</tr>; })}
          {parts.length === 0 && <tr><td colSpan={9} className="py-6 text-center text-navy/60">{t("noParts")}</td></tr>}
        </Table>
        <Pager page={pg} total={total} href={qs} prev={u("prevPage")} next={u("nextPage")} />
      </div>
    </div>
  );
}
