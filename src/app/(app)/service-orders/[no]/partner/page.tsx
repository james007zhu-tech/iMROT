import { Icon } from "@/components/Icon";
import { localIso } from "@/lib/dates";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { recommendPartners, type Handover } from "@/server/srm";
import { custodyOf, MANUAL_STAGES, type PartnerStageKind } from "@/lib/srm";
import { Flash } from "@/components/Flash";
import { ReportFiles } from "@/components/ReportFiles";
import { EVIDENCE_RULE_FROM } from "@/server/partner-flow";
import { hasRole } from "@/lib/caps";
import { currentEmployee } from "@/server/auth";
import { MediaBox } from "@/components/MediaBox";
import { intakeMediaOf } from "@/server/slm-docs";
import { UploadRecognize } from "@/components/UploadRecognize";
import { OrderStatusBadge } from "@/components/StatusBadge";
import { Card, Field, Grid, PageHeader, Table, Tag, btnBlue, btnGhost, btnPrimary, inputCls } from "@/components/ui";
import { OrderBrief, loadOrder } from "../_shell";
import { pickList } from "@/server/pick-list";
import { balanceSummary, balanceVerdict, needsWinding, windingSpread, type Logistics, type Measures } from "@/lib/partner-accept";
import { BalanceFields, type BalanceLabels } from "@/components/BalanceFields";
import { batchReturnAction, dispatchAction, handoverAction, inquiryAction, unrepairedReturnAction, milestoneAction, rateAction, retestAction, returnAction, evidenceAction, reviseAction, supplierInvoiceAction } from "./actions";

export const dynamic = "force-dynamic";

/**
 * 合作维修 — flow v4 (2026-11-08): partner PRTH and comparison, POTH, 外送 OBTH, milestones (internal only),
 * changes with customer consent, 我方取回 IBTH, our retest, supplier invoice and rating. The partner never meets
 * the customer, so nothing here is ever shown on the portal or printed for the partner with customer data.
 */
export default async function PartnerRepair({ params, searchParams }: { params: Promise<{ no: string }>; searchParams: Promise<{ ok?: string; error?: string }> }) {
  const [{ no }, { ok, error }] = await Promise.all([params, searchParams]);
  const order = await loadOrder(no);
  const [t, u, tInq, tPo] = await Promise.all([getTranslations("common"), getTranslations("ui"), getTranslations("inquiryStatus"), getTranslations("poStatus")]);
  const [partners, inquiries, pos] = await Promise.all([
    recommendPartners(no),
    prisma.purchaseInquiry.findMany({ where: { serviceOrderId: order.id, kind: "SUBCONTRACT" }, orderBy: { createdAt: "desc" }, include: { quotes: { include: { supplier: { select: { name: true } } } } } }),
    prisma.purchaseOrder.findMany({ where: { serviceOrderId: order.id, kind: "SUBCONTRACT" }, orderBy: { createdAt: "asc" }, include: { supplier: true, milestones: { orderBy: { at: "asc" }, include: { by: { select: { name: true } } } }, invoices: { orderBy: { createdAt: "asc" } }, ratings: true, receipts: { where: { kind: { in: ["SUBCONTRACT_OUT", "SUBCONTRACT_RETURN"] } }, orderBy: [{ movedAt: "asc" }, { direction: "desc" }] } } }),
  ]);
  const locked = !!order.lockedAt;
  // 销售验收: the MD, or a sales person (the page itself is only reached by those who may open the order)
  const meNow = await currentEmployee();
  const maySales = !locked && (hasRole(meNow, "MD") || hasRole(meNow, "SALES"));
  const openInquiry = inquiries.find((i) => i.status === "OPEN" || i.status === "COMPARED");
  // 计划送货 (朱总 2026-12-29): what the receiver planned on the ERTH is already in the hand-over form
  const planned = (openInquiry?.deliveryPlan ?? null) as { at?: string; by?: string; carrier?: string } | null;
  const day = (d?: Date | null) => (d ? localIso(d)!.slice(0, 10) : "—");
  const now = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  // 运输方式 (朱总 2026-12-28): the MD's own list; until it has entries the field is typed
  const carriers = await pickList("CARRIER");
  const carrierField = (name: string, was?: string) => carriers.length ? <select name={name} required defaultValue={was && carriers.includes(was) ? was : ""} className={inputCls}><option value="" disabled>{u("carrierChoose")}</option>{carriers.map((c) => <option key={c} value={c}>{c}</option>)}</select> : <input name={name} required defaultValue={was ?? ""} className={inputCls} />;
  const figures = (m: Measures | null | undefined) => m ? [m.appearance ? `${u("accAppearance")} ${u(m.appearance === "OK" ? "accAppearanceOk" : "accAppearanceNg")}${m.appearanceNote ? `（${m.appearanceNote}）` : ""}` : "", m.insulation ? `${u("accInsulation")} ${m.insulation}` : "", m.rUV ? `U–V ${m.rUV} Ω` : "", m.rVW ? `V–W ${m.rVW} Ω` : "", m.rWU ? `W–U ${m.rWU} Ω` : "", m.balanced ? `${u("accBalanced")}${m.bal ? `: ${balanceSummary(m.bal)}` : m.balance ? `: ${m.balance}` : ""}` : ""].filter(Boolean) : [];
  const balLabels = Object.fromEntries((["done", "title", "grade", "mass", "rated", "speed", "planes", "one", "two", "plane1", "plane2", "initial", "residual", "angle", "permittedNeeds", "ok", "over"] as const).map((k) => [k, u(`bal_${k}`)]).concat([["permitted", u.raw("bal_permitted") as string]])) as BalanceLabels;
  // what came in on the ERTH travels on to the partner by default
  const intake = await intakeMediaOf(prisma, order.assets.map((l) => l.assetId), order.id);
  const erAccessories = (assetId: string) => (order.events.find((e) => e.type === "RECEIVED_WORKSHOP" && e.assetId === assetId)?.payload as { accessories?: string } | null)?.accessories ?? "";
  const accText = (a: unknown) => ((a as { item: string; qty: number }[] | null) ?? []).map((x) => `${x.item} × ${x.qty}`).join("\n");
  const stageLabel = (s: string) => u(`stage_${s}`);
  const report = (docNo: string, key: string) => <a key={docNo} className="text-blue hover:underline" href={`/api/documents/${docNo}/render?format=pdf`}>{u(key)} <span className="font-mono">{docNo}</span></a>;

  return (
    <div className="space-y-4">
      <PageHeader back={{ href: `/service-orders/${order.no}`, label: order.no }} title={u("step_partner")} badge={<><Tag>{u(`mode_${order.mode}`)}</Tag><OrderStatusBadge status={order.status} /></>} />
      <Flash ok={ok} error={error} />
      <OrderBrief order={order} />
      <div className="rounded-lg border border-blue/40 bg-tint px-4 py-2 text-sm">{u("partnerPrinciple")}{order.partnerReason ? <span className="block text-xs text-navy/70">{u("partnerReason")}: {order.partnerReason}</span> : null}</div>

      {order.mode !== "PARTNER_REPAIR" ? <Card title={u("partnerRepair")}><p className="text-sm">{u("notPartnerOrder")}</p></Card> : (<>
        <Card title={u("recommendedPartners")}>
          <details open={!pos.length}><summary className="cursor-pointer text-xs text-navy/70">{u("topPartners", { n: Math.min(partners.length, 8) })}</summary>
          <Table head={[u("supplier"), u("capabilities"), u("partnerScore"), u("partnerJobs"), u("paymentTerms")]}>
            {partners.slice(0, 8).map((p) => <tr key={p.id} className={p.match ? "" : "text-navy/50"}><td><Link href={`/suppliers/${p.code}`} className="text-blue hover:underline">{p.code}</Link> {p.name} <span className="text-xs text-navy/60">{p.countryCode}</span></td><td className="text-xs">{p.capabilities.join(" · ") || "—"}</td><td>{p.score ?? "—"}</td><td>{p.jobs}</td><td className="text-xs">{u(`pay_${p.paymentMode}`)}</td></tr>)}
          </Table>
          </details>
          {!partners.length && <p className="py-3 text-center text-sm text-navy/60">{u("noPartnersYet")}</p>}
        </Card>

        <Card title={u("partnerInquiry")}>
          {inquiries.length > 0 && <Table head={["PRTH", t("status"), u("quotesIn"), u("selectedQuote")]}>
            {inquiries.map((i) => <tr key={i.id}><td><Link href={`/purchasing/inquiries/${i.no}`} className="font-mono text-blue hover:underline">{i.no}</Link></td><td>{tInq(i.status)}</td><td>{i.quotes.length}</td><td>{i.quotes.find((q) => q.selected) ? `${i.quotes.find((q) => q.selected)!.supplier.name} · ${Number(i.quotes.find((q) => q.selected)!.subtotal).toFixed(2)} · ${i.quotes.find((q) => q.selected)!.warrantyDays ?? "—"} d` : "—"}</td></tr>)}
          </Table>}
          {/* 交接 (朱总 2026-11-30): the machines go to ONE partner on the PRTH, before the quote — who gave, who took, when, where, and per machine its serial number and photos */}
          {inquiries.filter((i) => i.handover).map((i) => { const h = i.handover as unknown as Handover; const backNos = new Set((h.returned ?? []).map((b) => b.assetCode)); return (
            <div key={i.id} className="mt-3 rounded-lg border p-3 text-sm">
              <p className="font-semibold">{u("handoverOf", { no: i.no })} · {h.supplierName}</p>
              <p className="text-navy/75">{u("handoverLine", { by: h.deliveredBy, to: h.receivedBy, at: localIso(new Date(h.at))!.slice(0, 16).replace("T", " "), place: h.place })}</p>
              <div className="mt-2 overflow-x-auto"><Table head={[t("asset"), u("serialNumber"), "ERTH", u("accessoriesList"), u("handoverPhotos"), t("status")]}>
                {h.items.map((it) => <tr key={it.assetCode}><td className="font-mono"><Link href={`/assets/${it.assetCode}`} className="text-blue hover:underline">{it.assetCode}</Link></td><td className="font-mono">{it.serial}</td><td className="font-mono"><Link href={`/doc/${it.erNo}`} className="text-blue hover:underline">{it.erNo}</Link></td><td className="text-xs">{it.accessories.map((x) => `${x.item} × ${x.qty}`).join("、") || "—"}</td><td className="text-xs">{it.photos.length}</td><td>{backNos.has(it.assetCode) ? <Tag>{u("custody_RETURNED")}</Tag> : <Tag hot>{u("custody_AT_PARTNER")}</Tag>}</td></tr>)}
              </Table></div>
              {/* the photos that went out with each machine, machine by machine (朱总 2026-12-03 一一对应) */}
              <div className="mt-2 space-y-2">{h.items.map((it) => <ReportFiles bare key={it.assetCode} files={it.photos} title={`${it.assetCode} · S/N ${it.serial}`} />)}</div>
              {!locked && !pos.length && i.status !== "CANCELLED" && h.items.some((it) => !backNos.has(it.assetCode)) && <details className="mt-2 rounded-lg border p-3"><summary className="cursor-pointer font-semibold">{u("unrepairedReturn")}</summary>
                <form action={unrepairedReturnAction.bind(null, order.no)} className="mt-2 space-y-2">
                  <input type="hidden" name="inquiryNo" value={i.no} />
                  <p className="text-xs text-navy/70">{u("unrepairedReturnHint")}</p>
                  <div className="flex flex-wrap gap-3">{h.items.filter((it) => !backNos.has(it.assetCode)).map((it) => <label key={it.assetCode} className="flex items-center gap-2"><input type="checkbox" name="machine" value={it.assetCode} defaultChecked className="h-4 w-4" /><span className="font-mono">{it.assetCode}</span> S/N {it.serial}</label>)}</div>
                  <Grid><Field label={u("returnedAt")}><input name="movedAt" type="datetime-local" defaultValue={now} className={inputCls} /></Field><Field label={u("partnerSigned")}><input name="partnerSigned" className={inputCls} /></Field><Field label={t("note")}><input name="note" className={inputCls} /></Field></Grid>
                  <button className={btnGhost}>{u("unrepairedReturnBtn")}</button>
                </form>
              </details>}
            </div>); })}
          {(!openInquiry || !openInquiry.handover) && !locked && !pos.length && <form id="handover" action={handoverAction.bind(null, order.no)} className="mt-3 scroll-mt-20 space-y-3 rounded-lg border border-blue/40 p-3">
            <p className="font-semibold">{u("handoverTitle")}</p>
            <p className="text-xs text-navy/70">{u("handoverHint")}</p>
            {openInquiry && <p className="text-xs font-semibold text-navy">{u("handoverOnInquiry", { no: openInquiry.no })}</p>}
            <Grid>
              <Field label={u("handoverPartner")} required><select name="supplierId" required defaultValue={openInquiry?.supplierId ?? ""} className={inputCls}><option value="">—</option>{partners.map((p) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}</select></Field>
              <Field label={u("handoverAt")} required><input name="at" type="datetime-local" required defaultValue={planned?.at ? localIso(new Date(planned.at))!.slice(0, 16) : now} className={inputCls} /></Field>
              <Field label={u("handoverPlace")} required><input name="place" required className={inputCls} /></Field>
              <Field label={u("handoverBy")} required><input name="deliveredBy" required defaultValue={planned?.by || meNow.nameLocal || meNow.name} className={inputCls} /></Field>
              <Field label={u("carrier")} required>{carrierField("carrier", planned?.carrier)}</Field>
              <Field label={u("handoverTo")} required><input name="receivedBy" required className={inputCls} /></Field>
              <Field label={u("neededBy")}><input name="neededBy" type="date" className={inputCls} /></Field>
            </Grid>
            {order.assets.map((l) => (
              <div key={l.assetId} className="rounded-lg border p-3">
                <label className="mb-2 flex flex-wrap items-center gap-2 text-sm"><input type="checkbox" name="machine" value={l.asset.code} defaultChecked className="h-4 w-4" /><span className="font-mono font-semibold">{l.asset.code}</span><span>S/N {l.asset.serialNumber || "—"}</span></label>
                <Grid>
                  <Field label={u("accessoriesList")}><textarea name={`acc_${l.asset.code}`} rows={2} defaultValue={erAccessories(l.assetId)} placeholder={u("accessoriesPh")} className={inputCls} /></Field>
                  <Field label={u("conditionOut")}><textarea name={`cond_${l.asset.code}`} rows={2} className={inputCls} /></Field>
                </Grid>
                {/* 一一对应 (朱总 2026-12-03): what was photographed when this machine came in (ERTH) goes out with it; more may be added here */}
                <div className="mt-2 space-y-2">
                  {intake.get(l.assetId)?.files.length ? <ReportFiles bare files={intake.get(l.assetId)!.files} title={u("handoverErPhotos", { no: intake.get(l.assetId)!.erNo })} /> : <p className="rounded-lg border border-[#E6A23C] bg-[#FFF4E5] px-3 py-2 text-xs text-[#7A4A00]">{u("handoverNoErPhotos")}</p>}
                  <MediaBox name={`ph_${l.asset.code}`} title={u("handoverPhotos")} hint={u("handoverPhotosHint")} prefix="handover" required={!intake.get(l.assetId)?.files.length} />
                </div>
              </div>))}
            <Grid cols={2}>
              <Field label={u("handoverSheet")}><input name="sheet" type="file" multiple accept="image/*,application/pdf" className={inputCls} /></Field>
              <Field label={t("note")}><input name="note" className={inputCls} /></Field>
            </Grid>
            <button className={btnBlue}>{u("handoverBtn")}</button>
          </form>}
          {openInquiry && <p className="mt-2 text-sm"><Link href={`/purchasing/inquiries/${openInquiry.no}`} className={btnGhost}>{u("comparePartnerQuotes")} → {openInquiry.no}</Link></p>}
          <p className="mt-2 text-sm"><Link href="/purchasing/at-partners" className="text-blue underline">{u("atPartnersLink")} →</Link></p>
          <p className="mt-2 text-xs text-navy/70">{u("partnerFlowHint", { floor: 33 })}{order.warrantyDays != null ? ` · ${u("customerPromise", { days: order.warrantyDays })}` : ""}</p>
        </Card>

        {pos.map((po) => {
          const stagesOf = (assetId: string) => po.milestones.filter((m) => m.assetId === assetId).map((m) => m.stage as PartnerStageKind);
          const passedAny = po.milestones.some((m) => m.stage === "RETEST_PASSED");
          const revs = (po.revisions as { version: number; at: string; reason: string; subtotalFrom: number; subtotalTo: number; customerConsent?: string | null }[] | null) ?? [];
          const firstLine = (po.lines as { description: string; qty: number; unit: string; unitPrice: number }[])[0];
          return (
            <Card key={po.id} title={<span><Link href={`/purchasing/orders/${po.no}`} className="font-mono text-blue hover:underline">{po.no}</Link>{po.version > 1 ? ` · v${po.version}` : ""} · {po.supplier.name}</span>}>
              <div className="grid gap-2 text-sm md:grid-cols-5">
                <div><span className="text-navy/60">{t("status")}</span><br />{tPo(po.status)}</div>
                <div><span className="text-navy/60">{u("partnerWarranty")}</span><br />{po.warrantyDays != null ? `${po.warrantyDays} d` : "—"}</div>
                <div><span className="text-navy/60">{u("dueBack")}</span><br />{day(po.expectedAt)}</div>
                <div><span className="text-navy/60">{t("subtotal")}</span><br />{po.currency} {Number(po.subtotal).toFixed(2)}</div>
                <div><span className="text-navy/60">{u("paymentTerms")}</span><br /><span className="text-xs">{u(`pay_${po.supplier.paymentMode}`)}</span></div>
              </div>
              {po.scope && <p className="mt-1 text-sm"><span className="text-navy/60">{u("partnerSolution")}:</span> {po.scope}</p>}
              <div className="mt-1 flex flex-wrap gap-3 text-sm">{report(po.no, "rpt25")}{po.receipts.map((m) => report(m.no, m.kind === "SUBCONTRACT_OUT" ? "rpt28" : "rpt29"))}</div>

              {po.closedAt && <p className="mt-2 rounded-lg border border-navy/20 bg-tint px-3 py-2 text-sm">{u("poClosedPaid", { date: day(po.closedAt), until: day(po.warrantyUntil) })}</p>}
              {(() => { const out = order.assets.filter((l) => custodyOf(stagesOf(l.assetId)) === "AT_PARTNER"); return !locked && out.length > 1 ? (
                <details className="mt-3 rounded-lg border border-blue/40 p-3"><summary className="cursor-pointer text-sm font-semibold">{u("batchReturn", { n: out.length })}</summary>
                  <form action={batchReturnAction.bind(null, order.no)} className="mt-2 space-y-2">
                    <input type="hidden" name="poNo" value={po.no} />
                    <p className="text-xs text-navy/70">{u("batchReturnHint")}</p>
                    <div className="flex flex-wrap gap-3 text-sm">{out.map((l) => <label key={l.assetId} className="flex items-center gap-2"><input type="checkbox" name="machine" value={l.asset.code} className="h-4 w-4" /><span className="font-mono">{l.asset.code}</span> S/N {l.asset.serialNumber}</label>)}</div>
                    <Grid><Field label={u("returnedAt")}><input name="movedAt" type="datetime-local" defaultValue={now} className={inputCls} /></Field><Field label={u("partnerSigned")}><input name="partnerSigned" className={inputCls} /></Field><Field label={t("note")}><input name="note" className={inputCls} /></Field></Grid>
                    <button className={btnPrimary}>{u("takeBack")}</button>
                  </form>
                </details>) : null; })()}
              {order.assets.map((l) => {
                const state = custodyOf(stagesOf(l.assetId));
                const lastOut = [...po.receipts].reverse().find((m) => m.assetId === l.assetId && m.kind === "SUBCONTRACT_OUT");
                const f = (s: string) => `${s}-${po.id}-${l.assetId}`;
                return (
                  <div key={l.assetId} className="mt-3 rounded-lg border p-3">
                    <div className="mb-2 flex flex-wrap items-center gap-2 text-sm"><span className="font-mono font-semibold">{l.asset.code}</span><span>S/N {l.asset.serialNumber}</span><Tag hot={state === "AT_PARTNER" || state === "FAILED"}>{u(`custody_${state}`)}</Tag></div>
                    {!locked && po.status !== "CANCELLED" && (state === "NONE" || state === "FAILED") && (<>
                      <UploadRecognize kind="receive" formId={f("d")} title={u("upDispatchTitle")} hint={u("upDispatchHint")} />
                      <form id={f("d")} action={dispatchAction.bind(null, order.no)} className="space-y-2">
                        <input type="hidden" name="poNo" value={po.no} /><input type="hidden" name="assetCode" value={l.asset.code} />
                        <Grid>
                          <Field label={u("dispatchedAt")}><input name="movedAt" type="datetime-local" defaultValue={now} className={inputCls} /></Field>
                          <Field label={u("carriedBy")}><input name="carriedBy" className={inputCls} /></Field>
                          <Field label={u("partnerSigned")}><input name="partnerSigned" className={inputCls} /></Field>
                        </Grid>
                        <Grid cols={2}>
                          <Field label={u("accessoriesList")}><textarea name="accessories" rows={3} defaultValue={state === "FAILED" ? accText(lastOut?.accessories) : erAccessories(l.assetId)} placeholder={u("accessoriesPh")} className={inputCls} /></Field>
                          <Field label={u("conditionOut")}><textarea name="condition" rows={3} className={inputCls} /></Field>
                        </Grid>
                        <button className={btnPrimary}>{state === "FAILED" ? u("dispatchRework") : u("dispatchToPartner")}</button>
                      </form>
                    </>)}
                    {!locked && state === "AT_PARTNER" && (<div className="grid gap-3 lg:grid-cols-2">
                      <div>
                        <UploadRecognize kind="repair" formId={f("m")} title={u("upMilestoneTitle")} hint={u("upMilestoneHint")} />
                        <form id={f("m")} action={milestoneAction.bind(null, order.no)} className="space-y-2">
                          <input type="hidden" name="poNo" value={po.no} /><input type="hidden" name="assetCode" value={l.asset.code} />
                          <Field label={u("milestone")}><select name="stage" className={inputCls}>{MANUAL_STAGES.map((s) => <option key={s} value={s}>{stageLabel(s)}</option>)}</select></Field>
                          <Field label={u("time")}><input name="at" type="datetime-local" defaultValue={now} className={inputCls} /></Field>
                          <Field label={t("note")}><textarea name="note" rows={2} className={inputCls} /></Field>
                          <button className={btnGhost}>{u("addMilestone")}</button>
                        </form>
                      </div>
                      <div>
                        <UploadRecognize kind="receive" formId={f("r")} title={u("upReturnTitle")} hint={u("upReturnHint")} />
                        <form id={f("r")} action={returnAction.bind(null, order.no)} className="space-y-2">
                          <input type="hidden" name="poNo" value={po.no} /><input type="hidden" name="assetCode" value={l.asset.code} />
                          <Field label={u("returnedAccessories")}><textarea name="returned" rows={3} defaultValue={accText(lastOut?.accessories)} className={inputCls} /></Field>
                          <Grid cols={2}>
                            <Field label={u("returnedAt")}><input name="movedAt" type="datetime-local" defaultValue={now} className={inputCls} /></Field>
                            <Field label={u("partnerSigned")}><input name="partnerSigned" className={inputCls} /></Field>
                          </Grid>
                          <Field label={u("shortAccepted")}><input name="shortAccepted" placeholder={u("shortAcceptedPh")} className={inputCls} /></Field>
                          <button className={btnPrimary}>{u("takeBack")}</button>
                        </form>
                      </div>
                    </div>)}
                    {!locked && state === "RETURNED" && (<>
                      <UploadRecognize kind="repair" formId={f("t")} title={u("upRetestTitle")} hint={u("upRetestHint")} />
                      <form id={f("t")} action={retestAction.bind(null, order.no)} className="space-y-2">
                        <input type="hidden" name="poNo" value={po.no} /><input type="hidden" name="assetCode" value={l.asset.code} />
                        <Field label={u("retestResult")}><textarea name="note" rows={2} placeholder={u("retestPh")} className={inputCls} /></Field>
                        <div className="flex gap-2"><button name="passed" value="1" className={btnBlue}>{u("retestPass")}</button><button name="passed" value="0" className={btnGhost}>{u("retestFail")}</button></div>
                      </form>
                    </>)}
                  </div>
                );
              })}

              {/* 供应商验收由销售负责 (朱总 2026-12-22): each 完成 the partner reported, with its photos and videos and when each was taken */}
              {po.milestones.some((m) => m.stage === "COMPLETED") && <div className="mt-3 rounded-lg border border-hair p-3" data-evidence>
                <div className="text-sm font-semibold text-navy">{u("evTitle")}</div>
                <ul className="mt-2 space-y-3">{po.milestones.filter((m) => m.stage === "COMPLETED").map((m) => {
                  const code = order.assets.find((a) => a.assetId === m.assetId)?.asset.code ?? "";
                  const files = (m.attachments as { name: string; url: string; takenAt?: string | null }[] | null) ?? [];
                  const theirs = m.data as Measures | null, ours = m.checkData as { measures?: Measures; logistics?: Logistics; oldParts?: string[]; signedName?: string; signedAt?: string } | null;
                  const motor = needsWinding(order.assets.find((a) => a.assetId === m.assetId)?.asset.type), spread = windingSpread(ours?.measures ?? theirs);
                  return (
                    <li key={m.id} className="text-sm" data-evidence-row={code}>
                      <div><span className="font-mono font-semibold">{code}</span> · {localIso(m.at)!.slice(0, 16).replace("T", " ")} {m.checkResult === "OK" ? <Tag>{u("evOk")}</Tag> : m.checkResult === "REDO" ? <Tag hot>{u("evRedo")}</Tag> : m.at < EVIDENCE_RULE_FROM ? null : <Tag hot>{u("evWaiting")}</Tag>}{m.checkResult ? <span className="ml-2 text-xs text-navy/65">{u("evBy", { who: m.checkedBy ?? "", at: m.checkedAt ? localIso(m.checkedAt)!.slice(0, 16).replace("T", " ") : "" })}{m.checkNote ? ` · ${m.checkNote}` : ""}</span> : null}</div>
                      <ul className="mt-1 space-y-0.5 text-[13px]">{files.map((a) => <li key={a.url}><a href={a.url} target="_blank" rel="noreferrer" className="text-blue hover:underline">{a.name}</a>{a.takenAt ? <span className="ml-2 text-navy/70" data-taken>{u("evTaken", { at: localIso(new Date(a.takenAt))!.slice(0, 16).replace("T", " ") })}</span> : null}</li>)}</ul>
                      {figures(theirs).length > 0 && <p className="mt-1 text-[13px]" data-partner-data><b>{u("accPartnerData")}</b>：{figures(theirs).join("；")}</p>}
                      {spread != null && <p className={`text-[13px] ${spread > 5 ? "font-semibold text-alert-ink" : "text-navy/70"}`} data-spread>{u("accSpread", { pct: spread })}</p>}
                      {theirs?.balanced && balanceVerdict(theirs.bal)?.ok === false && <p className="text-[13px] font-semibold text-alert-ink" data-balance-over>{u("bal_overSay")}</p>}
                      {ours && <p className="mt-1 text-[13px]" data-our-check><b>{u("accTitle")}</b>：{[...figures(ours.measures), ours.logistics?.carrier ? `${u("carrier")} ${ours.logistics.carrier}` : "", ours.logistics?.by ? `${u("accBackBy")} ${ours.logistics.by}` : "", ours.logistics?.at ? localIso(new Date(ours.logistics.at))!.slice(0, 16).replace("T", " ") : "", ...(ours.oldParts ?? []).map((x) => `↩ ${x}`)].filter(Boolean).join("；")} · {u("accSigned", { who: ours.signedName ?? "", at: ours.signedAt ? localIso(new Date(ours.signedAt))!.slice(0, 16).replace("T", " ") : "" })}</p>}
                      {/* 我方验收 (朱总 2026-12-28): our own figures — they start from the partner's —, how the machine came back, who signs; passing it writes the return record and the customer's papers */}
                      {!m.checkResult && m.at >= EVIDENCE_RULE_FROM && maySales && <form action={evidenceAction.bind(null, order.no)} className="mt-2 space-y-2 rounded-lg border border-blue/40 p-2.5" data-evidence-form data-nodraft>
                        <input type="hidden" name="assetCode" value={code} />
                        <div className="text-sm font-semibold text-navy">{u("accTitle")}</div>
                        <div className="grid gap-2 sm:grid-cols-3 xl:grid-cols-6">
                          <label className="text-xs text-navy/70">{u("accAppearance")}<select name="appearance" defaultValue="OK" className={inputCls}><option value="OK">{u("accAppearanceOk")}</option><option value="NG">{u("accAppearanceNg")}</option></select></label>
                          <label className="text-xs text-navy/70">{u("accAppearanceNote")}<input name="appearanceNote" className={inputCls} /></label>
                          {(motor || theirs?.insulation) && <label className="text-xs text-navy/70">{u("accInsulation")}<input name="insulation" inputMode="decimal" defaultValue={theirs?.insulation ?? ""} required={motor} className={inputCls} /></label>}
                          {(motor || theirs?.rUV) && <>{(["rUV", "rVW", "rWU"] as const).map((k) => <label key={k} className="text-xs text-navy/70">{u(k === "rUV" ? "accRUV" : k === "rVW" ? "accRVW" : "accRWU")}<input name={k} inputMode="decimal" defaultValue={theirs?.[k] ?? ""} required={motor} className={inputCls} /></label>)}</>}
                        </div>
                        {/* 动平衡是一组数据 (朱总 2026-12-29): ours start from the partner's record */}
                        <BalanceFields labels={balLabels} defaults={theirs?.bal} checked={!!theirs?.balanced} inputClass={inputCls} labelClass="text-xs text-navy/70" />
                        <div className="grid gap-2 sm:grid-cols-3 xl:grid-cols-6">
                          <label className="text-xs text-navy/70">{u("carrier")}{carrierField("backCarrier")}</label>
                          <label className="text-xs text-navy/70">{u("accBackBy")}<input name="backBy" required defaultValue={meNow.nameLocal || meNow.name} className={inputCls} /></label>
                          <label className="text-xs text-navy/70">{u("accBackAt")}<input name="backAt" type="datetime-local" required defaultValue={now} className={inputCls} /></label>
                        </div>
                        <label className="block text-xs text-navy/70">{u("accOldParts")}<textarea name="oldParts" rows={2} className={inputCls} /></label>
                        <div className="flex flex-wrap items-end gap-2">
                          <button name="verdict" value="OK" className={btnPrimary}>{u("accPass")}</button>
                          <label className="min-w-[14rem] flex-1 text-xs text-navy/70">{u("evRedoReason")}<input name="note" className={inputCls} /></label>
                          <button name="verdict" value="REDO" formNoValidate className={btnGhost}>{u("accRedo")}</button>
                        </div>
                        <p className="text-xs text-navy/60">{u("accSayAuto")}</p>
                      </form>}
                    </li>
                  );
                })}</ul>
              </div>}

              {po.milestones.length > 0 && <div className="mt-3"><Table head={[u("time"), t("asset"), u("milestone"), t("note"), u("executor")]}>
                {po.milestones.map((m) => <tr key={m.id}><td className="whitespace-nowrap">{localIso(m.at)!.slice(0, 16).replace("T", " ")}</td><td className="font-mono">{order.assets.find((a) => a.assetId === m.assetId)?.asset.code ?? ""}</td><td>{stageLabel(m.stage)}{m.sourceDocNo ? <span className="ml-1 font-mono text-xs">{m.sourceDocNo}</span> : null}</td><td>{m.note ?? ""}{((m.attachments as { name: string; url: string }[] | null) ?? []).map((a) => <a key={a.url} href={a.url} target="_blank" className="ml-1 text-blue"><Icon name="clip" /></a>)}</td><td>{m.by.name}</td></tr>)}
              </Table><p className="text-xs text-navy/60">{u("milestonesInternal")}</p></div>}

              {revs.length > 0 && <div className="mt-3"><Table head={[u("version"), u("time"), u("reason"), t("subtotal"), u("customerConsent")]}>
                {revs.map((r) => <tr key={r.version}><td>v{r.version}</td><td>{r.at.slice(0, 10)}</td><td>{r.reason}</td><td>{r.subtotalFrom.toFixed(2)} → {r.subtotalTo.toFixed(2)}</td><td>{r.customerConsent ?? "—"}</td></tr>)}
              </Table></div>}

              {!locked && po.status !== "CANCELLED" && !passedAny && <details className="mt-3 rounded-lg border p-3"><summary className="cursor-pointer text-sm font-semibold">{u("revisePo")}</summary>
                <form action={reviseAction.bind(null, order.no)} className="mt-2 space-y-2">
                  <input type="hidden" name="poNo" value={po.no} />
                  <Grid>
                    <Field label={t("description")}><input name="description" defaultValue={firstLine?.description ?? ""} className={inputCls} /></Field>
                    <Field label={t("qty")}><input name="qty" type="number" step="0.001" defaultValue={firstLine?.qty ?? 1} className={inputCls} /></Field>
                    <Field label={u("unitPriceExVat")}><input name="unitPrice" type="number" step="0.01" defaultValue={firstLine?.unitPrice ?? ""} className={inputCls} /></Field>
                    <Field label={u("dueBack")}><input name="expectedAt" type="date" defaultValue={localIso(po.expectedAt)?.slice(0, 10) ?? ""} className={inputCls} /></Field>
                  </Grid>
                  <Field label={u("reason")} required><input name="reason" required className={inputCls} /></Field>
                  <Field label={u("customerConsent")}><input name="customerConsent" placeholder={u("customerConsentPh")} className={inputCls} /></Field>
                  <p className="text-xs text-navy/70">{u("reviseHint")}</p>
                  <button className={btnGhost}>{u("saveRevision")}</button>
                </form>
              </details>}

              {passedAny && <div className="mt-3 grid gap-3 lg:grid-cols-2">
                <div className="rounded-lg border p-3">
                  <p className="mb-2 text-sm font-semibold">{u("supplierInvoices")}</p>
                  {po.invoices.map((i) => <p key={i.id} className="text-sm"><span className="font-mono">{i.invoiceNo}</span> · {i.currency} {Number(i.payable).toFixed(2)} · {u("dueOn", { date: day(i.dueDate) })} · <Tag hot={i.status === "OPEN"}>{u(`payable_${i.status}`)}</Tag>{i.paymentNo ? <span className="ml-1 font-mono text-xs">{i.paymentNo}</span> : null}</p>)}
                  {Number(po.subtotal) - po.invoices.filter((i) => i.status !== "CANCELLED").reduce((s, i) => s + Number(i.subtotal), 0) > 0.005 && (<>
                    <UploadRecognize kind="purchase" formId={f2(po.id)} title={u("upSupplierInvoiceTitle")} hint={u("upSupplierInvoiceHint")} />
                    <form id={f2(po.id)} action={supplierInvoiceAction.bind(null, order.no)} className="space-y-2">
                      <input type="hidden" name="poNo" value={po.no} />
                      <Grid>
                        <Field label={u("supplierInvoiceNo")} required><input name="invoiceNo" required className={`${inputCls} font-mono`} /></Field>
                        <Field label={t("date")} required><input name="invoiceDate" type="date" required defaultValue={now.slice(0, 10)} className={inputCls} /></Field>
                        <Field label={t("subtotal")} required><input name="subtotal" type="number" step="0.01" required defaultValue={Number(po.subtotal).toFixed(2)} className={inputCls} /></Field>
                      </Grid>
                      <p className="text-xs text-navy/70">{u("supplierInvoiceHint")}</p>
                      <button className={btnGhost}>{u("registerSupplierInvoice")}</button>
                    </form>
                  </>)}
                </div>
                <div className="rounded-lg border p-3">
                  <p className="mb-2 text-sm font-semibold">{u("ratePartner")}</p>
                  <form action={rateAction.bind(null, order.no)} className="space-y-2">
                    <input type="hidden" name="poNo" value={po.no} />
                    <Grid cols={2}>{(["quality", "onTime", "price", "cooperation"] as const).map((k) => <Field key={k} label={u(`rate_${k}`)}><select name={k} defaultValue={String(po.ratings[0]?.[k] ?? 4)} className={inputCls}>{[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n}</option>)}</select></Field>)}</Grid>
                    <Field label={t("note")}><input name="note" defaultValue={po.ratings[0]?.note ?? ""} className={inputCls} /></Field>
                    <button className={btnGhost}>{po.ratings.length ? u("updateRating") : u("saveRating")}</button>
                  </form>
                </div>
              </div>}
            </Card>
          );
        })}
        {!pos.length && <p className="text-sm text-navy/70">{u("partnerPoAfterConfirm")}</p>}
      </>)}
    </div>
  );
}

const f2 = (id: string) => `inv-${id}`;
