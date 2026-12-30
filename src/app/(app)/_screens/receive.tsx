import { getTranslations } from "next-intl/server";
import { ErSaveLabel } from "@/components/ErSaveLabel";
import { More } from "@/components/More";
import { onOwnFlows } from "@/server/flow";
import { localIso } from "@/lib/dates";
import { receiveEquipment } from "@/server/slm-docs";
import { prisma } from "@/lib/db";
import { amendReceiving, editState } from "@/server/amend";
import { ReportFiles } from "@/components/ReportFiles";
import { MediaBox } from "@/components/MediaBox";
import { mediaOf, uniqueMedia, type Att } from "@/lib/media";
import { currentEmployee } from "@/server/auth";
import { guarded } from "@/lib/action-result";
import { Card, Field, Grid, inputCls } from "@/components/ui";
import { customerPersonName } from "@/server/contacts";
import { INQUIRY_KINDS, inquiryPapers, saveErRefs } from "@/server/er-refs";
import { ErRefMatcher, RefInput } from "@/components/ErRefs";
import { RouteChoice } from "@/components/RouteChoice";
import { checkChoices, choicesFrom, proposeRoutes, routeIntake } from "@/server/intake-route";
import { ROUTE_REASONS } from "@/lib/routing";
import { StepPage, atts, str, type StepSubject } from "../service-orders/[no]/_shell";

/**
 * 设备接收 ERTH (report: equipment receiving). One ERTH takes in one or several machines of a customer — a block per
 * machine, the customer signs once. Opened from a QTTH or from the ATH itself (设备优先, 朱总 2026-11-11); either way
 * the receiver confirms each serial number against the machine, which is what makes the ATH ↔ S/N pairing trustworthy.
 * Accessories are listed one per line so the delivery note can check them back.
 */
export async function ReceiveScreen({ subject, self: self0, home, error, ok, doc }: { subject: StepSubject; self: string; home: string; error?: string; ok?: string; /** 点 ERTH 编号进入表单本身 (朱总 2026-11-29): an issued ERTH opened on this form */ doc?: string }) {
  const no = subject.no;
  const [t, u] = await Promise.all([getTranslations("common"), getTranslations("ui")]);
  const now = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  // an issued ERTH: what it says lives on the RECEIVED_WORKSHOP event of each machine it took in
  const issued = doc ? await prisma.document.findFirst({ where: { no: doc, type: "ER", voidedAt: null }, select: { no: true, issuedAt: true, customerRequestNo: true, customerInquiryNo: true, serviceOrder: { select: { id: true, no: true, status: true, lockedAt: true } } } }) : null;
  const evs = issued ? await prisma.assetEvent.findMany({ where: { sourceDocNo: issued.no, type: "RECEIVED_WORKSHOP" }, select: { assetId: true, occurredAt: true, payload: true, attachments: true, serviceOrder: { select: { no: true } } } }) : [];
  // 一张接收单，几张业务单 (朱总 2026-12-19): each machine on the ERTH shows the order it went into, and each order is one tap away
  const loose = evs.filter((e) => !e.serviceOrder); // machines on this ERTH that no order has taken yet
  const orderOf = (assetId: string) => evs.find((e) => e.assetId === assetId)?.serviceOrder?.no;
  type Said = { customerPartNo?: string | null; sender?: string; photoRefs?: string; handlingRestrictions?: string; accessories?: string; condition?: string; fault?: string };
  const said = (assetId: string) => (evs.find((e) => e.assetId === assetId)?.payload ?? {}) as Said;
  const head = (evs[0]?.payload ?? {}) as Said;
  // 一一对应 (朱总 2026-12-03): each machine's own photos and videos are the files put into its own box (`own`, posted
  // as `mphotos…` — not `media`, which atts() reads as the papers of the whole form);
  // everything else was uploaded for the whole ERTH
  const ownOf = (assetId: string) => uniqueMedia(((evs.find((e) => e.assetId === assetId)?.attachments as Att[] | null) ?? []).filter((a) => a.own));
  const papers = uniqueMedia(evs.flatMap((e) => (e.attachments as Att[] | null) ?? []).filter((a) => !a.own));
  // 送修人 is the customer's person (朱总 2026-12-19): chosen from the customer's contacts, searched, or added on the spot
  const customerId = subject.assets[0]?.asset.customerId ?? null;
  const people = customerId ? await prisma.contact.findMany({ where: { customerId }, orderBy: { name: "asc" }, select: { name: true, title: true } }) : [];
  const senders = [...new Map([...people.map((c) => [c.name, c.title ? `${c.name} · ${c.title}` : c.name] as const), ...(head.sender && !people.some((c) => c.name === head.sender) ? [[head.sender, head.sender] as const] : [])]).entries()];
  const filed = inquiryPapers(evs.map((e) => ({ sourceDocNo: issued?.no ?? null, attachments: e.attachments }))); // the customer's inquiry papers: kept for good, only added to
  const refLabels = { checked: u("erChecked"), readOk: u("erReadOk") };
  // 按客户定流程 / 表单清理 (2026-12-30): a customer with its own flow keeps its own fields on the form; for everyone else they fold away
  const ka = await onOwnFlows(customerId);
  const refNos = <>
    <Field label={u("erRequestNo")}><RefInput name="customerRequestNo" defaultValue={issued?.customerRequestNo ?? ""} className={inputCls} labels={refLabels} /></Field>
    <Field label={u("erInquiryNo")}><RefInput name="customerInquiryNo" defaultValue={issued?.customerInquiryNo ?? ""} className={inputCls} labels={refLabels} /></Field>
  </>;
  // 流程简化 第 2 步 (朱总 2026-12-19): a note written before any order routes its machines itself — 自修 → INTH for the
  // 维修主管, 合作维修 → PRTH for the partner. The table's judgement is shown per machine; the receiver may change it.
  const routing = !no;
  const proposals = routing ? await proposeRoutes(subject.assets.map((l) => ({ code: l.asset.code, type: l.asset.type }))) : [];
  const partners = routing ? await prisma.supplier.findMany({ where: { isPartner: true, active: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }) : [];
  const unrouted = issued && routing ? evs.filter((e) => !e.serviceOrder).map((e) => e.assetId) : [];
  const routeLabels = { title: u("rtTitle"), self: u("rtSelf"), partner: u("rtPartner"), system: u("rtSystem"), pickPartner: u("rtPickPartner"), noPartner: u("rtNoPartner"), why: u("rtWhy"), note: u("rtNote"), photos: u("rtPhotos"), delivTitle: u("dpTitle"), delivAt: u("dpAt"), delivBy: u("dpBy"), delivCarrier: u("dpCarrier"), delivChoose: u("carrierChoose") };
  // 计划送货 (朱总 2026-12-29): the vehicles of the MD's list and the receiver's own name, for the plan asked when a machine goes to a partner
  const carriers = await (await import("@/server/pick-list")).pickList("CARRIER");
  const meName = await (async () => { const m = await currentEmployee(); return m.nameLocal || m.name; })();
  // an ERTH written for an order that is already in 合作维修: the same plan is asked, once, until the hand-over itself is recorded
  const partnerPr = no && !issued ? await prisma.serviceOrder.findUnique({ where: { no }, select: { mode: true, inquiries: { where: { kind: "SUBCONTRACT", status: { not: "CANCELLED" } }, orderBy: { createdAt: "desc" }, select: { handover: true, deliveryPlan: true } } } }) : null;
  const askPlan = partnerPr?.mode === "PARTNER_REPAIR" && !partnerPr.inquiries.some((q) => q.handover);
  const planWas = (partnerPr?.inquiries.find((q) => q.deliveryPlan)?.deliveryPlan ?? null) as { at?: string; by?: string; carrier?: string } | null;
  const routeReasons = ROUTE_REASONS.map((v) => ({ v, l: u(`rtReason_${v}`) }));
  const state = issued ? await editState(await currentEmployee(), "ER", issued.serviceOrder) : null;
  const ro = !!issued && !state!.editable, editNo = issued?.no;
  const self = issued ? `${self0}${self0.includes("?") ? "&" : "?"}doc=${issued.no}` : self0;
  const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const order = issued ? { ...subject, assets: subject.assets.filter((l) => evs.some((e) => e.assetId === l.assetId)) } : subject;
  const codes = order.assets.map((l) => l.asset.code);
  const key = (k: string, i: number) => (i === 0 ? k : `${k}__${codes[i]}`);
  async function save(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee();
      const key = (k: string, i: number) => (i === 0 ? k : `${k}__${codes[i]}`); // a server action may capture values, never a function
      if (editNo) { // an issued ERTH: only what it says is corrected
        await amendReceiving({ no: editNo, actorCode: me.code, sender: await customerPersonName(customerId, str(f, "sender")), photoRefs: str(f, "photoRefs"), handlingRestrictions: str(f, "handlingRestrictions"), items: codes.map((assetCode, i) => ({ assetCode, accessories: str(f, key("accessories", i)), condition: str(f, key("condition", i)), fault: str(f, key("fault", i)), attachments: mediaOf(f.get(key("mphotos", i)), "ER_PHOTO") })), attachments: stamped(atts(f), me.name) });
        await saveErRefs({ docNo: editNo, actorId: me.id, actorName: me.name, customerRequestNo: str(f, "customerRequestNo"), customerInquiryNo: str(f, "customerInquiryNo"), partNos: Object.fromEntries(codes.map((c, i) => [c, str(f, key("customerPartNo", i))])), read: readOf(f) });
        // an earlier note whose machines no order has taken: saved with the ways chosen, it routes them now
        const ways = choicesFrom(f, codes, key);
        if (!no && Object.keys(ways).length) { const { routed } = await routeIntake({ erNo: editNo, actorCode: me.code, choices: ways }); if (routed.length) return { ok: [editNo, ...routed.flatMap((r) => [r.orderNo, ...r.inth, r.prth].filter(Boolean))].join(" · "), to: self }; }
        return { ok: editNo, to: self };
      }
      const picked = f.getAll("assetCode").map(String);
      const items = codes.map((assetCode, i) => ({ assetCode, accessories: str(f, key("accessories", i)), condition: str(f, key("condition", i)), fault: str(f, key("fault", i)), serialChecked: f.get(key("serialChecked", i)) === "on", attachments: mediaOf(f.get(key("mphotos", i)), "ER_PHOTO") })).filter((x) => picked.includes(x.assetCode));
      const unchecked = items.find((x) => !x.serialChecked);
      if (unchecked) throw new Error(`SERIAL_NOT_CHECKED:${unchecked.assetCode}`);
      // the way each machine goes is checked before the note is written (a reason for going against the table; photos for a partner)
      const choices = !no ? choicesFrom(f, codes, key) : {};
      if (!no) await checkChoices(items.map((x) => ({ code: x.assetCode, type: order.assets.find((l) => l.asset.code === x.assetCode)!.asset.type, photos: x.attachments.length })), choices);
      // 计划送货 (朱总 2026-12-29): an order in 合作维修 — the plan is checked before the note is written, and goes on its PRTH after
      const orderPlan = askPlan ? await (await import("@/server/srm")).checkDeliveryPlan({ at: str(f, "orderDelivAt"), by: str(f, "orderDelivBy"), carrier: str(f, "orderDelivCarrier") }, no) : null;
      const ev = await receiveEquipment({ serviceOrderNo: no, items, actorCode: me.code, receivedAt: str(f, "receivedAt") ? new Date(str(f, "receivedAt")!) : undefined, sender: await customerPersonName(customerId, str(f, "sender")), photoRefs: str(f, "photoRefs"), handlingRestrictions: str(f, "handlingRestrictions"), attachments: stamped(atts(f), me.name) });
      if (ev.sourceDocNo) await saveErRefs({ docNo: ev.sourceDocNo, actorId: me.id, actorName: me.name, customerRequestNo: str(f, "customerRequestNo"), customerInquiryNo: str(f, "customerInquiryNo"), partNos: Object.fromEntries(items.map((x) => [x.assetCode, str(f, key("customerPartNo", codes.indexOf(x.assetCode)))])), read: readOf(f) });
      // 流程简化 第 2 步: the note is written — its machines go on by themselves (INTH for the 维修主管, PRTH for the partner)
      if (!no && ev.sourceDocNo) {
        const { routed } = await routeIntake({ erNo: ev.sourceDocNo, actorCode: me.code, choices });
        return { ok: [ev.sourceDocNo, ...routed.flatMap((r) => [r.orderNo, ...r.inth, r.prth].filter(Boolean))].join(" · "), to: `${self0}${self0.includes("?") ? "&" : "?"}doc=${ev.sourceDocNo}` };
      }
      if (orderPlan && no) { const pr = await (await import("@/server/srm")).planDelivery({ orderNo: no, actorCode: me.code, plan: orderPlan }).catch((e) => { console.warn(`[delivery] plan of ${no} not written: ${(e as Error).message.slice(0, 160)}`); return null; }); if (pr) return { ok: [ev.sourceDocNo ?? "ERTH", pr].join(" · "), to: home }; }
      return { ok: ev.sourceDocNo ?? "ERTH", to: home };
    }, self);
  }
  return (
    <StepPage order={order} title={issued ? <>{u("doc_ERTH")} <span className="font-mono">{issued.no}</span></> : u("step_receive")} error={error} ok={ok} here={issued ? [issued.no] : undefined} kind={ro ? undefined : "receive"} brief={!issued} uploadTitle={u("upReceiveTitle")} uploadHint={u("upReceiveHint")}
      saveLabel={issued ? (ro ? "" : u("saveChanges")) : routing ? <ErSaveLabel formId="f" labels={{ self: u("erSaveInth"), partner: u("erSavePrth"), both: u("erSaveBoth"), plain: u("erSavePlain") }} /> : u("erSavePlain")} notice={issued ? u(state!.why, { no: issued.no }) : undefined} extraActions={issued ? <><a href={`/api/documents/${issued.no}/render?format=pdf`} className="inline-flex min-h-10 items-center rounded-lg border border-navy/45 bg-white px-4 text-sm font-semibold">PDF</a></> : undefined}>
      <form id="f" action={save} className="space-y-4"><fieldset disabled={ro} className="contents">
        <Card title={u("receiving")}>
          {/* 一页看完 (朱总 2026-12-23): the head of the receipt — who brought it, when, how to carry it, and the customer's two numbers (流程简化 第 1 步) — is one line on a desk screen */}
          <Grid cols={ka ? 4 : 2}>
            <Field label={u("sender")}><select name="sender" data-add="" title={u("senderHint")} defaultValue={head.sender ?? ""} className={inputCls}><option value="">—</option>{senders.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select><span className="text-xs text-navy/60 xl:hidden">{u("senderHint")}</span></Field>
            <Field label={u("receivedAt")}><input name="receivedAt" type="datetime-local" disabled={!!issued} defaultValue={issued ? local(evs[0]?.occurredAt ?? issued.issuedAt) : now} className={inputCls} /></Field>
            {/* 表单清理 (2026-12-30): the customer's two numbers stand here for a customer with its own flow (a KA writes them on every job); for everyone else they are folded below with the rest */}
            {ka && refNos}
          </Grid>
          <More label={u("moreFields", { n: (ka ? 1 : 3) + (issued && head.photoRefs ? 1 : 0) })} open={!!head.handlingRestrictions || (!ka && !!(issued?.customerRequestNo || issued?.customerInquiryNo))} className="mt-3 xl:mt-2">
            <Grid cols={ka ? 2 : 4}>
              <Field label={u("handling")}><input name="handlingRestrictions" defaultValue={head.handlingRestrictions ?? ""} className={inputCls} /></Field>
              {!ka && refNos}
              {issued && head.photoRefs && <Field label={u("photoRefs")}><input name="photoRefs" defaultValue={head.photoRefs} className={inputCls} /></Field>}
            </Grid>
          </More>
        </Card>
        {askPlan && <div data-delivery-plan className="rounded-xl border border-[#E8B15A] bg-[#FFF7E8] p-4">
          <b className="text-sm text-[#7A4300]">{u("dpTitle")}</b>
          <div className="mt-2 grid grid-cols-1 gap-3 md:grid-cols-3">
            <Field label={u("dpAt")} required><input type="datetime-local" name="orderDelivAt" required defaultValue={planWas?.at ? local(new Date(planWas.at)) : undefined} className={inputCls} /></Field>
            <Field label={u("dpBy")} required><input name="orderDelivBy" required maxLength={80} defaultValue={planWas?.by ?? meName} className={inputCls} /></Field>
            <Field label={u("dpCarrier")} required>{carriers.length ? <select name="orderDelivCarrier" required defaultValue={planWas?.carrier && carriers.includes(planWas.carrier) ? planWas.carrier : ""} className={inputCls}><option value="" disabled>{u("carrierChoose")}</option>{carriers.map((c) => <option key={c} value={c}>{c}</option>)}</select> : <input name="orderDelivCarrier" required maxLength={40} defaultValue={planWas?.carrier ?? ""} className={inputCls} />}</Field>
          </div>
        </div>}
        {order.assets.map((l, i) => (
          <Card key={l.assetId} title={<span className="flex flex-wrap items-baseline gap-2"><span className="font-mono">{l.asset.code}</span><span className="text-sm font-normal text-navy/70">{l.asset.model ? `${l.asset.model.series.brand.name} ${l.asset.model.code}` : l.asset.type}</span></span>}>
            <div className="xl:grid xl:grid-cols-2 xl:items-start xl:gap-3">
            <div>
            {!issued && <label className={`mb-3 flex items-start gap-2 rounded-lg border px-3 py-2 text-sm xl:mb-2 ${l.asset.serialVerifiedAt ? "border-navy/20 bg-white" : "border-[#E6A23C] bg-[#FFF4E5]"}`}>
              <input type="checkbox" name={key("serialChecked", i)} required={order.assets.length === 1} className="mt-0.5 h-5 w-5 shrink-0" />
              <span>{u("serialCheck")} <b className="font-mono text-base">{l.asset.serialNumber}</b>{l.asset.serialSource === "INTERNAL" ? <span className="ml-2 text-xs text-[#9A5B00]">{u("serialInternal")}</span> : null}<span className="block text-xs text-navy/70">{u("serialCheckHint")}</span></span>
            </label>}
            {issued && <p className="mb-3 text-sm">S/N <b className="font-mono">{l.asset.serialNumber}</b>{orderOf(l.assetId) ? <> · {u("erOrder")} <a href={`/service-orders/${orderOf(l.assetId)}`} className="font-mono font-semibold text-blue hover:underline">{orderOf(l.assetId)}</a></> : <span className="text-navy/55"> · {u("erNoOrder")}</span>}</p>}
            {!issued && order.assets.length > 1 && <label className="mb-3 flex items-center gap-2 text-sm"><input type="checkbox" name="assetCode" value={l.asset.code} defaultChecked className="h-4 w-4" />{u("receiveThis")}</label>}
            {order.assets.length === 1 && <input type="hidden" name="assetCode" value={l.asset.code} />}
            </div>
            {routing && (!issued || unrouted.includes(l.assetId)) && (() => { const p = proposals.find((x) => x.code === l.asset.code)!; return <RouteChoice names={{ mode: key("route", i), partner: key("routePartner", i), reason: key("routeReason", i), note: key("routeNote", i), delivAt: key("delivAt", i), delivBy: key("delivBy", i), delivCarrier: key("delivCarrier", i) }} carriers={carriers} me={meName} def={{ mode: p.mode, partnerId: p.partnerId, partnerName: p.partnerName }} partners={partners} reasons={routeReasons} labels={routeLabels} />; })()}
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:gap-x-3 xl:gap-y-2">
              <Field label={`${u("accessoriesList")}${order.assets.length > 1 ? ` · ${l.asset.code}` : ""}`} required><textarea name={key("accessories", i)} required rows={4} placeholder={u("accessoriesPh")} defaultValue={issued ? said(l.assetId).accessories ?? "" : undefined} className={inputCls} /></Field>
              <Field label={`${u("customerFault")}${order.assets.length > 1 ? ` · ${l.asset.code}` : ""}`}><textarea name={key("fault", i)} rows={4} defaultValue={issued ? said(l.assetId).fault ?? "" : order.reportedSymptom ?? ""} className={`${inputCls} font-semibold text-fault`} /></Field>
            </div>
            {/* the customer's own part number is already on the machine once it was written; what the machine looked like on arrival is in its photos — both are one tap away */}
            <More label={u("moreFields", { n: 2 })} open={issued ? !!(said(l.assetId).condition || said(l.assetId).customerPartNo) : false} className="mt-3 xl:mt-2">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div><Field label={`${u("erPartNo")}${order.assets.length > 1 ? ` · ${l.asset.code}` : ""}`}><RefInput name={key("customerPartNo", i)} defaultValue={(issued ? said(l.assetId).customerPartNo : null) ?? l.asset.customerPartNo ?? ""} className={inputCls} labels={refLabels} />{!issued && l.asset.customerPartNo ? <span className="text-xs text-navy/60">{u("erPartNoKnown")}</span> : null}</Field></div>
                <Field label={`${u("conditionArrival")}${order.assets.length > 1 ? ` · ${l.asset.code}` : ""}`}><textarea name={key("condition", i)} rows={3} defaultValue={issued ? said(l.assetId).condition ?? "" : undefined} className={inputCls} /></Field>
              </div>
            </More>
            <div className="mt-3 xl:mt-2"><MediaBox name={key("mphotos", i)} kept={issued ? ownOf(l.assetId) : []} title={`${u("erMachineMedia")}${order.assets.length > 1 ? ` · ${l.asset.code}` : ""}`} hint={u("erMachineMediaHint")} prefix="er" readOnly={ro} /></div>
          </Card>
        ))}
        {unrouted.length > 0 && !ro && <p className="rounded-xl border border-[#E6A23C] bg-[#FFF8EC] px-4 py-3 text-sm text-[#8A5200]">{u("rtUnrouted", { n: unrouted.length })}</p>}
        {!ro && <ErRefMatcher formId="f" machines={order.assets.map((l, i) => ({ code: l.asset.code, serial: l.asset.serialNumber, model: l.asset.model?.code ?? "", field: key("customerPartNo", i) }))} labels={{ bySerial: u("erReadBySerial", { file: "{file}" }), byModel: u("erReadByModel"), differs: u("erReadDiffers", { old: "{old}" }), unclear: u("erReadUnclear"), headDoubt: u("erReadHeadDoubt"), left: u("erLeft", { n: "{n}" }), pick: u("erLeftPick"), notThis: u("erLeftDrop"), says: u("erLeftSays", { text: "{text}" }) }} />}
        <span hidden>{t("asset")}</span>
        {issued && filed.length > 0 && <Card title={u("erFiled")}>
          <ul className="space-y-2">{filed.map((f) => <li key={f.url} className="flex items-center gap-3 rounded-lg border px-3 py-2 text-sm"><a href={f.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 break-all text-blue hover:underline">{f.name}</a><span className="shrink-0 text-xs text-navy/65">{[f.by, f.at ? localIso(new Date(f.at))!.slice(0, 16).replace("T", " ") : ""].filter(Boolean).join(" · ")}</span></li>)}</ul>
          <p className="text-xs text-navy/65">{u("erFiledNote")}</p>
        </Card>}
        {issued && <ReportFiles files={papers.filter((a) => !filed.some((f) => f.url === a.url))} title={u("erPapers")} />}
      </fieldset></form>
    </StepPage>
  );
}

/** A paper filed with the ERTH carries who put it there and when (kept for good — the customer's inquiry files). */
function stamped<T extends { name: string; url: string; kind?: string; by?: string; at?: string }>(files: T[], by: string): T[] {
  const at = new Date().toISOString();
  return files.map((a) => (a.kind && INQUIRY_KINDS.includes(a.kind) && !a.at ? { ...a, by, at } : a));
}
function readOf(f: FormData): string[] { try { const v = JSON.parse(String(f.get("refsRead") || "[]")); return Array.isArray(v) ? v.map(String).slice(0, 200) : []; } catch { return []; } }
