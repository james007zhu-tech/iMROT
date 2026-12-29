import { can } from "@/lib/caps";
import { hasRole } from "@/lib/caps";
import { choosePartner } from "@/server/intake-route";
import { localIso } from "@/lib/dates";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { addSupplierQuote, createPurchaseOrder, selectSupplierQuote, supplierForQuote, type InquiryLine } from "@/server/purchasing";
import { currentEmployee } from "@/server/auth";
import { guarded } from "@/lib/action-result";
import { Flash } from "@/components/Flash";
import { UploadRecognize } from "@/components/UploadRecognize";
import { FormMemory } from "@/components/FormMemory";
import { InquirySend } from "@/components/InquirySend";
import { Card, Field, Grid, PageHeader, Table, Tag, btnBlue, btnGhost, btnPrimary, inputCls } from "@/components/ui";
import type { Handover } from "@/server/srm";
import { OrderChain } from "@/components/OrderChain";

export const dynamic = "force-dynamic";
const str = (f: FormData, k: string) => { const v = String(f.get(k) ?? "").trim(); return v || undefined; };

/** PRTH detail — the comparison table: one column per supplier quote, the selected one feeds costs into the QTTH. */
export default async function Inquiry({ params, searchParams }: { params: Promise<{ no: string }>; searchParams: Promise<{ ok?: string; error?: string }> }) {
  const [{ no }, { ok, error }] = await Promise.all([params, searchParams]);
  const [t, u, ts] = await Promise.all([getTranslations("common"), getTranslations("ui"), getTranslations("inquiryStatus")]);
  const tagLocale = await getLocale(), tagNames = await (await import("@/server/supplier-tags")).categoryNames(tagLocale), nm = (c: string) => (tagNames[c] ?? c); // 品类名跟着界面语言 (朱总 2026-12-29)
  const inq = await prisma.purchaseInquiry.findUnique({ where: { no }, include: { serviceOrder: { select: { no: true, lockedAt: true, warrantyDays: true } }, requestedBy: { select: { name: true } }, quotes: { orderBy: { createdAt: "asc" }, include: { supplier: true } }, orders: { select: { no: true, status: true } } } });
  if (!inq) notFound();
  const me = await currentEmployee();
  // 供应商价格 only for those who see cost: the others see what was asked for and where it stands
  const seeCost = can.cost(me);
  if (!seeCost) { inq.quotes = inq.quotes.filter(() => false); }
  const sub = inq.kind === "SUBCONTRACT"; // 合作维修: partners only, warranty + repair plan, warranty back-to-back on the POTH
  const byName = await prisma.supplier.findMany({ where: { active: true, ...(sub ? { isPartner: true } : {}) }, orderBy: { name: "asc" } });
  // 供货品类 (朱总 2026-12-20): what the lines ask for → the suppliers tagged for it, 主力 first, at the top of every supplier list of this page
  const rec = sub ? { want: [] as string[], hits: [] } : await (await import("@/server/supplier-tags")).suppliersFor(((inq.lines as unknown as InquiryLine[]) ?? []).map((l) => [l.description, l.vendorPartNo, l.partSku].filter(Boolean).join(" ")).join(" ; "));
  const recIds = new Map(rec.hits.map((h, i) => [h.id, { i, main: h.main, match: h.match }]));
  const suppliers = [...byName].sort((a, b) => (recIds.get(a.id)?.i ?? 999) - (recIds.get(b.id)?.i ?? 999));
  const optLabel = (x: { id: string; code: string | null; name: string }) => { const r = recIds.get(x.id); return `${r ? (r.main ? "★ " : "✓ ") : ""}${x.code} · ${x.name}${r ? ` — ${r.match.map(nm).join("、")}` : ""}`; };
  const lines = inq.lines as InquiryLine[];
  const selected = inq.quotes.find((q) => q.selected);
  const open = seeCost && (inq.status === "OPEN" || inq.status === "COMPARED");
  const qp = (q: (typeof inq.quotes)[number], lineNo: number) => (q.lines as { lineNo: number; unitPrice: number; amount: number }[]).find((l) => l.lineNo === lineNo);

  // 备件询价的门户与链接 (rules 129–132)
  const share = !sub && seeCost ? await (await import("@/server/parts-desk")).shareOf(no) : null;
  async function askDefault() {
    "use server";
    await guarded(async () => { const a = await currentEmployee(); await (await import("@/server/parts-desk")).askSupplier({ inquiryNo: no, actorCode: a.code }); return "saved"; }, `/purchasing/inquiries/${no}#share`);
  }
  async function addQuote(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee();
      const qlines = lines.map((l, i) => ({ lineNo: l.lineNo, vendorPartNo: str(f, `v${i}`), qty: Number(str(f, `q${i}`) ?? l.qty), unit: l.unit, unitPrice: Number(str(f, `p${i}`) ?? -1) })).filter((l) => l.unitPrice >= 0);
      if (!qlines.length) throw new Error("QUOTE_NEEDS_LINE");
      const vatTyped = str(f, "vatRate");
      const vat = vatTyped != null && Number(vatTyped) >= 1 ? String(Number(vatTyped) / 100) : vatTyped; // typed as per cent (7); a fraction (0.07) still reads
      // 从询价单带进来 (朱总 2026-12-01): a supplier that is not on file yet is filed from the quote, in the same save
      let supplierId = str(f, "supplierId");
      if (!supplierId && str(f, "supplier") && !sub) supplierId = (await supplierForQuote({ actorCode: me.code, name: str(f, "supplier")!, taxId: str(f, "supplierTaxId"), currency: str(f, "currency"), inquiryNo: no })).supplier.id;
      if (!supplierId) throw new Error("QUOTE_NEEDS_SUPPLIER");
      await addSupplierQuote({ inquiryNo: no, actorCode: me.code, supplierId, quoteNo: str(f, "quoteNo"), quoteDate: str(f, "quoteDate") ? new Date(str(f, "quoteDate")!) : undefined, validUntil: str(f, "validUntil") ? new Date(str(f, "validUntil")!) : undefined, currency: str(f, "currency") ?? "THB", vatRate: vat ? Number(vat) : undefined, leadTimeDays: str(f, "leadTime") ? Number(str(f, "leadTime")) : undefined, paymentTerms: str(f, "paymentTerms"), warrantyDays: str(f, "warrantyDays") ? Number(str(f, "warrantyDays")) : undefined, solution: str(f, "solution"), lines: qlines, attachments: JSON.parse(String(f.get("attachments") || "[]")) });
      return { ok: no, to: `/purchasing/inquiries/${no}` };
    }, `/purchasing/inquiries/${no}`);
  }
  async function confirmItems() {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); const { confirmPartnerItems } = await import("@/server/partner-portal"); await confirmPartnerItems({ inquiryNo: no, actorCode: me.code }); return { ok: no, to: `/purchasing/inquiries/${no}` }; }, `/purchasing/inquiries/${no}`);
  }
  async function select(f: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await selectSupplierQuote({ inquiryNo: no, quoteId: String(f.get("quoteId")), actorCode: me.code }); return { ok: no, to: `/purchasing/inquiries/${no}` }; }, `/purchasing/inquiries/${no}`);
  }
  async function raisePo() {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee();
      const inq2 = await prisma.purchaseInquiry.findUniqueOrThrow({ where: { no }, include: { quotes: { where: { selected: true } }, serviceOrder: { select: { warrantyDays: true } } } });
      const q = inq2.quotes[0];
      if (!q) throw new Error("QUOTE_NOT_SELECTED");
      const il = inq2.lines as InquiryLine[];
      const polines = (q.lines as { lineNo: number; vendorPartNo?: string; qty: number; unitPrice: number }[]).map((l) => { const src = il.find((x) => x.lineNo === l.lineNo); return { partSku: src?.partSku, vendorPartNo: l.vendorPartNo ?? src?.vendorPartNo, description: src?.description ?? "", qty: l.qty, unit: src?.unit ?? "pcs", unitPrice: l.unitPrice }; });
      const isSub = inq2.kind === "SUBCONTRACT";
      const po = await createPurchaseOrder({ actorCode: me.code, supplierId: q.supplierId, inquiryNo: no, kind: inq2.kind, warrantyDays: isSub ? (inq2.serviceOrder?.warrantyDays ?? q.warrantyDays ?? undefined) : undefined, scope: isSub ? (q.solution ?? undefined) : undefined, expectedAt: isSub && q.leadTimeDays ? new Date(Date.now() + q.leadTimeDays * 86_400_000) : undefined, currency: q.currency, vatRate: q.vatRate != null ? Number(q.vatRate) : undefined, paymentTerms: q.paymentTerms ?? undefined, supplierRef: q.quoteNo ?? undefined, lines: polines });
      return { ok: po.no, to: `/purchasing/orders/${po.no}` };
    }, `/purchasing/inquiries/${no}`);
  }

  async function pickPartner(f: FormData) {
    "use server";
    await guarded(async () => { const a = await currentEmployee(); await choosePartner({ prNo: no, actorCode: a.code, supplierId: String(f.get("supplierId") ?? "") }); return "saved"; }, `/purchasing/inquiries/${no}`);
  }
  return (
    <div className="space-y-4">
      <PageHeader back={{ href: "/purchasing/inquiries", label: u("inquiries") }} title={<span className="font-mono">{inq.no}</span>} badge={<><Tag hot={inq.status === "OPEN"}>{ts(inq.status)}</Tag>{sub && <Tag>{u("partnerRepair")}</Tag>}</>}
        actions={<>
          {/* 选供应商 → 下载询价单 / 发询价邮件 (朱总 2026-11-27) */}
          {inq.status !== "CANCELLED" && <InquirySend no={inq.no} sender={me.name} neededBy={localIso(inq.neededBy)?.slice(0, 10) ?? null}
            suppliers={suppliers.map((x) => ({ id: x.id, name: recIds.has(x.id) ? `${recIds.get(x.id)!.main ? "★" : "✓"} ${x.name}` : x.name, email: x.email, contactName: x.contactName }))}
            lines={lines.map((l, i) => ({ lineNo: l.lineNo ?? i + 1, part: l.vendorPartNo ?? l.partSku ?? "", description: l.description, qty: Number(l.qty), unit: l.unit ?? "pcs" }))}
            labels={{ download: u("rfqDownload"), email: u("rfqEmail"), supplier: u("supplier"), any: u("rfqAnySupplier"), noEmail: u("rfqNoEmail"), attachHint: u("rfqAttachHint") }} />}
          {seeCost && inq.status === "COMPARED" && inq.orders.length === 0 && !inq.serviceOrder?.lockedAt ? <form action={raisePo}><button className={btnBlue}>{u("raisePo")} →</button></form> : null}
        </>} />
      {inq.serviceOrder?.no && <OrderChain no={inq.serviceOrder?.no} here={[inq.no]} />}
      {/* 备件询价 (朱总 2026-12-29, rules 129–132): whose portal shows it, the link without a sign-in, the 24 hours of comparing */}
      {share && inq.status !== "CANCELLED" && (
        <Card title={u("pq_cardTitle")} className="scroll-mt-20">
          <div id="share" className="space-y-3 text-sm">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <span className="text-navy/70">{u("pq_askedWho")}</span>
              {share.asked ? <b data-asked>{share.asked.code} · {share.asked.name}</b> : <span className="text-navy/70" data-asked="">{u("pq_askedNobody")}</span>}
              {open && !share.asked && <form action={askDefault}><button className={btnGhost} data-ask-default>{u("pq_askDefault")}</button></form>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-navy/70">{u("pq_link")}</span>
              <input readOnly value={share.link} className={`${inputCls} max-w-xl font-mono text-xs`} data-share-link />
              <a href={share.path} target="_blank" rel="noreferrer" className={btnGhost}>{u("pq_linkOpen")}</a>
              <a href={`${share.path}/xlsx`} className={btnGhost}>{u("pq_excel")}</a>
            </div>
            <p className="text-xs text-navy/60">{u("pq_linkNote")}</p>
            {share.compareBy && inq.orders.some((o) => o.status === "DRAFT") && <div className="rounded-lg border border-[#E8B15A] bg-[#FFF7E8] p-3 text-[#7A4300]" data-compare>{u(share.compareBy.getTime() > Date.now() ? "pq_compareRunning" : "pq_compareOver", { until: localIso(share.compareBy)!.slice(0, 16).replace("T", " ") })}</div>}
          </div>
        </Card>)}
      {/* 待选合作伙伴 (流程简化 §2.3, 朱总 2026-12-19): written at intake with no partner known — purchasing names one, it then shows in that partner's portal */}
      {sub && !inq.supplierId && ["OPEN", "COMPARED"].includes(inq.status) && <Card title={<>{u("rtWaitTitle")} <Tag hot>{u("rtWaitTag")}</Tag></>} accent>
        <p className="text-sm text-navy/80">{u("rtWaitHint")}</p>
        {hasRole(me, "MD", "PURCHASING", "SALES") && <form action={pickPartner} className="flex flex-wrap items-center gap-2">
          <select name="supplierId" required aria-label={u("rtPickPartner")} className={`${inputCls} max-w-md`}><option value="">—</option>{suppliers.filter((x) => x.isPartner).map((x) => <option key={x.id} value={x.id}>{x.code} · {x.name}</option>)}</select>
          <button className={btnBlue}>{u("rtWaitGo")}</button>
        </form>}
      </Card>}
      <Flash ok={ok} error={error} />
      {/* 送货信息 (朱总 2026-12-29: "PRTH 过去应该有送货人、车辆、送货时间"): a 合作维修 inquiry without its hand-over says so, with one tap to the form */}
      {sub && !inq.handover && inq.status !== "CANCELLED" && inq.serviceOrder?.no && (
        <div className="rounded-xl border border-[#E8B15A] bg-[#FFF7E8] p-4 text-sm text-[#7A4300]" data-no-handover>
          {(() => { const p = inq.deliveryPlan as { at?: string; by?: string; carrier?: string } | null; return p?.at ? <b data-delivery-plan>{u("dpPlanned", { at: localIso(new Date(p.at))!.slice(0, 16).replace("T", " "), by: p.by ?? "", carrier: p.carrier ?? "" })}</b> : <b>{u("pq_noHandover")}</b>; })()}
          <div className="mt-2"><Link href={`/service-orders/${inq.serviceOrder.no}/partner#handover`} className="inline-block rounded bg-navy px-4 py-2 font-semibold text-white">{u("pq_noHandoverGo")}</Link></div>
        </div>)}
      {inq.handover && (() => { const h = inq.handover as unknown as Handover; const back = new Set((h.returned ?? []).map((b) => b.assetCode)); return (
        <Card title={u("handoverOf", { no: inq.no })}>
          <p className="text-sm"><b>{h.supplierName}</b> · {u("handoverLine", { by: h.deliveredBy, to: h.receivedBy, at: new Date(h.at).toLocaleString("sv-SE", { timeZone: "Asia/Bangkok" }).slice(0, 16), place: h.place })}</p>
          {(h as { ack?: { name: string; at: string } }).ack ? <p className="text-sm font-semibold text-[#1F8A4C]">✓ {u("ptAcked", { name: (h as { ack?: { name: string; at: string } }).ack!.name, at: new Date((h as { ack?: { name: string; at: string } }).ack!.at).toLocaleString("sv-SE", { timeZone: "Asia/Bangkok" }).slice(0, 16) })}</p> : <p className="text-xs text-navy/60">{u("ptNotAcked")}</p>}
          <div className="mt-2 overflow-x-auto"><Table head={["ATH", u("serialNumber"), "ERTH", u("accessoriesList"), u("handoverPhotos"), t("status")]}>
            {h.items.map((it) => <tr key={it.assetCode}><td className="font-mono"><Link href={`/assets/${it.assetCode}`} className="text-blue hover:underline">{it.assetCode}</Link></td><td className="font-mono">{it.serial}</td><td className="font-mono"><Link href={`/doc/${it.erNo}`} className="text-blue hover:underline">{it.erNo}</Link></td><td className="text-xs">{it.accessories.map((x) => `${x.item} × ${x.qty}`).join("、") || "—"}</td><td className="space-x-2 text-xs">{it.photos.map((p) => <a key={p.url} href={p.url} target="_blank" className="text-blue hover:underline">{p.name}</a>)}</td><td>{back.has(it.assetCode) ? u("custody_RETURNED") : u("custody_AT_PARTNER")}</td></tr>)}
          </Table></div>
          {(h.sheet?.length ?? 0) > 0 && <p className="mt-2 text-xs">{u("handoverSheet")}: {h.sheet!.map((p) => <a key={p.url} href={p.url} target="_blank" className="mr-2 text-blue hover:underline">{p.name}</a>)}</p>}
        </Card>); })()}
      <Card title={u("inquiryHeader")}>
        <div className="grid gap-2 text-sm md:grid-cols-4">
          <div><span className="text-navy/60">QTTH</span><br />{inq.serviceOrder ? <Link href={`/service-orders/${inq.serviceOrder.no}`} className="font-mono text-blue hover:underline">{inq.serviceOrder.no}</Link> : "—"}</div>
          <div><span className="text-navy/60">{u("requestedBy")}</span><br />{inq.requestedBy.name} · {localIso(inq.createdAt)!.slice(0, 10)}</div>
          <div><span className="text-navy/60">{u("neededBy")}</span><br />{localIso(inq.neededBy)?.slice(0, 10) ?? "—"}</div>
          <div><span className="text-navy/60">POTH</span><br />{inq.orders.length ? inq.orders.map((o) => <Link key={o.no} href={`/purchasing/orders/${o.no}`} className="font-mono text-blue hover:underline">{o.no}</Link>) : "—"}</div>
        </div>
        {inq.note && <p className="mt-2 text-sm">{inq.note}</p>}
      </Card>

      {/* 价目表 (开发说明 §12.4): what the partner ticked for each machine — list prices, typed prices marked, freight share */}
      {seeCost && inq.quotes.filter((q) => (q.lines as { items?: unknown[] }[]).some((l) => l.items?.length)).map((q) => { const ql = q.lines as { lineNo: number; unitPrice: number; freight?: number; items?: { choice: string; key?: string; label?: string; price: number; manual: boolean }[] }[]; const manual = ql.flatMap((l) => l.items ?? []).filter((i) => i.manual).length; return (
        <Card key={`it${q.id}`} title={`${u("plItems")} · ${q.supplier.name}`} accent={q.manualPending}>
          {q.manualPending && <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded border border-[#E8A34A] bg-[#FFFAF2] px-3 py-2 text-sm"><span>{u("plConfirmSay", { n: manual })}</span>{hasRole(me, "MD", "PURCHASING") && <form action={confirmItems}><button className={btnPrimary} data-confirm-items>{u("plConfirmGo")}</button></form>}</div>}
          <ul className="space-y-2 text-sm">{ql.filter((l) => l.items?.length).map((l) => <li key={l.lineNo}><b>{l.lineNo}.</b> {l.items!.map((i, k) => <span key={k} className="mr-3 whitespace-nowrap">{i.choice === "other" ? i.label : u(`pl_c_${i.choice}`)}{i.key ? ` (${i.key})` : ""} {i.price.toFixed(2)}{i.manual ? <span className="ml-1 rounded-full bg-[#FFF1DA] px-1.5 py-0.5 text-[11px] font-semibold text-[#B26A00]">{u("plManualTag")}</span> : null}</span>)}{l.freight ? <span className="text-navy/65">{u("plFreightIn", { amt: l.freight.toFixed(2) })}</span> : null} <b className="ml-1">= {l.unitPrice.toFixed(2)}</b></li>)}</ul>
        </Card>); })}
      <Card title={u("comparison")}>
        <Table head={["#", u("partSku"), t("description"), t("qty"), ...inq.quotes.map((q) => <span key={q.id} className={q.selected ? "text-blue" : ""}>{q.supplier.name}{q.selected ? " ✓" : ""}{q.portalLogin ? <span className="ml-1 whitespace-nowrap rounded-full bg-[#E6EFFB] px-1.5 py-0.5 text-[11px] font-semibold text-[#0F4C9C]" title={q.portalLogin}>{u("ptByPortal")}</span> : null}</span>)]}>
          {lines.map((l) => <tr key={l.lineNo}><td>{l.lineNo}</td><td className="font-mono">{l.partSku ?? l.vendorPartNo ?? ""}</td><td>{l.description}</td><td>{l.qty} {l.unit}</td>{inq.quotes.map((q) => { const p = qp(q, l.lineNo); return <td key={q.id} className={`text-right ${q.selected ? "font-semibold text-blue" : ""}`}>{p ? `${Number(p.unitPrice).toFixed(2)}` : "—"}</td>; })}</tr>)}
          <tr className="font-semibold"><td colSpan={4}>{t("subtotal")}</td>{inq.quotes.map((q) => <td key={q.id} className={`text-right ${q.selected ? "text-blue" : ""}`}>{q.currency} {Number(q.subtotal).toFixed(2)}</td>)}</tr>
          {sub && <tr className="text-xs"><td colSpan={4}>{u("partnerWarranty")}{inq.serviceOrder?.warrantyDays != null ? ` (${u("customerPromise", { days: inq.serviceOrder.warrantyDays })})` : ""}</td>{inq.quotes.map((q) => <td key={q.id} className={`text-right ${inq.serviceOrder?.warrantyDays != null && (q.warrantyDays ?? 0) < inq.serviceOrder.warrantyDays ? "font-semibold text-alert-ink" : ""}`}>{q.warrantyDays != null ? `${q.warrantyDays} d` : "—"}</td>)}</tr>}
          {sub && <tr className="text-xs"><td colSpan={4}>{u("partnerSolution")}</td>{inq.quotes.map((q) => <td key={q.id} className="text-right">{q.solution ?? "—"}</td>)}</tr>}
          <tr className="text-xs text-navy/70"><td colSpan={4}>{u("quoteNo")} · {u("leadTime")} · {u("validUntil")}</td>{inq.quotes.map((q) => <td key={q.id} className="text-right">{q.quoteNo ?? "—"} · {q.leadTimeDays != null ? `${q.leadTimeDays} d` : "—"} · {localIso(q.validUntil)?.slice(0, 10) ?? "—"}</td>)}</tr>
          {open && inq.quotes.length > 0 && <tr><td colSpan={4}></td>{inq.quotes.map((q) => <td key={q.id} className="text-right">{q.selected ? <Tag>{u("selectedQuote")}</Tag> : <form action={select}><input type="hidden" name="quoteId" value={q.id} /><button className={btnGhost}>{u("selectQuote")}</button></form>}</td>)}</tr>}
        </Table>
        {seeCost && inq.quotes.length === 0 && <p className="py-4 text-center text-sm text-navy/60">{u("noQuotesYet")}</p>}
        {selected && inq.serviceOrder && <p className="text-xs text-navy/70">{u("costFlowedBack", { order: inq.serviceOrder.no })}</p>}
      </Card>

      {!sub && rec.want.length > 0 && inq.status !== "CANCELLED" && <Card title={<>{u("scRecTitle")} <span className="text-sm font-normal text-navy/70">{rec.want.map(nm).join("、")}</span></>}>
        {rec.hits.length ? <Table head={[u("supplier"), u("scCategories"), u("paymentTerms"), u("leadTime"), "PRTH / POTH"]}>
          {rec.hits.slice(0, 12).map((h) => <tr key={h.id} data-rec={h.code}><td><Link href={`/suppliers/${h.code}`} className="font-semibold text-blue hover:underline">{h.name}</Link>{h.main ? <span className="ml-1 rounded bg-[#F5B700] px-1.5 py-0.5 text-[11px] font-bold text-navy">★ {u("scMain")}</span> : null}<span className="ml-1 font-mono text-xs text-navy/60">{h.code}</span></td><td className="text-xs">{h.match.map(nm).join("、")}</td><td>{h.paymentTerms ?? ""}</td><td>{h.leadTimeDays != null ? `${h.leadTimeDays} d` : ""}</td><td className="tabular-nums">{h._count.quotes} / {h._count.orders}</td></tr>)}
        </Table> : <p className="text-sm text-navy/70" data-rec-none>{u("scRecNone", { tag: rec.want.map(nm).join("、") })} <Link href={`/suppliers?cat=${encodeURIComponent(rec.want[0])}`} className="text-blue hover:underline">{u("suppliers")} →</Link></p>}
      </Card>}
      {open && (<>
        <FormMemory formId="q" />
        <UploadRecognize kind="purchase" formId="q" title={u("upSupplierQuoteTitle")} hint={u("upSupplierQuoteHint")} lineFields={{ vendorPartNo: "v", unitPrice: "p", qty: "q" }} />
        <form id="q" action={addQuote}>
          <Card title={u("addSupplierQuote")}>
            <Grid>
              <Field label={u("supplier")} required><select name="supplierId" required={sub} className={inputCls}><option value="">—</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{optLabel(s)}</option>)}</select></Field>
              {!sub && <Field label={u("supNewOnQuote")}><input name="supplier" className={inputCls} /></Field>}
              {!sub && <Field label={u("supNewTaxId")}><input name="supplierTaxId" className={`${inputCls} font-mono`} /></Field>}
              <Field label={u("quoteNo")}><input name="quoteNo" className={`${inputCls} font-mono`} /></Field>
              <Field label={u("quoteDate")}><input name="quoteDate" type="date" defaultValue={localIso(new Date())!.slice(0, 10)} className={inputCls} /></Field>
              <Field label={u("validUntil")}><input name="validUntil" type="date" className={inputCls} /></Field>
              <Field label={t("currency")}><select name="currency" className={inputCls}>{["THB", "USD", "CNY", "EUR", "JPY"].map((c) => <option key={c}>{c}</option>)}</select></Field>
              <Field label={u("vatRatePct")}><input name="vatRate" type="number" step="0.01" min="0" max="30" defaultValue="7" className={inputCls} /></Field>
              <Field label={u("leadTime")}><input name="leadTime" type="number" className={inputCls} /></Field>
              <Field label={u("paymentTerms")}><input name="paymentTerms" className={inputCls} /></Field>
              {sub && <Field label={u("partnerWarranty")} required><input name="warrantyDays" type="number" min="0" required defaultValue={inq.serviceOrder?.warrantyDays ?? ""} className={inputCls} /></Field>}
            </Grid>
            {sub && <Field label={u("partnerSolution")}><textarea name="solution" rows={2} className={inputCls} /></Field>}
            <Table head={["#", t("description"), u("vendorPartNo"), t("qty"), u("unitPriceExVat")]}>
              {lines.map((l, i) => <tr key={l.lineNo}><td>{l.lineNo}</td><td>{l.description}</td><td><input name={`v${i}`} defaultValue={l.vendorPartNo ?? ""} className={`${inputCls} font-mono`} /></td><td><input name={`q${i}`} type="number" step="0.001" defaultValue={l.qty} className={inputCls} /></td><td><input name={`p${i}`} type="number" step="0.01" className={inputCls} /></td></tr>)}
            </Table>
            <p className="text-xs text-navy/70">{u("supplierQuoteNote")}</p>
            <div className="mt-2 text-right"><button className={btnPrimary}>{u("saveSupplierQuote")}</button></div>
          </Card>
        </form>
      </>)}
    </div>
  );
}
