import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { currentEmployee } from "@/server/auth";
import { orderScope } from "@/server/scope";
import { machinesAtPartners } from "@/server/srm";
import { localIso } from "@/lib/dates";
import { Card, PageHeader, Table, Tag } from "@/components/ui";

export const dynamic = "force-dynamic";

/**
 * 在供应商处的设备 (朱总 2026-11-30: "解决目前电机维修无法追踪追溯的问题"): every machine that is with a partner now, the
 * longest out first — which partner, since when, and the papers it hangs on (ATH · ERTH · PRTH · POTH). No customer
 * name, no price: the list is about where the machines are.
 */
export default async function AtPartners() {
  const [me, u, t] = await Promise.all([currentEmployee(), getTranslations("ui"), getTranslations("common")]);
  const rows = await machinesAtPartners(await orderScope(me));
  const bySupplier = new Map<string, number>();
  for (const r of rows) bySupplier.set(r.supplierName, (bySupplier.get(r.supplierName) ?? 0) + 1);
  const day = (d: Date | null) => (d ? localIso(d)!.slice(0, 10) : "—");
  return (
    <div className="space-y-4">
      <PageHeader title={u("atPartnersTitle")} badge={<Tag hot={rows.length > 0}>{rows.length}</Tag>} />
      <p className="text-sm text-navy/75">{u("atPartnersHint")}</p>
      {bySupplier.size > 0 && <div className="flex flex-wrap gap-2 text-sm">{[...bySupplier].map(([n, c]) => <span key={n} className="rounded-full border border-navy/25 bg-white px-3 py-1">{n} · <b>{c}</b></span>)}</div>}
      <Card title={u("atPartnersList")}>
        <div className="overflow-x-auto"><Table head={[t("asset"), u("serialNumber"), u("supplier"), u("atPartnersSince"), u("atPartnersDays"), "ERTH", "PRTH", "POTH", u("milestone"), u("dueBack"), u("orderOverview")]}>
          {rows.map((r) => <tr key={`${r.prNo}${r.assetCode}`}>
            <td className="whitespace-nowrap font-mono"><Link href={`/assets/${r.assetCode}`} className="text-blue hover:underline">{r.assetCode}</Link></td>
            <td className="whitespace-nowrap font-mono">{r.serial}</td>
            <td>{r.supplierName}</td>
            <td className="whitespace-nowrap">{day(r.since)}</td>
            <td className={`whitespace-nowrap ${r.days > 30 ? "font-semibold text-alert-ink" : ""}`}>{r.days}</td>
            <td className="whitespace-nowrap font-mono"><Link href={`/doc/${r.erNo}`} className="text-blue hover:underline">{r.erNo}</Link></td>
            <td className="whitespace-nowrap font-mono"><Link href={`/purchasing/inquiries/${r.prNo}`} className="text-blue hover:underline">{r.prNo}</Link></td>
            <td className="whitespace-nowrap font-mono">{r.poNo ? <Link href={`/purchasing/orders/${r.poNo}`} className="text-blue hover:underline">{r.poNo}</Link> : <span className="text-navy/60">{u("atPartnersNoPo")}</span>}</td>
            <td className="whitespace-nowrap">{r.lastStage && r.lastStage !== "SENT" ? u(`stage_${r.lastStage}`) : "—"}</td>
            <td className={`whitespace-nowrap ${r.expectedAt && r.expectedAt.getTime() < Date.now() ? "font-semibold text-alert-ink" : ""}`}>{day(r.expectedAt)}</td>
            <td className="whitespace-nowrap font-mono">{r.orderNo ? <Link href={`/service-orders/${r.orderNo}/partner`} className="text-blue hover:underline">{r.orderNo}</Link> : "—"}</td>
          </tr>)}
        </Table></div>
        {!rows.length && <p className="py-4 text-center text-sm text-navy/60">{u("atPartnersNone")}</p>}
      </Card>
    </div>
  );
}
