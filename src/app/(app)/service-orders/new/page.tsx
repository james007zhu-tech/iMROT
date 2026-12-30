import { More } from "@/components/More";
import { Icon } from "@/components/Icon";
import { PartDropdown } from "@/components/PartDropdown";
import Link from "next/link";
import { ScopedSelect } from "@/components/ScopedSelect";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { advanceServiceOrder, createServiceOrder } from "@/server/slm";
import { can, hasRole } from "@/lib/caps";
import { SourceList } from "@/components/SourceList";
import { inspectedWaitingQuote, receivedWaiting, type SourceRow } from "@/server/sources";
import { currentEmployee } from "@/server/auth";
import { assetScope, ownCustomers } from "@/server/scope";
import { saveUpload } from "@/lib/uploads";
import { guarded } from "@/lib/action-result";
import { maskName, staffContact } from "@/lib/mask";
import { Flash } from "@/components/Flash";
import { UploadRecognize } from "@/components/UploadRecognize";
import { CustomerPicker } from "@/components/CustomerPicker";
import { FormMemory } from "@/components/FormMemory";
import { pickRow } from "@/lib/asset-pick-row";
import { AssetPicker } from "@/components/AssetPicker";
import { ScanButton } from "@/components/ScanButton";
import { Card, Field, Grid, PageHeader, Table, btnGhost, btnPrimary, inputCls } from "@/components/ui";
import { ModeCards } from "@/components/ModeCards";
import { repairModeHint } from "@/server/repair-mode";
import { MODES, MODE_KINDS, OPEN_MODES, isProjectMode, isTradeMode, isConsultingMode, modeNeedsAsset, type Mode } from "@/lib/modes";
import { modeRules } from "@/server/modes";
import { EXPORT_CURRENCIES, INCOTERMS, SHIP_MODES } from "@/lib/export";

export const dynamic = "force-dynamic";
const PICK = { id: true, code: true, serialNumber: true, location: true, customerId: true, customer: { select: { name: true } }, plant: { select: { code: true, name: true } }, model: { select: { code: true } } } as const;

/** 新建业务单 — the business mode first (mockup business-modes-v0.1, 2026-11-09), then the fields that mode needs (wireframe 4). */
export default async function NewOrder({ searchParams }: { searchParams: Promise<{ asset?: string; customer?: string; error?: string; mode?: string; from?: string; pick?: string; erth?: string }> }) {
  const { asset: askedAsset, customer, error, mode: askedMode, from, pick, erth } = await searchParams;
  const me = await currentEmployee();
  // 需求清单 v4 V4-P0-02: an engineer opens 维修 and 维保 only, for the customers and machines of their own orders
  const modes: readonly Mode[] = hasRole(me, "MD", "SALES") ? MODES : (["REPAIR", "MAINTENANCE"] as Mode[]);
  // an order is opened for a customer one works with (需求清单 v4 V4-P0-02) — the directory of public details (customerScope) is wider than that
  const [cScope, aScope] = await Promise.all([ownCustomers(me), assetScope(me)]);
  // 谁来修 (朱总 2026-12-16): 维修 / 合作维修 is never chosen for the person — only a card they clicked (pick=1) comes back chosen;
  // a link that says mode=REPAIR (the menu's 新建维修) opens the machine form with neither chosen
  const asked: Mode | "" = OPEN_MODES.includes(askedMode as Mode) && modes.includes(askedMode as Mode) ? (askedMode as Mode) : "";
  const initialMode: Mode | "" = (asked === "REPAIR" || asked === "PARTNER_REPAIR") && pick !== "1" ? "" : asked;
  const floors = await modeRules();
  const [t, u] = await Promise.all([getTranslations("common"), getTranslations("ui")]);
  const [assets, engineers, contacts] = await Promise.all([
    // 2026-11-19: the customers with machines (and how many) — their machines come from /api/assets/pick when one is chosen
    prisma.asset.groupBy({ by: ["customerId"], where: { AND: [aScope, { status: { not: "RETIRED" }, customerId: { not: null } }] }, _count: { _all: true } }),
    prisma.employee.findMany({ where: { active: true, OR: [{ role: "ENGINEER" }, { extraRoles: { has: "ENGINEER" } }] }, orderBy: { name: "asc" } }), // 派工只列 ENG
    prisma.contact.findMany({ where: { customer: cScope }, include: { customer: { select: { name: true } } }, orderBy: { name: "asc" } }),
  ]);
  const now = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const trade = isTradeMode(initialMode);
  const intl = initialMode === "INTERNATIONAL_TRADE";
  const proj = isProjectMode(initialMode); // 自动化项目: customer + project card; BOM and milestones on the plan page
  const svc = isConsultingMode(initialMode); // 服务咨询: customer + the services asked for — no SKU, no machine
  const noAsset = trade || proj || svc;
  // 贸易: customer + SKU lines; the datalist shows what is on the shelf
  const plants = proj ? await prisma.plant.findMany({ where: { customer: cScope }, orderBy: { code: "asc" }, include: { customer: { select: { name: true } } } }) : [];
  const [customers, parts, stock] = noAsset ? await Promise.all([
    prisma.customer.findMany({ where: cScope, orderBy: { name: "asc" }, select: { id: true, code: true, name: true, nameLocal: true } }),
    prisma.part.findMany({ orderBy: { sku: "asc" }, take: 800, select: { id: true, sku: true, name: true, vendorPartNo: true, unit: true } }),
    prisma.stockMovement.groupBy({ by: ["partId", "direction"], where: { partId: { not: null } }, _sum: { qty: true } }),
  ]) : [[], [], []];
  const onHand = new Map<string, number>();
  for (const g of stock) onHand.set(g.partId!, (onHand.get(g.partId!) ?? 0) + (g.direction === "IN" ? 1 : -1) * Number(g._sum.qty ?? 0));
  const TRADE_ROWS = 12;

  async function submit(form: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee();
      const s = (k: string) => String(form.get(k) ?? "").trim() || undefined;
      const mode = s("mode") as Mode | undefined;
      if (!mode) throw new Error("MODE_REQUIRED"); // 谁来修: no default (朱总 2026-12-16)
      const codes = [...new Set(form.getAll("assetCodes").map(String).filter(Boolean))];
      if (modeNeedsAsset(mode) && !codes.length) throw new Error("ASSET_REQUIRED");
      const first = codes.length ? await prisma.asset.findUniqueOrThrow({ where: { code: codes[0] }, include: { customer: { select: { name: true } } } }) : null;
      // 需求清单 v3 P1-03: every machine on the order belongs to the customer the order is for — checked here, whatever the page sent
      if (first) {
        const others = await prisma.asset.findMany({ where: { code: { in: codes } }, select: { code: true, customerId: true } });
        const stray = others.filter((a) => a.customerId !== first.customerId).map((a) => a.code);
        if (stray.length) throw new Error(`ASSET_NOT_OF_CUSTOMER:${stray.join("、")}`);
        if (s("pickCustomer") && first.customerId !== s("pickCustomer")) throw new Error(`ASSET_NOT_OF_CUSTOMER:${first.code}`);
        // the picker fetches within the person's scope; the action checks the same, whatever the page sent
        const meNow = await currentEmployee();
        if ((await prisma.asset.count({ where: { AND: [await assetScope(meNow), { code: { in: codes } }] } })) !== new Set(codes).size) throw new Error("NO_PERMISSION");
      }
      const customerId = first?.customerId ?? s("customerId");
      if (!customerId) throw new Error(s("customerName") ? `CUSTOMER_NOT_PICKED:${s("customerName")}` : "INVALID_INPUT:customer");
      // 朱总 2026-11-10: a contact typed here (or read from the inquiry) who is not on the customer yet is added to it
      // 朱总 2026-12-19: 报修人 can be searched and added on the spot ("new:<name>" from the drop-down) — the same way
      let contactId = s("reportedById");
      const typedName = contactId?.startsWith("new:") ? contactId.slice(4).trim() : s("contactName");
      if (contactId?.startsWith("new:")) contactId = undefined;
      if (!contactId && typedName) {
        const known = await prisma.contact.findFirst({ where: { customerId, name: { equals: typedName, mode: "insensitive" } } });
        contactId = (known ?? await prisma.contact.create({ data: { customerId, name: typedName, phone: s("contactPhone"), email: s("contactEmail") } })).id;
      }
      const boxed = JSON.parse(s("attachments") ?? "[]") as { name: string; url: string; kind: string }[];
      const po = [];
      for (const f of form.getAll("poFiles")) if (f instanceof File && f.size > 0) po.push({ ...(await saveUpload(f, "po")), name: f.name, kind: "PO" });
      if (isTradeMode(mode) && s("replaces") !== "yes" && s("replaces") !== "no") throw new Error("REPLACE_UNANSWERED"); // 开发说明 §14: 不能空着
      const order = await createServiceOrder({
        createdByEmployeeCode: me.code, customerId, plantId: first?.plantId ?? s("plantId"), assetCodes: codes,
        requestLines: Array.from({ length: 12 }, (_, i) => ({ sku: s(`ls${i}`), description: s(`ld${i}`), qty: Number(s(`lq${i}`) ?? 0), unit: s(`lu${i}`), neededBy: s(`ln${i}`), hsCode: s(`lh${i}`), origin: s(`lo${i}`) })),
        project: mode === "AUTOMATION_PROJECT" ? { name: s("projectName") ?? "", dueDate: s("projectDue"), scope: s("projectScope") } : undefined,
        tradeTerms: mode === "INTERNATIONAL_TRADE" ? { currency: s("tCurrency"), incoterm: s("tIncoterm"), place: s("tPlace"), destCountry: s("tDestCountry"), destPort: s("tDestPort"), shipMode: s("tShipMode"), paymentTerms: s("tPaymentTerms"), paymentDays: Number(s("tPaymentDays") ?? 0), advancePct: Number(s("tAdvancePct") ?? 0) } : undefined,
        replacesEquipment: isTradeMode(mode) ? s("replaces") === "yes" : undefined,
        mode, kind: s("kind") as "REPAIR" | undefined, partnerReason: s("partnerReason"), reportedSymptom: s("reportedSymptom"), reportedAlarm: s("reportedAlarm"), productionImpact: s("productionImpact"),
        customerRef: s("customerRef"), reportedByContactId: contactId, reportedAt: s("reportedAt") ? new Date(s("reportedAt")!) : undefined,
        currency: "THB", attachments: [...boxed, ...po],
      });
      if (form.get("assign") && s("assigneeCode") && !isTradeMode(mode)) { // a trade order is never dispatched
        await advanceServiceOrder(order.no, "ASSIGNED", me.code, [s("plannedAt") ? `${s("plannedAt")!.replace("T", " ")}` : "", s("internalNote") ?? ""].filter(Boolean).join(" · ") || undefined, s("assigneeCode"));
      }
      return { ok: order.no, to: `/service-orders/${order.no}` };
    }, `/service-orders/new?mode=${encodeURIComponent(String(form.get("mode") ?? ""))}&pick=1`); // an error comes back to the same form, with what was typed
  }

  const names = new Map((await prisma.customer.findMany({ where: { id: { in: assets.map((g) => g.customerId!) } }, select: { id: true, name: true, code: true } })).map((c) => [c.id, c]));
  const pickCustomers = assets.map((g) => ({ id: g.customerId!, name: names.get(g.customerId!)?.name ?? "", n: g._count._all, code: names.get(g.customerId!)?.code })).filter((c) => !customer || c.code === customer).sort((a, b) => a.name.localeCompare(b.name)).map(({ code: _c, ...c }) => c);
  // 带着基本信息过来 (朱总 2026-12-19: "从 ATH 和 ERTH 里跳转到 QTTH，要带出全部基本信息 … 包括图片等"): opened from a receiving
  // note (?erth=) — or from a machine that has one waiting — the form arrives with the machines, the customer, the fault,
  // the sender and the time of that note; its photos and files follow the order when it is saved (adoptLooseDocs)
  const erNo = erth && /^[A-Z0-9-]{6,24}$/.test(erth) ? erth : askedAsset ? (await prisma.assetEvent.findFirst({ where: { asset: { AND: [aScope, { code: askedAsset }] }, type: "RECEIVED_WORKSHOP", serviceOrderId: null, sourceDocNo: { not: null }, occurredAt: { gte: new Date(Date.now() - 120 * 86_400_000) } }, orderBy: { occurredAt: "desc" }, select: { sourceDocNo: true } }))?.sourceDocNo ?? null : null;
  const erEvents = erNo ? await prisma.assetEvent.findMany({ where: { sourceDocNo: erNo, type: "RECEIVED_WORKSHOP", serviceOrderId: null, asset: aScope }, orderBy: { occurredAt: "asc" }, select: { occurredAt: true, payload: true, attachments: true, asset: { select: PICK } } }) : [];
  const asset = askedAsset ?? erEvents[0]?.asset.code;
  const erSaid = erEvents.map((e) => (e.payload ?? {}) as { sender?: string; fault?: string });
  const erFiles = [...new Map(erEvents.flatMap((e) => (e.attachments as { name: string; url: string }[] | null) ?? []).map((a) => [a.url, a])).values()];
  const fromEr = erEvents.length ? {
    no: erNo!, fault: [...new Set(erSaid.map((x) => x.fault?.trim()).filter(Boolean))].join("；"), sender: erSaid.find((x) => x.sender)?.sender ?? "",
    at: new Date(erEvents[0].occurredAt.getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16),
    more: erEvents.map((e) => e.asset).filter((a) => a.code !== asset && a.customerId === erEvents[0].asset.customerId),
  } : null;
  const pre = asset ? await prisma.asset.findFirst({ where: { AND: [aScope, { code: asset }] }, select: PICK }) : null;
  const erContact = fromEr?.sender && pre?.customerId ? contacts.find((c) => c.customerId === pre.customerId && c.name.toLowerCase() === fromEr.sender.toLowerCase()) : undefined;
  // 谁来修: the evidence for the machine the form was opened for; the cards ask again as machines are picked (/api/service-orders/mode-hint)
  const hint0 = pre && !noAsset ? await repairModeHint({ assetIds: [pre.id] }).then((h) => ({ suggest: h.suggest, strong: h.strong, why: h.why.map((w) => u(w.k, w.p)), partners: h.partners.length ? u("rmPartners", { list: h.partners.join("、") }) : null })) : null;
  // 报价从哪里开始 (朱总 2026-11-29): from an inspection (the usual way), from a receiving note, or from the machine — the
  // first two are waiting lists, newest first; the third is the form below. Shown until a machine is chosen.
  const src = !asset && !askedMode && can.price(me) ? (from === "erth" ? "erth" : "inth") : null;
  const [fromInth, fromErth] = src ? await Promise.all([inspectedWaitingQuote(me), receivedWaiting(me, true)]) : [[], []];
  const startHref = (r: SourceRow) => (r.orderNo ? `/service-orders/${r.orderNo}/quote` : `/service-orders/new?asset=${r.assetCode}`);
  const tab = (k: string, label: string, n?: number) => <Link key={k} href={k === "ath" ? "#which" : `/service-orders/new?from=${k}`} className={`inline-flex min-h-9 items-center gap-1 whitespace-nowrap rounded-full border px-3 text-sm ${src === k ? "border-blue bg-blue/10 font-semibold text-navy" : "border-navy/30 bg-white text-navy"}`}>{label}{n != null && <span className="text-xs text-navy/60">{n}</span>}</Link>;
  return (
    <div className="space-y-4 xl:space-y-2 min-[1700px]:max-w-[1560px]">
      <PageHeader back={{ href: "/service-orders", label: u("backToOrders") }} title={u("newServiceOrder")}
        actions={<><Link href="/service-orders" className={btnGhost}>{t("cancel")}</Link>{!trade && <button form="f" name="assign" value="1" className={btnGhost}>{u("saveAndAssign")}</button>}<button form="f" className={btnPrimary}>{t("save")}</button></>} />
      <Flash error={error === "ASSET_REQUIRED" ? u("assetRequired") : error} />
      <FormMemory formId="f" />
      {src && <Card title={u("quoteFromTitle")} accent>
        <div className="flex flex-wrap gap-2">{tab("inth", u("quoteFromInth"), fromInth.length)}{tab("erth", u("quoteFromErth"), fromErth.length)}{tab("ath", u("quoteFromAth"))}</div>
        <p className="text-xs text-navy/70">{u(src === "inth" ? "quoteFromInthSay" : "quoteFromErthSay")}</p>
        {src === "inth" ? <SourceList rows={fromInth} href={startHref} empty={u("quoteFromNone")} /> : <SourceList rows={fromErth} href={startHref} empty={u("quoteFromNone")} labels={{ inspected: u("srcInspected"), notInspected: u("srcNotInspected") }} />}
      </Card>}
      <Card title={u("businessMode")}>
        <ModeCards form="f" initial={initialMode} inputCls={inputCls}
          cards={modes.map((m) => ({ mode: m, name: u(`mode_${m}`), sub: u(`modeSub_${m}`), desc: u(`modeDesc_${m}`), floor: u("marginFloorTag", { pct: Math.round(floors[m] * 100) }), assetNote: u(m === "AUTOMATION_PROJECT" ? "modeAssetTbd" : modeNeedsAsset(m) ? (m === "MAINTENANCE" ? "modeAssetMany" : "modeAsset") : m === "SERVICE_CONSULTING" ? "modeNoGoods" : "modeSkuOnly"), open: OPEN_MODES.includes(m) }))}
          kinds={MODE_KINDS.MAINTENANCE.map((k) => ({ value: k, label: t(k) }))}
          hint0={hint0}
          labels={{ kind: u("maintenanceKind"), reason: u("partnerReason"), reasonPh: u("partnerReasonPh"), soon: u("modeComingSoon"), who: u("rmTitle"), guide: u("rmGuide"), suggested: u("rmSuggested"), suggest: u("rmSuggest", { mode: "{mode}" }), none: u("rmNone"), against: u("rmAgainst", { mode: "{mode}" }), pickFirst: u("err_MODE_REQUIRED") }} />
      </Card>
      <UploadRecognize kind={proj ? "project" : "service"} formId="f" lineFields={trade ? { sku: "ls", description: "ld", qty: "lq", unit: "lu", neededBy: "ln", hsCode: "lh", origin: "lo" } : svc ? { description: "ld", qty: "lq", unit: "lu", neededBy: "ln" } : undefined} title={u(trade || svc ? "upTradeTitle" : proj ? "upProjectTitle" : "upServiceTitle")} hint={u(trade || svc ? "upTradeHint" : proj ? "upProjectHint" : "upServiceHint")} />
      <form id="f" action={submit} className="space-y-4">
{noAsset ? (<>
        <Card title={u("customerAndInquiry")}>
          <Grid>
            <CustomerPicker customers={customers} contacts={contacts.map((c) => ({ id: c.id, customerId: c.customerId, label: staffContact(c) }))} initialId={customers.find((c) => c.code === customer)?.id}
              newHref={`/customers/new?back=${encodeURIComponent(`/service-orders/new?mode=${initialMode}`)}${intl ? "&overseas=1" : ""}`} inputCls={inputCls}
              labels={{ customer: t("customer"), searchPh: u("customerSearchPh"), contact: u("inquiryContact"), none: "—", newCustomer: u("newCustomer"), notFound: u("customerNotFound"), newContact: u("newContactInline"), contactName: u("personName"), phone: t("phone"), email: t("email"), newContactHint: u("newContactHint"), pickFirst: u("customerPickFirst") }} />
            <Field label={u("customerInquiryRef")}><input name="customerRef" className={`${inputCls} font-mono`} /></Field>
            <Field label={u("inquiryDate")}><input name="reportedAt" type="datetime-local" defaultValue={now} className={inputCls} /></Field>
          </Grid>
          <p className="text-xs text-navy/70">{u("inquiryFilesInBox")}</p>
        </Card>
        {proj && <Card title={u("projectCard")}>
          <Grid>
            <Field label={u("projectName")} required><input name="projectName" required placeholder="Line 3 extruder drive upgrade" className={inputCls} /></Field>
            <Field label={u("projectSite")}><ScopedSelect name="plantId" follow="customerId" className={inputCls} options={plants.map((p) => ({ value: p.id, scope: p.customerId, label: `${p.code} ${p.name}`, wide: `${p.code} ${p.name} · ${p.customer.name}` }))} /></Field>
            <Field label={u("projectDue")}><input name="projectDue" type="date" className={inputCls} /></Field>
          </Grid>
          <Field label={u("projectScope")} required><textarea name="projectScope" required rows={3} placeholder={u("projectScopePh")} className={inputCls} /></Field>
          <p className="text-xs text-navy/70">{u("projectNextHint")}</p>
        </Card>}
        {intl && <Card title={u("tradeTerms")}>
          <Grid cols={4}>
            <Field label={u("quoteCurrency")} required><select name="tCurrency" defaultValue="USD" className={inputCls}>{EXPORT_CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
            <Field label={u("incoterms")} required><select name="tIncoterm" defaultValue="FOB" className={inputCls}>{INCOTERMS.map((c) => <option key={c} value={c}>{c} · {u(`incoterm_${c}`)}</option>)}</select></Field>
            <Field label={u("incotermPlace")} required><input name="tPlace" required placeholder="Laem Chabang" className={inputCls} /></Field>
            <Field label={u("shipMode")}><select name="tShipMode" className={inputCls}>{SHIP_MODES.map((m) => <option key={m} value={m}>{u(`shipMode_${m}`)}</option>)}</select></Field>
            <Field label={u("destCountry")} required><input name="tDestCountry" required placeholder="Indonesia" className={inputCls} /></Field>
            <Field label={u("destPort")}><input name="tDestPort" placeholder="Jakarta" className={inputCls} /></Field>
            <Field label={u("paymentTerms")} required><input name="tPaymentTerms" required placeholder="T/T 30% advance, 70% before shipment" className={inputCls} /></Field>
            <Field label={u("advancePct")}><input name="tAdvancePct" type="number" min="0" max="100" step="1" defaultValue="30" className={inputCls} /><span className="mt-1 block text-xs text-navy/60">{u("advancePctHint")}</span></Field>
            <Field label={u("paymentDaysAfterCi")}><input name="tPaymentDays" type="number" min="0" defaultValue="0" className={inputCls} /></Field>
          </Grid>
          <p className="text-xs text-navy/70">{u("tradeTermsHint")}</p>
        </Card>}
        {trade && <Card title={u("rpTitle")}>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
            <span className="font-semibold">{u("rpAsk")} *</span>
            <label className="flex items-center gap-2"><input type="radio" name="replaces" value="yes" required className="h-5 w-5" />{u("rpYes")}</label>
            <label className="flex items-center gap-2"><input type="radio" name="replaces" value="no" required className="h-5 w-5" />{u("rpNo")}</label>
          </div>
          <p className="mt-2 text-xs text-navy/70">{u("rpNewHint")}</p>
        </Card>}
        {!proj && <Card title={u(svc ? "serviceLines" : "itemLines")}>
          {!svc && <PartDropdown formId="f" sku="ls" name="ld" unit="lu" labels={{ none: u("partNotListed"), onHand: u("briefOnHand"), own: u("partOfModel") }} parts={parts.map((p) => ({ sku: p.sku, vendorPartNo: p.vendorPartNo, name: p.name, unit: p.unit, onHand: onHand.get(p.id) ?? 0 }))} />}
          <Table head={["#", ...(svc ? [] : [u("partSku")]), svc ? u("serviceItem") : t("description"), t("qty"), u("unitShort"), u("neededBy"), ...(intl ? [u("hsCode"), u("origin")] : [])]}>
            {Array.from({ length: TRADE_ROWS }, (_, i) => (
              <tr key={i}>
                <td className="w-8 text-navy/60">{i + 1}</td>
                {!svc && <td><input name={`ls${i}`} list="trade-parts" className={`${inputCls} font-mono`} /></td>}
                <td><input name={`ld${i}`} className={inputCls} /></td>
                <td className="w-24"><input name={`lq${i}`} type="number" min={0} step="0.001" required={i === 0} className={inputCls} /></td>
                <td className="w-20"><input name={`lu${i}`} defaultValue={svc ? "lot" : "pcs"} className={inputCls} /></td>
                <td className="w-40"><input name={`ln${i}`} type="date" className={inputCls} /></td>
                {intl && <><td className="w-32"><input name={`lh${i}`} placeholder="8504.40" className={`${inputCls} font-mono`} /></td><td className="w-20"><input name={`lo${i}`} placeholder="DE" className={`${inputCls} uppercase`} /></td></>}
              </tr>
            ))}
          </Table>
          <p className="text-xs text-navy/70">{u(svc ? "serviceLinesHint" : "itemLinesHint")}</p>
        </Card>}
        </>) : (<>
        {fromEr && <Card title={u("fromErTitle", { no: fromEr.no })} accent>
          <p className="text-sm text-navy/80">{u("fromErSay", { n: 1 + fromEr.more.length, photos: erFiles.length })} <Link href={`/doc/${fromEr.no}`} className="font-mono text-blue hover:underline">{fromEr.no}</Link></p>
          {erFiles.some((f) => /\.(jpe?g|png|webp|gif|heic)$/i.test(f.name) || /\.(jpe?g|png|webp|gif)(\?|$)/i.test(f.url)) && <div className="flex gap-2 overflow-x-auto pb-1">{erFiles.filter((f) => /\.(jpe?g|png|webp|gif)(\?|$)/i.test(f.url) || /\.(jpe?g|png|webp|gif)$/i.test(f.name)).slice(0, 12).map((f) => <a key={f.url} href={f.url} target="_blank" rel="noreferrer" className="shrink-0">{/* eslint-disable-next-line @next/next/no-img-element */}<img src={f.url} alt={f.name} loading="lazy" className="h-16 w-16 rounded-lg border object-cover" /></a>)}</div>}
        </Card>}
        <Card title={<span id="which">{u("whichAsset")}</span>}>
          <AssetPicker formId="f" customers={pickCustomers} initial={pre ? pickRow(pre) : null} initialMore={fromEr?.more.map((m) => pickRow(m))} labels={{ more: u.raw("pickMore") as string, loading: u("pickLoading"), asset: t("asset"), customer: u("customerAuto"), plant: u("plantAuto"), add: u("addAnotherAsset"), pickCustomer: u("pickCustomerFirst"), allCustomers: u("allCustomersOpt"), find: u("findAssetPh") }} />
          <div className="flex flex-wrap items-center gap-2">
            <ScanButton compact label={u("scanDcitLabel")} hrefTemplate="/service-orders/new?asset={code}" />
            <Link href="/assets/new" className="text-sm text-blue underline">{u("assetNotListed")}</Link>
          </div>
        </Card>
        <Card title={u("reportContent")}>
          {/* 表单清理 (2026-12-30): what the job needs is the fault, how hard it hits production, who reported it and when; the alarm code (on 8 of 101 orders), the customer's own number and its papers are one tap away */}
          <Field label={t("symptom")} required><textarea name="reportedSymptom" required rows={2} defaultValue={fromEr?.fault ?? ""} className={`${inputCls} font-semibold text-fault`} /></Field>
          <Grid>
            <Field label={t("impact")} required><select name="productionImpact" required defaultValue="" className={inputCls}><option value="" disabled>{u("impactChoose")}</option><option value="STOPPED">{u("impactStopped")}</option><option value="DEGRADED">{u("impactDegraded")}</option><option value="NONE">{u("impactNone")}</option></select></Field>
            <Field label={u("reportedBy")}><ScopedSelect name="reportedById" follow="pickCustomer" add className={inputCls} defaultValue={erContact?.id ?? (fromEr?.sender ? `new:${fromEr.sender}` : "")} options={[...contacts.map((c) => ({ value: c.id, scope: c.customerId, label: staffContact(c), wide: `${staffContact(c)} · ${c.customer.name}` })), ...(fromEr?.sender && !erContact && pre?.customerId ? [{ value: `new:${fromEr.sender}`, scope: pre.customerId, label: fromEr.sender }] : [])]} /></Field>
            <Field label={t("reportedAt")}><input name="reportedAt" type="datetime-local" defaultValue={fromEr?.at ?? now} className={inputCls} /></Field>
          </Grid>
          <More label={u("moreFields", { n: 3 })} className="mt-3 xl:mt-2"><Grid>
            <Field label={t("alarmCode")}><input name="reportedAlarm" className={`${inputCls} font-semibold text-fault`} /></Field>
            <Field label={u("customerRefVerbatim")}><input name="customerRef" className={`${inputCls} font-mono`} /></Field>
            <Field label={u("poAttachments")}><input name="poFiles" type="file" multiple accept="image/*,application/pdf" className={inputCls} /></Field>
          </Grid></More>
        </Card>
        </>)}
        {/* 贸易业务均不需要派工 (朱总 2026-11-30 11:18: "下面的派工按钮和人员对应都可以去掉"): a trade order has no engineer to send —
            no 保存并派工, no 负责人 block. The other modes keep theirs. */}
        {!trade && <>
        <Card title={u(noAsset ? "orderOwner" : "dispatch")}>
          <Grid cols={2}>
            <Field label={t("assignee")}><select name="assigneeCode" className={inputCls}><option value="">—</option>{engineers.map((e) => <option key={e.id} value={e.code}>{e.code} {e.name}</option>)}</select></Field>
          </Grid>
          <More label={u("moreFields", { n: noAsset ? 1 : 2 })} className="mt-3 xl:mt-2"><Grid cols={2}>
            {!noAsset && <Field label={u("plannedVisit")}><input name="plannedAt" type="datetime-local" className={inputCls} /></Field>}
            <Field label={u("internalNote")}><input name="internalNote" className={inputCls} /></Field>
          </Grid></More>
        </Card>
        </>}
      </form>
    </div>
  );
}
