import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { catchUpOrder } from "@/server/slm";
import { createInspection, standingInspection, type InspectionNeed } from "@/server/slm-docs";
import { amendInspection, editState } from "@/server/amend";
import { ReportFiles } from "@/components/ReportFiles";
import { RevealRows } from "@/components/RevealRows";
import { currentEmployee } from "@/server/auth";
import { guarded } from "@/lib/action-result";
import { inspectionGaps } from "@/lib/inspection-gaps";
import { More } from "@/components/More";
import { Alert, Card, Field, Grid, Tag, btnGhost, inputCls } from "@/components/ui";
import { StepPage, atts, str, type Order, type StepSubject } from "../service-orders/[no]/_shell";
import { assetBriefing, briefingText } from "@/server/briefing";
import { NeedChips } from "@/components/NeedChips";
import { AssetBrief } from "@/components/AssetBrief";
import { PartDropdown } from "@/components/PartDropdown";
import { ConclusionDraft } from "@/components/ConclusionDraft";

const TESTS = ["visual", "supply", "faultLog", "functional", "extra1", "extra2"] as const;
const NEED_ROWS = 8;
const num = (f: FormData, k: string) => { const v = str(f, k); return v === undefined ? undefined : Number(v); };

/**
 * 检测单 INTH — wireframe 6 (report: diagnostic report). Opened from a QTTH (the order's step) or from the ATH itself
 * (设备优先, 朱总 2026-11-11): then `order` is the machine alone and the system decides which QTTH the INTH belongs to.
 * `self` is this form's own address, `home` where a saved INTH returns to.
 */
export async function InspectScreen({ subject, self: self0, home, error, ok, doc }: { subject: StepSubject & Partial<Pick<Order, "assignee" | "documents">>; self: string; home: string; error?: string; ok?: string; /** 点 INTH 编号进入表单本身 (朱总 2026-11-29): an issued INTH opened on this form */ doc?: string }) {
  const order = subject, no = subject.no;
  const [t, u] = await Promise.all([getTranslations("common"), getTranslations("ui")]);
  const loc = await getLocale(), lang = (loc === "th" || loc === "en" ? loc : "zh") as "zh" | "en" | "th";
  // 同一个 ERTH 只能有一个 INTH (朱总 2026-11-30): a machine that already has its issued INTH is not offered a blank form —
  // when every machine here has one, the form opens the one that stands (to be corrected); else only the others are listed
  const standing = new Map<string, string>();
  for (const l of order.assets) { const s = await standingInspection(l.assetId, order.id ?? null); if (s) standing.set(l.assetId, s); }
  if (!doc && standing.size && standing.size === order.assets.length) doc = [...standing.values()][0];
  const issued = doc ? await prisma.inspection.findFirst({ where: { no: doc, draft: false, ...(order.id ? { serviceOrderId: order.id } : { assetId: { in: order.assets.map((l) => l.assetId) } }) }, include: { asset: { select: { code: true } }, engineer: { select: { code: true } }, serviceOrder: { select: { id: true, no: true, status: true, lockedAt: true } } } }) : null;
  const state = issued ? await editState(await currentEmployee(), "IN", issued.serviceOrder) : null;
  const ro = !!issued && !state!.editable, editNo = issued?.no;
  const self = issued ? `${self0}${self0.includes("?") ? "&" : "?"}doc=${issued.no}` : self0;
  const [engineers, draft0] = await Promise.all([
    prisma.employee.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
    issued ? null : prisma.inspection.findFirst({ where: order.id ? { serviceOrderId: order.id, draft: true } : { serviceOrderId: null, draft: true, assetId: { in: order.assets.map((l) => l.assetId) } }, orderBy: { no: "desc" }, include: { asset: { select: { code: true } }, engineer: { select: { code: true } } } }),
  ]);
  const draft = issued ?? draft0;
  const keptConditions = issued?.conditions ?? undefined; // 测试条件 is off the form: a correction leaves an older report's words there as they are
  // Parts for the picker: the asset models' BOM first, then the rest of the catalogue (capped) — the engineer may also type a SKU that is not in it yet.
  const modelIds = [...new Set(order.assets.map((l) => l.asset.modelId).filter((x): x is string => !!x))];
  const [bom, catalogue] = await Promise.all([
    prisma.modelPart.findMany({ where: { modelId: { in: modelIds } }, include: { part: true } }),
    prisma.part.findMany({ orderBy: { sku: "asc" }, take: 400 }),
  ]);
  const partOptions = [...bom.map((b) => b.part), ...catalogue.filter((p) => !bom.some((b) => b.partId === p.id))];
  const dNeeds = (draft?.needs as InspectionNeed[] | null) ?? [];
  const dTests = (draft?.tests as { test: string; criterion?: string; result?: string; recordId?: string; pass?: boolean }[] | null) ?? [];
  // Rows: what the draft measured first, then the standard test names it does not have yet.
  const standard = TESTS.slice(0, 4).map((k) => u(`test_${k}`));
  const rows: { test: string; criterion?: string; result?: string; recordId?: string; pass?: boolean }[] = [...dTests, ...standard.filter((n) => !dTests.some((x) => x.test === n)).map((test) => ({ test }))].slice(0, TESTS.length);
  // 设备底细: what the system already knows about this machine — shown first, and given to the model as context
  const briefCode = draft?.asset.code ?? order.assets[0]?.asset.code;
  const report = { symptom: order.reportedSymptom, alarm: order.reportedAlarm, orderId: order.id };
  const brief = briefCode ? await assetBriefing(briefCode, report) : null;
  const gaps = draft && !issued ? inspectionGaps({ ...draft, tests: dTests }) : [];
  // 流程简化 第 3 步: on our own repair the report carries the plan and what it will cost — the quote is drafted from them
  const ownRepair = (subject as { mode?: string | null }).mode === "REPAIR";
  const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const now = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  async function save(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee();
      const tests = TESTS.map((k) => ({ test: str(f, `t_${k}`) ?? "", criterion: str(f, `c_${k}`), result: str(f, `r_${k}`), recordId: str(f, `id_${k}`), pass: f.get(`p_${k}`) ? f.get(`p_${k}`) === "yes" : undefined })).filter((x) => x.test && (x.criterion || x.result));
      const needs = Array.from({ length: NEED_ROWS }, (_, i) => ({ kind: (str(f, `nk${i}`) ?? "PART") as "PART" | "LABOUR", partSku: str(f, `ns${i}`), description: str(f, `nd${i}`) ?? "", descriptionLocal: str(f, `nl${i}`), qty: num(f, `nq${i}`) ?? 0, unit: str(f, `nu${i}`) ?? "pcs", unitCost: num(f, `nc${i}`) }))
        .map((n) => ({ ...n, description: n.description || n.partSku || "" })).filter((n) => n.description && n.qty > 0);
      if (editNo) { // an issued report: what it says is corrected, its parts and hours too (machine, inspector and time stay)
        const saved = await amendInspection({ no: editNo, actorCode: me.code, symptoms: str(f, "symptoms"), conditions: keptConditions, findings: str(f, "findings"), probableCause: str(f, "probableCause"), recommendation: str(f, "recommendation"), repairPlan: str(f, "repairPlan") ?? "", instruments: str(f, "instruments"), openIssues: str(f, "openIssues"), conclusion: str(f, "conclusion"), attachmentRefs: str(f, "attachmentRefs"), tests, attachments: atts(f), needs });
        // parts added before the customer has agreed go to purchasing as at the first issue; afterwards the quote and the purchase are settled by people
        // 流程简化 第 3 步: no parts inquiry before the customer agrees; a corrected estimate redrafts the quote while it is still the system's own draft
        const q = saved.drafted;
        return { ok: q ? `${editNo} → ${q.orderNo}` : editNo, to: self };
      }
      const asDraft = f.get("draft") === "1"; // only the "save draft" button posts draft=1
      const cur = no ? await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, select: { status: true } }) : null;
      const i = await createInspection({ serviceOrderNo: no, assetCode: String(f.get("assetCode")), engineerCode: str(f, "engineerCode") ?? me.code, inspectedAt: str(f, "inspectedAt") ? new Date(str(f, "inspectedAt")!) : undefined, symptoms: str(f, "symptoms"), findings: str(f, "findings"), probableCause: str(f, "probableCause"), recommendation: str(f, "recommendation"), repairPlan: str(f, "repairPlan"), instruments: str(f, "instruments"), openIssues: str(f, "openIssues"), conclusion: str(f, "conclusion"), tests, attachments: atts(f), location: (str(f, "location") as "SITE" | undefined), attachmentRefs: str(f, "attachmentRefs"), needs, draft: asDraft });
      if (asDraft) return { ok: i.no, to: self };
      // opened from the ATH: the system may have found the machine's open QTTH — then the order moves exactly as if the INTH had been opened from it
      const linked = i.serviceOrderId ? await prisma.serviceOrder.findUnique({ where: { id: i.serviceOrderId }, select: { no: true, status: true } }) : null;
      if (!linked) return { ok: i.no, to: home };
      if ((cur ?? linked).status === "RECEIVED" || (cur ?? linked).status === "ASSIGNED") await catchUpOrder(linked.no, "DIAGNOSING", me.code, str(f, "engineerCode") ?? me.code);
      // 流程简化 第 3 步 (开发说明 §3.4, §3.6): the quote is drafted from the estimate and waits for Sales; parts are asked for after the customer agrees
      const q = i.drafted;
      return { ok: q ? `${i.no} → ${q.orderNo}` : no ? i.no : `${i.no} → ${linked.no}`, to: no ? `/service-orders/${no}` : home };
    }, self);
  }
  return (
    <StepPage wide order={order} title={issued ? <>{u("doc_INTH")} <span className="font-mono">{issued.no}</span></> : u("step_inspect")} badge={issued ? undefined : draft ? <Tag><span className="font-mono">{draft.no}</span> · {u("dn_DRAFT")}</Tag> : undefined} error={error} ok={ok} here={issued ? [issued.no] : undefined}
      kind={ro ? undefined : "inspection"} media={((draft?.attachments as { name: string; url: string }[] | null) ?? [])} mediaHint={u("mediaHintInspect")} uploadTitle={u("upInspectTitle")} uploadHint={u("upInspectHint")} dictate context={brief ? briefingText(brief, report) : undefined} lineFields={issued ? undefined : { kind: "nk", sku: "ns", description: "nd", descriptionLocal: "nl", qty: "nq", unit: "nu" }} saveLabel={issued ? (ro ? "" : u("saveChanges")) : u(ownRepair ? "inSaveQuote" : "inSaveIssue")} notice={issued ? u(state!.why, { no: issued.no }) : undefined}
      extraActions={issued ? <a href={`/api/documents/${issued.no}/render?format=pdf`} className={btnGhost}>PDF</a> : <button form="f" name="draft" value="1" formNoValidate className={btnGhost}>{u("saveDraft")}</button>}>
      {gaps.length > 0 && <Alert>{u("gapsTitle")} {gaps.map((g) => u(g.key, { detail: g.detail ?? "" })).join("；")}</Alert>}
      {!issued && standing.size > 0 && <p className="rounded-lg border border-hair bg-white px-3 py-2 text-sm">{u("inthStanding")} {[...standing.values()].map((n) => <Link key={n} href={`/doc/${n}`} className="mr-2 font-mono text-blue underline">{n}</Link>)}</p>}
      {issued && standing.size > 1 && <p className="rounded-lg border border-hair bg-white px-3 py-2 text-sm">{u("inthOthers")} {[...standing.values()].filter((n) => n !== issued.no).map((n) => <Link key={n} href={`/doc/${n}`} className="mr-2 font-mono text-blue underline">{n}</Link>)}</p>}
      {brief && <AssetBrief brief={brief} open={!issued} />}
      <form id="f" action={save} className="space-y-4"><fieldset disabled={ro} className="contents">
        <div className="grid gap-4 xl:gap-2 min-[1700px]:grid-cols-2 min-[1700px]:items-start"><div className="space-y-4 xl:space-y-2">
        <Card title={u("basicInfo")}>
          <Grid>
            <Field label={t("asset")} required><select name="assetCode" disabled={!!issued} defaultValue={draft?.asset.code} className={inputCls}>{order.assets.filter((l) => !!issued || !standing.has(l.assetId)).map((l) => <option key={l.assetId} value={l.asset.code}>{l.asset.code} · S/N {l.asset.serialNumber}</option>)}</select></Field>
            <Field label={u("inspector")}><select name="engineerCode" disabled={!!issued} defaultValue={draft?.engineer.code ?? order.assignee?.code} className={inputCls}>{engineers.map((e) => <option key={e.id} value={e.code}>{e.code} {e.name}</option>)}</select></Field>
            <Field label={u("inspectedAt")}><input name="inspectedAt" type="datetime-local" disabled={!!issued} defaultValue={draft?.inspectedAt ? local(draft.inspectedAt) : now} className={inputCls} /></Field>
            <Field label={u("inspectPlace")} required><select name="location" disabled={!!issued} defaultValue={draft?.location ?? (order.documents?.some((d) => d.type === "ER") ? "WORKSHOP" : "SITE")} className={inputCls}><option value="SITE">{u("locSite")}</option><option value="WORKSHOP">{u("locWorkshop")}</option></select></Field>
          </Grid>
        </Card>
        <Card title={u("inspectSteps")}>
          {/* on a desk screen the six answers stand two abreast — three short rows instead of six long ones */}
          <div className="grid gap-y-3 xl:grid-cols-2 xl:gap-x-3 xl:gap-y-2">
          <Field label={u("reportedSymptomEditable")}><textarea name="symptoms" rows={2} defaultValue={draft?.symptoms ?? [order.reportedSymptom, order.reportedAlarm].filter(Boolean).join("\n")} className={`${inputCls} font-semibold text-fault`} /></Field>
          {/* 测试条件 (朱总 2026-12-29 "这一栏去掉，不需要"): off the form; what an older report says there is kept as it is */}
          <Field label={u("findings")} required><textarea name="findings" required rows={3} defaultValue={draft?.findings ?? ""} className={inputCls} /></Field>
          <Field label={t("probableCause")} required><input name="probableCause" required defaultValue={draft?.probableCause ?? ""} className={inputCls} /></Field>
          <Field label={u("recommendationAuth")} required><textarea name="recommendation" required rows={2} defaultValue={draft?.recommendation ?? ""} className={inputCls} /></Field>
          {ownRepair && <Field label={u("repairPlan")} required><textarea name="repairPlan" required rows={2} defaultValue={draft?.repairPlan ?? ""} placeholder={u("repairPlanPh")} className={inputCls} /></Field>}
          </div>
        </Card>
        </div>
        {/* 表单清理 (2026-12-30, PRD「按客户定流程」): the test table, what is still open and the conclusion are filled on few reports (5 / 23, 5 / 23, 8 / 23) — folded, one tap away; the conclusion is written by the system when it is left empty */}
        <More label={u("moreInspect")} open={dTests.some((x) => !!x.result || !!x.recordId || x.pass != null) || !!draft?.openIssues || !!draft?.conclusion} className="bg-white !px-4 !py-3">
          <h2 className="mb-2 text-[15px] font-bold text-navy">{u("evidence")}</h2>
          {/* one card per test on a phone (a five-column table left the pass box unreadable); a row on a desk */}
          <div className="hidden grid-cols-[1.1fr_1.1fr_1.6fr_1fr_120px] gap-2 text-xs text-navy/70 md:grid"><span>{u("testItem")}</span><span>{t("criterion")}</span><span>{t("result")}</span><span>{u("recordPhoto")}</span><span>{u("pass")}</span></div>
          <div className="space-y-3 md:space-y-2">
            {TESTS.map((k, i) => (
              <div key={k} className={`grid grid-cols-2 gap-2 max-md:rounded-xl max-md:border max-md:border-hair max-md:p-3 md:grid-cols-[1.1fr_1.1fr_1.6fr_1fr_120px] ${i % 2 ? "max-md:bg-[#E9F0F9]" : "max-md:bg-white"}`}>
                <label className="order-1 col-span-2 flex flex-col gap-0.5 md:order-none md:col-span-1"><span className="text-[11px] text-navy/60 md:hidden">{u("testItem")}</span><input name={`t_${k}`} defaultValue={rows[i]?.test ?? ""} className={`${inputCls} max-md:font-semibold`} /></label>
                <label className="order-3 flex flex-col gap-0.5 md:order-none"><span className="text-[11px] text-navy/60 md:hidden">{t("criterion")}</span><input name={`c_${k}`} defaultValue={rows[i]?.criterion ?? ""} className={inputCls} /></label>
                <label className="order-2 col-span-2 flex flex-col gap-0.5 md:order-none md:col-span-1"><span className="text-[11px] text-navy/60 md:hidden">{t("result")}</span><input name={`r_${k}`} defaultValue={rows[i]?.result ?? ""} className={inputCls} /></label>
                <label className="order-4 flex flex-col gap-0.5 md:order-none"><span className="text-[11px] text-navy/60 md:hidden">{u("recordPhoto")}</span><input name={`id_${k}`} defaultValue={rows[i]?.recordId ?? ""} className={inputCls} /></label>
                <label className="order-5 col-span-2 flex flex-col gap-0.5 md:order-none md:col-span-1"><span className="text-[11px] text-navy/60 md:hidden">{u("pass")}</span><select name={`p_${k}`} defaultValue={rows[i]?.pass === true ? "yes" : rows[i]?.pass === false ? "no" : ""} className={inputCls}><option value="">{u("passUnset")}</option><option value="yes">{u("passYes")}</option><option value="no">{u("passNo")}</option></select></label>
              </div>
            ))}
          </div>
          {/* 表单瘦身 (朱总 2026-12-28): 使用仪器 and 附件引用 were never filled on an issued report (0 / 23) — off the form, the data stays; what is still open is one optional line */}
          <Field label={u("openIssues")}><input name="openIssues" defaultValue={draft?.openIssues ?? ""} className={inputCls} /></Field>
          <Field label={u("conclusionLimits")}><ConclusionDraft defaultValue={draft?.conclusion ?? ""} lang={lang} rows={2} className={inputCls} hint={u("conclusionAuto")} /></Field>
        </More>
        </div>
        <Card title={<>{u("needsTitle")} <Tag>{u("internalOnly")}</Tag></>}>
          {!ro && <p className="text-xs text-navy/70">{u(issued ? "needsAmendHint" : "needsHint")}</p>}
          {ownRepair && <p className="text-xs text-navy/70">{u("needsCostHint")}{draft?.estimatedCost != null ? <b className="ml-1">{u("estimatedCost")} {Number(draft.estimatedCost).toFixed(2)}</b> : null}</p>}
          {brief && !ro && <NeedChips formId="f" parts={brief.parts} label={u("briefModelParts")} onHandLabel={u("briefOnHand")} />}
          {!ro && <PartDropdown formId="f" sku="ns" name="nd" local="nl" unit="nu" labels={{ none: u("partNotListed"), onHand: u("briefOnHand"), own: u("partOfModel") }}
            parts={partOptions.map((p) => { const own = brief?.parts.find((x) => x.sku === p.sku); return { sku: p.sku, vendorPartNo: p.vendorPartNo, name: p.name, nameLocal: p.nameLocal, unit: p.unit, onHand: own?.onHand, own: !!own }; })} />}
          <div className="hidden grid-cols-[90px_150px_2fr_2fr_70px_60px_100px_110px] gap-2 text-xs text-navy/70 md:grid"><span>{t("type")}</span><span>{u("partSku")}</span><span>{u("descEn")}</span><span>{u("descTh")}</span><span>{t("qty")}</span><span>{u("uom")}</span><span>{u("needUnitCost")}</span><span>{u("stockCheck")}</span></div>
          <RevealRows initial={issued ? Math.max(dNeeds.length, 1) : Math.max(dNeeds.length, 2)} addLabel={ro ? "" : u("addLine")} removeLabel={ro ? undefined : u("removeLine")}>
            {Array.from({ length: NEED_ROWS }, (_, i) => { const n = dNeeds[i]; return (
              <div key={i} className="grid grid-cols-2 gap-2 md:grid-cols-[90px_150px_2fr_2fr_70px_60px_100px_110px]">
                <select name={`nk${i}`} defaultValue={n?.kind ?? "PART"} className={inputCls}><option value="PART">{u("needPart")}</option><option value="LABOUR">{u("needLabour")}</option></select>
                <input name={`ns${i}`} autoComplete="off" defaultValue={n?.partSku ?? ""} placeholder={u("pickPart")} className={`${inputCls} font-mono`} />
                <input name={`nd${i}`} autoComplete="off" defaultValue={n?.description ?? ""} placeholder={u("pickPart")} className={inputCls} />
                <input name={`nl${i}`} defaultValue={n?.descriptionLocal ?? ""} className={inputCls} />
                <input name={`nq${i}`} type="number" step="0.5" min={0} defaultValue={n?.qty ?? ""} className={inputCls} />
                <input name={`nu${i}`} defaultValue={n?.unit ?? (n?.kind === "LABOUR" ? "h" : "pcs")} className={inputCls} />
                <input name={`nc${i}`} type="number" step="0.01" min={0} defaultValue={n?.unitCost ?? ""} placeholder={u("needUnitCost")} className={inputCls} />
                <div className="self-center text-xs">{n?.short ? <Tag hot>{u("short", { n: n.short })}</Tag> : n?.onHand !== undefined ? <span className="text-navy/70">{u("onHand", { n: n.onHand })}</span> : <span className="text-navy/50">{u("checkedOnSave")}</span>}</div>
              </div>); })}
          </RevealRows>
        </Card>
        {issued && ro && <ReportFiles files={(issued.attachments as { name: string; url: string }[] | null) ?? []} title={u("mediaAndFiles")} />}
      </fieldset></form>
    </StepPage>
  );
}
