import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { currentEmployee } from "@/server/auth";
import { localIso } from "@/lib/dates";
import { deskOpen, type Company, type Pickup, type ReqMachine } from "@/server/portal-desk";
import { Flash } from "@/components/Flash";
import { Card, PageHeader, Table, Tag, btnGhost, btnPrimary, inputCls } from "@/components/ui";
import { decideAction, decideLineAction, reviewAction } from "./actions";

export const dynamic = "force-dynamic";

/**
 * 门户申请 (朱总 2026-12-02): what customers asked for through the portal and nobody has finished yet — repairs to
 * collect, papers handed in for sales, companies that registered and wait for a look.
 */
export default async function PortalDesk({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const sp = await searchParams;
  const me = await currentEmployee();
  const [t, u] = await Promise.all([getTranslations("common"), getTranslations("ui")]);
  const { requests, signups, newCustomers, lineRegs } = await deskOpen(me);
  const when = (d: Date) => localIso(d)!.slice(0, 16).replace("T", " ");
  const waiting = requests.length + signups.length + newCustomers.length + lineRegs.length;
  const small = `${btnGhost} !min-h-9 !px-3 !text-sm`;
  return (
    <div className="space-y-4">
      <PageHeader title={u("deskTitle")} badge={<Tag hot={waiting > 0}>{waiting}</Tag>} />
      <Flash ok={sp.ok} error={sp.error} />
      {signups.length > 0 && (
        <Card title={u("deskSignups")} accent>
          <ul className="divide-y divide-hair">
            {signups.map((s) => { const c = s.company as Company, files = s.files as { name: string; url: string; kind: string }[]; return (
              <li key={s.id} className="space-y-2 py-3 text-sm">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><b>{c.name}</b>{c.nameLocal ? <span className="text-navy/75">{c.nameLocal}</span> : null}<span className="font-mono">{c.taxId} · {c.branchCode}</span><Tag hot>{u(`deskWhy_${s.note ?? "NOT_READ"}`)}</Tag><span className="ml-auto whitespace-nowrap text-xs text-navy/60">{when(s.at)}</span></div>
                <div className="text-navy/80">{s.contactName}{s.phone ? ` · ${s.phone}` : ""} · {s.email}</div>
                <div className="flex flex-wrap gap-2">{files.map((f) => <a key={f.url} href={f.url} target="_blank" rel="noreferrer" className="rounded-lg border border-navy/25 px-2 py-1 text-blue hover:underline">{f.kind} · {f.name}</a>)}</div>
                <div className="flex flex-wrap items-end gap-2">
                  <form action={decideAction.bind(null, s.id, true)}><button className={btnPrimary}>{u(s.customerId ? "deskApproveJoin" : "deskApproveNew")}</button></form>
                  <form action={decideAction.bind(null, s.id, false)} className="flex flex-wrap items-center gap-2"><input name="note" required placeholder={u("deskRejectWhy")} className={`${inputCls} !w-64`} /><button className={small}>{u("deskReject")}</button></form>
                </div>
              </li>
            ); })}
          </ul>
        </Card>
      )}
      {lineRegs.length > 0 && (
        <Card title={u("deskLine")} accent>
          <ul className="divide-y divide-hair">
            {lineRegs.map((r) => (
              <li key={r.id} className="space-y-2 py-3 text-sm">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><b>{r.company}</b><span className="font-mono">{r.taxId}{r.branch ? ` · ${r.branch}` : ""}</span>{r.onFile ? <Tag>{u("deskLineOnFile", { code: r.onFile.code })}</Tag> : <Tag hot>{u("deskLineNew")}</Tag>}<span className="ml-auto whitespace-nowrap text-xs text-navy/60">{when(r.at)}</span></div>
                <div className="text-navy/80">{r.contactName}{r.title ? ` · ${r.title}` : ""} · {r.phone}{r.email ? ` · ${r.email}` : ""}{r.lineName ? ` · ${r.lineName}` : ""}</div>
                <div className="text-navy/75">{u("deskLineSite")}：{r.siteName}<span className="block">{r.siteAddress}</span></div>
                <div className="flex flex-wrap items-end gap-2">
                  <form action={decideLineAction.bind(null, r.id, true)}><button className={btnPrimary}>{u(r.onFile ? "deskLineApproveJoin" : "deskLineApproveNew")}</button></form>
                  <form action={decideLineAction.bind(null, r.id, false)} className="flex flex-wrap items-center gap-2"><input name="note" required placeholder={u("deskRejectWhy")} className={`${inputCls} !w-64`} /><button className={small}>{u("deskReject")}</button></form>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {newCustomers.length > 0 && (
        <Card title={u("deskNewCustomers")}>
          <ul className="divide-y divide-hair text-sm">{newCustomers.map((c) => <li key={c.code} className="flex flex-wrap items-center gap-3 py-2"><Link href={`/customers/${c.code}`} className="font-mono text-blue hover:underline">{c.code}</Link><span className="min-w-0 flex-1">{c.name}</span><span className="whitespace-nowrap text-xs text-navy/60">{c.selfRegisteredAt ? when(c.selfRegisteredAt) : ""}</span><form action={reviewAction.bind(null, c.code)}><button className={small}>{u("deskReviewed")}</button></form></li>)}</ul>
        </Card>
      )}
      <Card title={u("deskRequests")}>
        <Table head={[t("date"), t("customer"), u("deskWhat"), u("repPickup"), t("status"), ""]}>
          {requests.map((r) => { const m = (r.machines as unknown as ReqMachine[] | null) ?? [], p = (r.pickup as Pickup | null) ?? {}; return (
            <tr key={r.id}>
              <td className="whitespace-nowrap font-mono text-xs">{when(r.at)}</td>
              <td><Link href={`/customers/${r.customer.code}`} className="text-blue hover:underline">{r.customer.shortName || r.customer.name}</Link><span className="block text-xs text-navy/60">{r.contact.name}</span></td>
              <td><span className="font-semibold">{r.kind === "REPAIR" ? u("deskRepairN", { n: m.length }) : u("reqFiles")}</span>{r.source === "LINE" ? <Tag>{u("lineVia")}</Tag> : null}{r.urgency === "STOPPED" ? <Tag hot>{u("urgency_STOPPED")}</Tag> : r.urgency ? <Tag>{u(`urgency_${r.urgency}`)}</Tag> : null}{m.some((x) => x.state !== "ours") ? <Tag hot>{u("deskUnfiled", { n: m.filter((x) => x.state !== "ours").length })}</Tag> : null}<span className="block max-w-md truncate text-xs text-navy/70">{r.note}</span></td>
              <td className="text-xs">{p.when ? <b>{p.when}{p.by ? ` · ${p.by}` : ""}</b> : p.wish ?? ""}</td>
              <td><Tag hot={r.status === "NEW"}>{u(`reqStatus_${r.status}`)}</Tag></td>
              <td><Link href={`/customer-requests/${r.id}`} className="whitespace-nowrap text-blue hover:underline">{t("open")} →</Link></td>
            </tr>
          ); })}
          {requests.length === 0 && <tr><td colSpan={6} className="py-6 text-center text-navy/60">{t("none")}</td></tr>}
        </Table>
      </Card>
    </div>
  );
}
