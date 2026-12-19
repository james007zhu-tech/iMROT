import { legacyTail } from "@/server/legacy";
import { ordersOfDocs } from "@/server/doc-orders";
import { OldTag } from "@/components/OldTag";
import type { LegacyKindKey } from "@/lib/legacy";
import { currentEmployee } from "@/server/auth";
import { docTypeAllowed, orderScope } from "@/server/scope";
import { can, pathAllows } from "@/lib/caps";
import { localIso } from "@/lib/dates";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { maskName } from "@/lib/mask";
import { DOC_PLACES, DOC_TYPES } from "@/lib/doc-center";
import { PageHeader, Table, Pager, PAGE_SIZE, btnBlue } from "@/components/ui";
import { ReadyOrders, newStep } from "@/components/ReadyOrders";

export const dynamic = "force-dynamic";

const day = (d?: Date | null) => (d ? localIso(d)!.slice(0, 10) : "");

/**
 * /documents            单据中心 — every numbered document, by type, number, customer or order
 * /documents?type=DN    one document's own list (menu entries 设备接收单, 送货单, 入库单 …)
 * /documents?type=AC    验收 — acceptance records (they carry no number of their own; listed by order)
 * ?new=1                where to start a new one: the form, or the orders that are ready for this step
 */
import { sortOf } from "@/lib/sort";
export default async function Documents({ searchParams }: { searchParams: Promise<{ type?: string; q?: string; page?: string; new?: string; sort?: string }> }) {
  const sp = await searchParams;
  const me = await currentEmployee();
  const scope = await orderScope(me);
  const kinds = DOC_TYPES.filter((k) => docTypeAllowed(me, k));
  const mine: Prisma.DocumentWhereInput = can.allOrders(me) ? {} : { OR: [{ serviceOrder: scope }, { createdById: me.id, serviceOrderId: null }] };
  const type = sp.type === "AC" || DOC_TYPES.includes(sp.type ?? "") ? sp.type! : undefined;
  const q = sp.q?.trim();
  const page = Math.max(1, Number(sp.page) || 1);
  const [t, n, d, u] = await Promise.all([getTranslations("common"), getTranslations("nav"), getTranslations("docs"), getTranslations("ui")]);
  const place = type && type !== "AC" ? DOC_PLACES[type] : undefined;
  const title = type === "AC" ? n("acceptance") : place ? n(place.nav) : n("documents");
  const so = sortOf<Prisma.DocumentOrderByWithRelationInput[]>(sp.sort, { date: (x) => [{ issuedAt: x }, { no: x }], no: (x) => [{ no: x }], customer: (x) => [{ customer: { name: x } }, { no: "desc" }], order: (x) => [{ serviceOrder: { no: x } }, { no: "desc" }], by: (x) => [{ createdBy: { name: x } }, { no: "desc" }] }, "-date", { type, q });
  const href = (o: { type?: string; page?: number; new?: boolean }) => `/documents?${new URLSearchParams({ ...((o.type ?? type) ? { type: (o.type ?? type)! } : {}), ...(q ? { q } : {}), ...(so.key && o.type === undefined ? { sort: so.key } : {}), ...(o.page ? { page: String(o.page) } : {}), ...(o.new ? { new: "1" } : {}) })}`;
  const like = (v: string) => ({ contains: v, mode: "insensitive" as const });

  const step = type ? newStep(type) : undefined;
  const newButton = place?.newHref ? !pathAllows(me, place.newHref) ? null : <Link href={place.newHref} className={btnBlue}>＋ {d("new", { name: title })}</Link> : step ? <Link href={href({ new: true })} className={btnBlue}>＋ {d("new", { name: title })}</Link> : null;

  let total = 0;
  let body: React.ReactNode;
  if (type === "AC") {
    const where: Prisma.AcceptanceWhereInput = { AND: [{ serviceOrder: scope }, q ? { serviceOrder: { OR: [{ no: like(q) }, { customer: { name: like(q) } }] } } : {}] };
    const [rows, c] = await Promise.all([prisma.acceptance.findMany({ where, orderBy: { acceptedAt: "desc" }, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE, include: { serviceOrder: { select: { no: true, customer: { select: { name: true } } } } } }), prisma.acceptance.count({ where })]);
    total = c;
    body = (
      <Table head={[d("order"), t("customer"), t("status"), d("date"), d("signedBy")]}>
        {rows.map((a) => <tr key={a.id}><td className="font-mono"><Link href={`/service-orders/${a.serviceOrder.no}/accept`} className="text-blue hover:underline">{a.serviceOrder.no}</Link></td><td>{a.serviceOrder.customer.name}</td><td>{d(`ac_${a.status}`)}</td><td className="whitespace-nowrap">{day(a.acceptedAt)}</td><td>{maskName(a.customerSignatory)}</td></tr>)}
        {rows.length === 0 && <tr><td colSpan={5} className="py-6 text-center text-navy/60">{d("none")}</td></tr>}
      </Table>
    );
  } else {
    // 单据中心按角色: the kinds this role may see, and for the shop floor only the papers of their own orders
    const where: Prisma.DocumentWhereInput = { AND: [
      { type: type ? (kinds.includes(type) ? (type as never) : { in: [] }) : { in: kinds as never[] } },
      mine,
      q ? { OR: [{ no: like(q) }, { customer: { name: like(q) } }, { serviceOrder: { no: like(q) } }, { serviceOrder: { customerRef: like(q) } }] } : {},
    ] };
    const [rows, c] = await Promise.all([prisma.document.findMany({ where, orderBy: so.orderBy, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE, include: { customer: { select: { name: true } }, serviceOrder: { select: { no: true, customer: { select: { name: true } } } }, createdBy: { select: { name: true } } } }), prisma.document.count({ where })]);
    const many = await ordersOfDocs(rows.filter((x) => x.type === "ER" || x.type === "IN").map((x) => x.no)); // one ERTH, several QTTH
    // the old system's papers of the same kind follow in the same list (朱总 2026-11-24)
    const oldKinds: LegacyKindKey[] = type === "QT" ? ["QUOTE", "TRADE_QUOTE"] : type === "IN" ? ["INSPECTION"] : type === "RP" ? ["REPAIR"] : type === "TI" ? ["TAX_INVOICE"] : type === "RC" ? ["RECEIPT"] : type === "BL" ? ["BILLING"] : type ? [] : ["QUOTE", "TRADE_QUOTE", "INSPECTION", "REPAIR", "TAX_INVOICE", "BILLING", "RECEIPT"];
    const old = await legacyTail(me, oldKinds, { q, page, size: PAGE_SIZE, liveTotal: c });
    const lg = await getTranslations("legacy");
    total = c + old.total;
    body = (
      <Table head={[so.th("no", d("no")), ...(type ? [] : [d("kind")]), so.th("date", d("date")), so.th("customer", t("customer")), so.th("order", d("order")), so.th("by", d("by")), ""]}>
        {rows.map((x) => {
          const p = DOC_PLACES[x.type];
          return (
            <tr key={x.id} className={x.voidedAt ? "text-navy/40 line-through" : ""}>
              <td className="font-mono"><Link href={p ? p.open(x.no, x.serviceOrder?.no) : `/search?q=${x.no}`} className="text-blue hover:underline">{x.no}</Link></td>
              {!type && <td>{p ? n(p.nav) : x.type}</td>}
              <td className="whitespace-nowrap">{day(x.issuedAt)}</td>
              <td>{can.customerNames(me) && !["PR", "PO"].includes(x.type) ? x.customer?.name ?? x.serviceOrder?.customer.name ?? "" : "—"}</td>{/* 询价、采购单不带客户 */}
              <td className="font-mono">{(() => { const nos = [...new Set([...(x.serviceOrder && x.serviceOrder.no !== x.no ? [x.serviceOrder.no] : []), ...(many.get(x.no) ?? [])])]; return nos.map((o) => <Link key={o} href={`/service-orders/${o}`} className="block text-blue hover:underline">{o}</Link>); })()}</td>
              <td>{x.createdBy.name}</td>
              <td className="text-right">{x.templateCode ? <a href={`/api/documents/${x.no}/render?format=pdf`} className="text-xs text-blue hover:underline">PDF</a> : null}</td>
            </tr>
          );
        })}
        {old.rows.map((x) => (
          <tr key={x.id}>
            <td className="whitespace-nowrap font-mono"><Link href={x.href} className="text-blue hover:underline">{x.no}</Link><OldTag /></td>
            {!type && <td>{lg(`k_${x.kind}`)}</td>}
            <td className="whitespace-nowrap">{x.date}</td>
            <td>{x.customer}</td>
            <td className="text-[13px] text-navy/70">{x.title}</td>
            <td>{x.by}</td>
            <td className="whitespace-nowrap text-right text-[13px]">{x.amount != null ? `${x.currency} ${x.amount.toLocaleString("en-US", { minimumFractionDigits: 2 })}` : ""}</td>
          </tr>
        ))}
        {rows.length + old.rows.length === 0 && <tr><td colSpan={7} className="py-6 text-center text-navy/60">{d("none")}</td></tr>}
      </Table>
    );
  }
  const counts = type ? [] : await prisma.document.groupBy({ by: ["type"], _count: true, where: { AND: [{ type: { in: kinds as never[] } }, mine] } });
  return (
    <div className="space-y-4">
      <PageHeader title={title} badge={<span className="text-sm text-navy/60">{total}</span>} actions={newButton} />
      {!type && (
        <div className="flex flex-wrap gap-2">
          {kinds.map((k) => <Link key={k} href={href({ type: k })} className="rounded-full border border-navy/20 bg-white px-3 py-1.5 text-[13px] text-navy hover:border-blue hover:text-blue">{n(DOC_PLACES[k].nav)} <span className="text-xs text-navy/50">{counts.find((c) => c.type === k)?._count ?? 0}</span></Link>)}
          <Link href={href({ type: "AC" })} className="rounded-full border border-navy/20 bg-white px-3 py-1.5 text-[13px] text-navy hover:border-blue hover:text-blue">{n("acceptance")}</Link>
        </div>
      )}
      {sp.new && type && step && <ReadyOrders type={type} title={title} />}
      <form className="flex max-w-md gap-2">{type && <input type="hidden" name="type" value={type} />}{so.key && <input type="hidden" name="sort" value={so.key} />}<input name="q" defaultValue={q} placeholder={d("searchPh")} className="w-full rounded-lg border px-3 py-2 text-sm" /><button className="whitespace-nowrap rounded-lg border border-navy/45 bg-white px-4 text-sm font-semibold text-navy">{t("search")}</button></form>
      {body}
      <Pager page={page} total={total} href={(p) => href({ page: p })} prev={u("prevPage")} next={u("nextPage")} />
    </div>
  );
}
