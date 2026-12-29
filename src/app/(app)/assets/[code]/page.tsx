import { partHref } from "@/lib/part-href";
import { setCustomerPartNo } from "@/server/er-refs";
import { can, hasRole, isApprover, stripMoney, isFinDocNo } from "@/lib/caps";
import { docTypeAllowed } from "@/server/scope";
import { localIso } from "@/lib/dates";
import Link from "next/link";
import { LegacyDocs } from "@/components/LegacyDocs";
import { addAssetPhotos, assetShots, confirmSerial, correctSerial, looseDocsOf, moveAssetPhoto, relinkDoc } from "@/server/asset-first";
import { FileSlots } from "@/components/FileSlots";
import { mediaOf } from "@/lib/media";
import { SHOT_KINDS, sortShots } from "@/server/photo-sort";
import { maskName } from "@/lib/mask";
import { Card, PageHeader, btnGhost, btnPrimary, inputCls } from "@/components/ui";
import { reportsFor } from "@/lib/order-steps";
import { notFound, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { appendAssetEvent, relateAssets, getAssetPage, transferAsset } from "@/server/alm";
import { AssetStatusBadge, OrderStatusBadge } from "@/components/StatusBadge";
import { prisma } from "@/lib/db";
import { currentEmployee } from "@/server/auth";
import { guarded } from "@/lib/action-result";
import { Flash } from "@/components/Flash";
import { EventSummary } from "@/components/EventSummary";
import { saveUpload } from "@/lib/uploads";
import { assetScope, customerScope } from "@/server/scope";

export const dynamic = "force-dynamic";
const REL = { DRIVES: "relationDrives", INSTALLED_IN: "relationInstalledIn", CONTROLLED_BY: "relationControlledBy", COUPLED_TO: "relationCoupledTo", REPLACES: "relationReplaces" } as const;

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="rounded-lg border bg-white p-4"><h2 className="mb-3 text-base font-bold text-navy">{title}</h2>{children}</section>;
}
function Field({ label, value }: { label: string; value?: React.ReactNode }) {
  return <div><div className="text-xs text-navy/70">{label}</div><div className="font-medium">{value ?? "—"}</div></div>;
}

/** The asset page is the system's home page: header → timeline → linked orders → parts → backups → model knowledge. */
export default async function AssetDetail({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<{ ok?: string; error?: string }> }) {
  const { code } = await params;
  const { ok, error } = await searchParams;
  const asset = await getAssetPage(code);
  if (!asset) notFound();
  const rpl = await (await import("@/server/replacement")).replacementLinks(asset.id); // 开发说明 §14
  // 统一角色权限表: the machine's history is for everyone; what it cost and what was charged is not
  const me = await currentEmployee();
  const [aScope, cScope] = await Promise.all([assetScope(me), customerScope(me)]);
  if (!(await prisma.asset.count({ where: { AND: [{ code }, aScope] } }))) redirect("/no-access?scope=1"); // not a machine of their customers or orders
  asset.events = stripMoney(asset.events, me);
  const seePrice = can.price(me);
  const t = await getTranslations("common");
  const u = await getTranslations("ui");
  const orderDocs = (await prisma.document.findMany({ where: { serviceOrderId: { in: asset.orderLinks.map((l) => l.serviceOrderId) }, voidedAt: null }, include: { serviceOrder: { select: { no: true, acceptance: { select: { id: true } } } } }, orderBy: { issuedAt: "asc" } })).filter((d) => docTypeAllowed(me, d.type));
  const [customers, others] = await Promise.all([
    prisma.customer.findMany({ where: cScope, orderBy: { name: "asc" }, include: { plants: true } }),
    prisma.asset.findMany({ where: { AND: [aScope, { customerId: asset.customerId ?? undefined, NOT: { code } }] }, select: { code: true, type: true, location: true }, orderBy: { code: "asc" }, take: 200 }),
  ]);
  const back = `/assets/${code}`;
  // 设备优先: what this machine holds that no QTTH has claimed, and the open orders it could belong to
  const [loose, openOrders] = await Promise.all([
    looseDocsOf(asset.id),
    prisma.serviceOrder.findMany({ where: { assets: { some: { assetId: asset.id } }, status: { notIn: ["CLOSED", "CANCELLED"] } }, orderBy: { createdAt: "desc" }, select: { no: true } }),
  ]);
  async function verify() {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await confirmSerial({ assetCode: code, actorCode: me.code }); }, back);
  }
  async function fixSerial(f: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await correctSerial({ assetCode: code, actorCode: me.code, serialNumber: String(f.get("serial") ?? ""), reason: String(f.get("reason") ?? "") }); }, back);
  }
  async function addShots(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee(); const files = mediaOf(f.get("files")), kind = String(f.get("kind") ?? "");
      if (kind !== "AUTO") { await addAssetPhotos({ assetCode: code, actorCode: me.code, kind, files }); return; }
      // 自动归类 (朱总 2026-12-29): the system looks at the photos and puts each in its place; nothing is lost when it cannot look
      if (!files.length) throw new Error("PHOTO_NEEDS_FILE");
      const { kinds, sorted } = await sortShots(files);
      for (const k of SHOT_KINDS) { const mine = files.filter((_, i) => kinds[i] === k); if (mine.length) await addAssetPhotos({ assetCode: code, actorCode: me.code, kind: k, files: mine }).catch((e) => { if ((e as Error).message !== "PHOTO_NEEDS_FILE") throw e; }); }
      return sorted ? "photosSorted" : "photosNotSorted";
    }, back);
  }
  async function moveShot(f: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await moveAssetPhoto({ assetCode: code, actorCode: me.code, url: String(f.get("url") ?? ""), kind: String(f.get("kind") ?? "") }); }, back);
  }
  async function relink(docNo: string, f: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await relinkDoc({ docNo, orderNo: String(f.get("order") || "") || null, actorCode: me.code }); return docNo; }, back);
  }
  async function partNo(f: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await setCustomerPartNo({ assetCode: code, actorCode: me.code, customerPartNo: String(f.get("customerPartNo") || "") }); return "saved"; }, back);
  }
  async function transfer(f: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await transferAsset({ assetCode: code, actorEmployeeCode: me.code, customerId: String(f.get("customerId") || "") || undefined, plantId: String(f.get("plantId") || "") || undefined, location: String(f.get("location") || "") || undefined, note: String(f.get("note") || "") || undefined }); return "transferred"; }, back);
  }
  async function relate(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee();
      const other = String(f.get("other"));
      const to = String(f.get("direction")) === "to";
      await relateAssets({ fromCode: to ? code : other, toCode: to ? other : code, relation: f.get("relation") as "DRIVES", actorEmployeeCode: me.code });
      return "linked";
    }, back);
  }
  async function note(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee();
      const file = f.get("file") as File | null;
      const up = file && file.size > 0 ? await saveUpload(file, "att") : null;
      const type = String(f.get("type"));
      if (type === "PARAMETER_BACKUP") {
        if (!up) throw new Error("a parameter backup needs a file");
        const a = await prisma.asset.findUniqueOrThrow({ where: { code } });
        await prisma.parameterBackup.create({ data: { assetId: a.id, fileUrl: up.url, note: String(f.get("summary")), byName: me.name } });
      }
      await appendAssetEvent({ assetCode: code, type, actorEmployeeCode: me.code, summary: String(f.get("summary")), payload: f.get("payload") ? { note: String(f.get("payload")) } : undefined, attachments: up ? [{ name: file!.name, url: up.url }] : undefined });
      return "event added";
    }, back);
  }
  const input = "w-full rounded border px-2 py-1.5 text-sm";
  const te = await getTranslations("eventType");
  // 照片: everything the file holds — taken over from the old system, stored by the new-machine form, added here
  const shots = assetShots(asset), mayShoot = hasRole(me, "MD", "SALES", "ENGINEER");
  const locale = await getLocale();
  const fmt = (d: Date | null | undefined) => (d ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(d) : "—");
  const orders = Array.from(new Map(asset.orderLinks.map((l) => [l.serviceOrder.no, l.serviceOrder])).values());
  const replaced = asset.events.filter((e) => e.type === "PART_REPLACED");

  return (
    <div className="space-y-4">
      <PageHeader back={{ href: "/assets", label: u("backToAssets") }} title={<span className="font-mono">{asset.code}</span>} badge={<><AssetStatusBadge status={asset.status} /><span className="text-navy/70">{t(asset.type)} · S/N <span className="font-mono">{asset.serialNumber}</span></span></>}
        actions={<><Link href={`/receiving/new?a=${asset.code}`} className={btnGhost}>＋ ERTH</Link><Link href={`/inspections/new?asset=${asset.code}`} className={btnGhost}>＋ INTH</Link><Link href={`/assets/${asset.code}/label?n=6`} className={btnGhost}>{u("printDcitLabel")}</Link>{asset.model && <Link href={`/models/${asset.model.id}`} className={btnGhost}>{t("knowledge")}</Link>}</>}
        newHref={`/service-orders/new?asset=${asset.code}`} newLabel={u("newServiceOrder")} />
      <Flash ok={ok} error={error} />
      {rpl.replacedBy && <p className="rounded-lg border border-[#E8A34A] bg-[#FFFAF2] px-4 py-3 text-sm" data-replaced-by>{u("rpAssetReplaced", { date: localIso(rpl.replacedBy.replacedAt)?.slice(0, 10) ?? "" })} {rpl.replacedBy.newAsset && <Link href={`/assets/${rpl.replacedBy.newAsset.code}`} className="font-mono text-blue underline">{rpl.replacedBy.newAsset.code}</Link>} · <Link href={`/service-orders/${rpl.replacedBy.serviceOrder.no}`} className="font-mono text-blue underline">{rpl.replacedBy.serviceOrder.no}</Link> · <span className="font-mono">{rpl.replacedBy.deliveryNo}</span></p>}
      {rpl.replaces && <p className="rounded-lg border border-hair bg-white px-4 py-3 text-sm" data-replaces>{u("rpAssetReplaces")} <Link href={`/assets/${rpl.replaces.oldAsset.code}`} className="font-mono text-blue underline">{rpl.replaces.oldAsset.code}</Link> (S/N {rpl.replaces.oldAsset.serialNumber}) · <Link href={`/service-orders/${rpl.replaces.serviceOrder.no}`} className="font-mono text-blue underline">{rpl.replaces.serviceOrder.no}</Link></p>}
      <div className={`flex flex-wrap items-center gap-3 rounded-lg border px-4 py-2 text-sm ${asset.serialVerifiedAt ? "border-navy/20 bg-white" : "border-[#E6A23C] bg-[#FFF4E5]"}`}>
        <span className="min-w-0 flex-1">{asset.serialVerifiedAt ? u("serialVerified", { date: localIso(asset.serialVerifiedAt)!.slice(0, 10) }) : u(asset.serialSource === "INTERNAL" ? "serialInternalWaiting" : "serialNotVerified")} <b className="font-mono">{asset.serialNumber}</b>{asset.serialSource === "INTERNAL" ? ` · ${u("serialInternal")}` : ""}</span>
        {!asset.serialVerifiedAt && <form action={verify}><button className={btnGhost}>{u("serialVerifyNow")}</button></form>}
        {(() => { const settled = asset.serialSource !== "INTERNAL" && !!asset.serialVerifiedAt, may = settled ? isApprover(me) : hasRole(me, "MD", "SALES", "ENGINEER"); return may ? (
          <details className="w-full" open={asset.serialSource === "INTERNAL"}>
            <summary className="cursor-pointer text-sm font-semibold text-blue">{u(asset.serialSource === "INTERNAL" ? "serialFixInternal" : "serialFix")}</summary>
            <form action={fixSerial} autoComplete="off" className="mt-2 flex flex-wrap items-end gap-2">
              <label className="block text-xs text-navy/70">{u("serialOnPlate")}<input name="serial" required className={`${inputCls} mt-0.5 w-64 font-mono`} /></label>
              {settled && <label className="block text-xs text-navy/70">{u("serialFixReason")} *<input name="reason" required className={`${inputCls} mt-0.5 w-64`} /></label>}
              <button className={btnPrimary}>{u("serialFixGo")}</button>
            </form>
            <p className="mt-1 text-xs text-navy/65">{u("serialFixNote")}</p>
          </details>) : null; })()}
      </div>
      {loose.length > 0 && <Section title={u("looseDocs")}>
        <p className="mb-2 text-xs text-navy/70">{u("looseDocsHint")}</p>
        <ul className="space-y-1.5 text-sm">
          {loose.map((d) => <li key={d.no} className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-1.5"><span className="font-mono font-semibold text-navy">{d.no}</span><span className="text-xs text-navy/70">{localIso(d.at)!.slice(0, 10)}{d.draft ? ` · ${u("dn_DRAFT")}` : ""}</span><span className="min-w-0 flex-1 truncate text-xs">{d.summary}</span>
            {d.draft ? <Link href={`/inspections/new?asset=${asset.code}`} className="text-blue hover:underline">{t("open")}</Link>
              : openOrders.length > 0 ? <form action={relink.bind(null, d.no)} className="flex items-center gap-2"><select name="order" aria-label={u("looseAttach")} className="rounded-md border px-2 py-1 text-xs">{openOrders.map((o) => <option key={o.no} value={o.no}>{o.no}</option>)}</select><button className="text-blue hover:underline">{u("looseAttach")}</button></form>
              : <span className="text-xs text-navy/60">{u("looseWaiting")}</span>}
          </li>)}
          {loose.length === 0 && <li className="text-xs text-navy/60">{u("looseNone")}</li>}
        </ul>
      </Section>}

      <Section title={t("asset")}>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Field label={t("brand")} value={asset.model?.series.brand.name} />
          <Field label={t("series")} value={asset.model?.series.name} />
          <Field label={t("model")} value={asset.model?.code} />
          <Field label={t("origin")} value={t(asset.origin)} />
          <Field label={t("customer")} value={asset.customer ? <Link className="text-blue underline" href={`/customers/${asset.customer.code}`}>{asset.customer.name}</Link> : undefined} />
          <Field label={t("plant")} value={asset.plant?.name} />
          <Field label={t("location")} value={asset.location} />
          <Field label={t("customerAssetNo")} value={asset.customerAssetNo} />
          <Field label={u("erPartNoPlain")} value={asset.customerPartNo ? <span className="font-mono">{asset.customerPartNo}</span> : undefined} />
          <Field label={t("responsible")} value={asset.responsible ? `${asset.responsible.name} (${asset.responsible.code})` : undefined} />
          <Field label={t("installedAt")} value={fmt(asset.installedAt)} />
        </div>
      </Section>

      {/* 设备的三类照片 (朱总 2026-12-03): 铭牌、整体、所在位置 — each in its own place, the empty ones said so */}
      <FileSlots title={`${u("assetPhotos")} · ${shots.length}`} prefix="asset" files={shots}
        slots={[{ kind: "NAMEPLATE", label: u("shotNameplate"), hint: u("shotNameplateHint") }, { kind: "OVERVIEW", label: u("shotOverview"), hint: u("shotOverviewHint") }, { kind: "LOCATION", label: u("shotLocation"), hint: u("shotLocationHint") }]}
        other={{ kind: "OTHER", label: u("shotOther") }} add={mayShoot ? addShots : undefined} move={mayShoot ? moveShot : undefined}
        auto={u("shotAuto")}
        labels={{ missing: u("slotMissing"), addTo: u("shotAddTo"), save: u("shotSave"), moveTo: u("slotMoveTo"), move: u("slotMove"), pick: u("slotPick") }} />

      <Section title={t("timeline")}>
        {asset.events.length === 0 && <p className="text-sm text-navy/70">{t("noEvents")}</p>}
        <ol className="relative border-l border-line pl-4">
          {asset.events.map((e) => (
            <li key={e.id} className="mb-4">
              <span className="absolute -left-1.5 mt-1.5 h-3 w-3 rounded-full bg-blue" />
              <div className="text-xs text-navy/70">{fmt(e.occurredAt)}{e.actor ? ` · ${t("by")} ${e.actor.name}` : e.actorName ? ` · ${maskName(e.actorName)}` : ""}{e.sourceDocNo && (can.invoiceStatus(me) || !isFinDocNo(e.sourceDocNo)) ? ` · ${e.sourceDocNo}` : ""}</div>
              <div><span className="mr-2 rounded bg-blue/8 px-1.5 py-0.5 text-xs font-semibold">{te(e.type)}</span><EventSummary type={e.type} summary={e.summary} payload={e.payload as Record<string, unknown> | null} />{Array.isArray(e.attachments) && (e.attachments as { name: string; url: string }[]).map((f) => <a key={f.url} href={f.url} className="ml-2 text-xs text-blue underline">{f.name}</a>)}</div>
            </li>
          ))}
        </ol>
      </Section>

      <div className="grid gap-4 md:grid-cols-2">
        <Section title={t("linkedOrders")}>
          <ul className="space-y-1 text-sm">
            {orders.map((o) => (
              <li key={o.no} className="flex flex-wrap items-center gap-2 border-b border-hair pb-2">
                <Link href={`/service-orders/${o.no}`} className="font-mono text-blue underline">{o.no}</Link>
                <OrderStatusBadge status={o.status} />
                <span className="text-navy/70">{t(o.kind)} · {fmt(o.reportedAt)}</span>
                {seePrice && o.total != null && <span className="ml-auto">{o.currency} {Number(o.total).toFixed(2)}</span>}
                <span className="basis-full text-xs">{orderDocs.filter((d) => d.serviceOrder?.no === o.no).flatMap((d) => reportsFor(d, !!d.serviceOrder?.acceptance).map((r) => <a key={`${d.no}${r.key}`} className="mr-3 text-blue hover:underline" href={`/api/documents/${d.no}/render?format=pdf${r.template ? `&template=${r.template}` : ""}`}>{u(r.key)}</a>))}</span>
              </li>
            ))}
            {orders.length === 0 && <li className="text-navy/70">{t("none")}</li>}
          </ul>
        </Section>
        <Section title={t("relations")}>
          <ul className="space-y-1 text-sm">
            {asset.relationsFrom.map((r) => <li key={r.id}>{asset.code} → <b>{t(REL[r.relation])}</b> → <Link className="font-mono text-blue underline" href={`/assets/${r.toAsset.code}`}>{r.toAsset.code}</Link> ({t(r.toAsset.type)} · {r.toAsset.serialNumber})</li>)}
            {asset.relationsTo.map((r) => <li key={r.id}><Link className="font-mono text-blue underline" href={`/assets/${r.fromAsset.code}`}>{r.fromAsset.code}</Link> ({t(r.fromAsset.type)}) → <b>{t(REL[r.relation])}</b> → {asset.code}</li>)}
            {asset.relationsFrom.length + asset.relationsTo.length === 0 && <li className="text-navy/70">{t("none")}</li>}
          </ul>
        </Section>
        <Section title={te("PART_REPLACED")}>
          <ul className="space-y-1 text-sm">
            {replaced.map((e) => <li key={e.id}>{fmt(e.occurredAt)} · <EventSummary type={e.type} summary={e.summary} payload={e.payload as Record<string, unknown> | null} /></li>)}
            {replaced.length === 0 && <li className="text-navy/70">{t("none")}</li>}
          </ul>
        </Section>
        <Section title={t("backups")}>
          <ul className="space-y-1 text-sm">
            {asset.parameterBackups.map((b) => <li key={b.id}>{fmt(b.takenAt)} · <a className="text-blue underline" href={b.fileUrl}>{b.note ?? b.fileUrl}</a></li>)}
            {asset.parameterBackups.length === 0 && <li className="text-navy/70">{t("none")}</li>}
          </ul>
        </Section>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <Section title={t("transfer")}>
          <form action={transfer} className="space-y-1">
            <select name="customerId" defaultValue={asset.customerId ?? ""} className={input}><option value="">{t("customer")}</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}</select>
            <select name="plantId" defaultValue={asset.plantId ?? ""} className={input}><option value="">{t("plant")}</option>{customers.flatMap((c) => c.plants.map((p) => <option key={p.id} value={p.id}>{c.code} · {p.name}</option>))}</select>
            <input name="location" defaultValue={asset.location ?? ""} placeholder={t("location")} className={input} />
            <input name="note" placeholder={t("note")} className={input} />
            <button className="rounded border px-3 py-1 text-sm">{t("save")}</button>
          </form>
        </Section>
        <Section title={u("erPartNoPlain")}>
          <form action={partNo} className="space-y-1">
            <input name="customerPartNo" defaultValue={asset.customerPartNo ?? ""} maxLength={80} className={`${input} font-mono`} />
            <p className="text-xs text-navy/60">{u("erPartNoFile")}</p>
            <button className="rounded border px-3 py-1 text-sm">{t("save")}</button>
          </form>
        </Section>
        <Section title={t("addRelation")}>
          <form action={relate} className="space-y-1">
            <select name="direction" className={input}><option value="to">{asset.code} →</option><option value="from">→ {asset.code}</option></select>
            <select name="relation" className={input}>{(["DRIVES", "INSTALLED_IN", "CONTROLLED_BY", "COUPLED_TO"] as const).map((r) => <option key={r} value={r}>{t(REL[r])}</option>)}</select>
            <select name="other" className={input} required><option value="">{t("asset")}</option>{others.map((o) => <option key={o.code} value={o.code}>{o.code} · {t(o.type)} · {o.location ?? ""}</option>)}</select>
            <button className="rounded border px-3 py-1 text-sm">{t("save")}</button>
          </form>
        </Section>
        <Section title={t("addEvent")}>
          <form action={note} className="space-y-1">
            <select name="type" className={input}>{["CONDITION_RECORDED", "PARAMETER_BACKUP", "READING", "ALARM", "CASE_ARCHIVED"].map((x) => <option key={x} value={x}>{te(x)}</option>)}</select>
            <input name="summary" placeholder={t("summary")} className={input} required />
            <textarea name="payload" placeholder={t("details")} className={input} rows={2} />
            <input type="file" name="file" className={input} />
            <button className="rounded border px-3 py-1 text-sm">{t("save")}</button>
          </form>
        </Section>
      </div>

      {asset.model && (
        <Section title={t("knowledge")}>
          {/* 预览 (朱总 2026-11-29: "同型号知识不必穷举，留 3 行常用的栏目的预览即可"): three lines per column, the rest behind a link */}
          {(() => {
            const fc = [...asset.model.series.faultCodes, ...asset.model.faultCodes], ms = [...asset.model.series.maintenanceStandards, ...asset.model.maintenanceStandards], bom = asset.model.bom;
            const more = (n: number, href: string) => (n > 3 ? <Link href={href} className="mt-1 inline-block text-[13px] font-semibold text-blue hover:underline">{t("knowledgeAll", { n })} →</Link> : null);
            return (
              <div className="grid gap-4 md:grid-cols-3 text-sm">
                <div><h3 className="mb-1 font-semibold">{t("faultCodes")}</h3>
                  <ul>{fc.slice(0, 3).map((f) => <li key={f.id} className="truncate"><span className="font-mono">{f.code}</span> {f.title}</li>)}{fc.length === 0 && <li className="text-navy/70">{t("none")}</li>}</ul>
                  {more(fc.length, `/series/${asset.model.series.id}`)}</div>
                <div><h3 className="mb-1 font-semibold">{t("maintenanceStandards")}</h3>
                  <ul>{ms.slice(0, 3).map((m) => <li key={m.id} className="truncate">{m.item}{m.intervalMonths ? ` · ${m.intervalMonths} ${t("months")}` : ""}{m.intervalHours ? ` · ${m.intervalHours} h` : ""}</li>)}{ms.length === 0 && <li className="text-navy/70">{t("none")}</li>}</ul>
                  {more(ms.length, `/series/${asset.model.series.id}`)}</div>
                <div><h3 className="mb-1 font-semibold">{t("bom")}</h3>
                  <ul>{bom.slice(0, 3).map((b) => <li key={b.id} className="truncate"><Link className="font-mono text-blue underline" href={partHref(b.part.sku)}>{b.part.sku}</Link> {b.part.name} ×{b.qty}</li>)}{bom.length === 0 && <li className="text-navy/70">{t("none")}</li>}</ul>
                  {more(bom.length, `/models/${asset.model.id}`)}</div>
              </div>
            );
          })()}
        </Section>
      )}

      <LegacyDocs me={me} where={{ assetId: asset.id }} more={`/documents/legacy?asset=${asset.code}`} />
    </div>
  );
}
