import { LocationPicker } from "@/components/LocationPicker";
import { Icon } from "@/components/Icon";
import { inquiryPapers } from "@/server/er-refs";
import { can, hasRole } from "@/lib/caps";
import { fileSeg, shortName } from "@/lib/report-name";
import { redirect } from "next/navigation";
import { orderScope, ownCustomers } from "@/server/scope";
import { localIso } from "@/lib/dates";
import Link from "next/link";
import { LegacyDocs } from "@/components/LegacyDocs";
import { notFound } from "next/navigation";
import { completeCustomer } from "@/server/company-lookup";
import { isThaiTaxId } from "@/server/dbd";
import { getLocale, getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { currentEmployee, grantReveal, revealActive } from "@/server/auth";
import { addContact, addCustomerFiles, addPlant, authorizeReveal, moveCustomerFile, updateContact, updateCustomer } from "@/server/crm";
import { originText } from "@/lib/origin";
import { OriginFields } from "@/components/OriginFields";
import { FileSlots } from "@/components/FileSlots";
import { mediaOf } from "@/lib/media";
import { setPortalEntry } from "@/server/portal";
import { requestFrom } from "@/lib/portal";
import { sameSupplier } from "@/lib/supplier";
import { PortalAccountButton } from "@/components/PortalAccountButton";
import { issueMonthlyStatement } from "@/server/to";
import { guarded } from "@/lib/action-result";
import { maskEmail, maskLogin, maskName, maskPhone } from "@/lib/mask";
import { Flash } from "@/components/Flash";
import { CustomerFlowCard } from "@/components/CustomerFlowCard";
import { More } from "@/components/More";
import { businessClosureOn } from "@/lib/closure";
import { AssetStatusBadge, OrderStatusBadge } from "@/components/StatusBadge";
import { Card, Field, Grid, PageHeader, Table, Tag, Value, btnGhost, inputCls, btnBlue } from "@/components/ui";

export const dynamic = "force-dynamic";

/** Customer page: company, plants, contacts (masked unless re-authorised), files, assets, orders. */
/** Server actions of this page: the person must be allowed to change this customer (MD, or the Sales person who has it). */
async function mayChange(code: string) {
  const me = await currentEmployee();
  if (!can.customers(me) || !(await prisma.customer.count({ where: { AND: [{ code }, await ownCustomers(me)] } }))) throw new Error("NO_PERMISSION"); // master data is changed by who looks after the customer
  return me;
}

export default async function CustomerDetail({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<{ ok?: string; error?: string }> }) {
  const { code } = await params;
  const { ok, error } = await searchParams;
  const me0 = await currentEmployee();
  const mayMoney = can.customerMoney(me0), mayEdit0 = can.customers(me0); // 工程师、主管: name, plants, site contacts, machines, their own orders — no tax id, terms, receivables
  const oScope = await orderScope(me0);
  const maySetLoc = hasRole(me0, "MD", "SALES");
  async function setLoc(f: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); const { setLocation } = await import("@/server/customer-map"); const kind = String(f.get("kind")) === "PLANT" ? "PLANT" : "CUSTOMER";
      // the plant or the customer must be this page's own
      const id = String(f.get("id")); const mine = kind === "PLANT" ? await prisma.plant.count({ where: { id, customer: { code } } }) : await prisma.customer.count({ where: { id, code } }); if (!mine) throw new Error("NO_PERMISSION");
      await setLocation({ actorCode: me.code, kind, id, link: String(f.get("link") ?? "") }); return { ok: code, to: `/customers/${code}#location` }; }, `/customers/${code}`);
  }
  const c = await prisma.customer.findUnique({ where: { code }, include: { plants: true, contacts: { include: { plant: true } }, assets: { include: { model: true, plant: true }, orderBy: { code: "asc" }, take: 100 }, _count: { select: { assets: true } }, serviceOrders: { where: oScope, orderBy: { reportedAt: "desc" }, take: 20 }, entity: true } });
  const byPlant = c ? (await prisma.asset.groupBy({ by: ["plantId"], where: { customerId: c.id }, _count: { _all: true } })).map((g) => ({ name: c.plants.find((p) => p.id === g.plantId)?.name ?? "—", n: g._count._all })).sort((a, b) => b.n - a.n) : [];
  if (!c) notFound();
  // 朱总 2026-12-02: the public details (name, tax number, address) are for every colleague; the customer's own business
  // with us — people, terms, papers, machines — only for who works with this customer (MD, finance, its Sales, the engineers of its orders)
  const mine = (await prisma.customer.count({ where: { AND: [{ id: c.id }, await ownCustomers(me0)] } })) > 0;
  const full = mayMoney && mine, mayEdit = mayEdit0 && mine;
  const termAsk = c.termAsk as { byName: string; from: number; days: number; reason: string } | null;
  // 朱总 2026-12-02: a company may be customer and supplier at once — the two files point at each other (same tax number, else the same name)
  const asSupplier = (c.taxId ? await prisma.supplier.findUnique({ where: { taxId: c.taxId }, select: { code: true, name: true } }) : null) ?? (await prisma.supplier.findMany({ select: { code: true, name: true, nameLocal: true } })).find((x) => sameSupplier(c.name, x.name) || sameSupplier(c.nameLocal, x.nameLocal) || sameSupplier(c.nameLocal, x.name)) ?? null;
  const [t, u, locale] = await Promise.all([getTranslations("common"), getTranslations("ui"), getLocale()]);
  const originLabels = { country: u("originCountry"), province: u("originProvince"), city: u("originCity"), district: u("originDistrict") };
  // 客户归属 (朱总 2026-12-20): one 碳基 person and one 硅基 KAM per customer
  const [salesPeople, bots] = hasRole(me0, "MD") ? await Promise.all([
    prisma.employee.findMany({ where: { active: true, kind: "CARBON", OR: [{ role: { in: ["SALES", "MD"] } }, { extraRoles: { has: "SALES" } }] }, select: { id: true, code: true, name: true }, orderBy: { name: "asc" } }),
    prisma.employee.findMany({ where: { active: true, kind: "SILICON" }, select: { id: true, code: true, name: true, role: true }, orderBy: { code: "asc" } }),
  ]) : [[], []];
  const open = await revealActive(code);
  const show = <T,>(v: T, mask: (x: T) => string) => (open ? v : mask(v));

  async function reveal(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee();
      await authorizeReveal(me.code, String(f.get("password") ?? ""), code);
      await grantReveal(me.code, code);
      return "revealed";
    }, `/customers/${code}`);
  }
  async function plant(f: FormData) {
    "use server";
    await guarded(async () => { await mayChange(code); await addPlant(code, { code: String(f.get("code")), name: String(f.get("name")), address: String(f.get("address") || "") || undefined, accessNotes: String(f.get("access") || "") || undefined }); }, `/customers/${code}`);
  }
  async function setTerms(f: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); const { setCustomerTerms } = await import("@/server/crm"); await setCustomerTerms({ actorCode: me.code, code, paymentTermDays: Number(f.get("days")), monthlyStatement: f.get("monthly") === "on" }); }, `/customers/${code}`);
  }
  async function askTerm(f: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); const { askCustomerTerm } = await import("@/server/crm"); await askCustomerTerm({ actorCode: me.code, code, days: Number(f.get("days")), reason: String(f.get("reason") ?? "") }); return "termAsked"; }, `/customers/${code}`);
  }
  async function decideTerm(f: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); const { decideCustomerTerm } = await import("@/server/crm"); const r = await decideCustomerTerm({ actorCode: me.code, code, approve: f.get("go") === "yes" }); return r.state === "APPROVED" ? "termApproved" : "termRefused"; }, `/customers/${code}`);
  }
  async function portalEntry(f: FormData) {
    "use server";
    const s = (k: string) => String(f.get(k) ?? "").trim() || undefined;
    await guarded(async () => { const me = await currentEmployee(); await setPortalEntry({ customerCode: code, actorCode: me.code, slug: s("slug"), prefix: s("prefix"), withCode: s("withCode"), poPrefixes: (s("poPrefixes") ?? "").split(/[,，\s]+/) }); }, `/customers/${code}#portal`);
  }
  async function contact(f: FormData) {
    "use server";
    const s = (k: string) => String(f.get(k) ?? "").trim() || undefined;
    await guarded(async () => { await mayChange(code); await addContact(code, { name: s("name") ?? "", title: s("title"), plantCode: s("plant"), phone: s("phone"), lineId: s("line"), email: s("email"), birthday: s("birthday"), portalLogin: s("login"), portalPassword: s("pw"), originCountry: s("oc"), originProvince: s("op"), originCity: s("ocity"), originDistrict: s("od") }); }, `/customers/${code}`);
  }
  // 改联系人资料 (朱总 2027-01-01): every box is sent, so an emptied box clears its value; the 籍贯 keeps country and province
  async function editContact(id: string, f: FormData) {
    "use server";
    const v = (k: string) => String(f.get(k) ?? "");
    await guarded(async () => { await mayChange(code); const me = await currentEmployee(); await updateContact({ actorCode: me.code, customerCode: code, contactId: id, name: v("name"), title: v("title"), plantCode: v("plant"), phone: v("phone"), lineId: v("line"), email: v("email"), birthday: v("birthday"), originCountry: v("oc"), originProvince: v("op"), originCity: v("ocity"), originDistrict: v("od") }); return "contactSaved"; }, `/customers/${code}`);
  }
  // 英文简称 (朱总 2026-11-29): the middle part of every download's file name
  async function addPaper(f: FormData) {
    "use server";
    await guarded(async () => { const me = await mayChange(code); await addCustomerFiles({ code, actorCode: me.code, kind: String(f.get("kind") ?? ""), files: mediaOf(f.get("files")) }); }, `/customers/${code}`);
  }
  async function movePaper(f: FormData) {
    "use server";
    await guarded(async () => { const me = await mayChange(code); await moveCustomerFile({ code, actorCode: me.code, url: String(f.get("url") ?? ""), kind: String(f.get("kind") ?? "") }); }, `/customers/${code}`);
  }
  // 朱总 2026-12-23 "客户要求在公司名称后面加上 Head office，税票后面加上 0000 — 请你开启对销售和MD的CTH的编辑权限": the company's
  // own words were shown and could not be typed. The MD and Sales (of this customer) correct them here; the service
  // (updateCustomer) checks the tax number, the branch and that no other customer holds the same pair, and audits what
  // it was before. A branch typed short (0000, 1) is filled to its five digits.
  async function saveCompany(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await mayChange(code);
      const v = (k: string) => String(f.get(k) ?? "").trim();
      const branch = v("branchCode").replace(/\s/g, "");
      const typed = { name: v("name"), nameLocal: v("nameLocal"), taxId: v("taxId").replace(/[\s-]/g, ""), branchCode: /^\d{1,5}$/.test(branch) ? branch.padStart(5, "0") : branch,
        addressLocal: v("addressLocal"), addressEn: v("addressEn"), billingAddress: v("billingAddress"), phone: v("phone") };
      // only what the person changed is sent: a word left as it stood is not checked again (an old tax number that
      // would not pass today's check must not stop the address from being corrected)
      const now = await prisma.customer.findUniqueOrThrow({ where: { code }, select: { name: true, nameLocal: true, taxId: true, branchCode: true, addressLocal: true, addressEn: true, billingAddress: true, phone: true } });
      const changed = Object.fromEntries(Object.entries(typed).filter(([k, val]) => val !== ((now as Record<string, string | null>)[k] ?? "")));
      if (Object.keys(changed).length) await updateCustomer({ actorCode: me.code, code, ...changed });
      return "saved";
    }, `/customers/${code}`);
  }
  async function setShort(f: FormData) {
    "use server";
    await guarded(async () => {
      await mayChange(code);
      const me = await currentEmployee();
      const v = fileSeg(String(f.get("shortName") ?? ""), 24);
      if (v && /[^\x20-\x7E]/.test(v)) throw new Error("SHORT_NAME_ENGLISH");
      await prisma.customer.update({ where: { code }, data: { shortName: v || null } });
      await prisma.auditLog.create({ data: { actorId: me.id, action: "CUSTOMER_SHORT_NAME", target: code, detail: { shortName: v || null } } });
      return "saved";
    }, `/customers/${code}`);
  }
  /** 签收即验收是默认 (朱总 2026-12-18): the MD marks a customer that asks for an acceptance of its own — the signed sheet is required again */
  async function setSeparateAcceptance(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee();
      if (!hasRole(me, "MD")) throw new Error("MD_ONLY");
      const on = f.get("on") === "on";
      await prisma.customer.update({ where: { code }, data: { separateAcceptance: on } });
      await prisma.auditLog.create({ data: { actorId: me.id, action: "CUSTOMER_SEPARATE_ACCEPTANCE", target: code, detail: { on } } });
      return "saved";
    }, `/customers/${code}`);
  }
  /** 带票交付 (朱总 2026-12-15): the MD marks a customer whose invoice goes with the goods — its orders may be invoiced before acceptance */
  async function setWithDelivery(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee();
      if (!hasRole(me, "MD")) throw new Error("MD_ONLY");
      const on = f.get("on") === "on";
      await prisma.customer.update({ where: { code }, data: { invoiceWithDelivery: on } });
      await prisma.auditLog.create({ data: { actorId: me.id, action: "CUSTOMER_INVOICE_WITH_DELIVERY", target: code, detail: { on } } });
      return "saved";
    }, `/customers/${code}`);
  }
  async function setSales(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee();
      if (!hasRole(me, "MD")) throw new Error("MD_ONLY");
      const to = String(f.get("salesId") ?? ""), bot = String(f.get("siliconId") ?? "");
      const aliases = [...new Set(String(f.get("aliases") ?? "").split(/[,，、;；\n]+/).map((x) => x.trim()).filter(Boolean))].slice(0, 12);
      if (bot && !(await prisma.employee.findFirst({ where: { id: bot, kind: "SILICON", active: true } }))) throw new Error("NO_PERMISSION");
      await prisma.customer.update({ where: { code }, data: { salesId: to || null, siliconId: bot || null, aliases } });
      await prisma.auditLog.create({ data: { actorId: me.id, action: "CUSTOMER_SALES", target: code, detail: { salesId: to || null, siliconId: bot || null, aliases } } });
      return "saved";
    }, `/customers/${code}`);
  }
  async function complete() {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee();
      const r = await completeCustomer(code, me.id);
      return r.filled.length ? `completed:${r.filled.length}` : "completedNone";
    }, `/customers/${code}`);
  }
  async function statement() {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); const bl = await issueMonthlyStatement(code, localIso(new Date())!.slice(2, 7).replace("-", ""), me.code); return `${bl.no} · ${bl.currency} ${Number(bl.total).toFixed(2)}`; }, `/customers/${code}`);
  }
  const files = (c.files as { name: string; url: string; kind: string }[] | null) ?? [];
  // Historical inquiry files (decision 2026-11-08): every INQUIRY attachment on this customer's orders, newest first.
  const orderFiles = !full ? [] : (await prisma.serviceOrder.findMany({ where: { customerId: c.id }, select: { no: true, reportedAt: true, attachments: true }, orderBy: { reportedAt: "desc" } }))
    .flatMap((o) => (((o.attachments as { name: string; url: string; kind: string }[] | null) ?? []).filter((a) => a.kind === "INQUIRY").map((a) => ({ ...a, orderNo: o.no as string | null, erNo: null as string | null, by: undefined as string | undefined, at: o.reportedAt }))));
  // 流程简化 第 1 步 (朱总 2026-12-19): papers filed with a receiving note are the customer's inquiry files too — with or without an order yet
  const erEvents = !full ? [] : await prisma.assetEvent.findMany({ where: { type: "RECEIVED_WORKSHOP", sourceDocNo: { not: null }, asset: { customerId: c.id } }, orderBy: { occurredAt: "desc" }, take: 2000, select: { sourceDocNo: true, attachments: true, occurredAt: true, serviceOrder: { select: { no: true } } } });
  const erFiles = inquiryPapers(erEvents).map((f) => { const e = erEvents.find((x) => x.sourceDocNo === f.erNo); return { name: f.name, url: f.url, kind: f.kind, orderNo: e?.serviceOrder?.no ?? null, erNo: f.erNo as string | null, by: f.by, at: f.at ? new Date(f.at) : e?.occurredAt ?? new Date() }; });
  const inquiryFiles = [...orderFiles, ...erFiles.filter((f) => !orderFiles.some((o) => o.url === f.url))].sort((a, b) => b.at.getTime() - a.at.getTime());
  // 门户来的单子也要在客户页面上 (朱总 2026-12-29: "从客户的 portal 上传了一个订单发给了 DCiT，但是在客户的页面里看不到这个 PO"):
  // what this company — or a company whose papers come through its accounts — sent through the portal: repairs and papers
  // (订单、询价、清单), each with where it stands; a draft the person has not sent yet is not ours to show
  const kinIds = mine ? (await prisma.customer.findMany({ where: { portalWithId: c.id }, select: { id: true } })).map((x) => x.id) : [];
  const portalReqs = !mine ? [] : await prisma.portalRequest.findMany({ where: { customerId: { in: [c.id, ...kinIds] }, status: { not: "DRAFT" } }, orderBy: { at: "desc" }, take: 60,
    select: { id: true, at: true, kind: true, topic: true, refNo: true, status: true, orderNo: true, byStaff: true, machines: true, files: true, customerId: true, customer: { select: { code: true, shortName: true, name: true } }, contact: { select: { name: true } } } });
  const mayDeskOpen = hasRole(me0, "MD", "SALES", "ENGINEER");
  const statements = c.monthlyStatement && can.invoiceStatus(me0) ? await prisma.monthlyStatement.findMany({ where: { customerId: c.id }, orderBy: { issuedAt: "desc" }, take: 12, include: { _count: { select: { invoices: true } } } }) : [];
  const errorCode = error === "WRONG_PASSWORD" ? u("wrongPassword") : error;
  // 长期客户门户 (朱总 2026-12-02): the MD sets the door; the MD and the customer's own sales person open accounts
  const mayPortal = me0.role === "MD" || c.salesId === me0.id;
  const portalKin = mayPortal ? await prisma.customer.findMany({ where: { OR: [{ portalWithId: c.id }, ...(c.portalWithId ? [{ id: c.portalWithId }] : [])] }, select: { id: true, code: true, name: true, portalSlug: true } }) : [];
  const portalHead = portalKin.find((x) => x.id === c.portalWithId);
  const accountLabels = { open: u("portalOpen"), again: u("portalAgain"), close: u("portalClose"), linkFor: u.raw("portalLinkFor") as string, copy: u("portalCopy"), copied: u("portalCopied"), note: u("portalLinkNote"), sure: u("portalCloseSure") };
  return (
    <div className="space-y-4">
      <PageHeader back={{ href: "/customers", label: u("backToCustomers") }} title={<><span className="font-mono">{c.code}</span> <span className="text-lg font-semibold">{c.name}</span></>} badge={c.dbdStatus || c.invoiceWithDelivery ? <>{c.dbdStatus ? <Tag>DBD · {c.dbdStatus}</Tag> : null}{c.invoiceWithDelivery ? <Tag hot>{u("withDelivery")}</Tag> : null}</> : undefined}
        actions={!mayEdit ? undefined : <>{c.taxId && isThaiTaxId(c.taxId) && (!c.addressLocal || !c.addressEn || !c.billingAddress || !c.phone || !c.nameLocal) && <form action={complete}><button className={btnGhost}><Icon name="search" /> {u("completeByTaxId")}</button></form>}{c.monthlyStatement && businessClosureOn() && <form action={statement}><button className={btnGhost}>{t("blthThisMonth")}</button></form>}<Link href={`/assets/new?customerId=${c.id}`} className={btnGhost}>＋ {u("newAsset")}</Link></>}
        newHref={`/service-orders/new?customer=${c.code}`} newLabel={u("newServiceOrder")} />
      <Flash ok={ok === "revealed" ? u("revealedFor5") : ok?.startsWith("completed:") ? u("completedN", { n: ok.split(":")[1] }) : ok === "completedNone" ? u("completedNone") : ok} error={errorCode} />
      {hasRole(me0, "MD") ? <Card title={u("customerSales")}>
        <form action={setSales} className="flex flex-wrap items-end gap-3 text-sm">
          <label className="block"><span className="mb-1 block text-xs text-navy/70">{u("ownCarbon")}</span><select name="salesId" defaultValue={c.salesId ?? ""} className={`${inputCls} w-56`}><option value="">{u("customerSalesNone")}</option>{salesPeople.map((p) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}</select></label>
          <label className="block"><span className="mb-1 block text-xs text-navy/70">{u("ownSilicon")}</span><select name="siliconId" defaultValue={c.siliconId ?? ""} className={`${inputCls} w-56`}><option value="">—</option>{bots.map((p) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}</select></label>
          <label className="block"><span className="mb-1 block text-xs text-navy/70">{u("ownAliases")}</span><input name="aliases" defaultValue={c.aliases.join("、")} placeholder={u("ownAliasesHint")} className={`${inputCls} w-56`} /></label>
          <button className={btnBlue}>{t("save")}</button><span className="text-xs text-navy/70">{u("customerSalesHint")}</span>
        </form>
        <form action={setWithDelivery} data-nodraft className="mt-3 flex flex-wrap items-center gap-3 border-t border-hair pt-3 text-sm">
          <label className="flex items-center gap-2 font-semibold text-navy"><input type="checkbox" name="on" defaultChecked={c.invoiceWithDelivery} className="h-4 w-4" />{u("withDelivery")}</label>
          <button className={btnBlue}>{t("save")}</button><span className="text-xs text-navy/70">{u("withDeliveryHint")}</span>
        </form>
        <form action={setSeparateAcceptance} data-nodraft className="mt-3 flex flex-wrap items-center gap-3 border-t border-hair pt-3 text-sm">
          <label className="flex items-center gap-2 font-semibold text-navy"><input type="checkbox" name="on" defaultChecked={c.separateAcceptance} className="h-4 w-4" />{u("separateAcceptance")}</label>
          <button className={btnBlue}>{t("save")}</button><span className="text-xs text-navy/70">{u("separateAcceptanceHint")}</span>
        </form>
      </Card> : null}
      <CustomerFlowCard customerId={c.id} code={c.code} md={hasRole(me0, "MD")} />
      <Card title={u("company")}>
        <Grid>
          {mayEdit ? <>
            <Field label={u("nameTh")}><input form="company-form" name="nameLocal" defaultValue={c.nameLocal ?? ""} className={inputCls} /></Field>
            <Field label={u("nameEnLabel")} required><input form="company-form" name="name" required defaultValue={c.name} className={inputCls} /></Field>
            <Field label={`${t("taxId")} · ${t("branch")}`}><div className="flex gap-2"><div className="min-w-0 flex-1"><input form="company-form" name="taxId" defaultValue={c.taxId ?? ""} inputMode="numeric" className={`${inputCls} font-mono`} /></div><div className="w-24 shrink-0"><input form="company-form" name="branchCode" defaultValue={c.branchCode ?? ""} inputMode="numeric" maxLength={5} placeholder="00000" className={`${inputCls} font-mono`} /></div></div><span className="mt-1 block text-xs text-navy/60">{u("branchHint")}</span></Field>
            <Field label={u("addressTh")}><input form="company-form" name="addressLocal" defaultValue={c.addressLocal ?? ""} className={inputCls} /></Field>
            <Field label={u("addressEnLabel")}><input form="company-form" name="addressEn" defaultValue={c.addressEn ?? ""} className={inputCls} /></Field>
            <Field label={u("billingAddress")}><input form="company-form" name="billingAddress" defaultValue={c.billingAddress ?? ""} className={inputCls} /></Field>
          </> : <>
          <Field label={u("nameTh")}><Value>{c.nameLocal ?? "—"}</Value></Field>
          <Field label={u("nameEnLabel")}><Value>{c.name}</Value></Field>
          {<Field label={`${t("taxId")} · ${t("branch")}`}><Value><span className="font-mono">{c.taxId ?? "—"}</span> · {c.branchCode ?? "—"}</Value></Field>}
          <Field label={u("addressTh")}><Value>{c.addressLocal ?? "—"}</Value></Field>
          <Field label={u("addressEnLabel")}><Value>{c.addressEn ?? "—"}</Value></Field>
          {<Field label={u("billingAddress")}><Value>{c.billingAddress ?? "—"}</Value></Field>}
          </>}
          {full && <Field label={t("termDays")}>{hasRole(me0, "MD", "FINANCE")
            ? <form action={setTerms} data-nodraft data-terms className="flex flex-wrap items-center gap-2"><input name="days" type="number" min={0} max={365} step={1} required defaultValue={c.paymentTermDays} className={`${inputCls} w-24`} /><span className="text-sm text-navy/70">{c.defaultCurrency}</span><label className="flex items-center gap-1.5 text-sm text-navy"><input type="checkbox" name="monthly" defaultChecked={c.monthlyStatement} className="h-4 w-4" />{u("monthlyCustomer")}</label><button className={btnGhost}>{t("save")}</button><span className="basis-full text-xs text-navy/60">{u("termsHint")}</span></form>
            : <Value>{c.paymentTermDays} · {c.defaultCurrency}{c.monthlyStatement ? ` · ${u("monthlyCustomer")}` : ""}</Value>}</Field>}
          {/* 账期申请 (2026-12-30, ruling E): a salesperson (a person) asks, the MD decides */}
          {full && termAsk && <div data-term-ask className="rounded-lg border border-alarm/50 bg-white px-3 py-2 text-sm sm:col-span-2">
            <p>{u("termAskWaiting", { who: termAsk.byName, from: termAsk.from, days: termAsk.days, reason: termAsk.reason })}</p>
            {hasRole(me0, "MD") && <form action={decideTerm} data-nodraft className="mt-2 flex gap-2"><button name="go" value="yes" data-term-approve className={btnBlue}>{u("termAskApprove")}</button><button name="go" value="no" className={btnGhost}>{u("termAskRefuse")}</button></form>}
          </div>}
          {full && !termAsk && hasRole(me0, "SALES") && !hasRole(me0, "MD", "FINANCE") && me0.kind === "CARBON" && <div className="sm:col-span-2"><More label={u("termAskTitle")}>
            <form action={askTerm} data-nodraft data-term-ask-form className="flex flex-wrap items-end gap-2">
              <Field label={t("termDays")}><input name="days" type="number" min={0} max={365} step={1} required className={`${inputCls} w-24`} /></Field>
              <div className="min-w-0 flex-1"><Field label={u("termAskReason")}><input name="reason" required className={inputCls} /></Field></div>
              <button className={btnGhost}>{u("termAskGo")}</button>
            </form>
          </More></div>}
          <Field label={u("legalEntity")}><Value>{c.entity.code}</Value></Field>
          <Field label={t("phone")}>{mayEdit ? <input form="company-form" name="phone" defaultValue={c.phone ?? ""} inputMode="tel" className={inputCls} /> : <Value>{c.phone ?? "—"}</Value>}</Field>
          <Field label={u("shortNameLabel")}>{mayEdit ? <form action={setShort} data-nodraft className="flex gap-2"><input name="shortName" defaultValue={c.shortName ?? ""} placeholder={shortName(c.name) || c.code} maxLength={24} className={`${inputCls} font-mono`} /><button className={btnGhost}>{t("save")}</button></form> : <Value><span className="font-mono">{c.shortName || shortName(c.name) || c.code}</span></Value>}<span className="mt-1 block text-xs text-navy/60">{u("shortNameHint", { example: `QTTH…_${c.shortName || shortName(c.name) || c.code}_G120C.pdf` })}</span></Field>
        </Grid>
        {mayEdit && <form id="company-form" action={saveCompany} data-nodraft data-company className="mt-3 flex flex-wrap items-center gap-3 border-t border-hair pt-3"><button className={btnBlue}>{u("saveCompany")}</button><span className="text-xs text-navy/60">{u("saveCompanyHint")}</span></form>}
      </Card>
      {/* 客户的三份文件 (朱总 2026-12-03): 公司注册证明、ภ.พ.20、银行存折首页 — each in its own place on the customer's first page */}
      {full && <FileSlots title={`${u("customerPapers")} · ${files.length}`} prefix="customer" files={files}
        slots={[{ kind: "DBD", label: u("paperDBD"), hint: u("paperDBDHint") }, { kind: "PP20", label: u("paperPP20"), hint: u("paperPP20Hint") }, { kind: "BANK_BOOK", label: u("paperBank"), hint: u("paperBankHint") }]}
        other={{ kind: "OTHER", label: u("paperOther") }} add={mayEdit ? addPaper : undefined} move={mayEdit ? movePaper : undefined}
        labels={{ missing: u("slotMissing"), addTo: u("paperAddTo"), save: u("paperSave"), moveTo: u("slotMoveTo"), move: u("slotMove"), pick: u("slotPick") }} />}
      {/* 位置 (开发说明 §13.6): where the customer and each plant is on the map — a pasted map link, typed coordinates, or a tap on the small map */}
      <div id="location"><Card title={u("cmLocTitle")}>
        <ul className="space-y-3 text-sm">{[{ kind: "CUSTOMER" as const, id: c.id, name: u("cmLocCompany"), lat: c.lat, lng: c.lng, conf: c.locationConfidence, src: c.locationSource }, ...c.plants.map((p) => ({ kind: "PLANT" as const, id: p.id, name: `${p.code} · ${p.name}`, lat: p.lat, lng: p.lng, conf: p.locationConfidence, src: p.locationSource }))].map((x) => (
          <li key={x.id} className="rounded-lg border border-hair p-2.5" data-loc={x.kind}>
            <div className="flex flex-wrap items-baseline gap-2"><b>{x.name}</b>{x.lat != null && x.lng != null ? <><a href={`https://www.google.com/maps?q=${x.lat},${x.lng}`} target="_blank" rel="noreferrer" className="font-mono text-xs text-blue hover:underline">{x.lat}, {x.lng}</a><Tag>{u(`cmConf_${x.conf ?? "MEDIUM"}`)}</Tag>{x.src ? <span className="text-xs text-navy/60">{x.src}</span> : null}</> : <span className="text-navy/60">{u(x.conf === "NONE" ? "cmConf_NONE" : "cmLocNone")}</span>}</div>
            {maySetLoc && <form action={setLoc} className="mt-2 flex flex-wrap items-start gap-2"><input type="hidden" name="kind" value={x.kind} /><input type="hidden" name="id" value={x.id} /><LocationPicker lat={x.lat} lng={x.lng} labels={{ ph: u("cmLocPh"), onMap: u("cmLocOnMap"), tap: u("cmLocTap") }} /><button className={btnGhost}>{t("save")}</button></form>}
          </li>))}</ul>
        <p className="mt-2 text-xs text-navy/65">{u("cmLocSay")}</p>
      </Card></div>
      <Card title={u("plants")}>
        <Table head={[u("plantCode"), u("plantName"), t("address"), u("accessNotes")]}>
          {c.plants.map((p) => <tr key={p.id}><td className="font-mono">{p.code}</td><td>{p.name}</td><td>{p.address ?? ""}</td><td>{p.accessNotes ?? ""}</td></tr>)}
        </Table>
        <form action={plant} className="grid grid-cols-2 gap-2 md:grid-cols-[100px_1fr_2fr_2fr_auto]"><input name="code" required placeholder={u("plantCode")} className={inputCls} /><input name="name" required placeholder={u("plantName")} className={inputCls} /><input name="address" placeholder={t("address")} className={inputCls} /><input name="access" placeholder={u("accessNotes")} className={inputCls} /><button className={btnGhost}>＋ {u("addPlant")}</button></form>
      </Card>
      {asSupplier && can.purchasing(me0) ? <p className="rounded-lg border border-hair bg-white px-4 py-3 text-sm">{u("alsoSupplier")} <Link href={`/suppliers/${asSupplier.code}`} className="ml-1 font-mono text-blue hover:underline">{asSupplier.code}</Link> <span className="text-navy/75">{asSupplier.name}</span></p>
        : !asSupplier && can.purchase(me0) ? <p className="text-sm"><Link href={`/suppliers/new?from=${c.code}`} className="text-blue hover:underline">{u("fileAsSupplier")} →</Link></p> : null}
      {!mine && <p className="rounded-lg border border-hair bg-white px-4 py-3 text-sm text-navy/75">{u("customerPublicOnly")}</p>}
      {mine && <Card title={u("contacts")}>
        <div className="flex flex-wrap items-center gap-2">
          <Tag>{open ? u("revealed") : <><Icon name="lock" /> {u("masked")}</>}</Tag>
          {!open && <form action={reveal} className="flex items-center gap-2"><input name="password" type="password" autoComplete="current-password" required placeholder={u("reenterPassword")} className={`${inputCls} w-48`} /><button className={`${btnGhost} whitespace-nowrap`}>{u("showFull")}</button></form>}
        </div>
        <Table head={[u("personName"), u("jobTitle"), t("plant"), u("nativePlace"), u("phoneLine"), t("email"), u("portalLogin")]}>
          {c.contacts.map((k) => <tr key={k.id}><td>{show(k.name, maskName)}</td><td>{k.title ?? ""}</td><td>{k.plant?.code ?? ""}</td><td data-origin>{originText(k, locale) || <span className="text-navy/55">{u("originMissing")}</span>}</td><td>{show(k.phone, maskPhone)}{k.lineId ? ` · ${show(k.lineId, maskLogin)}` : ""}</td><td>{show(k.email, maskEmail)}</td><td><div className="flex flex-wrap items-start gap-2">{k.portalLogin ? <span className="font-mono">{k.portalLogin}</span> : null}{k.portalLogin && !k.portalPasswordHash ? <Tag>{k.portalInviteUntil && k.portalInviteUntil > new Date() ? u("portalWaiting") : u("portalClosed")}</Tag> : null}{mayPortal ? <PortalAccountButton contactId={k.id} login={k.portalLogin} live={!!k.portalPasswordHash || !!k.portalInviteHash} labels={accountLabels} /> : !k.portalLogin ? "—" : null}</div></td></tr>)}
        </Table>
        {/* every box under its own label: the list's header above belongs to the list, not to these boxes */}
        <form action={contact} className="rounded-lg border border-hair bg-[#F8FAFC] p-3">
          <p className="mb-2 text-sm font-semibold text-navy">＋ {u("addContact")}</p>
          <div className="grid grid-cols-2 gap-x-3 gap-y-2 md:grid-cols-4">
            <Field label={u("personName")} required><input name="name" required className={inputCls} /></Field>
            <Field label={u("jobTitle")}><input name="title" className={inputCls} /></Field>
            <Field label={t("plant")}><select name="plant" className={inputCls}><option value="">—</option>{c.plants.map((p) => <option key={p.id} value={p.code}>{p.code} {p.name}</option>)}</select></Field>
            <Field label={t("phone")}><input name="phone" inputMode="tel" className={inputCls} /></Field>
            <Field label="LINE"><input name="line" className={inputCls} /></Field>
            <Field label={t("email")}><input name="email" type="email" className={inputCls} /></Field>
            <Field label={u("birthdayMmDd")}><input name="birthday" placeholder="11-25" className={inputCls} /></Field>
            <OriginFields locale={locale} labels={originLabels} prefix="" />
          </div>
          <div className="mt-3"><button className={btnGhost}>{u("addContact")}</button></div>
        </form>
        {/* 改联系人资料 (2027-01-01): one fold per person, the boxes filled with what is on file — only once the full details are shown (a masked value must not be saved back) */}
        {mayEdit && c.contacts.length > 0 && <More label={u("contactEdit")} className="mt-3">
          {!open ? <p className="text-sm text-navy/75">{u("contactEditReveal")}</p> : <div className="space-y-2">{c.contacts.map((k) => (
            <details key={k.id} data-contact-edit className="rounded-lg border border-hair px-3 py-2">
              <summary className="cursor-pointer text-sm"><span className="font-semibold text-navy">{k.name}</span>{k.title ? ` · ${k.title}` : ""} · <span className="text-navy/70">{originText(k, locale) || u("originMissing")}</span></summary>
              <form action={editContact.bind(null, k.id)} data-nodraft className="mt-2">
                <div className="grid grid-cols-2 gap-x-3 gap-y-2 md:grid-cols-4">
                  <Field label={u("personName")} required><input name="name" required defaultValue={k.name} className={inputCls} /></Field>
                  <Field label={u("jobTitle")}><input name="title" defaultValue={k.title ?? ""} className={inputCls} /></Field>
                  <Field label={t("plant")}><select name="plant" defaultValue={k.plant?.code ?? ""} className={inputCls}><option value="">—</option>{c.plants.map((p) => <option key={p.id} value={p.code}>{p.code} {p.name}</option>)}</select></Field>
                  <Field label={t("phone")}><input name="phone" inputMode="tel" defaultValue={k.phone ?? ""} className={inputCls} /></Field>
                  <Field label="LINE"><input name="line" defaultValue={k.lineId ?? ""} className={inputCls} /></Field>
                  <Field label={t("email")}><input name="email" type="email" defaultValue={k.email ?? ""} className={inputCls} /></Field>
                  <Field label={u("birthdayMmDd")}><input name="birthday" placeholder="11-25" defaultValue={k.birthday ?? ""} className={inputCls} /></Field>
                  <OriginFields locale={locale} labels={originLabels} prefix="" value={k} />
                </div>
                <button className={`${btnGhost} mt-3`}>{u("contactSave")}</button>
              </form>
            </details>))}</div>}
        </More>}
      </Card>}
      {mayPortal && (
        <Card title={<span id="portal">{u("portalCard")}</span>}>
          {portalHead ? <p className="text-sm">{u("portalHandledBy")} <Link href={`/customers/${portalHead.code}#portal`} className="text-blue hover:underline">{portalHead.code} {portalHead.name}</Link>{portalHead.portalSlug ? <span className="ml-2 font-mono text-navy/70">/{portalHead.portalSlug}</span> : null}</p> : null}
          {c.portalSlug ? <p className="text-sm">{u("portalAddress")} <span className="font-mono">portal.ducheng-industrial.com/{c.portalSlug}</span>{portalKin.filter((x) => x.id !== c.portalWithId).map((x) => <span key={x.id} className="ml-3 text-navy/75">+ {x.code} {x.name}</span>)}</p> : !portalHead ? <p className="text-sm text-navy/65">{u("portalNone")}</p> : null}
          {c.poPrefixes.length > 0 && <p className="mt-1 text-sm">{u("portalPoPrefixes")} <span className="font-mono">{c.poPrefixes.join(", ")}</span></p>}
          {me0.role === "MD" && (
            <form action={portalEntry} className="mt-3 rounded-lg border border-hair bg-[#F8FAFC] p-3">
              <div className="grid grid-cols-2 gap-x-3 gap-y-2 md:grid-cols-4">
                <Field label={u("portalSlug")}><input name="slug" defaultValue={c.portalSlug ?? ""} placeholder="dingheng" className={`${inputCls} font-mono`} /></Field>
                <Field label={u("portalPrefix")}><input name="prefix" defaultValue={c.portalPrefix ?? ""} placeholder="DH" maxLength={4} className={`${inputCls} font-mono uppercase`} /></Field>
                <Field label={u("portalPoPrefixes")}><input name="poPrefixes" defaultValue={c.poPrefixes.join(", ")} placeholder="213" className={`${inputCls} font-mono`} /></Field>
                <Field label={u("portalWith")}><input name="withCode" defaultValue={portalHead?.code ?? ""} placeholder="CTH…" className={`${inputCls} font-mono`} /></Field>
              </div>
              <p className="mt-2 text-xs text-navy/65">{u("portalEntryHint")}</p>
              <div className="mt-2"><button className={btnGhost}>{t("save")}</button></div>
            </form>
          )}
        </Card>
      )}
      {mine && <Card title={`${t("assets")} (${c._count.assets})`}>
        {/* 2026-11-19 real data: one customer has 8,762 machines — the page lists the first 100 and the counts by plant; the rest are on the equipment list */}
        {c._count.assets > c.assets.length && <p className="mb-2 text-sm text-navy">{u("custAssetsMore", { shown: c.assets.length, total: c._count.assets })} <Link href={`/assets?customerId=${c.id}`} className="font-semibold text-blue underline">{u("custAssetsAll")}</Link>{byPlant.length > 1 ? ` · ${byPlant.map((p) => `${p.name} ${p.n}`).join(" · ")}` : ""}</p>}
        <Table head={[t("assetCode"), t("model"), t("serial"), t("plant"), t("location"), t("status")]}>
          {c.assets.map((a) => <tr key={a.id}><td><Link href={`/assets/${a.code}`} className="font-mono text-blue hover:underline">{a.code}</Link></td><td>{a.model?.code ?? t(a.type)}</td><td className="font-mono">{a.serialNumber}</td><td>{a.plant?.code ?? ""}</td><td>{a.location ?? ""}</td><td><AssetStatusBadge status={a.status} /></td></tr>)}
        </Table>
      </Card>}
      <Card title={t("serviceOrders")}>
        <Table head={["QTTH", t("status"), t("symptom"), ...(can.price(me0) ? [t("amount")] : [])]}>
          {c.serviceOrders.map((o) => <tr key={o.id}><td><Link href={`/service-orders/${o.no}`} className="font-mono text-blue hover:underline">{o.no}</Link></td><td><OrderStatusBadge status={o.status} /></td><td className="text-fault">{o.reportedSymptom ?? ""}</td>{can.price(me0) && <td>{o.total != null ? `${o.currency} ${Number(o.total).toFixed(2)}` : ""}</td>}</tr>)}
        </Table>
      </Card>
      {mine && portalReqs.length > 0 && <Card title={<span id="portal-requests">{u("custPortalReqs")} <Tag hot={portalReqs.some((r) => r.status === "NEW")}>{portalReqs.length}</Tag></span>}>
        <Table head={[t("date"), u("deskWhat"), u("custReqNo"), u("custReqFrom"), t("status"), "QTTH", u("file"), ""]}>
          {portalReqs.map((r) => { const fs = (Array.isArray(r.files) ? r.files : []) as { name: string; url: string }[], n = Array.isArray(r.machines) ? r.machines.length : 0; return (
            <tr key={r.id} data-portal-request={r.refNo ?? r.id}>
              <td className="whitespace-nowrap">{localIso(r.at)!.slice(0, 10)}</td>
              <td className="font-semibold">{r.kind === "REPAIR" ? u("deskRepairN", { n }) : u(`topic_${r.topic ?? "OTHER"}`)}</td>
              <td className="font-mono">{r.refNo ?? ""}</td>
              <td className="text-xs">{r.customerId !== c.id ? <Link href={`/customers/${r.customer.code}`} className="block text-blue hover:underline">{r.customer.shortName || r.customer.name}</Link> : null}{r.contact?.name ?? requestFrom(r)}</td>
              <td><Tag hot={r.status === "NEW"}>{u(`reqStatus_${r.status}`)}</Tag></td>
              <td>{r.orderNo ? <Link href={`/service-orders/${r.orderNo}`} className="font-mono text-blue hover:underline">{r.orderNo}</Link> : ""}</td>
              <td>{fs.map((f) => <a key={f.url} href={f.url} target="_blank" rel="noreferrer" className="block text-blue hover:underline"><Icon name="doc" /> {f.name}</a>)}</td>
              <td>{mayDeskOpen ? <Link href={`/customer-requests/${r.id}`} className="whitespace-nowrap text-blue hover:underline">{t("open")} →</Link> : null}</td>
            </tr>); })}
        </Table>
      </Card>}
      {full && <Card title={<>{u("inquiryHistory")} <Tag>{inquiryFiles.length}</Tag></>}>
        {inquiryFiles.length ? <Table head={[t("date"), "QTTH / ERTH", u("file")]}>
          {inquiryFiles.map((f) => <tr key={f.url}><td>{localIso(f.at)!.slice(0, 10)}</td><td>{f.orderNo ? <Link href={`/service-orders/${f.orderNo}`} className="font-mono text-blue hover:underline">{f.orderNo}</Link> : null}{f.erNo ? <Link href={`/doc/${f.erNo}`} className="block font-mono text-blue hover:underline">{f.erNo}</Link> : null}</td><td><a href={f.url} target="_blank" className="text-blue hover:underline"><Icon name="doc" /> {f.name}</a>{f.by ? <span className="block text-xs text-navy/60">{f.by}</span> : null}</td></tr>)}
        </Table> : <p className="text-sm text-navy/60">{u("noInquiryFiles")}</p>}
      </Card>}
      {mine && statements.length > 0 && <Card title={u("statementsBl")}>
        <Table head={["BLTH", u("period"), t("date"), u("invoicesOnStatement"), t("amount"), "PDF"]}>
          {statements.map((b) => <tr key={b.id}><td className="font-mono"><Link href={`/statements/${b.no}`} className="text-blue hover:underline">{b.no}</Link></td><td>20{b.period.slice(0, 2)}-{b.period.slice(2, 4)}</td><td>{localIso(b.issuedAt)!.slice(0, 10)}</td><td>{b._count.invoices}</td><td>{b.currency} {Number(b.total).toFixed(2)}</td><td className="text-xs"><a className="text-blue hover:underline" href={`/api/documents/${b.no}/render?format=pdf`}>BLTH</a></td></tr>)}
        </Table>
      </Card>}
      {mine && <LegacyDocs me={me0} where={{ customerId: c.id }} more={`/documents/legacy?customer=${c.code}`} />}
      {c.editedFields && <p className="text-xs text-navy/70">{u("dbdEdited", { fields: (c.editedFields as string[]).join(", ") })}</p>}
    </div>
  );
}
