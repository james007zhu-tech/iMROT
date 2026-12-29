import { localIso } from "@/lib/dates";
import { statementsOf } from "@/server/partner-statement";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { averageScore, ratingScore } from "@/lib/srm";
import { Flash } from "@/components/Flash";
import { Card, Field, Grid, PageHeader, Table, Tag, btnGhost, btnPrimary, inputCls } from "@/components/ui";
import { importPriceListAction, saveCategoriesAction, saveNoteAction, savePartnerAction, setPartnerLocationAction } from "./actions";
import { CategoryPicker } from "@/components/CategoryPicker";
import { RELATIONS, tagName } from "@/lib/supplier-tags";
import { categoryCounts, categoryNames, suggestedFor } from "@/server/supplier-tags";
import { LocationPicker } from "@/components/LocationPicker";
import { currentPriceList, priceListVersions } from "@/server/price-list";
import { oddRows } from "@/lib/price-list";
import { hasRole } from "@/lib/caps";
import { getLocale } from "next-intl/server";
import { currentEmployee } from "@/server/auth";
import { can } from "@/lib/caps";
import { sameSupplier, webLink, type Contact } from "@/lib/supplier";
import { defaultPaymentMode } from "@/lib/srm";

import { PartnerAccounts } from "@/components/PartnerAccounts";
import { PORTAL_DOMAIN } from "@/lib/portal";
import { redirect } from "next/navigation";
export const dynamic = "force-dynamic";
const ASSET_TYPES = ["MOTOR", "VFD", "PLC", "PANEL", "DRIVE_TRAIN", "SENSOR", "OTHER"] as const;

/**
 * Supplier file. First what a purchaser opens it for (朱总 2026-12-01: 详情页要直接看到基本资料和备注，不用点「编辑」):
 * the note, the people and how to reach them, what it sells and where its shop is. Then the partner profile (合作维修 — what it repairs, payment terms), ratings, purchase orders, payables. */
export default async function SupplierPage({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<{ ok?: string; error?: string }> }) {
  const [{ code }, { ok, error }] = await Promise.all([params, searchParams]);
  const [t, u, tPo, tInq] = await Promise.all([getTranslations("common"), getTranslations("ui"), getTranslations("poStatus"), getTranslations("inquiryStatus")]);
  const s = await prisma.supplier.findUnique({ where: { code }, include: { ratings: { orderBy: { createdAt: "desc" }, include: { purchaseOrder: { select: { no: true } }, by: { select: { name: true } } } }, orders: { orderBy: { createdAt: "desc" }, take: 30, include: { serviceOrder: { select: { no: true } } } }, invoices: { orderBy: { dueDate: "asc" }, include: { purchaseOrder: { select: { no: true } } } } } });
  if (!s) notFound();
  // 询价单也要在供应商页面上 (朱总 2026-12-29 "只有PO，没有PR，这不对的，所有在询价的PR也要显示"): every PRTH this supplier is part of —
  // named on it (合作维修), shown it in its portal (备件), or quoted on it — the ones still open first
  const inquiries = (await prisma.purchaseInquiry.findMany({ where: { OR: [{ supplierId: s.id }, { askedSupplierId: s.id }, { quotes: { some: { supplierId: s.id } } }] }, orderBy: { createdAt: "desc" }, take: 60,
    select: { id: true, no: true, kind: true, status: true, createdAt: true, serviceOrder: { select: { no: true } }, quotes: { where: { supplierId: s.id }, orderBy: [{ selected: "desc" }, { createdAt: "desc" }], take: 1, select: { currency: true, subtotal: true, selected: true } } } }))
    .sort((x, y) => Number(["OPEN", "COMPARED"].includes(y.status)) - Number(["OPEN", "COMPARED"].includes(x.status)));
  const [me, locale] = await Promise.all([currentEmployee(), getLocale()]);
  const tagNames = await categoryNames(locale), nm = (c: string) => tagName(c, locale, tagNames); // 品类名跟着界面语言 (朱总 2026-12-29)
  // 朱总 2026-12-02: a company may be customer and supplier at once — the two files point at each other (same tax number, else the same name)
  const asCustomer = (s.taxId ? await prisma.customer.findFirst({ where: { taxId: s.taxId }, select: { code: true, name: true } }) : null) ?? (await prisma.customer.findMany({ select: { code: true, name: true, nameLocal: true } })).find((c) => sameSupplier(s.name, c.name) || sameSupplier(s.nameLocal, c.nameLocal) || sameSupplier(s.name, c.nameLocal)) ?? null;
  const mayEdit = can.purchase(me);
  // 价目表 (开发说明 §12): the list in force and its versions — cost figures, so only for who may see purchase cost
  const [priceList, versions] = mayEdit && s.isPartner ? await Promise.all([currentPriceList(s.id), priceListVersions(s.id)]) : [null, []];
  const odd = priceList ? oddRows(priceList.items) : [];
  // 月度对账 (朱总 2026-12-24): money owed to a partner — for who may see purchase cost, the MD and finance
  const statements = s.isPartner && (mayEdit || hasRole(me, "MD", "FINANCE")) ? await statementsOf(s.id) : [];
  const mayImport = hasRole(me, "MD", "PURCHASING");
  const day = (d: Date) => localIso(d)!.slice(0, 10);
  const logins = s ? await prisma.supplierLogin.findMany({ where: { supplierId: s.id }, orderBy: { createdAt: "asc" } }) : [];
  const people = (s.contacts as Contact[] | null) ?? [];
  const link = webLink(s.website);
  const place = [s.address, s.city, s.province, s.postalCode].filter(Boolean).join(", ");
  const country = `${s.countryCode} · ${new Intl.DisplayNames([locale], { type: "region" }).of(s.countryCode) ?? ""}`;
  // one row per thing known — an empty field is not a row
  const facts: [string, React.ReactNode][] = ([
    [u("nameLocal"), s.nameLocal], [t("country"), country], [t("taxId"), s.taxId ? <span className="font-mono">{s.taxId}{s.branchCode ? ` · ${s.branchCode}` : ""}</span> : null],
    [t("currency"), s.currency], [u("paymentTerms"), s.paymentTerms], [u("leadTime"), s.leadTimeDays != null ? `${s.leadTimeDays} d` : null],
    [u("supBrands"), s.brands], [u("supProducts"), s.products], [u("supPlatform"), s.platform],
    [u("supWebsite"), link ? <a href={link} target="_blank" rel="noreferrer" className="break-all text-blue hover:underline">{s.website}</a> : null], [t("address"), place],
  ] as [string, React.ReactNode][]).filter(([, v]) => v);
  const avg = averageScore(s.ratings);
  const inUse = mayEdit ? (await categoryCounts()).tags.map((c) => c.tag) : [];
  const pk = { main: u("scMain"), mainHint: u("scMainHint"), suggested: u("scSuggested"), add: u("scAdd"), addHint: u("scAddHint"), similar: u("scSimilar"), useNew: u("scUseNew"), more: u("scMore"), less: u("scLess") };
  const extra = s.capabilities.filter((c) => !(ASSET_TYPES as readonly string[]).includes(c)).join(", ");
  return (
    <div className="space-y-4">
      <PageHeader back={{ href: "/suppliers", label: u("suppliers") }} title={<span><span className="font-mono">{s.code}</span> {s.name}</span>} badge={<>{s.relations.map((r) => <Tag key={r}>{u(`rel_${r}`)}</Tag>)}{s.isPartner && <Tag>{u("partnerRepair")}</Tag>}{avg != null && <Tag>{u("partnerScore")} {avg}</Tag>}</>}
        actions={mayEdit ? <Link href={`/suppliers/new?id=${s.id}`} className={btnGhost}>{t("edit")}</Link> : undefined} />
      <Flash ok={ok?.startsWith("PL:") ? u("plImported", { v: ok.split(":")[1], n: ok.split(":")[2] }) : ok} error={error} />
      {asCustomer ? <p className="rounded-lg border border-hair bg-white px-4 py-3 text-sm">{u("alsoCustomer")} <Link href={`/customers/${asCustomer.code}`} className="ml-1 font-mono text-blue hover:underline">{asCustomer.code}</Link> <span className="text-navy/75">{asCustomer.name}</span></p>
        : can.customers(me) ? <p className="text-sm"><Link href={`/customers/new?name=${encodeURIComponent(s.name)}`} className="text-blue hover:underline">{u("fileAsCustomer")} →</Link></p> : null}
      <Card title={u("scTitle")} accent={!s.categories.length}>
        {mayEdit ? (
          <form action={saveCategoriesAction.bind(null, code)} data-nodraft className="space-y-2" id="categories">
            <CategoryPicker chosen={s.categories} main={s.mainCategories} suggested={suggestedFor(s)} inUse={inUse} labels={pk} names={tagNames} />
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm" data-relations><input type="hidden" name="hasRel" value="1" /><span className="text-xs text-navy/60">{u("scRelations")}</span>{RELATIONS.map((r) => <label key={r} className="flex min-h-9 items-center gap-1.5"><input type="checkbox" name="rel" value={r} defaultChecked={s.relations.includes(r)} />{u(`rel_${r}`)}</label>)}</div>
            <div className="text-right"><button className={`${btnGhost} !min-h-9 !px-3`}>{t("save")}</button></div>
          </form>
        ) : s.categories.length || s.relations.length ? <div className="flex flex-wrap gap-1.5">{s.relations.map((r) => <span key={r} className="rounded-full bg-navy/10 px-3 py-1 text-sm">{u(`rel_${r}`)}</span>)}{s.categories.map((c) => <span key={c} className="rounded-full border border-navy/30 px-3 py-1 text-sm">{s.mainCategories.includes(c) ? <b className="text-[#D99A00]">★ </b> : null}{nm(c)}</span>)}</div> : <p className="text-sm text-navy/60">—</p>}
      </Card>
      <Card title={u("supNote")} accent={!!s.note}>
        {mayEdit ? (
          <form action={saveNoteAction.bind(null, code)} className="space-y-2">
            <textarea name="note" rows={s.note ? Math.min(8, Math.max(2, s.note.split("\n").length + 1)) : 2} defaultValue={s.note ?? ""} placeholder={u("supNoteHint")} className={inputCls} />
            <div className="text-right"><button className={`${btnGhost} !min-h-9 !px-3`}>{t("save")}</button></div>
          </form>
        ) : <p className="whitespace-pre-line text-sm">{s.note || "—"}</p>}
      </Card>
      <Card title={u("supBasics")}>
        <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm md:grid-cols-2">
          {facts.map(([k, v]) => <div key={k} className="flex gap-3"><dt className="w-32 shrink-0 text-navy/65">{k}</dt><dd className="min-w-0 flex-1">{v}</dd></div>)}
        </dl>
      </Card>
      <Card title={u("supContactCard")}>
        {s.contactName || s.phone || s.email || s.lineId || people.length ? (
          <Table head={[u("contactName"), u("supRole"), t("phone"), t("email"), "LINE"]}>
            {[{ name: s.contactName, phone: s.phone, email: s.email, line: s.lineId } as Contact, ...people].filter((c) => c.name || c.phone || c.email || c.line).map((c, i) => (
              <tr key={i}><td className="whitespace-nowrap">{c.name ?? ""}</td><td>{c.role ?? ""}</td><td className="whitespace-nowrap">{c.phone ? <a href={`tel:${c.phone.replace(/[^\d+]/g, "")}`} className="text-blue hover:underline">{c.phone}</a> : ""}</td><td>{c.email ? <a href={`mailto:${c.email}`} className="text-blue hover:underline">{c.email}</a> : ""}</td><td className="whitespace-nowrap">{c.line ?? ""}</td></tr>
            ))}
          </Table>
        ) : <p className="text-sm text-navy/60">{u("supNoContact")}</p>}
      </Card>
      {Array.isArray(s.files) && s.files.length > 0 && <Card title={u("supplierPapers")}>
        <ul className="space-y-1 text-sm">{(s.files as { name: string; url: string }[]).map((f) => <li key={f.url}><a href={f.url} target="_blank" rel="noreferrer" className="text-blue hover:underline">{f.name}</a></li>)}</ul>
      </Card>}
      {s.code && mayEdit && <Card title={<span id="door">{u("supDoor")}</span>}>
        {s.portalSlug ? <p className="text-sm">{u("portalAddress")} <span className="font-mono" data-sup-door>{PORTAL_DOMAIN}/{s.portalSlug}</span></p> : <p className="text-sm text-navy/65">{u("supDoorNone")}</p>}
        {me.role === "MD" && (
          <form action={async (form: FormData) => {
            "use server";
            const who = await currentEmployee();
            let err = "";
            try { await (await import("@/server/partner-portal")).setSupplierDoor({ supplierCode: s.code!, actorCode: who.code, slug: String(form.get("slug") ?? "") }); } catch (e) { err = (e as Error).message.split(":")[0]; }
            redirect(`/suppliers/${s.code}?${err ? `error=${err}` : "ok=1"}#door`);
          }} className="mt-2 flex flex-wrap items-end gap-2" data-sup-door-form>
            <Field label={u("portalSlug")}><input name="slug" defaultValue={s.portalSlug ?? ""} pattern="[a-z][a-z0-9-]{1,39}" className={inputCls} /></Field>
            <button className={btnGhost}>{t("save")}</button>
            <p className="w-full text-xs text-navy/65">{u("supDoorHint")}</p>
          </form>
        )}
        {/* 默认备件供应商 (朱总 2026-12-29, rule 129): parts inquiries go to this supplier's portal by themselves */}
        <form action={async () => {
          "use server";
          const who = await currentEmployee();
          let err = "";
          try { await (await import("@/server/parts-desk")).setPartsDefault({ supplierCode: s.code!, actorCode: who.code, on: !s.partsDefault }); } catch (e) { err = (e as Error).message.split(":")[0]; }
          redirect(`/suppliers/${s.code}?${err ? `error=${err}` : "ok=1"}#door`);
        }} className="mt-3 flex flex-wrap items-center gap-3 border-t pt-3" data-parts-default={s.partsDefault ? "on" : "off"}>
          <span className="text-sm">{u(s.partsDefault ? "pq_defaultOn" : "pq_defaultOff")}</span>
          <button className={btnGhost}>{u(s.partsDefault ? "pq_defaultTake" : "pq_defaultMake")}</button>
        </form>
      </Card>}
      {s.isPartner && s.code && statements.length > 0 && <Card title={u("st_list")}>
        <ul className="divide-y divide-hair text-sm" data-statements>{statements.map((x) => <li key={x.no}><Link href={`/suppliers/${s.code}/statements/${x.period}`} className="flex items-center gap-3 py-1.5 hover:bg-[#F4F7FB]"><span className="font-mono font-semibold text-blue">{x.period}</span><span className="text-navy/70">{u("ptMachines", { n: x.lines.length })}</span><b className="ml-auto tabular-nums">{x.currency} {x.total.toLocaleString("en-US", { minimumFractionDigits: 2 })}</b><Tag>{u(`st_state_${x.state}`)}</Tag></Link></li>)}</ul>
      </Card>}
      {s.isPartner && s.code && mayEdit && <Card title={u("ptAccounts")}>
        <PartnerAccounts supplierCode={s.code} door={s.portalSlug ? `https://${PORTAL_DOMAIN}/${s.portalSlug}` : "/partner/login"} logins={logins.map((l) => ({ id: l.id, login: l.login, name: l.name, state: l.passwordHash ? "live" as const : l.inviteUntil && l.inviteUntil > new Date() ? "waiting" as const : "closed" as const }))}
          labels={{ name: u("ptAccName"), phone: t("phone"), open: u("ptAccOpen"), again: u("portalAgain"), close: u("portalClose"), sure: u("portalCloseSure"), linkFor: u.raw("portalLinkFor") as string, copy: u("portalCopy"), copied: u("portalCopied"), note: u("ptAccNote"), live: u("ptAccLive"), waiting: u("portalWaiting"), closed: u("portalClosed"), none: u("ptAccNone"), door: u("ptAccDoor") }} />
      </Card>}
      <Card title={u("partnerProfile")}>
        <form action={savePartnerAction.bind(null, code)} className="space-y-3">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="isPartner" defaultChecked={s.isPartner} /> {u("isPartner")}</label>
          <Field label={u("capabilities")}><div className="flex flex-wrap gap-3 text-sm">{ASSET_TYPES.map((x) => <label key={x} className="flex items-center gap-1"><input type="checkbox" name="cap" value={x} defaultChecked={s.capabilities.includes(x)} /> {t(x)}</label>)}</div></Field>
          <input type="hidden" name="countryCode" value={s.countryCode} />
          <Grid cols={3}>
            <Field label={u("capabilitiesExtra")}><input name="extraCapabilities" defaultValue={extra} placeholder="CNC, SERVO" className={inputCls} /></Field>
            <Field label={u("paymentMode")}><select name="paymentMode" defaultValue={s.isPartner ? s.paymentMode : defaultPaymentMode(s.countryCode)} className={inputCls}><option value="MONTHLY">{u("pay_MONTHLY")}</option><option value="PER_ORDER">{u("pay_PER_ORDER")}</option></select></Field>
            <Field label={u("paymentDays")}><input name="paymentDays" type="number" min="0" defaultValue={s.paymentDays ?? (!s.isPartner && defaultPaymentMode(s.countryCode) === "MONTHLY" ? 15 : "")} placeholder="15" className={inputCls} /></Field>
          </Grid>
          <p className="text-xs text-navy/70">{u("partnerTermsHint")}</p>
          <button className={btnPrimary}>{t("save")}</button>
        </form>
      </Card>
      {mayEdit && s.isPartner && <Card title={u("cmLocTitle")}>
        <div className="flex flex-wrap items-baseline gap-2 text-sm">{s.lat != null && s.lng != null ? <a href={`https://www.google.com/maps?q=${s.lat},${s.lng}`} target="_blank" rel="noreferrer" className="font-mono text-xs text-blue hover:underline">{s.lat}, {s.lng}</a> : <span className="text-navy/60">{u("cmLocNone")}</span>}</div>
        <form action={setPartnerLocationAction.bind(null, code)} className="mt-2 flex flex-wrap items-start gap-2"><LocationPicker lat={s.lat} lng={s.lng} labels={{ ph: u("cmLocPh"), onMap: u("cmLocOnMap"), tap: u("cmLocTap") }} /><button className={btnGhost}>{t("save")}</button></form>
        <p className="mt-2 text-xs text-navy/65">{u("cmLocPartnerSay")}</p>
      </Card>}
      {mayEdit && s.isPartner && <div id="pricelist"><Card title={u("priceList")}>
        {priceList ? <>
          <p className="text-sm font-semibold">{u("plVersion", { v: priceList.version, date: day(priceList.validFrom), n: priceList.items.length })} · {priceList.currency}</p>
          {odd.length > 0 && <p className="mt-2 rounded border border-[#E8A34A] bg-[#FFFAF2] px-3 py-2 text-sm">{u("plCheckSay", { n: odd.length })}</p>}
          <details className="mt-2" open={odd.length > 0}><summary className="cursor-pointer text-sm text-blue">{u("priceList")} ({priceList.items.length})</summary>
            <div className="mt-2 max-h-[28rem] overflow-auto"><table className="w-full text-[13px]"><tbody>{priceList.items.map((i, k) => <tr key={k} className={`border-t border-hair ${odd.includes(k) ? "bg-[#FFFAF2]" : ""}`}><td className="py-1 pr-2">{i.name}</td><td className="py-1 pr-2 text-navy/70">{[i.keyValue, i.poles, i.frameSeries].filter(Boolean).join(" · ")}</td><td className="py-1 text-right tabular-nums">{i.price.toLocaleString("en-US", { minimumFractionDigits: 2 })}</td><td className="py-1 pl-2 text-navy/60">{i.unit}</td><td className="py-1 pl-2">{odd.includes(k) ? <Tag>{u("plCheck")}</Tag> : null}</td></tr>)}</tbody></table></div>
          </details>
          {versions.length > 1 && <p className="mt-2 text-xs text-navy/65">{u("plOlder")}: {versions.slice(1).map((v) => `v${v.version} · ${day(v.validFrom)} – ${v.validTo ? day(v.validTo) : ""} · ${v._count.items}`).join("; ")}</p>}
        </> : <p className="text-sm text-navy/70">{u("plNone")}</p>}
        {mayImport && <form action={importPriceListAction.bind(null, code)} className="mt-3 space-y-2 border-t border-hair pt-3">
          <label className="block text-sm font-semibold">{u("plImport")}<input type="file" name="csv" accept=".csv,text/csv" required className={inputCls} /></label>
          <input name="note" placeholder={u("plNoteLabel")} className={inputCls} />
          <div className="flex items-center justify-between gap-3"><span className="text-xs text-navy/65">{u("plImportSay")}</span><button className={btnPrimary}>{u("plImportGo")}</button></div>
        </form>}
      </Card></div>}
      {s.ratings.length > 0 && <Card title={u("partnerRatings")}>
        <Table head={["POTH", u("rate_quality"), u("rate_onTime"), u("rate_price"), u("rate_cooperation"), u("partnerScore"), t("note"), u("executor")]}>
          {s.ratings.map((r) => <tr key={r.id}><td className="font-mono">{r.purchaseOrder?.no ?? ""}</td><td>{r.quality}</td><td>{r.onTime}</td><td>{r.price}</td><td>{r.cooperation}</td><td className="font-semibold">{ratingScore(r)}</td><td>{r.note ?? ""}</td><td>{r.by.name}</td></tr>)}
        </Table>
      </Card>}
      <Card title={<span id="inquiries">PRTH · {inquiries.filter((q) => q.status === "OPEN" || q.status === "COMPARED").length} {u("supInqOpen")}</span>}>
        {inquiries.length ? <Table head={["PRTH", t("type"), t("status"), "QTTH", u("supInqQuote"), t("date")]}>
          {inquiries.map((q) => <tr key={q.id} data-inquiry={q.no}><td><Link href={`/purchasing/inquiries/${q.no}`} className="font-mono text-blue hover:underline">{q.no}</Link></td><td>{q.kind === "SUBCONTRACT" ? u("partnerRepair") : u("kindParts")}</td><td><Tag hot={q.status === "OPEN"}>{tInq(q.status)}</Tag></td><td>{q.serviceOrder ? <Link href={q.kind === "SUBCONTRACT" ? `/service-orders/${q.serviceOrder.no}/partner` : `/service-orders/${q.serviceOrder.no}`} className="font-mono text-blue hover:underline">{q.serviceOrder.no}</Link> : "—"}</td><td className="text-right">{q.quotes[0] ? <>{can.cost(me) ? `${q.quotes[0].currency} ${Number(q.quotes[0].subtotal).toFixed(2)}` : u("supInqQuoted")}{q.quotes[0].selected ? " ✓" : ""}</> : <span className="text-navy/60">{u("supInqNoQuote")}</span>}</td><td>{localIso(q.createdAt)!.slice(0, 10)}</td></tr>)}
        </Table> : <p className="text-sm text-navy/60">{u("supInqNone")}</p>}
      </Card>
      <Card title="POTH">
        <Table head={["POTH", t("type"), t("status"), "QTTH", t("amount"), t("date")]}>
          {s.orders.map((o) => <tr key={o.id}><td><Link href={`/purchasing/orders/${o.no}`} className="font-mono text-blue hover:underline">{o.no}</Link>{o.version > 1 ? ` v${o.version}` : ""}</td><td>{o.kind === "SUBCONTRACT" ? u("partnerRepair") : u("kindParts")}</td><td>{tPo(o.status)}</td><td>{o.serviceOrder ? <Link href={o.kind === "SUBCONTRACT" ? `/service-orders/${o.serviceOrder.no}/partner` : `/service-orders/${o.serviceOrder.no}`} className="font-mono text-blue hover:underline">{o.serviceOrder.no}</Link> : "—"}</td><td className="text-right">{o.currency} {Number(o.total).toFixed(2)}</td><td>{localIso(o.orderedAt)!.slice(0, 10)}</td></tr>)}
        </Table>
      </Card>
      {s.invoices.length > 0 && <Card title={u("supplierInvoices")}>
        <Table head={[u("supplierInvoiceNo"), "POTH", t("date"), u("dueDate"), u("payableAmount"), t("status")]}>
          {s.invoices.map((i) => <tr key={i.id}><td className="font-mono">{i.invoiceNo}</td><td className="font-mono">{i.purchaseOrder.no}</td><td>{localIso(i.invoiceDate)!.slice(0, 10)}</td><td>{localIso(i.dueDate)!.slice(0, 10)}</td><td className="text-right">{i.currency} {Number(i.payable).toFixed(2)}</td><td><Tag hot={i.status === "OPEN"}>{u(`payable_${i.status}`)}</Tag>{i.paymentNo ? <span className="ml-1 font-mono text-xs">{i.paymentNo}</span> : null}</td></tr>)}
        </Table>
      </Card>}
    </div>
  );
}
