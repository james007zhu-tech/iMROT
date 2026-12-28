"use server";
/** Server actions of the 合作维修 page. Own module so only the order number is bound (rule: actions never close over translators or helpers). */
import { mediaOf } from "@/lib/media";
import { oldPartsOf, readMeasures } from "@/lib/partner-accept";
import { assertOrderAccess } from "@/server/scope";
import { currentEmployee } from "@/server/auth";
import { guarded } from "@/lib/action-result";
import { saveUpload } from "@/lib/uploads";
import { addMilestone, createSubcontractInquiry, dispatchToPartner, handOverToPartner, returnFromHandover, rateSupplier, recordRetest, registerSupplierInvoice, returnFromPartner, revisePurchaseOrder } from "@/server/srm";

const str = (f: FormData, k: string) => { const v = String(f.get(k) ?? "").trim(); return v || undefined; };
const num = (f: FormData, k: string) => { const v = str(f, k); return v === undefined ? undefined : Number(v); };
const date = (f: FormData, k: string) => { const v = str(f, k); return v ? new Date(v) : undefined; };
const atts = (f: FormData): { name: string; url: string; kind?: string }[] => { try { return JSON.parse(String(f.get("attachments") || "[]")); } catch { return []; } };
const back = (no: string) => `/service-orders/${no}/partner`;

export async function inquiryAction(no: string, f: FormData) {
  await guarded(async () => {
    const me = await currentEmployee(); await assertOrderAccess(me, no);
    const inq = await createSubcontractInquiry({ no, actorCode: me.code, neededBy: date(f, "neededBy"), note: str(f, "note"), attachments: atts(f) });
    return { ok: inq.no, to: `/purchasing/inquiries/${inq.no}` };
  }, back(no));
}
export async function dispatchAction(no: string, f: FormData) {
  await guarded(async () => {
    const me = await currentEmployee(); await assertOrderAccess(me, no);
    const r = await dispatchToPartner({ poNo: String(f.get("poNo")), actorCode: me.code, assetCode: String(f.get("assetCode")), accessories: str(f, "accessories"), condition: str(f, "condition"), carriedBy: str(f, "carriedBy"), partnerSigned: str(f, "partnerSigned"), movedAt: date(f, "movedAt"), attachments: atts(f) });
    return r.no;
  }, back(no));
}
export async function milestoneAction(no: string, f: FormData) {
  await guarded(async () => {
    const me = await currentEmployee(); await assertOrderAccess(me, no);
    await addMilestone({ poNo: String(f.get("poNo")), actorCode: me.code, assetCode: String(f.get("assetCode")), stage: f.get("stage") as "ARRIVED", at: date(f, "at"), note: str(f, "note"), attachments: atts(f) });
  }, back(no));
}
export async function returnAction(no: string, f: FormData) {
  await guarded(async () => {
    const me = await currentEmployee(); await assertOrderAccess(me, no);
    const r = await returnFromPartner({ poNo: String(f.get("poNo")), actorCode: me.code, assetCode: String(f.get("assetCode")), returned: String(f.get("returned") ?? ""), shortAccepted: str(f, "shortAccepted"), partnerSigned: str(f, "partnerSigned"), movedAt: date(f, "movedAt"), note: str(f, "note"), attachments: atts(f) });
    return r.no;
  }, back(no));
}
export async function retestAction(no: string, f: FormData) {
  await guarded(async () => {
    const me = await currentEmployee(); await assertOrderAccess(me, no);
    const r = await recordRetest({ poNo: String(f.get("poNo")), actorCode: me.code, assetCode: String(f.get("assetCode")), passed: f.get("passed") === "1", note: str(f, "note"), attachments: atts(f) });
    return `${String(f.get("assetCode"))} ${r.passed ? "✓" : "✗"}`;
  }, back(no));
}
export async function reviseAction(no: string, f: FormData) {
  await guarded(async () => {
    const me = await currentEmployee(); await assertOrderAccess(me, no);
    const price = num(f, "unitPrice");
    await revisePurchaseOrder({ poNo: String(f.get("poNo")), actorCode: me.code, reason: String(f.get("reason") ?? ""), lines: price !== undefined ? [{ description: String(f.get("description") ?? ""), qty: num(f, "qty") ?? 1, unit: str(f, "unit") ?? "set", unitPrice: price }] : undefined, expectedAt: date(f, "expectedAt"), customerConsent: str(f, "customerConsent"), attachments: atts(f) });
  }, back(no));
}
export async function rateAction(no: string, f: FormData) {
  await guarded(async () => {
    const me = await currentEmployee(); await assertOrderAccess(me, no);
    await rateSupplier({ poNo: String(f.get("poNo")), actorCode: me.code, quality: Number(f.get("quality")), onTime: Number(f.get("onTime")), price: Number(f.get("price")), cooperation: Number(f.get("cooperation")), note: str(f, "note") });
  }, back(no));
}
export async function supplierInvoiceAction(no: string, f: FormData) {
  await guarded(async () => {
    const me = await currentEmployee(); await assertOrderAccess(me, no);
    const inv = await registerSupplierInvoice({ poNo: String(f.get("poNo")), actorCode: me.code, invoiceNo: String(f.get("invoiceNo") ?? ""), invoiceDate: date(f, "invoiceDate") ?? new Date(), subtotal: Number(f.get("subtotal")), vatAmount: num(f, "vatAmount"), attachments: atts(f) });
    return inv.invoiceNo;
  }, back(no));
}

/** 交接给合作伙伴 (朱总 2026-11-30): the handover form of the PRTH — one partner, who gave and who took, when, where, and per machine its photos. */
export async function handoverAction(no: string, f: FormData) {
  await guarded(async () => {
    const me = await currentEmployee(); await assertOrderAccess(me, no);
    const files = async (k: string, kind: string) => { const out: { name: string; url: string; kind: string }[] = []; for (const x of f.getAll(k)) if (x instanceof File && x.size > 0) out.push({ ...(await saveUpload(x, "handover")), name: x.name, kind }); return out; };
    const codes = f.getAll("machine").map(String);
    const items = [];
    // photos taken at the hand-over come from the media box (JSON of stored files); a plain file field still works
    for (const c of codes) items.push({ assetCode: c, photos: [...mediaOf(f.get(`ph_${c}`), "HANDOVER_PHOTO"), ...(await files(`phf_${c}`, "HANDOVER_PHOTO"))], accessories: str(f, `acc_${c}`), condition: str(f, `cond_${c}`) });
    const r = await handOverToPartner({ no, actorCode: me.code, supplierId: String(f.get("supplierId") ?? ""), deliveredBy: String(f.get("deliveredBy") ?? ""), receivedBy: String(f.get("receivedBy") ?? ""), at: date(f, "at") ?? new Date(), place: String(f.get("place") ?? ""), carrier: str(f, "carrier"), note: str(f, "note"), neededBy: date(f, "neededBy"), sheet: await files("sheet", "HANDOVER_SHEET"), items });
    return { ok: r.no, to: back(no) };
  }, back(no));
}
/** 客户不接受报价: the partner gives the machines back unrepaired, on the PRTH. */
export async function unrepairedReturnAction(no: string, f: FormData) {
  await guarded(async () => {
    const me = await currentEmployee(); await assertOrderAccess(me, no);
    const r = await returnFromHandover({ inquiryNo: String(f.get("inquiryNo")), actorCode: me.code, assetCodes: f.getAll("machine").map(String), partnerSigned: str(f, "partnerSigned"), movedAt: date(f, "movedAt"), note: str(f, "note"), attachments: atts(f) });
    return r.no;
  }, back(no));
}
/** 分批交付: several machines of one POTH come back on one delivery. */
export async function batchReturnAction(no: string, f: FormData) {
  await guarded(async () => {
    const me = await currentEmployee(); await assertOrderAccess(me, no);
    const r = await returnFromPartner({ poNo: String(f.get("poNo")), actorCode: me.code, assetCodes: f.getAll("machine").map(String), partnerSigned: str(f, "partnerSigned"), movedAt: date(f, "movedAt"), note: str(f, "note"), shortAccepted: str(f, "shortAccepted"), attachments: atts(f) });
    return r.no;
  }, back(no));
}

/** 供应商验收由销售负责 (朱总 2026-12-22): the verdict on the partner's photos and videos — 验收通过 or 退回补拍 with the reason. */
export async function evidenceAction(no: string, f: FormData) {
  await guarded(async () => {
    const me = await currentEmployee(); await assertOrderAccess(me, no);
    const r = await (await import("@/server/partner-flow")).checkPartnerEvidence({ orderNo: no, assetCode: String(f.get("assetCode")), ok: String(f.get("verdict")) === "OK", note: str(f, "note"), actorCode: me.code,
      measures: readMeasures((k) => str(f, k)), logistics: { carrier: str(f, "backCarrier"), by: str(f, "backBy"), at: date(f, "backAt")?.toISOString() }, oldParts: oldPartsOf(str(f, "oldParts")) });
    return r.result;
  }, back(no));
}
