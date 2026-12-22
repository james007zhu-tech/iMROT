import { requestFrom } from "@/lib/portal";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { localIso } from "@/lib/dates";
import { type Pickup, type ReqMachine } from "@/server/portal-desk";
import { Flash } from "@/components/Flash";
import { Card, Field, Grid, PageHeader, Table, Tag, btnGhost, btnPrimary, inputCls } from "@/components/ui";
import { answerAction, closeAction, linkAction, pickupAction, receiveAction } from "../actions";

export const dynamic = "force-dynamic";

/** One portal request, for the colleague who handles it: tell the customer when we come, file what is not filed, take the machines in (ERTH), close. */
export default async function DeskRequest({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; error?: string }> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const r = await prisma.portalRequest.findUnique({ where: { id }, include: { customer: { select: { code: true, name: true } }, contact: { select: { name: true, phone: true, email: true, portalLogin: true } } } });
  if (!r || r.status === "DRAFT") notFound();
  const [t, u] = await Promise.all([getTranslations("common"), getTranslations("ui")]);
  const machines = (r.machines as unknown as ReqMachine[] | null) ?? [], pickup = (r.pickup as Pickup | null) ?? {}, files = (r.files as { name: string; url: string }[] | null) ?? [];
  const items = (r.lines as unknown as { lineNo: number; customerCode?: string; partNo?: string; description: string; qty: number; unit: string; sku?: string; madeSku?: boolean; doubt?: boolean }[] | null) ?? [];
  const open = ["NEW", "PICKUP_SET"].includes(r.status), unfiled = machines.filter((m) => m.state !== "ours");
  const small = `${btnGhost} !min-h-9 !px-3 !text-sm`;
  return (
    <div className="space-y-4">
      <PageHeader back={{ href: "/customer-requests", label: u("deskTitle") }} title={<>{r.kind === "REPAIR" ? u("reqRepair") : u("reqFiles")} <span className="font-mono text-base text-navy/60">#{r.id.slice(-6).toUpperCase()}</span></>} badge={<Tag hot={r.status === "NEW"}>{u(`reqStatus_${r.status}`)}</Tag>} />
      <Flash ok={sp.ok} error={sp.error} />
      <Card title={t("customer")}>
        <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm"><Link href={`/customers/${r.customer.code}`} className="text-blue hover:underline">{r.customer.code} {r.customer.name}</Link><span>{r.contact ? `${r.contact.name}${r.contact.phone ? ` · ${r.contact.phone}` : ""}` : requestFrom(r)}</span><span className="font-mono text-navy/70">{r.contact?.portalLogin}</span><span className="text-navy/60">{localIso(r.at)!.slice(0, 16).replace("T", " ")}</span></div>
        {r.kind === "FILES" && <div className="mt-2 flex flex-wrap items-center gap-2 text-sm"><Tag>{u(`topic_${r.topic ?? "OTHER"}`)}</Tag>{r.refNo ? <span>{u("sendRefNo")} <b className="font-mono">{r.refNo}</b></span> : null}</div>}
        {r.note && <p className="mt-2 whitespace-pre-line text-sm font-semibold">{r.note}</p>}
        {files.length > 0 && <div className="mt-2 flex flex-wrap gap-2 text-sm">{files.map((f) => <a key={f.url} href={f.url} target="_blank" rel="noreferrer" className="rounded-lg border border-navy/25 px-2 py-1 text-blue hover:underline">{f.name}</a>)}</div>}
      </Card>
      {r.kind === "REPAIR" && (
        <>
          {r.topic === "REPAIR_LIST" && <p className="rounded-lg border border-blue bg-blue/8 px-4 py-2 text-sm">{u("autoRepairNote", { n: machines.length, m: machines.filter((x) => x.assetCode).length })}</p>}
          <Card title={u("deskMachines")}>
            <Table head={["#", u("reqBrand"), u("reqModel"), u("reqSerial"), u("deskFile"), ""]}>
              {machines.map((m) => (
                <tr key={m.line}>
                  <td>{m.line}{m.customerNo ? <span className="block whitespace-nowrap font-mono text-xs text-navy/70">{m.customerNo}</span> : null}</td><td>{m.brand ?? ""}</td><td className="font-mono">{m.model ?? ""}{(m.location || m.fault) && <span className="block font-sans text-xs text-navy/70">{[m.location, m.fault].filter(Boolean).join(" · ")}</span>}</td><td className="font-mono">{m.serial ?? ""}</td>
                  <td>{m.assetCode ? <Link href={`/assets/${m.assetCode}`} className="font-mono text-blue hover:underline">{m.assetCode}</Link> : <Tag hot>{u(`reqState_${m.state}`)}</Tag>}</td>
                  <td>{m.state !== "ours" && open ? <form action={linkAction.bind(null, r.id, m.line)} className="flex items-center gap-2"><input name="assetCode" required placeholder="ATH…" className={`${inputCls} !w-36 font-mono`} /><button className={small}>{u("deskLink")}</button></form> : null}</td>
                </tr>
              ))}
            </Table>
            {unfiled.length > 0 && open && <p className="mt-2 text-xs text-navy/70">{u("deskUnfiledHint")}</p>}
          </Card>
          <Card title={u("repPickup")} accent={r.status === "NEW"}>
            <p className="whitespace-pre-line text-sm">{pickup.place}</p>
            <p className="text-sm text-navy/75">{[pickup.wish, pickup.who, pickup.phone].filter(Boolean).join(" · ")}</p>
            {pickup.when && <p className="mt-1 text-sm font-semibold">{u("deskOurTime")}：{pickup.when}{pickup.by ? ` · ${pickup.by}` : ""}</p>}
            {open && <form action={pickupAction.bind(null, r.id)} className="mt-3 flex flex-wrap items-end gap-2"><Field label={`${u("deskOurTime")} *`}><input name="when" required defaultValue={pickup.when ?? ""} placeholder="12-03 09:30" className={`${inputCls} !w-48`} /></Field><Field label={u("deskWhoGoes")}><input name="by" defaultValue={pickup.by ?? ""} className={`${inputCls} !w-48`} /></Field><button className={btnPrimary}>{u("deskTell")}</button></form>}
          </Card>
          {open && (
            <Card title={u("deskReceive")}>
              <form action={receiveAction.bind(null, r.id)} className="space-y-3">
                <Grid><Field label={u("deskSender")}><input name="sender" defaultValue={pickup.who ?? ""} className={inputCls} /></Field><Field label={u("deskAccessories")}><input name="accessories" className={inputCls} /></Field></Grid>
                <button disabled={unfiled.length > 0} className={`${btnPrimary} disabled:opacity-50`}>{u("deskReceiveGo", { n: machines.length - unfiled.length })}</button>
              </form>
            </Card>
          )}
          {r.erNo && <Card title={u("reqStepReceived")}><Link href={`/doc/${r.erNo}`} className="font-mono text-blue hover:underline">{r.erNo}</Link><p className="mt-1 text-sm text-navy/70">{u("deskAfterReceive")}</p></Card>}
        </>
      )}
      {r.kind === "FILES" && items.length > 0 && (
        <Card title={u("autoDeskTitle", { n: items.length })} accent>
          <p className="mb-2 text-sm">{u("autoDeskNote")} {r.orderNo ? <Link href={`/service-orders/${r.orderNo}`} className="font-mono text-blue hover:underline">{r.orderNo}</Link> : null}{r.inquiryNo ? <> · <Link href={`/purchasing/inquiries/${r.inquiryNo}`} className="font-mono text-blue hover:underline">{r.inquiryNo}</Link></> : <span className="text-navy/70"> · {u("autoNoInquiry")}</span>}</p>
          <Table head={["#", u("autoCustomerCode"), t("description"), t("qty"), u("partSku")]}>
            {items.map((l) => <tr key={l.lineNo}><td>{l.lineNo}</td><td className="whitespace-nowrap font-mono">{l.customerCode ?? ""}</td><td>{l.description}{l.partNo && l.partNo !== l.description ? <span className={`ml-1.5 font-mono ${l.doubt ? "rounded bg-[#FFF1C2] px-1" : ""}`}>{l.partNo}</span> : null}{l.doubt ? <span className="ml-1 text-xs text-[#B7791F]">{u("autoDoubt")}</span> : null}</td><td className="whitespace-nowrap">{l.qty} {l.unit}</td><td className="whitespace-nowrap font-mono">{l.sku ?? "—"}{l.madeSku ? <Tag>{u("autoNewPart")}</Tag> : null}</td></tr>)}
          </Table>
        </Card>
      )}
      {r.kind === "FILES" && (r.reply || r.orderNo) && <Card title={u("deskAnswered")}>{r.orderNo ? <Link href={`/service-orders/${r.orderNo}`} className="font-mono text-blue hover:underline">{r.orderNo}</Link> : null}{r.reply ? <p className="mt-1 whitespace-pre-line text-sm">{r.reply}</p> : null}</Card>}
      {r.kind === "FILES" && ["NEW", "IN_HAND"].includes(r.status) && (
        <Card title={u("deskAnswer")} accent={r.status === "NEW"}>
          <p className="mb-2 text-xs text-navy/70">{u(`deskTopicHint_${r.topic ?? "OTHER"}`)}</p>
          <form action={answerAction.bind(null, r.id)} className="space-y-3">
            <Grid><Field label={u("deskOrderNo")}><input name="orderNo" defaultValue={r.orderNo ?? ""} autoComplete="off" className={`${inputCls} font-mono`} /></Field><Field label={u("deskReply")}><input name="reply" defaultValue={r.reply ?? ""} autoComplete="off" className={inputCls} /></Field></Grid>
            <div className="flex flex-wrap items-center gap-3"><button className={btnPrimary}>{u("deskAnswerGo")}</button><Link href={`/service-orders/new?customer=${r.customer.code}`} target="_blank" className="whitespace-nowrap text-sm text-blue hover:underline">{u("deskNewOrder")} ↗</Link></div>
          </form>
        </Card>
      )}
      {!["CLOSED", "CANCELLED"].includes(r.status) && (
        <Card title={u("deskClose")}>
          <form action={closeAction.bind(null, r.id)} className="flex flex-wrap items-end gap-2"><Field label={u("deskCloseNote")}><input name="note" className={`${inputCls} !w-96 max-w-full`} /></Field><button className={small}>{u("deskCloseGo")}</button></form>
        </Card>
      )}
      {r.closedNote && r.closedNote !== "customer" && <p className="text-sm text-navy/75">{r.closedNote}</p>}
    </div>
  );
}
