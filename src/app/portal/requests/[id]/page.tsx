import { requestFrom } from "@/lib/portal";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { currentContact } from "@/server/auth";
import { prisma } from "@/lib/db";
import { OrderStatusBadge } from "@/components/StatusBadge";
import { PendingButton } from "@/components/PendingButton";
import { cancelRequest, myRequest, submitRepairRequest, type Pickup, type ReqMachine } from "@/server/portal-desk";
import { errorCode } from "@/lib/errors";

export const dynamic = "force-dynamic";

/**
 * One request of the customer. As a draft: what we read from the nameplates, for the person to check (yellow = not
 * sure) before it is sent. Afterwards: where it stands — sent, collection arranged, collected (the receiving note),
 * and each machine's own order once it has one.
 */
export default async function PortalRequestPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ e?: string; d?: string }> }) {
  const [{ id }, { e, d }] = await Promise.all([params, searchParams]);
  const me = await currentContact();
  const r = await myRequest(me, id);
  if (!r) notFound();
  const [t, u, locale] = await Promise.all([getTranslations("common"), getTranslations("ui"), getLocale()]);
  const machines = (r.machines as unknown as ReqMachine[] | null) ?? [], pickup = (r.pickup as Pickup | null) ?? {}, files = (r.files as { name: string }[] | null) ?? [];
  const items = (r.lines as unknown as { lineNo: number; customerCode?: string; partNo?: string; description: string; qty: number; unit: string; doubt?: boolean }[] | null) ?? [];
  const fmt = (x: Date) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(x);
  const ref = r.id.slice(-6).toUpperCase();
  const codes = machines.map((m) => m.assetCode).filter((c): c is string => !!c);
  // where each machine stands: its latest order since the request
  const orders = r.status === "DRAFT" || !codes.length ? [] : await prisma.serviceOrder.findMany({ where: { customerId: { in: me.customerIds }, reportedAt: { gte: r.at }, assets: { some: { asset: { code: { in: codes } } } } }, orderBy: { reportedAt: "desc" }, select: { no: true, status: true, assets: { select: { asset: { select: { code: true } } } } } });
  const orderOf = (code?: string) => (code ? orders.find((o) => o.assets.some((a) => a.asset.code === code)) : undefined);
  async function send(form: FormData) {
    "use server";
    const me = await currentContact();
    const n = Number(form.get("n") ?? 0);
    try { await submitRepairRequest(me, id, Array.from({ length: n }, (_, i) => ({ line: Number(form.get(`line${i}`)), serial: String(form.get(`serial${i}`) ?? ""), model: String(form.get(`model${i}`) ?? ""), brand: String(form.get(`brand${i}`) ?? "") }))); }
    catch (err) { const c = errorCode(err); redirect(`/portal/requests/${id}?e=${encodeURIComponent(c.split(":")[0])}&d=${encodeURIComponent(c.split(":").slice(1).join(":").slice(0, 80))}`); }
    redirect(`/portal/requests/${id}`);
  }
  async function cancel() { "use server"; const me = await currentContact(); await cancelRequest(me, id).catch(() => null); redirect("/portal"); }
  const tag = (s: ReqMachine["state"]) => <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${s === "ours" ? "bg-navy text-white" : s === "new" ? "bg-[#E6EFFB] text-[#0F4C9C]" : "bg-alert/15 text-alert-ink"}`}>{u(`reqState_${s}`)}</span>;
  const head = <div className="flex items-center gap-2"><Link href="/portal" className="inline-flex min-h-11 items-center rounded-lg border border-navy/45 bg-white px-3">←</Link><h1 className="text-lg font-bold">{r.kind === "REPAIR" ? u("reqRepair") : u(`topic_${r.topic ?? "OTHER"}`)} <span className="font-mono text-base text-navy/70">{r.refNo || `#${ref}`}</span></h1></div>;
  const box = "w-full rounded border px-2 py-2 text-base";

  if (r.status === "DRAFT") return (
    <form action={send} className="space-y-3">
      {head}
      <p className="rounded-lg border border-alert bg-alert/10 p-3 text-sm">{u("reqCheck")}</p>
      <input type="hidden" name="n" value={machines.length} />
      {machines.map((m, i) => (
        <div key={m.line} className="space-y-2 rounded-lg border bg-white p-3">
          <input type="hidden" name={`line${i}`} value={m.line} />
          <div className="flex items-center justify-between gap-2"><span className="font-semibold">{u("reqMachine", { n: m.line })}{m.assetCode ? <span className="ml-2 font-mono">{m.assetCode}</span> : null}</span>{tag(m.state)}</div>
          {m.photo ? <div className="truncate text-xs text-navy/60">{m.photo.name}</div> : null}
          <label className="block text-xs text-navy/70">{u("reqSerial")}<input name={`serial${i}`} defaultValue={m.serial ?? ""} readOnly={!m.photo} className={`${box} font-mono ${m.doubt || !m.serial ? "border-alert bg-alert/10" : ""}`} /></label>
          <div className="grid grid-cols-2 gap-2"><label className="block text-xs text-navy/70">{u("reqBrand")}<input name={`brand${i}`} defaultValue={m.brand ?? ""} readOnly={!m.photo} className={box} /></label><label className="block text-xs text-navy/70">{u("reqModel")}<input name={`model${i}`} defaultValue={m.model ?? ""} readOnly={!m.photo} className={`${box} font-mono`} /></label></div>
          {m.state !== "ours" && m.state !== "new" && <p className="text-xs text-alert-ink">{u(`reqHint_${m.state}`)}</p>}
        </div>
      ))}
      <div className="rounded-lg border bg-white p-3 text-sm"><div className="font-semibold">{u("repWhat")}</div><p className="whitespace-pre-line">{r.note}</p><div className="mt-2 font-semibold">{u("repPickup")}</div><p className="whitespace-pre-line">{pickup.place}</p><p className="text-navy/75">{[pickup.wish, pickup.who, pickup.phone].filter(Boolean).join(" · ")}</p></div>
      {e && <p className="text-sm text-alert-ink">{u.has(`err_${e}`) ? u(`err_${e}`, { detail: d ?? "" }) : e}</p>}
      <PendingButton className="w-full rounded-lg bg-blue py-4 text-lg font-bold text-white" pending={u("reqSending")}>{u("reqSend")}</PendingButton>
      <button formAction={cancel} formNoValidate className="w-full py-2 text-sm text-navy/70">{u("reqDiscard")}</button>
    </form>
  );

  const step = (done: boolean, on: boolean, title: string, sub?: React.ReactNode) => <li className={`rounded-lg border p-3 ${on ? "border-blue bg-[#F5F9FF]" : "bg-white"}`}><div className={`text-sm font-semibold ${done || on ? "text-navy" : "text-navy/45"}`}>{done ? "✓ " : ""}{title}</div>{sub ? <div className="text-sm text-navy/75">{sub}</div> : null}</li>;
  const st = r.status, got = st === "RECEIVED" || (st === "CLOSED" && !!r.erNo);
  return (
    <div className="space-y-3">
      {head}
      <div className="text-sm text-navy/70">{r.customer.name} · {requestFrom(r)} · {fmt(r.at)}</div>
      {st === "CANCELLED" && <p className="rounded-lg border bg-white p-3 text-sm font-semibold">{u("reqCancelled")}</p>}
      {r.kind === "REPAIR" ? (
        <ul className="space-y-2">
          {step(true, st === "NEW", u("reqStepSent"), st === "NEW" ? u("reqStepSentSub") : null)}
          {step(!!pickup.when, st === "PICKUP_SET", u("reqStepPickup"), pickup.when ? `${pickup.when}${pickup.by ? ` · ${pickup.by}` : ""}` : null)}
          {step(got, st === "RECEIVED", u("reqStepReceived"), r.erNo ? <span className="font-mono">{r.erNo}</span> : null)}
        </ul>
      ) : (
        <ul className="space-y-2">
          {step(true, st === "NEW", u("reqStepSent"), st === "NEW" ? u("reqFilesSent") : null)}
          {step(st === "IN_HAND" || st === "CLOSED", st === "IN_HAND", u("reqStepInHand"), <>{r.reply ? <span className="block whitespace-pre-line font-semibold text-navy">{r.reply}</span> : null}{r.orderNo ? <><span className="block">{items.length ? u("autoQuoting") : null}</span><Link href={`/portal/orders/${r.orderNo}`} className="font-mono text-blue">{r.orderNo} →</Link></> : st === "NEW" ? null : u("reqInHandSub")}</>)}
          {step(st === "CLOSED", false, u("reqStatus_CLOSED"), r.closedNote && r.closedNote !== "customer" ? r.closedNote : null)}
        </ul>
      )}
      {items.length > 0 && (
        <section className="rounded-lg border bg-white p-3">
          <h2 className="text-sm font-semibold">{u("autoRead", { n: items.length })}</h2>
          <ul className="mt-1 divide-y divide-hair">{items.map((l) => <li key={l.lineNo} className="flex gap-2 py-1.5 text-sm"><span className="w-5 shrink-0 text-navy/60">{l.lineNo}</span><span className="min-w-0 flex-1 break-words">{l.customerCode ? <span className="mr-1.5 font-mono text-navy/70">{l.customerCode}</span> : null}{l.description}{l.partNo && l.partNo !== l.description ? <span className={`ml-1.5 font-mono ${l.doubt ? "rounded bg-[#FFF1C2] px-1" : ""}`}>{l.partNo}</span> : null}</span><span className="whitespace-nowrap font-semibold">{l.qty} {l.unit}</span></li>)}</ul>
          <p className="mt-2 text-xs text-navy/70">{u(items.some((l) => l.doubt) ? "autoReadDoubt" : "autoReadNote")}</p>
        </section>
      )}
      {machines.length > 0 && (
        <ul className="space-y-2">
          {machines.map((m) => { const o = orderOf(m.assetCode); return (
            <li key={m.line} className="rounded-xl border bg-white p-3">
              <div className="flex items-center justify-between gap-2"><span className="font-mono">{m.assetCode ?? u("reqMachine", { n: m.line })}</span>{o ? <OrderStatusBadge status={o.status} /> : tag(m.state)}</div>
              <div className="text-sm text-navy/80">{m.customerNo ? <span className="mr-2 font-mono font-semibold">{m.customerNo}</span> : null}{[m.brand, m.model].filter(Boolean).join(" ")}{m.serial ? <span className="ml-2 font-mono text-navy/65">{m.serial}</span> : null}</div>
              {(m.location || m.fault) && <div className="text-sm text-navy/70">{[m.location, m.fault].filter(Boolean).join(" · ")}</div>}
              {o ? <Link href={`/portal/orders/${o.no}`} className="text-sm text-blue">{o.no} →</Link> : m.state !== "ours" ? <div className="text-xs text-alert-ink">{u(`reqHint_${m.state}`)}</div> : null}
            </li>
          ); })}
        </ul>
      )}
      <div className="rounded-lg border bg-white p-3 text-sm">{r.note ? <p className="whitespace-pre-line">{r.note}</p> : null}{pickup.place ? <><div className="mt-2 font-semibold">{u("repPickup")}</div><p className="whitespace-pre-line">{pickup.place}</p><p className="text-navy/75">{[pickup.wish, pickup.who, pickup.phone].filter(Boolean).join(" · ")}</p></> : null}{files.length ? <p className="mt-2 text-navy/65">{u("regFiles", { n: files.length })}</p> : null}</div>
      {["NEW", "PICKUP_SET"].includes(st) && <form action={cancel}><button className="w-full py-2 text-sm text-navy/70">{u("reqCancel")}</button></form>}
    </div>
  );
}
