import Link from "next/link";
import { VideoField } from "@/components/VideoField";
import { assertOrderAccess } from "@/server/scope";
import { PartDropdown } from "@/components/PartDropdown";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { advanceServiceOrder } from "@/server/slm";
import { createRepairJob } from "@/server/slm-docs";
import { amendRepairJob, editState } from "@/server/amend";
import { ReportFiles } from "@/components/ReportFiles";
import { currentEmployee } from "@/server/auth";
import { guarded } from "@/lib/action-result";
import { RevealRows } from "@/components/RevealRows";
import { More } from "@/components/More";
import { openJob } from "@/lib/drafts";
import { finishGap, isLink, isVideoFile, workGap, RUN_TESTS } from "@/lib/work-gate";
import { FinishCheck } from "@/components/FinishCheck";
import { Card, Field, Grid, Table, Tag, inputCls } from "@/components/ui";
import { StepPage, atts, loadOrder, num, str } from "../_shell";
import { WorkGate } from "../_gate";
import { issueNeeds } from "@/server/scm";
import { askForParts, materialsOf, startRepair } from "@/server/repair-start";
import { Alert, btnPrimary, btnGhost } from "@/components/ui";

export const dynamic = "force-dynamic";
const TESTS = ["visual", "electrical", "noLoad", "load", "extra1"] as const;
const PARTS = 6;

/** 维修单 RPTH — wireframe 7. Maintenance is a different form (PMTH, ./maintain). */
export default async function Repair({ params, searchParams }: { params: Promise<{ no: string }>; searchParams: Promise<{ error?: string; ok?: string; doc?: string }> }) {
  const [{ no }, { error, ok, doc }] = await Promise.all([params, searchParams]);
  const order = await loadOrder(no);
  const [t, u, me] = await Promise.all([getTranslations("common"), getTranslations("ui"), currentEmployee()]);
  // 按工单状态拦住: before the customer's PO (or after the order is over) there is no form here, only the way to the missing step
  // 点 RPTH 编号进入表单本身 (朱总 2026-11-29): ?doc=RPTH… opens an issued report on this same form, with what it says in
  // every field; it can be corrected until the order is accepted (server/amend.ts), afterwards it is only shown
  const edit = doc ? order.repairJobs.find((j) => j.no === doc && j.finishedAt && j.kind !== "MAINTENANCE") : undefined;
  const state = edit ? await editState(me, "RP", order) : null;
  const ro = !!edit && !state!.editable, self = `/service-orders/${no}/repair${edit ? `?doc=${edit.no}` : ""}`;
  const gap = edit ? null : workGap(order, { maintenance: false, rework: order.acceptance?.status === "REJECTED" });
  if (gap) return <StepPage order={order} title={u("step_repair")} error={error} saveLabel=""><WorkGate no={no} gap={gap} work="repair" quoteDraft={(order.lines?.length ?? 0) > 0} /></StepPage>;
  // 流程简化 第 5 步: reports the system opened at the customer's yes wait here — the parts against the store, and 开始维修 once every part is in hand
  const pending = edit ? [] : order.repairJobs.filter((j) => j.pendingStart && !j.finishedAt && j.kind !== "MAINTENANCE");
  const mats = pending.length ? await materialsOf(no) : null;
  async function begin(f: FormData) {
    "use server";
    await guarded(async () => { const a = await currentEmployee(); await assertOrderAccess(a, no); const j = await startRepair({ orderNo: no, assetCode: String(f.get("assetCode") ?? ""), actorCode: a.code }); return { ok: j.no, to: `/service-orders/${no}/repair` }; }, `/service-orders/${no}/repair`);
  }
  async function askParts(f: FormData) {
    "use server";
    await guarded(async () => { const a = await currentEmployee(); await assertOrderAccess(a, no); const pr = await askForParts({ orderNo: no, actorCode: a.code, drop: f.getAll("drop").map((x) => Number(x)) }); return { ok: pr, to: `/service-orders/${no}/repair` }; }, `/service-orders/${no}/repair`);
  }
  const waitCard = mats && (
    <Card title={u("matTitle")} accent>
      <p className="text-sm">{u(mats.ready ? "matReady" : "matNotReady")}</p>
      {mats.rows.length > 0 && <ul className="mt-2 space-y-1.5 text-sm">{mats.rows.map((r, i) => (
        <li key={i} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg border px-3 py-2">
          <span className="min-w-0 flex-1"><b className="font-mono text-[13px]">{r.sku ?? "—"}</b> {r.description} × {r.qty} {r.unit}<span className="block text-xs text-navy/60">{r.assetCode}</span></span>
          <Tag hot={r.state === "SHORT"}>{u(`mat_${r.state}`, { n: r.state === "SHORT" ? r.qty - r.issued - r.onHand : r.onHand })}</Tag>
        </li>))}</ul>}
      {mats.rows.length === 0 && <p className="mt-1 text-xs text-navy/60">{u("matNone")}</p>}
      {mats.stage && <div className="mt-3 rounded-lg border border-[#E0A93B] bg-[#FFF6DC] px-3 py-2 text-sm text-[#8A5200]">
        {u(`matStage_${mats.stage}`)}{mats.ref && <> · <Link href={`/doc/${mats.ref}`} className="font-mono underline">{mats.ref}</Link></>}
        {mats.stage === "CONFIRM" && <form action={askParts} data-nodraft className="mt-2 space-y-1.5">
          {mats.short.map((r, i) => <label key={i} className="flex items-center gap-2 text-[13px]"><input type="checkbox" name="drop" value={i} /><span>{u("matDrop")} {r.sku ?? r.description} × {r.qty - r.issued - r.onHand}</span></label>)}
          <button className={btnPrimary}>{u("matAskBtn")}</button>
        </form>}
      </div>}
      <div className="mt-3 space-y-2">{pending.map((j) => { const code = order.assets.find((l) => l.assetId === j.assetId)?.asset.code ?? ""; return (
        <form key={j.no} action={begin} data-nodraft className="flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2 text-sm">
          <input type="hidden" name="assetCode" value={code} />
          <span className="min-w-0 flex-1"><b className="font-mono">{j.no}</b> · {code}</span>
          <button disabled={!mats.ready} className={`${btnPrimary} disabled:cursor-not-allowed disabled:opacity-40`}>{u("matStartBtn")}</button>
          {!mats.ready && <span className="w-full text-xs text-[#8A5200]">{u("matStartWhy", { list: mats.short.map((r) => `${r.sku ?? r.description} × ${r.qty - r.issued - r.onHand}`).join("、"), stage: u(`matStageShort_${mats.stage ?? "CONFIRM"}`) })}</span>}
        </form>); })}</div>
    </Card>);
  const started = order.repairJobs.some((j) => !j.pendingStart && !j.finishedAt && j.kind !== "MAINTENANCE");
  if (pending.length && !started) return <StepPage order={order} title={u("step_repair")} error={error} ok={ok} saveLabel="">{waitCard}</StepPage>;
  const engineers = await prisma.employee.findMany({ where: { active: true }, orderBy: { name: "asc" } });
  const catalogue = await prisma.part.findMany({ orderBy: { sku: "asc" }, take: 500, select: { sku: true, name: true, vendorPartNo: true, unit: true } });
  const outs = order.stockMovements.filter((m) => m.direction === "OUT" && m.kind === "PART" && m.part).map((m) => ({ ...m, part: m.part! }));
  const insp = order.inspections.at(-1);
  // An unfinished RPTH (saved as draft) is reopened here and saved onto the same number.
  const draft = edit ?? openJob(order.repairJobs.filter((j) => !j.pendingStart), { maintenance: false, orderStatus: order.status });
  const dParts = (draft?.partsReplaced as { partSku: string; name?: string; qty: number; newSerial?: string; oldSerial?: string; obthNo?: string; oldDisposition?: string }[] | null) ?? [];
  // Parts: what the draft already holds, plus stock-outs made since that it does not list yet. Every prefilled row is shown.
  // …and the parts of the quote that have not left the store yet: the engineer corrects the quantity, never retypes (V4-P0-10)
  const need = edit ? [] : (await issueNeeds(no))?.lines ?? [];
  const quoted = need.filter((l) => !dParts.some((p) => p.partSku === l.sku)).map((l) => ({ partSku: l.sku, name: catalogue.find((c) => c.sku === l.sku)?.name ?? undefined, qty: l.qty, obthNo: undefined, newSerial: undefined, oldSerial: undefined, oldDisposition: undefined }));
  const partRows = edit ? dParts.slice(0, PARTS) : [...dParts, ...quoted, ...outs.filter((m) => !dParts.some((p) => p.obthNo === m.no && p.partSku === m.part.sku)).map((m) => ({ partSku: m.part.sku, name: m.part.name ?? undefined, qty: Number(m.qty), obthNo: m.no, newSerial: undefined, oldSerial: undefined, oldDisposition: undefined }))].slice(0, PARTS);
  const sTests = (draft?.tests as { key?: string; test: string; criterion?: string; result?: string; recordId?: string; pass?: boolean }[] | null) ?? [];
  // each saved test goes back to its own row (by its key, else by its name, else in order) — a report whose first test
  // was left empty no longer shows 空载 on the 外观 line
  const dTests: ((typeof sTests)[number] | undefined)[] = TESTS.map(() => undefined);
  const rest = [...sTests];
  const take = (pick: (x: (typeof sTests)[number], k: string, i: number) => boolean) => TESTS.forEach((k, i) => { if (dTests[i]) return; const at = rest.findIndex((x) => pick(x, k, i)); if (at >= 0) dTests[i] = rest.splice(at, 1)[0]; });
  take((x, k) => x.key === k); take((x, k, i) => !x.key && i < 4 && x.test === u(`test_${k}`)); take(() => true); // nothing saved is dropped
  const autoNote = !edit && order.mode === "REPAIR" && !order.simpleFlow ? u("repairSignHint") : "";
  const editNo = edit?.no;
  async function save(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee(); await assertOrderAccess(me, no);
      const finished = f.get("draft") !== "1"; // only the "save draft" button posts draft=1
      const tests = TESTS.map((k) => ({ key: k, test: str(f, `t_${k}`) ?? "", criterion: str(f, `c_${k}`), result: str(f, `r_${k}`), recordId: str(f, `id_${k}`), pass: f.get(`p_${k}`) ? f.get(`p_${k}`) === "yes" : undefined })).filter((x) => x.test && (x.criterion || x.result));
      if (editNo) { // an issued report: only what it says is corrected
        await amendRepairJob({ no: editNo, actorCode: me.code, confirmedFault: str(f, "confirmedFault"), rootCause: str(f, "rootCause"), workPerformed: str(f, "workPerformed"), configBackupRef: str(f, "configBackupRef"), laborHours: num(f, "laborHours"), travelCost: num(f, "travelCost"), tests, openIssues: str(f, "openIssues"), conclusion: str(f, "conclusion"), testVideo: str(f, "testVideo"), attachments: atts(f) });
        return { ok: editNo, to: self };
      }
      const parts = Array.from({ length: PARTS }, (_, i) => ({ partSku: str(f, `ps${i}`) ?? "", name: str(f, `pn${i}`), qty: num(f, `pq${i}`) ?? 0, newSerial: str(f, `pnew${i}`), oldSerial: str(f, `pold${i}`), obthNo: str(f, `pob${i}`), oldDisposition: (str(f, `pdisp${i}`) as "SCRAP" | undefined) })).filter((p) => p.partSku && p.qty > 0);
      const args = { partsSkipReason: str(f, "partsSkipReason"), serviceOrderNo: no, assetCode: String(f.get("assetCode")), engineerCode: str(f, "engineerCode") ?? me.code, kind: (str(f, "kind") as "REPAIR") ?? "REPAIR", location: f.get("location") as "SITE", startedAt: str(f, "startedAt") ? new Date(str(f, "startedAt")!) : undefined, finishedAt: finished ? (str(f, "finishedAt") ? new Date(str(f, "finishedAt")!) : new Date()) : undefined, confirmedFault: str(f, "confirmedFault"), rootCause: str(f, "rootCause"), workPerformed: str(f, "workPerformed"), partsReplaced: parts, configBackupRef: str(f, "configBackupRef"), laborHours: num(f, "laborHours"), travelCost: num(f, "travelCost"), tests, openIssues: str(f, "openIssues"), conclusion: str(f, "conclusion"), testVideo: str(f, "testVideo"), attachments: atts(f) };
      // what was typed is never lost: when the tests do not yet allow finishing, the form is kept as a draft and says why
      const why = finished ? finishGap(tests) : null;
      const before = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, select: { status: true } });
      if (why && ["ASSIGNED", "DIAGNOSING", "IN_PROGRESS"].includes(before.status)) await createRepairJob({ ...args, finishedAt: undefined }).catch(() => null);
      if (why) throw new Error(`REPAIR_${why}`);
      const job = await createRepairJob(args).catch(async (e: Error) => {
        // parts not issued / not in stock: what was typed is kept as a draft, and the page says what is missing
        if (/^(PARTS_|REPAIR_NEEDS_VIDEO|REPAIR_VIDEO_LINK)/.test(e.message) && finished) await createRepairJob({ ...args, finishedAt: undefined }).catch(() => null);
        throw e;
      });
      const cur = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, select: { status: true } });
      if (finished && cur.status === "IN_PROGRESS") await advanceServiceOrder(no, "ACCEPTANCE_PENDING", me.code);
      const auto = (job as { auto?: { dn: string | null; iv: string | null; notes: string[] } | null }).auto;
      return { ok: [job.no, auto?.dn, auto?.iv].filter(Boolean).join(" → ") + (auto?.notes.length ? ` · ${auto.notes.join(" · ")}` : ""), to: `/service-orders/${no}` };
    }, self);
  }
  const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  return (
    <StepPage order={order} title={edit ? <>{u("doc_RPTH")} <span className="font-mono">{edit.no}</span></> : u("step_repair")} badge={edit ? undefined : draft ? <Tag><span className="font-mono">{draft.no}</span> · {u("dn_DRAFT")}</Tag> : undefined} error={error} ok={ok} here={edit ? [edit.no] : undefined}
      wide kind={ro ? undefined : "repair"} media={((draft?.attachments as { name: string; url: string }[] | null) ?? [])} mediaHint={u("mediaHintRepair")} brief={!edit} uploadTitle={u("upRepairTitle")} uploadHint={u("upRepairHint")} saveLabel={edit ? (ro ? "" : u("saveChanges")) : u(order.mode === "REPAIR" && !order.simpleFlow ? "finishAndSign" : "finishToAcceptance")} notice={edit ? u(state!.why, { no: edit.no }) : undefined}
      extraActions={edit ? <a href={`/api/documents/${edit.no}/render?format=pdf`} className="inline-flex min-h-10 items-center rounded-lg border border-navy/45 bg-white px-4 text-sm font-semibold">PDF</a> : <button form="f" name="draft" value="1" formNoValidate className="inline-flex min-h-10 items-center rounded-lg border border-navy/45 bg-white px-4 text-sm font-semibold">{u("saveDraft")}</button>}>
      {waitCard}
      {autoNote && <Alert>{autoNote}</Alert>}
      <form id="f" action={save} className="space-y-4"><fieldset disabled={ro} className="contents">
        <div className="grid gap-4 xl:gap-2 min-[1700px]:grid-cols-2 min-[1700px]:items-start"><div className="space-y-4 xl:space-y-2">
        <Card title={u("basicInfo")}>
          <Grid>
            <Field label={t("asset")} required><select name="assetCode" disabled={!!edit} defaultValue={order.assets.find((l) => l.assetId === draft?.assetId)?.asset.code} className={inputCls}>{order.assets.map((l) => <option key={l.assetId} value={l.asset.code}>{l.asset.code} · S/N {l.asset.serialNumber}</option>)}</select></Field>
            <Field label={u("engineer")}><select name="engineerCode" disabled={!!edit} defaultValue={engineers.find((e) => e.id === draft?.engineerId)?.code ?? order.assignee?.code ?? me.code} className={inputCls}>{engineers.map((e) => <option key={e.id} value={e.code}>{e.code} {e.name}</option>)}</select></Field>
            <Field label={u("repairMethod")} required><select name="kind" disabled={!!edit} defaultValue={draft?.kind} className={inputCls}><option value="REPAIR">{u("kindRepair")}</option><option value="OVERHAUL">{u("kindOverhaul")}</option><option value="FIELD_SERVICE">{u("kindField")}</option></select></Field>
            <Field label={u("place")} required><select name="location" disabled={!!edit} defaultValue={draft?.location ?? (order.documents.some((d) => d.type === "ER") ? "WORKSHOP" : "SITE")} className={inputCls}><option value="WORKSHOP">{u("locWorkshop")}</option><option value="SITE">{u("locSite")}</option></select></Field>
            <Field label={u("startedAt")}><input name="startedAt" type="datetime-local" disabled={!!edit} defaultValue={local(draft?.startedAt ?? new Date())} className={inputCls} /></Field>
            <Field label={edit ? u("finishedAt") : `${u("finishedAt")}（${u("finishedNowHint")}）`}><input name="finishedAt" type="datetime-local" disabled={!!edit} defaultValue={edit?.finishedAt ? local(edit.finishedAt) : undefined} className={inputCls} /></Field>
          </Grid>
        </Card>
        <Card title={u("repairSteps")}>
          <Grid cols={2}>
            <Field label={u("confirmedFault")} required><textarea name="confirmedFault" required rows={2} defaultValue={draft?.confirmedFault ?? insp?.findings ?? ""} className={inputCls} /></Field>
            <Field label={u("rootCause")} required><textarea name="rootCause" required rows={2} defaultValue={draft?.rootCause ?? insp?.probableCause ?? ""} className={inputCls} /></Field>
          </Grid>
          <Field label={u("workPerformed")} required><textarea name="workPerformed" required rows={3} defaultValue={draft?.workPerformed ?? ""} className={inputCls} /></Field>
          <div className="text-[13px] text-navy/80">{u("partsReplaced")}</div>
          {need.length > 0 && <div className="rounded-lg border border-[#E6A23C] bg-[#FFF4E5] p-2 text-[13px] text-[#7A4A00]">{u("partsToIssue", { n: need.length, list: need.map((l) => `${l.sku} ×${l.qty}（${u("briefOnHand", { n: l.onHand })}）`).join("、") })} <Link href={`/parts/movement?direction=OUT&order=${no}`} className="font-semibold underline">{u("goIssue")} →</Link>
            <input name="partsSkipReason" placeholder={u("partsSkipPh")} className={`${inputCls} mt-2`} /></div>}
          {!edit && <PartDropdown formId="f" sku="ps" name="pn" labels={{ none: u("partNotListed"), onHand: u("briefOnHand"), own: u("partOfModel") }} parts={catalogue} />}
          {edit && <p className="text-xs text-navy/60">{u("partsNotHere")}</p>}
          <RevealRows initial={Math.max(partRows.length, 1)} addLabel={edit ? "" : u("addPart")} removeLabel={edit ? undefined : u("removeLine")}>
            {Array.from({ length: PARTS }, (_, i) => { const dp = partRows[i]; return (
              <div key={i} className="grid grid-cols-2 gap-2 md:grid-cols-[1.4fr_1.4fr_70px_1fr_1fr_1.2fr_1fr]">
                <input disabled={!!edit} name={`ps${i}`} defaultValue={dp?.partSku ?? ""} placeholder={u("partSku")} className={inputCls} />
                <input disabled={!!edit} name={`pn${i}`} defaultValue={dp?.name ?? ""} placeholder={t("name")} className={inputCls} />
                <input disabled={!!edit} name={`pq${i}`} type="number" step="1" defaultValue={dp ? dp.qty : ""} placeholder={t("qty")} className={inputCls} />
                <input disabled={!!edit} name={`pnew${i}`} defaultValue={dp?.newSerial ?? ""} placeholder={u("newSerial")} className={inputCls} />
                <input disabled={!!edit} name={`pold${i}`} defaultValue={dp?.oldSerial ?? ""} placeholder={u("oldSerial")} className={inputCls} />
                <select disabled={!!edit} name={`pdisp${i}`} defaultValue={dp?.oldDisposition} className={inputCls}><option value="SCRAP">{u("dispScrap")}</option><option value="RETURN_TO_CUSTOMER">{u("dispReturn")}</option><option value="KEEP_FOR_ANALYSIS">{u("dispKeep")}</option></select>
                <input disabled={!!edit} name={`pob${i}`} defaultValue={dp?.obthNo ?? ""} placeholder="OBTH" className={inputCls} />
              </div>); })}
          </RevealRows>
          {/* 表单清理 (2026-12-30): 参数备份、工时、差旅费 were on none of the issued reports (0 / 4 each) — folded, one tap away */}
          <More label={u("moreFields", { n: 3 })} open={!!draft?.configBackupRef || draft?.laborHours != null || draft?.travelCost != null}><Grid>
            <Field label={u("paramBackup")}><input name="configBackupRef" defaultValue={draft?.configBackupRef ?? ""} className={inputCls} /></Field>
            <Field label={u("laborHours")}><input name="laborHours" type="number" step="0.5" defaultValue={draft?.laborHours != null ? Number(draft.laborHours) : ""} className={inputCls} /></Field>
            <Field label={`${u("travelOtherCost")} (${order.currency})`}><input name="travelCost" type="number" step="0.01" min={0} defaultValue={draft?.travelCost != null ? Number(draft.travelCost) : ""} className={inputCls} /></Field>
          </Grid></More>
        </Card>
        </div>
        <Card title={u("testVerify")}>
          <Table head={[u("testItem"), t("criterion"), t("result"), u("recordPhoto"), u("pass")]}>
            {TESTS.map((k, i) => <tr key={k}>
              <td><input name={`t_${k}`} defaultValue={dTests[i]?.test ?? (i < 4 ? u(`test_${k}`) : "")} className={inputCls} /></td>
              <td><input name={`c_${k}`} defaultValue={dTests[i]?.criterion ?? ""} className={inputCls} /></td><td><input name={`r_${k}`} defaultValue={dTests[i]?.result ?? ""} className={inputCls} /></td><td><input name={`id_${k}`} defaultValue={dTests[i]?.recordId ?? ""} className={inputCls} /></td>
              <td><select name={`p_${k}`} defaultValue={dTests[i]?.pass === true ? "yes" : dTests[i]?.pass === false ? "no" : ""} className={inputCls}><option value="">—</option><option value="yes">{u("yes")}</option><option value="no">{u("no")}</option></select></td>
            </tr>)}
          </Table>
          {/* 朱总 2026-12-23: the final-test video is uploaded right here; a link is the other way, no longer the only one */}
          <div data-test-video className="grid gap-3 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] xl:gap-x-3">
            <div className="flex flex-col gap-1 text-[13px]"><span className="font-semibold text-navy/80">{u("testVideo")} <span className="text-alert">*</span></span>
              <VideoField name="testVideoFiles" prefix="rp" kept={(((draft?.attachments as { name: string; url: string }[] | null) ?? [])).filter((x) => isVideoFile(x.name) || isVideoFile(x.url))} labels={{ pick: u("videoPick"), film: u("videoFilm"), more: u("videoMore"), uploading: u.raw("videoUploading") as string, tooLarge: u.raw("videoTooLarge") as string, badType: u.raw("videoBadType") as string, failed: u.raw("videoFailed") as string, remove: u("videoRemove"), have: u.raw("videoHave") as string, preview: u("videoPreview"), previewConfirm: u("videoPreviewConfirm"), confirm: u("videoConfirm"), wrong: u("videoWrong"), pendingHint: u("videoPendingHint"), checked: u("videoChecked"), cantPlay: u("videoCantPlay"), close: u("videoClose") }} />
              <span className="text-xs text-navy/60">{u("testVideoHint")}</span></div>
            <Field label={u("testVideoLink")}><input name="testVideo" type="url" inputMode="url" defaultValue={draft?.testVideo ?? ""} placeholder="https://" className={inputCls} />{draft?.testVideo && isLink(draft.testVideo) && <a href={draft.testVideo.trim()} target="_blank" rel="noreferrer" className="mt-1 block break-all text-sm text-blue underline">{u("testVideoOpen")} →</a>}</Field>
          </div>
          <FinishCheck formId="f" video={{ field: "testVideo", has: ((draft?.attachments as { name?: string; url?: string }[] | null) ?? []).some((x) => isVideoFile(x.name) || isVideoFile(x.url)), label: u("finishNeedVideo"), unchecked: u("finishVideoUnchecked") }} run={RUN_TESTS.map((k) => ({ key: k, name: u(`test_${k}`) }))} labels={{ missing: u("finishMissing"), needOne: u("finishNeedOne"), failed: u("finishFailed"), ready: u("finishReady") }} />
          <More label={u("moreFields", { n: 2 })} open={!!draft?.openIssues || !!draft?.conclusion}><Grid cols={2}>
            <Field label={u("openIssues")}><input name="openIssues" defaultValue={draft?.openIssues ?? ""} className={inputCls} /></Field>
            <Field label={u("conclusionLimits")}><input name="conclusion" defaultValue={draft?.conclusion ?? ""} className={inputCls} /></Field>
          </Grid></More>
        </Card>
        </div>
        {edit && ro && <ReportFiles files={(edit.attachments as { name: string; url: string }[] | null) ?? []} title={u("mediaAndFiles")} />}
      </fieldset></form>
    </StepPage>
  );
}
