import Link from "next/link";
import { isTradeMode } from "@/lib/modes";
import { assertOrderAccess } from "@/server/scope";
import { getTranslations } from "next-intl/server";
import { confirmCustomerPo, poLinesFromQuote } from "@/server/slm";
import { currentEmployee } from "@/server/auth";
import { saveUpload } from "@/lib/uploads";
import { guarded } from "@/lib/action-result";
import { Card, Field, Grid, Table, inputCls } from "@/components/ui";
import { StepPage, atts, loadOrder, num, str } from "../_shell";
import { agreeAllowed } from "@/lib/modes";
import { btnPrimary } from "@/components/ui";
import { PoRecord } from "@/components/PoRecord";

export const dynamic = "force-dynamic";

/** 客户确认报价 (PO): PO number verbatim, PO scan kept, PO lines (what the delivery note will be checked against). */
export default async function Confirm({ params, searchParams }: { params: Promise<{ no: string }>; searchParams: Promise<{ error?: string }> }) {
  const [{ no }, { error }] = await Promise.all([params, searchParams]);
  const order = await loadOrder(no);
  const [t, u] = await Promise.all([getTranslations("common"), getTranslations("ui")]);
  const lines = await poLinesFromQuote(no);
  async function save(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee(); await assertOrderAccess(me, no);
      const po = lines.map((l, i) => ({ ...l, description: str(f, `d${i}`) ?? l.description, qty: num(f, `q${i}`) ?? l.qty, isService: f.get(`s${i}`) === "on" })).filter((l) => l.qty > 0);
      const files = [...atts(f)];
      for (const x of f.getAll("poFiles")) if (x instanceof File && x.size > 0) files.push({ ...(await saveUpload(x, "po")), name: x.name, kind: "PO" });
      await confirmCustomerPo({ no, actorCode: me.code, customerRef: str(f, "customerRef"), poLines: po, attachments: files.map((a) => ({ ...a, kind: "PO" })), note: str(f, "note") });
      return { ok: no, to: `/service-orders/${no}` };
    }, `/service-orders/${no}/confirm`);
  }
  // 简易维修 (朱总 2026-11-29): most repairs have no PO of the customer's — one click says the customer agreed and the work
  // starts. The PO form stays below for the customers who send one (中策): that order keeps the DNTH and the acceptance.
  // 国际贸易 (朱总 2026-11-30: "客户确认 PFI 或下 PO"): the same two ways — one click when the customer confirmed the
  // proforma invoice, the PO form when they sent a PO of their own. Either way the PFTH becomes what is owed.
  const intl = order.mode === "INTERNATIONAL_TRADE";
  const pf = intl ? order.documents?.find((d) => d.type === "PF")?.no : undefined;
  const simple = agreeAllowed(order.mode) || intl;
  async function agree(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee(); await assertOrderAccess(me, no);
      const files: { name: string; url: string; kind: string }[] = [];
      for (const x of f.getAll("proof")) if (x instanceof File && x.size > 0) files.push({ ...(await saveUpload(x, "po")), name: x.name, kind: "PO" });
      await confirmCustomerPo({ no, actorCode: me.code, poLines: [], attachments: files, note: str(f, "how"), agreed: true });
      return { ok: no, to: `/service-orders/${no}` };
    }, `/service-orders/${no}/confirm`);
  }
  const poForm = (
      <form id="f" action={save} className="space-y-4">
        <Card title={u("customerPo")}>
          <Grid>
            <Field label={u("customerRefVerbatim")} required><input name="customerRef" required defaultValue={order.customerRef ?? ""} className={`${inputCls} font-mono`} /></Field>
            <Field label={u("poAttachments")}><input name="poFiles" type="file" multiple accept="image/*,application/pdf" className={inputCls} /></Field>
            <Field label={t("note")}><input name="note" className={inputCls} /></Field>
          </Grid>
        </Card>
        <Card title={u("poLines")}>
          <Table head={[u("poLine"), u("descPo"), t("qty"), u("uom"), u("serviceNoDelivery")]}>
            {lines.map((l, i) => <tr key={l.lineNo}><td>{l.lineNo}</td><td><input name={`d${i}`} defaultValue={l.description} className={inputCls} /></td><td><input name={`q${i}`} type="number" step="0.001" defaultValue={l.qty} className={inputCls} /></td><td>{l.unit}</td><td><input type="checkbox" name={`s${i}`} defaultChecked={l.isService} disabled={order.mode === "SERVICE_CONSULTING"} />{order.mode === "SERVICE_CONSULTING" && <input type="hidden" name={`s${i}`} value="on" />}</td></tr>)}
          </Table>
          <p className="text-xs text-navy/70">{u(order.mode === "SERVICE_CONSULTING" ? "poLinesNoteService" : "poLinesNote")}</p>
        </Card>
        {simple && <button className={btnPrimary}>{u("confirmStart")}</button>}
      </form>
  );
  // 开发说明 §14: a trade order says whether it replaces a machine on site, and names it on every line, before the PO is confirmed
  if (isTradeMode(order.mode) && order.status === "QUOTE_PENDING") {
    const gaps = order.replacesEquipment ? await (await import("@/server/replacement")).replacementGaps(order.id) : [];
    if (order.replacesEquipment == null || gaps.length) return (
      <StepPage order={order} title={u(intl ? "step_confirmPfi" : "step_confirm")} error={error} saveLabel="">
        <PoRecord no={no} />
        <Card title={u("rpTitle")} accent><p className="text-sm" data-rp-block>{order.replacesEquipment == null ? u("rpUnanswered") : u("rpGaps", { lines: gaps.join("、") })}</p>
          <p className="mt-3"><Link href={`/service-orders/${no}#replaced`} className={btnPrimary}>{u("rpGoFix")}</Link></p></Card>
      </StepPage>
    );
  }
  return (
    <StepPage order={order} title={u(intl ? "step_confirmPfi" : simple ? "step_confirmOrAgree" : "step_confirm")} error={error} kind="service" uploadTitle={u("upPoTitle")} uploadHint={u("upPoHint")} lineFields={{ description: "d", qty: "q" }} saveLabel={simple ? "" : u("confirmStart")}>
      <PoRecord no={no} />
      {simple && <Card title={intl ? u("pfAgreeTitle", { no: pf ?? "PFTH" }) : u("agreeTitle")} accent>
        <p className="text-sm">{u(intl ? "pfAgreeSay" : order.mode === "PARTNER_REPAIR" ? "agreeSayPartner" : "agreeSay")}</p>
        <form action={agree} data-nodraft className="mt-3 space-y-3">
          <Grid>
            <Field label={u("agreeHow")}><input name="how" placeholder={u("agreeHowPh")} className={inputCls} /></Field>
            <Field label={u("agreeProof")}><input name="proof" type="file" multiple accept="image/*,application/pdf" className={inputCls} /></Field>
          </Grid>
          <button className={btnPrimary}>{u(intl ? "pfAgreeBtn" : "agreeBtn")}</button>
        </form>
      </Card>}
      {simple ? <details open={!!order.customerRef} className="rounded-xl border bg-white"><summary className="cursor-pointer px-4 py-3 text-sm font-semibold">{u("poFormalTitle")}</summary><div className="space-y-4 px-4 pb-4"><p className="text-sm text-navy/75">{u(intl ? "pfPoSay" : "poFormalSay")}</p>{poForm}</div></details> : poForm}
    </StepPage>
  );
}
