/**
 * AI 动作 — what the assistant can DO, not only look up (方案 "iMROT 的 i", 朱总 2026-11-10: start wide, restrict later).
 * Every action calls the same server function as its page, so numbering, margin floor, locks and closures apply
 * unchanged, and it runs as the signed-in person. Two tiers:
 *   auto     runs at once; written to AuditLog as AI:<tool> (customer, contact, machine, order, assignment, quote,
 *            customer PO, supplier inquiry, delivery note, pro-forma)
 *   confirm  irreversible towards the tax office, the bank or the outside world (tax invoice + invoice, payment);
 *            stored as AiAction PENDING and executed when the person presses confirm (/api/ai/confirm)
 * A tool returns {ok, summary, href?} or {pending: id, summary}; errors go back to the model as text so it can ask.
 */
import * as partnerAccept from "@/lib/partner-accept";
import { mediaKind } from "@/lib/media-kind";
import { localIso } from "@/lib/dates";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { audit } from "@/server/audit";
import { addContact, createCustomer } from "@/server/crm";
import { onboardAsset, findModelByCode } from "@/server/alm";
import { advanceServiceOrder, catchUpOrder, confirmCustomerPo, createServiceOrder, poLinesFromQuote } from "@/server/slm";
import { setQuoteLines } from "@/server/slm-docs";
import { addSupplierQuote, autoInquiryForOrder, createSupplier, receivePurchaseOrder } from "@/server/purchasing";
import { deliveryPlan, issueDelivery, signDelivery } from "@/server/delivery";
import { issueProforma } from "@/server/export";
import { issueInvoice, issueTaxInvoice } from "@/server/to";
import { MODES } from "@/lib/modes";
import { whyInEnglish } from "@/lib/repair-mode";
import { CHARGE_KINDS } from "@/lib/export";
import { addCredential, updateEmployee, updateOwnContacts } from "@/server/opd";
import { fileExpense } from "@/server/expense";
import { setOrderSales } from "@/server/payroll";
import { recordTraining } from "@/server/training";
import { dictItems } from "@/server/dict";
import { can, hasRole } from "@/lib/caps";

type In = Record<string, unknown>;
export interface ActionCtx { employeeCode: string }
export interface ActionResult { ok?: true; pending?: string; summary: string; href?: string; data?: unknown; /** 设备进门: what the system proposes next, as cards (one step leads to the next) */ next?: unknown[] }
export interface ActionTool { name: string; tier: "auto" | "confirm"; description: string; input_schema: Record<string, unknown>; summarize?: (i: In) => string; run: (i: In, ctx: ActionCtx) => Promise<ActionResult> }

const str = (v: unknown) => (v == null ? undefined : String(v).trim() || undefined);
const num = (v: unknown) => (v == null || v === "" ? undefined : Number(v));
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required });
const S = { type: "string" }, N = { type: "number" };

/** One customer from a code or (part of) a name; several or none → an error the model can act on. */
async function customerBy(q: unknown) {
  const s = str(q);
  if (!s) throw new Error("customer is required (code or name)");
  const byCode = await prisma.customer.findUnique({ where: { code: s.toUpperCase() } });
  if (byCode) return byCode;
  const like = { contains: s.replace(/\b(co\.?,?\s*ltd\.?|company limited|limited|ltd\.?|pcl|inc\.?)\b/gi, "").trim(), mode: "insensitive" as const };
  const hits = await prisma.customer.findMany({ where: { OR: [{ name: like }, { nameLocal: like }] }, take: 6 });
  if (hits.length === 1) return hits[0];
  if (!hits.length) throw new Error(`no customer matches "${s}" — create it first with create_customer (ask for missing data)`);
  throw new Error(`several customers match "${s}": ${hits.map((h) => `${h.code} ${h.name}`).join("; ")} — ask which one`);
}

/** An employee from a code or (part of) a name; empty = the signed-in person. */
async function employeeBy(q: unknown, selfCode: string) {
  const s = str(q);
  if (!s || /^(me|self|我|本人|自己)$/i.test(s)) return prisma.employee.findUniqueOrThrow({ where: { code: selfCode } });
  const hits = await prisma.employee.findMany({ where: { OR: [{ code: s.toUpperCase() }, { name: { contains: s, mode: "insensitive" } }, { nameLocal: { contains: s, mode: "insensitive" } }] }, take: 5 });
  if (hits.length === 1) return hits[0];
  throw new Error(hits.length ? `several employees match "${s}": ${hits.map((h) => `${h.code} ${h.name}`).join("; ")} — ask which one` : `no employee matches "${s}"`);
}

/** Papers handed over in the conversation, kept on the supplier file: only files this system saved. */
function supplierFiles(v: unknown): { name: string; url: string }[] {
  const out = ((v as { name?: string; url?: string }[] | undefined) ?? []).filter((f) => f?.url).map((f) => ({ name: String(f.name ?? "file"), url: String(f.url) }));
  for (const f of out) if (!/^\/api\/uploads\/[A-Za-z0-9._-]+$/.test(f.url)) throw new Error("files[].url must be the url of a file attached in this conversation");
  return out;
}

const TOOLS: ActionTool[] = [
  { name: "create_customer", tier: "auto",
    description: "Create a customer file. Thai companies need the 13-digit tax ID and the Thai name; overseas companies (overseas=true) need only the name. Contacts are optional.",
    input_schema: obj({ name: S, nameLocal: S, overseas: { type: "boolean" }, taxId: S, branchCode: S, addressEn: S, addressLocal: S, phone: S, paymentTermDays: N, currency: S, contacts: { type: "array", items: obj({ name: S, title: S, phone: S, email: S, birthday: { type: "string", description: "MM-DD" } }, ["name"]) } }, ["name"]),
    run: async (i, ctx) => {
      const actor = await prisma.employee.findUniqueOrThrow({ where: { code: ctx.employeeCode }, include: { entity: true } });
      const c = await createCustomer({ actorCode: actor.code, entityCode: actor.entity.code, overseas: !!i.overseas, name: str(i.name)!, nameLocal: str(i.nameLocal) ?? "", taxId: str(i.taxId) ?? "", branchCode: str(i.branchCode) ?? "00000", addressEn: str(i.addressEn), addressLocal: str(i.addressLocal), phone: str(i.phone), paymentTermDays: num(i.paymentTermDays) ?? 30, defaultCurrency: str(i.currency) ?? "THB", source: "AI assistant", plants: [{ code: "HQ", name: str(i.name)!, address: str(i.addressEn) ?? str(i.addressLocal) }], contacts: (i.contacts as In[] | undefined)?.map((k) => ({ name: str(k.name)!, title: str(k.title), phone: str(k.phone), email: str(k.email), birthday: str(k.birthday) })) ?? [] });
      return { ok: true, summary: `${c.code} ${c.name}`, href: `/customers/${c.code}`, data: { code: c.code } };
    } },
  { name: "create_supplier", tier: "auto",
    description: "Create a supplier file (STH…) — for the MD and purchasing. Take every value from what the person said or attached (company certificate / DBD, ภ.พ.20 VAT certificate, quotation, business card): name (English), nameLocal (Thai or Chinese), taxId (Thai: 13 digits) and branchCode (00000 = head office), address, the contact person with phone and e-mail, currency, payment terms. files = the {name, url} of the attached papers to keep on the supplier file. Never invent a tax ID, phone or e-mail; leave out what is not given. If a supplier with this tax ID or name already exists, use update_supplier instead.",
    input_schema: obj({ name: S, nameLocal: S, taxId: S, branchCode: S, address: S, contactName: S, phone: S, email: S, currency: S, paymentTerms: S, leadTimeDays: N, files: { type: "array", items: obj({ name: S, url: S }, ["name", "url"]) } }, ["name"]),
    run: async (i, ctx) => {
      const files = supplierFiles(i.files);
      const dup = await prisma.supplier.findFirst({ where: { name: { equals: str(i.name)!, mode: "insensitive" } }, select: { code: true, name: true } });
      if (dup) throw new Error(`supplier ${dup.code} ${dup.name} already exists — use update_supplier to add what is new`);
      const sp = await createSupplier({ actorCode: ctx.employeeCode, name: str(i.name)!, nameLocal: str(i.nameLocal), taxId: str(i.taxId)?.replace(/[\s-]/g, ""), branchCode: str(i.branchCode), address: str(i.address), contactName: str(i.contactName), phone: str(i.phone), email: str(i.email), currency: str(i.currency), paymentTerms: str(i.paymentTerms), leadTimeDays: num(i.leadTimeDays) });
      if (files.length) await prisma.supplier.update({ where: { id: sp.id }, data: { files } });
      return { ok: true, summary: `${sp.code} ${sp.name}${files.length ? ` + ${files.length} file(s)` : ""}`, href: `/suppliers/${sp.code}`, data: { code: sp.code } };
    } },
  { name: "update_supplier", tier: "auto",
    description: "Complete or correct an existing supplier file (code STH… or name): only the fields given are changed; files are added to the ones already kept. For the MD and purchasing.",
    input_schema: obj({ supplier: S, name: S, nameLocal: S, taxId: S, branchCode: S, address: S, contactName: S, phone: S, email: S, currency: S, paymentTerms: S, leadTimeDays: N, files: { type: "array", items: obj({ name: S, url: S }, ["name", "url"]) } }, ["supplier"]),
    run: async (i, ctx) => {
      const actor = await prisma.employee.findUniqueOrThrow({ where: { code: ctx.employeeCode } });
      if (!can.purchase(actor)) throw new Error("FORBIDDEN: suppliers are kept by the MD and purchasing");
      const q = str(i.supplier)!;
      const like = { contains: q.replace(/\b(co\.?,?\s*ltd\.?|company limited|limited|ltd\.?)\b/gi, "").trim(), mode: "insensitive" as const };
      const hits = (await prisma.supplier.findUnique({ where: { code: q.toUpperCase() } }).then((x) => (x ? [x] : null))) ?? await prisma.supplier.findMany({ where: { OR: [{ name: like }, { nameLocal: like }] }, take: 6 });
      if (!hits.length) throw new Error(`no supplier matches "${q}" — create it with create_supplier`);
      if (hits.length > 1) throw new Error(`several suppliers match "${q}": ${hits.map((h) => `${h.code} ${h.name}`).join("; ")} — ask which one`);
      const sp = hits[0], files = supplierFiles(i.files);
      const old = (sp.files as { name: string; url: string }[] | null) ?? [];
      const data = { name: str(i.name), nameLocal: str(i.nameLocal), taxId: str(i.taxId)?.replace(/[\s-]/g, ""), branchCode: str(i.branchCode), address: str(i.address), contactName: str(i.contactName), phone: str(i.phone), email: str(i.email), currency: str(i.currency), paymentTerms: str(i.paymentTerms), leadTimeDays: num(i.leadTimeDays) };
      const changed = Object.entries(data).filter(([, v]) => v != null).map(([k]) => k);
      await prisma.supplier.update({ where: { id: sp.id }, data: { ...data, ...(files.length ? { files: [...old, ...files.filter((f) => !old.some((o) => o.url === f.url))] } : {}) } });
      return { ok: true, summary: `${sp.code} ${sp.name}: ${[...changed, ...(files.length ? [`${files.length} file(s)`] : [])].join(", ") || "nothing to change"}`, href: `/suppliers/${sp.code}` };
    } },
  { name: "add_contact", tier: "auto", description: "Add a contact person to a customer (birthday as MM-DD feeds the message centre). 籍贯 (where the person comes from) is part of every contact: originCountry (a code: TH, CN, MY, VN, MM, LA, KH, SG, ID, PH, JP, KR, IN, TW, HK, DE, US, GB, OTHER) and originProvince (province / state) are required — ask the person if they were not said; originCity and originDistrict (county / district) when known.",
    input_schema: obj({ customer: S, name: S, title: S, phone: S, email: S, lineId: S, birthday: S, originCountry: S, originProvince: S, originCity: S, originDistrict: S }, ["customer", "name", "originCountry", "originProvince"]),
    run: async (i) => { const c = await customerBy(i.customer); await addContact(c.code, { name: str(i.name)!, title: str(i.title), phone: str(i.phone), email: str(i.email), lineId: str(i.lineId), birthday: str(i.birthday), originCountry: str(i.originCountry), originProvince: str(i.originProvince), originCity: str(i.originCity), originDistrict: str(i.originDistrict) }); return { ok: true, summary: `${c.code} ${c.name}: contact added`, href: `/customers/${c.code}` }; } },
  { name: "create_asset", tier: "auto", description: "Open an equipment file (ATH). The serial number is mandatory and copied verbatim; modelCode is the type code on the nameplate (e.g. 6SL3210-1PE21-8UL0).",
    input_schema: obj({ customer: S, type: { type: "string", enum: ["VFD", "MOTOR", "PLC", "PANEL", "DRIVE_TRAIN", "SENSOR", "OTHER"] }, serialNumber: S, modelCode: S, location: S, customerAssetNo: S }, ["customer", "type", "serialNumber"]),
    run: async (i, ctx) => {
      const c = await customerBy(i.customer);
      const model = str(i.modelCode) ? await findModelByCode(str(i.modelCode)!) : null;
      const a = await onboardAsset({ createdByEmployeeCode: ctx.employeeCode, type: str(i.type) as "VFD", serialNumber: str(i.serialNumber)!, modelId: model?.id, customerId: c.id, location: str(i.location), customerAssetNo: str(i.customerAssetNo), initialStatus: "IN_SERVICE" });
      return { ok: true, summary: `${a.code} · S/N ${a.serialNumber}${str(i.modelCode) && !model ? ` (model ${str(i.modelCode)} is not in the product series yet)` : ""}`, href: `/assets/${a.code}`, data: { code: a.code } };
    } },
  { name: "create_order", tier: "auto",
    description: `Open a business order (QTTH). mode: ${MODES.join(" | ")}. Repair / partner repair / maintenance need assetCodes (ATH…). Trade modes take lines (the customer's inquiry). SERVICE_CONSULTING (technical service / consulting, no goods, no delivery note) takes lines too, one per service, without sku. INTERNATIONAL_TRADE also needs tradeTerms {currency, incoterm, place, destCountry, destPort?, shipMode SEA|AIR|LAND|COURIER, paymentTerms, paymentDays}. AUTOMATION_PROJECT needs projectName. Short stock on trade lines is sent out for supplier quotes automatically. WHO REPAIRS IT decides REPAIR vs PARTNER_REPAIR — never fall back to REPAIR: REPAIR = our own engineers repair it (VFD / drives, PLC, control panels, sensors); PARTNER_REPAIR = we inspect, a partner repairs (motor rewinding and bearings, blowers, pumps, gearboxes, other mechanical work), we retest and deliver. When it is not clear, ask the user. For these two modes give modeReason (why this way; for PARTNER_REPAIR it is also the partner reason). The server weighs the choice against the machines, the fault and how the same model went before, and refuses a choice against strong evidence unless modeReason explains it.`,
    input_schema: obj({ mode: { type: "string", enum: [...MODES] }, customer: S, assetCodes: { type: "array", items: S }, symptom: S, alarm: S, productionImpact: { type: "string", enum: ["STOPPED", "DEGRADED", "NONE"] }, customerRef: { type: "string", description: "customer's inquiry / PO number, verbatim" }, contactName: S,
      lines: { type: "array", items: obj({ sku: S, description: S, qty: N, unit: S, neededBy: { type: "string", description: "YYYY-MM-DD" }, hsCode: S, origin: S }) }, tradeTerms: { type: "object" }, projectName: S, projectDue: S, projectScope: S, modeReason: { type: "string", description: "REPAIR / PARTNER_REPAIR: who repairs it and why" }, replacesEquipment: { type: "boolean", description: "DOMESTIC_TRADE / INTERNATIONAL_TRADE: does the order replace a machine on the customer's site (true) or is it spare parts only (false)? Ask the user — never guess. Left out, the question stays open on the order page and the customer's PO cannot be confirmed" } }, ["mode", "customer"]),
    run: async (i, ctx) => {
      const c = await customerBy(i.customer);
      const mode = str(i.mode) as (typeof MODES)[number];
      // 谁来修 (朱总 2026-12-16): the tool's choice is weighed against the evidence before the order exists
      if (mode === "REPAIR" || mode === "PARTNER_REPAIR") {
        const { repairModeHint } = await import("@/server/repair-mode");
        const ids = (await prisma.asset.findMany({ where: { code: { in: (i.assetCodes as string[] | undefined) ?? [] } }, select: { id: true } })).map((a) => a.id);
        const h = await repairModeHint({ assetIds: ids, symptom: str(i.symptom) });
        if (h.strong && h.suggest && h.suggest !== mode && !str(i.modeReason)) throw new Error(`MODE_CHECK: the evidence points to ${h.suggest} (${whyInEnglish(h)}). Ask the user who repairs it, or call again with modeReason saying why ${mode}.`);
      }
      let contactId: string | undefined;
      if (str(i.contactName)) { const k = await prisma.contact.findFirst({ where: { customerId: c.id, name: { equals: str(i.contactName)!, mode: "insensitive" } } }) ?? await addContact(c.code, { name: str(i.contactName)! }); contactId = k.id; }
      const o = await createServiceOrder({ createdByEmployeeCode: ctx.employeeCode, customerId: c.id, mode, replacesEquipment: typeof i.replacesEquipment === "boolean" ? i.replacesEquipment : undefined, partnerReason: mode === "PARTNER_REPAIR" ? str(i.modeReason) : undefined, assetCodes: (i.assetCodes as string[] | undefined) ?? [], reportedSymptom: str(i.symptom), reportedAlarm: str(i.alarm), productionImpact: str(i.productionImpact), customerRef: str(i.customerRef), reportedByContactId: contactId,
        requestLines: i.lines as never, tradeTerms: mode === "INTERNATIONAL_TRADE" ? (i.tradeTerms as In | undefined) ?? {} : undefined, project: mode === "AUTOMATION_PROJECT" ? { name: str(i.projectName) ?? "", dueDate: str(i.projectDue), scope: str(i.projectScope) } : undefined, currency: "THB" });
      return { ok: true, summary: `${o.no} · ${c.name} · ${mode}`, href: `/service-orders/${o.no}`, data: { no: o.no } };
    } },
  { name: "assign_order", tier: "auto", description: "Give an order to an engineer (employee code ETH… or name).", input_schema: obj({ no: S, engineer: S, note: S }, ["no", "engineer"]),
    run: async (i, ctx) => {
      const q = str(i.engineer)!;
      const e = await prisma.employee.findFirst({ where: { active: true, OR: [{ code: q.toUpperCase() }, { name: { contains: q, mode: "insensitive" } }, { nameLocal: { contains: q, mode: "insensitive" } }] } });
      if (!e) throw new Error(`no active employee matches "${q}"`);
      await advanceServiceOrder(str(i.no)!, "ASSIGNED", ctx.employeeCode, str(i.note), e.code);
      return { ok: true, summary: `${str(i.no)} → ${e.name}`, href: `/service-orders/${str(i.no)}` };
    } },
  { name: "set_repair_mode", tier: "auto", description: "维修 ↔ 合作维修 on an existing order: REPAIR (our engineers repair it) or PARTNER_REPAIR (a partner repairs it, we inspect and retest). Same mode as now = confirm what the system filled in; another mode = change it on the same order (same number), reason required. Possible until the order is invoiced; once the quote went to the customer only the MD changes it. The margin is weighed again against the new floor.", input_schema: obj({ no: S, mode: { type: "string", enum: ["REPAIR", "PARTNER_REPAIR"] }, reason: S }, ["no", "mode"]),
    run: async (i, ctx) => {
      const { setRepairMode } = await import("@/server/repair-mode");
      const r = await setRepairMode({ no: str(i.no)!, actorCode: ctx.employeeCode, mode: str(i.mode) as "REPAIR", reason: str(i.reason) });
      return { ok: true, summary: `${r.no} ${r.changed ? `→ ${r.mode}` : `${r.mode} ✓`}`, href: `/service-orders/${r.no}` };
    } },
  { name: "set_order_sales", tier: "auto", description: "Name the 销售负责人 of an order — the salesperson whose target the order counts toward (employee code ETH… or name).", input_schema: obj({ no: S, sales: S }, ["no", "sales"]),
    run: async (i, ctx) => {
      const e = await employeeBy(i.sales, ctx.employeeCode);
      await setOrderSales({ no: str(i.no)!, actorCode: ctx.employeeCode, salesCode: e.code });
      return { ok: true, summary: `${str(i.no)} 销售负责人 → ${e.name}`, href: `/service-orders/${str(i.no)}` };
    } },
  { name: "set_quote", tier: "auto", description: `Write the quote lines of an order (replaces the whole set) and mark the quote as issued. Prices are in the order's currency, before VAT. Give unitCost when known so the margin is right; a margin under the floor waits for the MD. INTERNATIONAL_TRADE: the costs the order's Incoterm puts on us go on their own lines after the goods, each with charge = one of ${CHARGE_KINDS.join(" | ")} (qty 1, unitPrice = what the customer pays for it, unitCost = what it costs us); the customer's PO cannot be confirmed while one the Incoterm asks for is missing — ask the person for the amounts, never invent them.`,
    input_schema: obj({ no: S, warrantyDays: N, lines: { type: "array", items: obj({ description: S, descriptionLocal: S, partSku: S, assetCode: S, qty: N, unit: S, unitPrice: N, unitCost: N, charge: { type: "string", enum: [...CHARGE_KINDS] } }, ["description", "qty", "unitPrice"]) } }, ["no", "lines"]),
    run: async (i, ctx) => {
      const no = str(i.no)!;
      const o = await setQuoteLines({ serviceOrderNo: no, actorCode: ctx.employeeCode, warrantyDays: num(i.warrantyDays), lines: (i.lines as In[]).map((l) => ({ description: str(l.description)!, descriptionLocal: str(l.descriptionLocal), partSku: str(l.partSku), assetCode: str(l.assetCode), qty: Number(l.qty), unit: str(l.unit) ?? "pcs", unitPrice: Number(l.unitPrice), unitCost: num(l.unitCost), charge: str(l.charge) })) });
      const cur = await prisma.serviceOrder.findUniqueOrThrow({ where: { no } });
      if (["RECEIVED", "ASSIGNED", "DIAGNOSING"].includes(cur.status)) await catchUpOrder(no, "QUOTE_PENDING", ctx.employeeCode);
      return { ok: true, summary: `${no} quote ${o.currency} ${Number(o.total).toFixed(2)} incl. VAT, margin ${o.marginPct == null ? "?" : `${Math.round(Number(o.marginPct) * 100)}%`}${o.marginApproval === "PENDING" ? " — below the floor, waits for the MD" : ""}`, href: `/service-orders/${no}/quote` };
    } },
  // 流程简化 §7 / §10 Q4 (朱总 2026-12-19): in the app the colleague taps the card. With a work key a 硅基 KAM now does it itself for its own customers (朱总 2026-12-20: 除了开税票，其他的都开放)
  { name: "confirm_customer_po", tier: "confirm", description: "The customer accepted the quote: record their PO number and start the work. PO lines are taken from the quote. files = the {name, url} of the customer's PO as attached, kept on the order.", input_schema: obj({ no: S, customerRef: S, note: S, files: { type: "array", items: obj({ name: S, url: S }, ["name", "url"]) } }, ["no"]),
    summarize: (i) => `${str(i.no)}: confirm customer PO ${str(i.customerRef) ?? ""}`,
    run: async (i, ctx) => { const no = str(i.no)!; const files = supplierFiles(i.files).map((f) => ({ ...f, kind: "PO" })); await confirmCustomerPo({ no, actorCode: ctx.employeeCode, customerRef: str(i.customerRef), poLines: await poLinesFromQuote(no), note: str(i.note), attachments: files.length ? files : undefined }); return { ok: true, summary: `${no}: PO ${str(i.customerRef) ?? ""} confirmed, work started${files.length ? ` + ${files.length} file(s)` : ""}`, href: `/service-orders/${no}` }; } },
  { name: "request_supplier_quotes", tier: "auto", description: "Send what the shelf cannot cover on an order out for supplier quotes (PRTH).", input_schema: obj({ no: S }, ["no"]),
    run: async (i, ctx) => { const pr = await autoInquiryForOrder(str(i.no)!, ctx.employeeCode); return pr ? { ok: true, summary: `${pr} for ${str(i.no)}`, href: `/purchasing/inquiries/${pr}` } : { ok: true, summary: `${str(i.no)}: nothing short, or an inquiry is already open`, href: `/service-orders/${str(i.no)}` }; } },
  // 硅基员工反馈 2026-12-21 15:49: 转合作维修被 ROUTE_PARTNER_NEEDS_PHOTO 挡住，接口里没有把图挂到设备上的办法
  { name: "add_machine_photos", tier: "auto", description: "Put photos on a machine (ATH…): kind = NAMEPLATE (铭牌) | OVERVIEW (整机) | LOCATION (安装位置) | OTHER; files = [{name, url}] as answered by POST /api/agent/v1/files (photos or videos). They go on the machine's file and — when the machine was taken in on an ERTH that is still open — on that ERTH as the machine's own photos, which is what a partner-repair route (ROUTE_PARTNER_NEEDS_PHOTO) and the hand-over to the partner need. Call it once per kind. Photos are only added, never removed; one already there is not added twice.", input_schema: obj({ assetCode: S, kind: { type: "string", enum: ["NAMEPLATE", "OVERVIEW", "LOCATION", "OTHER"] }, files: { type: "array", items: obj({ name: S, url: S }, ["name", "url"]) } }, ["assetCode", "kind", "files"]),
    run: async (i, ctx) => {
      const code = str(i.assetCode)!.toUpperCase(), kind = str(i.kind) ?? "", files = supplierFiles(i.files);
      if (!files.length) throw new Error("PHOTO_NEEDS_FILE");
      if (files.some((f) => !/^\/api\/uploads\/[A-Za-z0-9._-]+$/.test(f.url) || mediaKind(f.url) === "file")) throw new Error("PHOTO_NOT_A_PICTURE"); // an uploaded photo or video of this system, nothing else
      const me = await prisma.employee.findUniqueOrThrow({ where: { code: ctx.employeeCode }, select: { id: true, role: true, extraRoles: true, kind: true } });
      const { assetScope } = await import("@/server/scope");
      const a = await prisma.asset.findFirst({ where: { AND: [{ code }, await assetScope(me as never)] }, select: { id: true, code: true } });
      if (!a) throw new Error(`AGENT_NOT_YOUR_MACHINE:${code}`); // the same answer for a machine that does not exist
      const { addAssetPhotos, assetShots } = await import("@/server/asset-first");
      const onFile = await addAssetPhotos({ assetCode: a.code, actorCode: ctx.employeeCode, kind, files }).catch((e) => { if ((e as Error).message === "PHOTO_NEEDS_FILE") return 0; throw e; }); // all of them already on the file: fine, the ERTH may still need them
      // the ERTH it came in on (the latest), while that note can still be changed
      const ev = await prisma.assetEvent.findFirst({ where: { assetId: a.id, type: "RECEIVED_WORKSHOP", sourceDocNo: { startsWith: "ER" } }, orderBy: { occurredAt: "desc" }, select: { sourceDocNo: true } });
      let onErth = 0, erNote = "";
      if (ev?.sourceDocNo) {
        const { addReceivingPhotos } = await import("@/server/amend");
        try { onErth = await addReceivingPhotos({ no: ev.sourceDocNo, actorCode: ctx.employeeCode, assetCode: a.code, files: files.map((f) => ({ ...f, kind })) }); erNote = ` · ${ev.sourceDocNo}: +${onErth}`; }
        catch (e) { const c = (e as Error).message.split(":")[0]; if (c !== "REPORT_LOCKED") throw e; erNote = ` · ${ev.sourceDocNo} is closed, not changed`; }
      }
      const row = await prisma.asset.findUniqueOrThrow({ where: { id: a.id }, select: { photos: true, configuration: true, nameplatePhoto: true } });
      const shots = assetShots(row), n = (k: string) => shots.filter((x) => x.kind === k).length;
      return { ok: true, summary: `${a.code}: +${onFile} ${kind} on the file (now NAMEPLATE ${n("NAMEPLATE")}, OVERVIEW ${n("OVERVIEW")}, LOCATION ${n("LOCATION")})${erNote}`, href: `/assets/${a.code}` };
    } },
  // 硅基员工反馈 2026-12-21: 合作维修单的 PRTH 接口里建不了 (request_supplier_quotes 只管缺料). One PRTH, one partner — the same createSubcontractInquiry the order's page uses.
  { name: "request_partner_quote", tier: "auto", description: "合作维修: write the inquiry (PRTH) of a PARTNER_REPAIR order for ONE partner — the partner sees it in its portal at once and quotes there. no = the order (QTTH…), supplier = the partner's code (STH…, a supplier marked 合作维修 partner). One line per machine is written by the system (make, model, S/N, symptom, our findings) — never the customer. note is shown to the partner: it must not name the customer, the plant or a contact. An inquiry already open for the same partner is returned as it is; one open without a partner takes this partner; one open for another partner is refused.", input_schema: obj({ no: S, supplier: S, neededBy: { type: "string", description: "YYYY-MM-DD" }, note: S }, ["no", "supplier"]),
    run: async (i, ctx) => {
      const no = str(i.no)!, code = str(i.supplier)!.toUpperCase(), note = str(i.note);
      const partner = await prisma.supplier.findFirst({ where: { code }, select: { id: true, code: true, name: true, isPartner: true, active: true } });
      if (!partner || !partner.active) throw new Error(`SUPPLIER_NOT_FOUND:${code}`);
      if (!partner.isPartner) throw new Error(`NOT_A_PARTNER:${code}`);
      const order = await prisma.serviceOrder.findUnique({ where: { no }, select: { id: true, mode: true, customer: { select: { name: true, nameLocal: true, shortName: true, aliases: true, contacts: { select: { name: true } }, plants: { select: { name: true } } } } } });
      if (!order) throw new Error(`ORDER_NOT_FOUND:${no}`);
      if (order.mode !== "PARTNER_REPAIR") throw new Error(`NOT_PARTNER_ORDER:${no}`);
      if (note) { // 询价不得带任何客户信息 — the partner reads this note
        const c = order.customer, words = [c.name, c.nameLocal, c.shortName, ...c.aliases, ...c.contacts.map((x) => x.name), ...c.plants.map((x) => x.name)].map((w) => (w ?? "").trim().toLowerCase()).filter((w) => w.length >= 2);
        if (words.some((w) => note.toLowerCase().includes(w))) throw new Error("PARTNER_NOTE_NAMES_CUSTOMER");
      }
      const neededBy = str(i.neededBy) ? new Date(`${str(i.neededBy)}T00:00:00+07:00`) : undefined;
      if (neededBy && Number.isNaN(neededBy.getTime())) throw new Error("BAD_DATE:neededBy");
      const open = await prisma.purchaseInquiry.findFirst({ where: { serviceOrderId: order.id, kind: "SUBCONTRACT", status: { in: ["OPEN", "COMPARED"] } }, select: { id: true, no: true, supplierId: true } });
      if (open?.supplierId && open.supplierId !== partner.id) throw new Error(`SUBCONTRACT_INQUIRY_OPEN:${open.no}`); // a machine is in one pair of hands
      if (open?.supplierId) return { ok: true, summary: `${open.no} is already open for ${partner.code} on ${no}`, href: `/purchasing/inquiries/${open.no}` };
      if (open) { // written before a partner was chosen: it becomes this partner's
        const me = await prisma.employee.findUniqueOrThrow({ where: { code: ctx.employeeCode }, select: { id: true } });
        await prisma.purchaseInquiry.update({ where: { id: open.id }, data: { supplierId: partner.id } });
        await audit(me.id, "PARTNER_INQUIRY_ASSIGNED", open.no, { order: no, supplier: partner.code });
        return { ok: true, summary: `${open.no} on ${no} now goes to ${partner.code}`, href: `/purchasing/inquiries/${open.no}` };
      }
      const inq = await (await import("@/server/srm")).createSubcontractInquiry({ no, actorCode: ctx.employeeCode, supplierId: partner.id, neededBy, note });
      return { ok: true, summary: `${inq.no} for ${no} → ${partner.code} (${inq.kind})`, href: `/purchasing/inquiries/${inq.no}` };
    } },
  { name: "issue_delivery", tier: "auto", description: "Issue the delivery note (DNTH) for everything still due on an order.", input_schema: obj({ no: S, deliverOn: { type: "string", description: "YYYY-MM-DD, default today" }, remark: S }, ["no"]),
    run: async (i, ctx) => {
      const no = str(i.no)!;
      const plan = await deliveryPlan(no);
      const delivered = Object.fromEntries(plan.lines.map((l) => [l.key, Math.max(0, l.expected - l.deliveredBefore)]).filter(([, q]) => (q as number) > 0));
      if (!Object.keys(delivered).length) throw new Error(`${no}: nothing left to deliver`);
      const dn = await issueDelivery({ serviceOrderNo: no, actorCode: ctx.employeeCode, deliverOn: new Date(str(i.deliverOn) ?? localIso(new Date())!.slice(0, 10)), delivered, remark: str(i.remark) });
      return { ok: true, summary: `${dn.no} for ${no}`, href: `/service-orders/${no}/deliver/${dn.no}`, data: { no: dn.no } };
    } },
  { name: "sign_delivery", tier: "auto", description: "The customer signed the delivery note: record who and when. files = the {name, url} of the signed paper as attached.", input_schema: obj({ dn: S, signedBy: S, signedAt: S, files: { type: "array", items: obj({ name: S, url: S }, ["name", "url"]) } }, ["dn", "signedBy"]),
    summarize: (i) => `${str(i.dn)}: signed by ${str(i.signedBy)}`,
    run: async (i, ctx) => { const files = supplierFiles(i.files).map((f) => ({ ...f, kind: "SIGNED_DN" })); const dn = await signDelivery({ no: str(i.dn)!, actorCode: ctx.employeeCode, signedBy: str(i.signedBy)!, signedAt: str(i.signedAt) ? new Date(str(i.signedAt)!) : undefined, attachments: files.length ? files : undefined }); const o = await prisma.serviceOrder.findUnique({ where: { id: dn.serviceOrderId }, select: { no: true } }); return { ok: true, summary: `${dn.no} signed by the customer${files.length ? ` + ${files.length} file(s)` : ""}`, href: o ? `/service-orders/${o.no}/deliver/${dn.no}` : undefined }; } },
  { name: "issue_proforma", tier: "auto", description: "International trade: issue the pro-forma invoice (PFTH) for an order whose PO is confirmed.", input_schema: obj({ no: S }, ["no"]),
    run: async (i, ctx) => { const pf = await issueProforma(str(i.no)!, ctx.employeeCode); return { ok: true, summary: `${pf} for ${str(i.no)}`, href: `/service-orders/${str(i.no)}/ship` }; } },
  { name: "update_employee_profile", tier: "auto",
    description: "Write facts into an employee file (员工档案 ETH). employee = code ETH… or name; leave empty for the signed-in person's own file. Fields: taxNo (personal tax ID), ssoNo, bankName, bankAccount, nationality, birthDate (YYYY-MM-DD), position, workLocation, phone, phone2, lineId, wechatId, personalEmail, address, emergencyName, emergencyRelation, emergencyPhone. Only the MD may change another person's file or the non-contact fields; everyone may change their own contact details.",
    input_schema: obj({ employee: S, taxNo: S, ssoNo: S, bankName: S, bankAccount: S, nationality: S, birthDate: S, position: S, workLocation: S, phone: S, phone2: S, lineId: S, wechatId: S, personalEmail: S, address: S, emergencyName: S, emergencyRelation: S, emergencyPhone: S }),
    run: async (i, ctx) => {
      const actor = await prisma.employee.findUniqueOrThrow({ where: { code: ctx.employeeCode } });
      const e = await employeeBy(i.employee, actor.code);
      const fields = Object.fromEntries(Object.entries(i).filter(([k, v]) => k !== "employee" && str(v))) as Record<string, string>;
      if (!Object.keys(fields).length) throw new Error("nothing to write");
      const CONTACT = ["phone", "phone2", "lineId", "wechatId", "personalEmail", "address", "emergencyName", "emergencyRelation", "emergencyPhone"];
      if (hasRole(actor, "MD")) await updateEmployee({ actorCode: actor.code, code: e.code, ...fields });
      else if (e.code === actor.code && Object.keys(fields).every((k) => CONTACT.includes(k))) await updateOwnContacts(actor.code, fields);
      else throw new Error("only the MD may change these fields; a person may change their own contact details");
      return { ok: true, summary: `${e.code} ${e.name}: ${Object.keys(fields).join(", ")}`, href: `/people/${e.code}` };
    } },
  { name: "add_employee_document", tier: "auto",
    description: "File a document in an employee file with its number, dates and the attached file: PASSPORT, ID_CARD, VISA, WORK_PERMIT, REPORT_90, CONTRACT, DEGREE, CERTIFICATE, DRIVING_LICENCE, OTHER (give a title, e.g. 'Taxpayer ID card'). employee empty = the signed-in person. file = {name, url} of an attached file. The expiry date feeds the message centre. MD only.",
    input_schema: obj({ employee: S, kind: { type: "string", enum: ["PASSPORT", "ID_CARD", "VISA", "WORK_PERMIT", "REPORT_90", "CONTRACT", "DEGREE", "CERTIFICATE", "DRIVING_LICENCE", "OTHER"] }, title: S, number: S, issuedAt: S, expiresAt: S, note: S, file: obj({ name: S, url: S }, ["name", "url"]) }, ["kind"]),
    run: async (i, ctx) => {
      const e = await employeeBy(i.employee, ctx.employeeCode);
      const f = i.file as { name?: string; url?: string } | undefined;
      if (f?.url && !/^\/api\/uploads\/[A-Za-z0-9._-]+$/.test(f.url)) throw new Error("file.url must be the url of a file attached in this conversation");
      await addCredential(ctx.employeeCode, e.code, { kind: str(i.kind) as "OTHER", title: str(i.title), number: str(i.number), issuedAt: str(i.issuedAt), expiresAt: str(i.expiresAt), note: str(i.note), file: f?.url ? { name: f.name ?? "file", url: f.url } : undefined });
      return { ok: true, summary: `${e.code} ${e.name}: ${str(i.title) ?? str(i.kind)}${str(i.number) ? ` ${str(i.number)}` : ""}${f?.url ? " + file" : ""}`, href: `/people/${e.code}` };
    } },
  { name: "file_expense", tier: "auto",
    description: "File an expense claim (费用报销) from a receipt photo or what the person says: one receipt, one claim. category is one of TRAVEL, FUEL, TOLL, MEAL, LODGING, TOOLS, MATERIAL, COURIER, OFFICE, COMMS, ENTERTAIN, OTHER (or another active code of the expense dictionary). amount is the total paid incl. VAT; vatAmount only when the paper is a full tax invoice in the company's name. paidBy: SELF (default, reimbursed with payroll), PETTY_CASH, COMPANY. no = the QTTH order the cost belongs to, if any. file = {name, url} of the attached receipt. The manager or the MD approves it afterwards.",
    input_schema: obj({ spentOn: { type: "string", description: "YYYY-MM-DD" }, category: S, description: S, amount: N, vatAmount: N, vendor: S, vendorTaxId: S, receiptNo: S, paidBy: { type: "string", enum: ["SELF", "PETTY_CASH", "COMPANY"] }, no: S, customer: { type: "string", description: "CTH… code of the customer the expense was for — required for ENTERTAIN (招待)" }, file: obj({ name: S, url: S }, ["name", "url"]) }, ["spentOn", "category", "description", "amount"]),
    run: async (i, ctx) => {
      const f = i.file as { name?: string; url?: string } | undefined;
      if (f?.url && !/^\/api\/uploads\/[A-Za-z0-9._-]+$/.test(f.url)) throw new Error("file.url must be the url of a file attached in this conversation");
      const cats = (await dictItems("expenseCategory")).map((c) => c.code);
      const category = str(i.category)?.toUpperCase() ?? "";
      if (!cats.includes(category)) throw new Error(`category must be one of ${cats.join(", ")}`);
      const c = await fileExpense({ actorCode: ctx.employeeCode, spentOn: new Date(str(i.spentOn)!), category, description: str(i.description)!, amount: num(i.amount)!, vatAmount: num(i.vatAmount), vendor: str(i.vendor), vendorTaxId: str(i.vendorTaxId), receiptNo: str(i.receiptNo), paidBy: (str(i.paidBy) ?? "SELF") as "SELF", serviceOrderNo: str(i.no), customerCode: str(i.customer), currency: "THB", receipts: f?.url ? [{ name: f.name ?? "receipt", url: f.url }] : [] });
      return { ok: true, no: c.no ?? undefined, summary: `${c.no} · ${category} THB ${Number(c.amount).toFixed(2)} · ${localIso(c.spentOn)!.slice(0, 10)}${f?.url ? " + receipt" : " (no receipt attached)"} — waiting for approval`, href: "/finance/expenses" };
    } },
  { name: "record_training", tier: "auto",
    description: "Record a training session (培训记录) for one or more employees: title, kind (INTERNAL, ONJOB, ONLINE, VENDOR, EXTERNAL, SAFETY), date, hours, result (PLANNED, ATTENDED, PASSED, FAILED), level reached (L1–L4, only when an engineer-led practical exam certified it), certificate number and expiry. employees = codes or names; empty = the signed-in person. Recording for others needs a manager or the MD.",
    input_schema: obj({ employees: { type: "array", items: S }, title: S, kind: S, provider: S, startedOn: S, endedOn: S, hours: N, result: { type: "string", enum: ["PLANNED", "ATTENDED", "PASSED", "FAILED"] }, level: { type: "string", enum: ["L1", "L2", "L3", "L4"] }, score: N, certificateNo: S, expiresAt: S, note: S, file: obj({ name: S, url: S }, ["name", "url"]) }, ["title", "startedOn"]),
    run: async (i, ctx) => {
      const who = Array.isArray(i.employees) && i.employees.length ? await Promise.all(i.employees.map((e) => employeeBy(e, ctx.employeeCode))) : [await employeeBy(undefined, ctx.employeeCode)];
      const f = i.file as { name?: string; url?: string } | undefined;
      if (f?.url && !/^\/api\/uploads\/[A-Za-z0-9._-]+$/.test(f.url)) throw new Error("file.url must be the url of a file attached in this conversation");
      const d = (v: unknown) => (str(v) ? new Date(str(v)!) : undefined);
      const n = await recordTraining({ actorCode: ctx.employeeCode, employeeCodes: who.map((e) => e.code), title: str(i.title)!, kind: str(i.kind)?.toUpperCase() ?? "INTERNAL", provider: str(i.provider), startedOn: new Date(str(i.startedOn)!), endedOn: d(i.endedOn), hours: num(i.hours), result: (str(i.result) ?? "ATTENDED") as "ATTENDED", level: str(i.level) as "L1" | undefined, score: num(i.score), certificateNo: str(i.certificateNo), expiresAt: d(i.expiresAt), note: str(i.note), attachments: f?.url ? [{ name: f.name ?? "certificate", url: f.url }] : [] });
      return { ok: true, summary: `${str(i.title)} × ${n}: ${who.map((e) => e.name).join(", ")}`, href: "/people/training" };
    } },
  { name: "enter_supplier_quote", tier: "confirm",
    description: "Enter a supplier's quotation into the comparison table of one of our inquiries (PRTH…). supplier = code STH… or name; when the supplier has no file yet, give newSupplier {name, nameLocal, taxId, branchCode, address, contactName, phone, email} and the file is opened with it. lines: lineNo is the line of the PRTH the price answers; unitPrice before VAT. vatRate as a fraction (0.07). files = the {name, url} of the quotation as attached. For the MD and purchasing; the person confirms first.",
    input_schema: obj({ inquiryNo: S, supplier: S, newSupplier: obj({ name: S, nameLocal: S, taxId: S, branchCode: S, address: S, contactName: S, phone: S, email: S }, ["name"]), quoteNo: S, quoteDate: S, validUntil: S, currency: S, vatRate: N, leadTimeDays: N, paymentTerms: S,
      lines: { type: "array", items: obj({ lineNo: N, vendorPartNo: S, description: S, qty: N, unit: S, unitPrice: N }, ["lineNo", "qty", "unitPrice"]) }, files: { type: "array", items: obj({ name: S, url: S }, ["name", "url"]) } }, ["inquiryNo", "lines"]),
    summarize: (i) => `${str(i.inquiryNo)}: enter the quote ${str(i.quoteNo) ?? ""} of ${str(i.supplier) ?? str((i.newSupplier as In | undefined)?.name) ?? "?"} (${(i.lines as unknown[] | undefined)?.length ?? 0} lines)`,
    run: async (i, ctx) => {
      const files = supplierFiles(i.files);
      const q = str(i.supplier), ns = i.newSupplier as In | undefined;
      let sp = q ? await prisma.supplier.findUnique({ where: { code: q.toUpperCase() } }) ?? await prisma.supplier.findFirst({ where: { name: { equals: q, mode: "insensitive" } } }) : null;
      if (!sp && str(ns?.taxId)) sp = await prisma.supplier.findUnique({ where: { taxId: str(ns?.taxId)!.replace(/\D/g, "") } });
      let opened = false;
      if (!sp) {
        if (!str(ns?.name)) throw new Error(`no supplier matches "${q ?? ""}" — give newSupplier, or create it first`);
        sp = await createSupplier({ actorCode: ctx.employeeCode, name: str(ns!.name)!, nameLocal: str(ns!.nameLocal), taxId: str(ns!.taxId)?.replace(/\D/g, ""), branchCode: str(ns!.branchCode), address: str(ns!.address), contactName: str(ns!.contactName), phone: str(ns!.phone), email: str(ns!.email), currency: str(i.currency), paymentTerms: str(i.paymentTerms) });
        opened = true;
      }
      const d = (v: unknown) => (str(v) ? new Date(str(v)!) : undefined);
      const sq = await addSupplierQuote({ inquiryNo: str(i.inquiryNo)!, actorCode: ctx.employeeCode, supplierId: sp.id, quoteNo: str(i.quoteNo), quoteDate: d(i.quoteDate), validUntil: d(i.validUntil), currency: str(i.currency) ?? sp.currency, vatRate: num(i.vatRate), leadTimeDays: num(i.leadTimeDays) == null ? undefined : Math.round(num(i.leadTimeDays)!), paymentTerms: str(i.paymentTerms),
        lines: (i.lines as In[]).map((l) => ({ lineNo: Number(l.lineNo), vendorPartNo: str(l.vendorPartNo), description: str(l.description), qty: Number(l.qty), unit: str(l.unit), unitPrice: Number(l.unitPrice) })), attachments: files.length ? files.map((f) => ({ ...f, kind: "QUOTE" })) : undefined });
      return { ok: true, summary: `${str(i.inquiryNo)} ← ${sp.code} ${sp.name}${opened ? " (new supplier file)" : ""}: ${str(i.quoteNo) ?? "quote"}, ${(i.lines as unknown[]).length} line(s), ${sq.currency} ${Number(sq.subtotal).toFixed(2)} before VAT`, href: `/purchasing/inquiries/${str(i.inquiryNo)}` };
    } },
  { name: "receive_purchase_order", tier: "confirm",
    description: "Goods arrived on one of our purchase orders (POTH…): take them into stock (IBTH). received = [{lineNo of the POTH, qty, bin}]; bin = the place on the shelf (库位, e.g. A01) — required for a part that has no place yet (BIN_REQUIRED names them), it becomes the part's place; supplierRef = the supplier's delivery note / invoice number, verbatim; files = the {name, url} of that paper as attached. Only lines whose part is in the parts library; the person confirms first.",
    input_schema: obj({ poNo: S, supplierRef: S, received: { type: "array", items: obj({ lineNo: N, qty: N, bin: S }, ["lineNo", "qty"]) }, files: { type: "array", items: obj({ name: S, url: S }, ["name", "url"]) } }, ["poNo", "received"]),
    summarize: (i) => `${str(i.poNo)}: receive ${(i.received as unknown[] | undefined)?.length ?? 0} line(s) into stock${str(i.supplierRef) ? ` (${str(i.supplierRef)})` : ""}`,
    run: async (i, ctx) => {
      const files = supplierFiles(i.files);
      const r = await receivePurchaseOrder({ poNo: str(i.poNo)!, actorCode: ctx.employeeCode, supplierRef: str(i.supplierRef), received: (i.received as In[]).map((l) => ({ lineNo: Number(l.lineNo), qty: Number(l.qty), bin: str(l.bin) })), attachments: files.length ? files.map((f) => ({ ...f, kind: "SUPPLIER_DN" })) : undefined });
      return { ok: true, summary: `${r.ibthNo} · ${str(i.poNo)} ${r.status === "RECEIVED" ? "received in full" : "received in part"}`, href: `/purchasing/orders/${str(i.poNo)}` };
    } },
  // 设备进门 (朱总 2026-11-30): 建档 → ERTH → 去向. Prepared by the intake from a batch of nameplates; `answers` is what the person filled in on the card.
  { name: "onboard_batch", tier: "confirm", description: "File several machines at once from their nameplates (one ATH per new serial number) for one customer. plates = [{type, brand, series, model, serial, powerKw, voltageV, currentA}]; customerId = the customer's id.",
    input_schema: obj({ customerId: S, plates: { type: "array", items: obj({ type: S, brand: S, series: S, model: S, serial: S, powerKw: N, voltageV: N, currentA: N, noSerial: { type: "boolean" } }) }, known: { type: "array", items: S } }, ["plates"]),
    summarize: (i) => `File ${(i.plates as unknown[] | undefined)?.length ?? 0} machine(s)`,
    run: async (i, ctx) => (await import("@/server/equipment-intake")).onboardBatch(i, ctx) },
  { name: "advance_batch", tier: "confirm", description: "The person asked for the repair to go ahead: file the machines of one customer from their nameplates (a plate without a serial number gets a DCiT internal one), take them in on one ERTH and open their orders (motors to the partner, the rest to our own bench). Same input as onboard_batch.",
    input_schema: obj({ customerId: S, plates: { type: "array", items: obj({ type: S, brand: S, series: S, model: S, serial: S, powerKw: N, voltageV: N, currentA: N, noSerial: { type: "boolean" } }) }, known: { type: "array", items: S } }, ["plates"]),
    summarize: (i) => `File, take in and open the order for ${(i.plates as unknown[] | undefined)?.length ?? 0} machine(s)`,
    run: async (i, ctx) => (await import("@/server/equipment-intake")).advanceBatch(i, ctx) },
  // 供应商验收由销售负责 (朱总 2026-12-22)
  { name: "check_partner_evidence", tier: "auto", description: "合作维修: the sales person's verdict on the photos and videos a partner handed in with 完成 for one machine of an order (no = QTTH…, assetCode = ATH…). verdict OK = accepted — when every machine of the order is accepted the delivery note and the payment request are written; REDO = sent back for new photos / video, with the reason in note (the partner sees it). Look at the files first (each says when it was taken). For the MD and the sales person of the order. 我方验收 (2026-12-28): OK is a signed acceptance and needs `measures` — appearance (OK | NG, with appearanceNote when NG); for a motor also insulation (MΩ) and rUV / rVW / rWU (Ω); when balancing was done: balanced = true with its record — balGrade (G: 1 | 2.5 | 6.3 | 16 | 40), balMass (rotor kg), balRated (rated r/min), balSpeed (balancing r/min), balP1r and balP2r (residual unbalance of each plane, g·mm; balPlanes = 1 for a single plane), optional balP1i / balP2i (initial g·mm) and balP1a / balP2a (angle °); one line of words (`balance`) no longer does — and how the machine came back: carrier, collectedBy, collectedAt (ISO time); oldParts = the parts taken out, handed to the customer with the machine. What is missing comes back as ACCEPT_NEEDS:<fields>.", input_schema: obj({ no: S, assetCode: S, verdict: { type: "string", enum: ["OK", "REDO"] }, note: S, measures: { type: "object" }, carrier: S, collectedBy: S, collectedAt: S, oldParts: { type: "array", items: S } }, ["no", "assetCode", "verdict"]),
    run: async (i, ctx) => { const r = await (await import("@/server/partner-flow")).checkPartnerEvidence({ orderNo: str(i.no)!, assetCode: str(i.assetCode)!.toUpperCase(), ok: str(i.verdict) === "OK", note: str(i.note), actorCode: ctx.employeeCode,
      measures: (() => { const m = (i.measures ?? {}) as Record<string, unknown>; return partnerAccept.readMeasures((k) => (m[k] == null ? undefined : m[k] === true ? "true" : String(m[k]))); })(), logistics: { carrier: str(i.carrier), by: str(i.collectedBy), at: str(i.collectedAt) }, oldParts: Array.isArray(i.oldParts) ? (i.oldParts as unknown[]).map(String).slice(0, 20) : [] }); return { ok: true, summary: `${str(i.no)} ${str(i.assetCode)}: evidence ${r.result}${r.ready?.dn ? ` — ${r.ready.dn}${r.ready.iv ? ` + ${r.ready.iv}` : ""} written` : ""}`, href: `/service-orders/${str(i.no)}/partner` }; } },
  // 硅基员工反馈 2026-12-22: PRTH 没有生成 POTH 的接口；接口里没有记录客户验收的功能
  { name: "award_supplier_quote", tier: "auto", description: "Choose a supplier's quote on one of our inquiries (inquiryNo = PRTH…) and write its purchase order (POTH). supplier = the supplier's STH code; it may be left out when the inquiry holds exactly one quote or one is already chosen. The quote must have been entered first (enter_supplier_quote, or the partner quoting in its portal). The POTH is written as a DRAFT and the MD is asked to approve it — every POTH is approved by the MD before it goes to the supplier; this tool never sends it. An inquiry that already has a POTH answers with that one.", input_schema: obj({ inquiryNo: S, supplier: S }, ["inquiryNo"]),
    run: async (i, ctx) => { const r = await (await import("@/server/purchasing")).awardInquiry({ inquiryNo: str(i.inquiryNo)!.toUpperCase(), supplierCode: str(i.supplier), actorCode: ctx.employeeCode }); return { ok: true, summary: r.existed ? `${r.inquiry} already has ${r.po} (${r.status})` : `${r.po} written from ${r.inquiry} — ${r.approved ? "approved" : "waits for the MD's approval"}`, href: `/purchasing/orders/${r.po}`, data: { no: r.po } }; } },
  { name: "record_acceptance", tier: "auto", description: "Record the customer's acceptance of an order (no = QTTH…) that stands at 待验收 or 进行中: status ACCEPTED (default), CONDITIONAL (with punchList) or REJECTED. signedBy = the customer's person who accepted; acceptedAt YYYY-MM-DD (default today). files = the {name, url} of the customer's signed acceptance sheet as uploaded — a repair order is accepted on that sheet, so give it; a trade order is accepted by the signed delivery note (sign_delivery) and needs no call here. Does not issue any invoice.", input_schema: obj({ no: S, status: { type: "string", enum: ["ACCEPTED", "CONDITIONAL", "REJECTED"] }, signedBy: S, acceptedAt: { type: "string", description: "YYYY-MM-DD" }, punchList: S, files: { type: "array", items: obj({ name: S, url: S }, ["name", "url"]) } }, ["no", "signedBy"]),
    summarize: (i) => `${str(i.no)}: ${str(i.status) ?? "ACCEPTED"} by ${str(i.signedBy)}`,
    run: async (i, ctx) => {
      const no = str(i.no)!, files = supplierFiles(i.files);
      const o = await prisma.serviceOrder.findUnique({ where: { no }, select: { assets: { select: { asset: { select: { code: true, serialNumber: true, model: { select: { code: true } } } } } }, lines: { orderBy: { lineNo: "asc" }, select: { description: true } } } });
      if (!o) throw new Error(`ORDER_NOT_FOUND:${no}`);
      const status = (["ACCEPTED", "CONDITIONAL", "REJECTED"].includes(str(i.status) ?? "") ? str(i.status) : "ACCEPTED") as "ACCEPTED" | "CONDITIONAL" | "REJECTED";
      // what was to be delivered: each machine of the order, or — an order without machines — its quote lines
      const deliverables = (o.assets.length ? o.assets.map((a) => `${a.asset.code}${a.asset.model?.code ? ` ${a.asset.model.code}` : ""}${a.asset.serialNumber ? ` S/N ${a.asset.serialNumber}` : ""}`) : o.lines.map((l) => l.description.split("\n")[0].slice(0, 120))).map((d) => ({ deliverable: d, result: status === "REJECTED" ? "Rejected" : "Accepted" }));
      if (!deliverables.length) deliverables.push({ deliverable: no, result: status === "REJECTED" ? "Rejected" : "Accepted" });
      const { recordAcceptance } = await import("@/server/slm-docs");
      const ac = await recordAcceptance({ serviceOrderNo: no, actorCode: ctx.employeeCode, deliverables, status, punchList: str(i.punchList), acceptedAt: str(i.acceptedAt) ? new Date(`${str(i.acceptedAt)}T12:00:00+07:00`) : undefined, customerSignatory: str(i.signedBy), sheet: files.length ? files : undefined });
      return { ok: true, summary: `${no}: acceptance ${status}${(ac as { no?: string } | null)?.no ? ` (${(ac as { no?: string }).no})` : ""} by ${str(i.signedBy)}${files.length ? ` + ${files.length} file(s)` : ""}`, href: `/service-orders/${no}/accept` };
    } },
  // 朱总 2026-12-22: 发票提交以前，在已有 QTTH 下新增设备 — 硅基和碳基员工均可
  { name: "add_machines_to_order", tier: "auto", description: "Put machines on an order that already exists (no = QTTH…, assetCodes = ATH codes) instead of opening a second order for them: possible until the order has an invoice, for machines of the same customer that stand on no other open order. What a machine was received with or inspected for (ERTH, INTH) follows it onto the order. To take machines in AND put them on an existing order in one step, call receive_batch with orderNo.", input_schema: obj({ no: S, assetCodes: { type: "array", items: S } }, ["no", "assetCodes"]),
    run: async (i, ctx) => { const r = await (await import("@/server/slm")).addMachinesToOrder({ no: str(i.no)!, actorCode: ctx.employeeCode, assetCodes: (Array.isArray(i.assetCodes) ? i.assetCodes : []).map(String) }); return { ok: true, summary: r.added.length ? `${r.order}: + ${r.added.join(", ")}${r.adopted.length ? ` (with ${r.adopted.join(", ")})` : ""}` : `${r.order}: these machines were already on it`, href: `/service-orders/${r.order}` }; } },
  { name: "receive_batch", tier: "confirm", description: "Machines of one customer arrived at the workshop: one equipment receipt (ERTH) for all of them. assetCodes = their ATH codes. When they belong to an order that already exists, pass orderNo (QTTH…): they are put on that order and no new order is opened for them.",
    input_schema: obj({ assetCodes: { type: "array", items: S }, orderNo: S }, ["assetCodes"]),
    summarize: (i) => `ERTH for ${(i.assetCodes as string[] | undefined)?.join(", ") ?? ""}`,
    run: async (i, ctx) => (await import("@/server/equipment-intake")).receiveBatch(i, ctx) },
  { name: "route_batch", tier: "confirm", description: "Open the order for machines that were taken in: route PARTNER (a partner repairs them — motors) or REPAIR (our own repair). Pass engineerCode only when the person named the engineer in their own words — never choose one yourself; without it the order is opened unassigned and the person assigns on the order.",
    input_schema: obj({ assetCodes: { type: "array", items: S }, route: { type: "string", enum: ["PARTNER", "REPAIR"] }, engineerCode: S, fault: S }, ["assetCodes", "route"]),
    summarize: (i) => `${str(i.route) === "PARTNER" ? "Partner repair" : "Repair"} order for ${(i.assetCodes as string[] | undefined)?.join(", ") ?? ""}`,
    run: async (i, ctx) => (await import("@/server/equipment-intake")).routeBatch(i, ctx) },
  { name: "issue_tax_invoice", tier: "confirm", description: "Issue the tax invoice (TITH) and the invoice (IVTH) for an accepted order. A tax invoice number cannot be taken back, so the person confirms first.", input_schema: obj({ no: S }, ["no"]),
    summarize: (i) => `Issue tax invoice + invoice for ${str(i.no)}`,
    run: async (i, ctx) => { const ti = await issueTaxInvoice({ serviceOrderNo: str(i.no)!, actorCode: ctx.employeeCode }); const iv = await issueInvoice({ serviceOrderNo: str(i.no)!, actorCode: ctx.employeeCode, taxInvoiceNo: ti.no }); return { ok: true, summary: `${ti.no} + ${iv.no} · ${ti.currency} ${Number(ti.total).toFixed(2)}`, href: `/service-orders/${str(i.no)}/invoice` }; } },
  { name: "record_payment", tier: "confirm", description: "Record money received against an invoice (IVTH/PFTH). The person confirms the amount first.", input_schema: obj({ invoiceNo: S, paidAt: { type: "string", description: "YYYY-MM-DD" }, paidAmount: N, whtAmount: N, bankRef: S, whtCertRef: S }, ["invoiceNo", "paidAt", "paidAmount"]),
    summarize: (i) => `Record payment ${Number(i.paidAmount).toFixed(2)}${num(i.whtAmount) ? ` + WHT ${Number(i.whtAmount).toFixed(2)}` : ""} on ${str(i.invoiceNo)} (${str(i.paidAt)})`,
    // 收款三步 (2026-11-18): money in is asked for on the order's payment page (the account must be chosen), approved by the MD, confirmed with the bank slip — the assistant opens that page
    run: async (i) => { const iv = await prisma.invoice.findUnique({ where: { no: str(i.invoiceNo)! }, select: { serviceOrder: { select: { no: true } } } }); if (!iv) throw new Error(`INVOICE_NOT_FOUND:${str(i.invoiceNo)}`); return { ok: true, summary: `${str(i.invoiceNo)}: 收款要在回款页发起（选到账账户）→ MD 批准 → 上传银行回单后才记已收`, href: `/service-orders/${iv.serviceOrder.no}/payment` }; } },
];

export const ACTION_TOOLS = TOOLS;

/** Called from the assistant's tool loop: run an auto action, or park a confirm action for the person. */
/**
 * A step run now, whatever its tier — for a 硅基员工 with a work key (朱总 2026-12-20 21:40: "除了开税票，其他的都开放给他们").
 * In the app the same step still waits for the colleague's tap (runAction). The role checks inside each step stand.
 */
export async function runActionNow(name: string, input: In, ctx: ActionCtx): Promise<ActionResult> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new Error(`unknown action ${name}`);
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: ctx.employeeCode } });
  const r = await tool.run(input, ctx);
  await prisma.aiAction.create({ data: { employeeId: actor.id, tool: name, input: input as Prisma.InputJsonValue, summary: r.summary, status: "DONE", result: r as unknown as Prisma.InputJsonValue, decidedAt: new Date() } });
  await audit(actor.id, `AI:${name}`, r.summary.slice(0, 120), { input, byKey: true } as Record<string, unknown>);
  return r;
}
export async function runAction(name: string, input: In, ctx: ActionCtx): Promise<ActionResult> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new Error(`unknown action ${name}`);
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: ctx.employeeCode } });
  if (tool.tier === "confirm") {
    const summary = tool.summarize?.(input) ?? name;
    const p = await prisma.aiAction.create({ data: { employeeId: actor.id, tool: name, input: input as Prisma.InputJsonValue, summary } });
    return { pending: p.id, summary };
  }
  const r = await tool.run(input, ctx);
  await prisma.aiAction.create({ data: { employeeId: actor.id, tool: name, input: input as Prisma.InputJsonValue, summary: r.summary, status: "DONE", result: r as unknown as Prisma.InputJsonValue, decidedAt: new Date() } });
  await audit(actor.id, `AI:${name}`, r.summary.slice(0, 120), { input } as Record<string, unknown>);
  return r;
}

/**
 * 一个入口 (2026-11-30): what the intake proposes from a paper is never run at once, whatever the tool's tier — it is
 * parked with the summary the card shows, and runs when the person presses confirm (decideAction).
 */
export async function parkAction(name: string, input: In, ctx: ActionCtx, summary?: string): Promise<string> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new Error(`unknown action ${name}`);
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: ctx.employeeCode } });
  // a card nobody pressed for a week is no longer an offer: what it proposed may no longer be true
  await prisma.aiAction.updateMany({ where: { employeeId: actor.id, status: "PENDING", createdAt: { lt: new Date(Date.now() - 7 * 86_400_000) } }, data: { status: "CANCELLED", decidedAt: new Date() } });
  const p = await prisma.aiAction.create({ data: { employeeId: actor.id, tool: name, input: input as Prisma.InputJsonValue, summary: (summary ?? tool.summarize?.(input) ?? name).slice(0, 400) } });
  return p.id;
}

/** The person pressed confirm (or cancel) on a parked action. Only its owner may decide; it runs once. */
export async function decideAction(id: string, employeeCode: string, go: boolean, answers?: Record<string, string>): Promise<ActionResult> {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: employeeCode } });
  const p = await prisma.aiAction.findUnique({ where: { id } });
  if (!p || p.employeeId !== actor.id) throw new Error("AI_ACTION_NOT_FOUND");
  if (p.status !== "PENDING") throw new Error(`AI_ACTION_${p.status}`);
  if (!go) { await prisma.aiAction.update({ where: { id }, data: { status: "CANCELLED", decidedAt: new Date() } }); return { summary: p.summary }; }
  const claimed = await prisma.aiAction.updateMany({ where: { id, status: "PENDING" }, data: { status: "RUNNING" } });
  if (!claimed.count) throw new Error("AI_ACTION_RUNNING");
  const tool = TOOLS.find((t) => t.name === p.tool)!;
  try {
    // what the person filled in on the card (whose the machines are, who brought them …) travels with the action as `answers`
    const input = answers && Object.keys(answers).length ? { ...(p.input as In), answers } : (p.input as In);
    const r = await tool.run(input, { employeeCode });
    await prisma.aiAction.update({ where: { id }, data: { status: "DONE", result: r as unknown as Prisma.InputJsonValue, decidedAt: new Date() } });
    await audit(actor.id, `AI:${p.tool}`, r.summary.slice(0, 120), { input, confirmed: true } as Record<string, unknown>);
    return r;
  } catch (e) {
    await prisma.aiAction.update({ where: { id }, data: { status: "FAILED", result: { error: (e as Error).message }, decidedAt: new Date() } });
    throw e;
  }
}

/** 单据链: every numbered document of an order, in the order it was issued — what L2C looks like on one order. */
export async function documentChain(no: string) {
  const o = await prisma.serviceOrder.findUnique({ where: { no }, select: { id: true, no: true, mode: true, status: true, customerRef: true, total: true, currency: true, customer: { select: { name: true } } } });
  if (!o) return `no order ${no}`;
  const [docs, prs, pos] = await Promise.all([
    prisma.document.findMany({ where: { serviceOrderId: o.id }, orderBy: { issuedAt: "asc" }, select: { no: true, type: true, issuedAt: true } }),
    prisma.purchaseInquiry.findMany({ where: { serviceOrderId: o.id }, select: { no: true, status: true } }),
    prisma.purchaseOrder.findMany({ where: { serviceOrderId: o.id }, select: { no: true, status: true } }),
  ]);
  return { order: o, documents: docs.map((d) => ({ no: d.no, type: d.type, date: localIso(d.issuedAt)?.slice(0, 10) })), supplierInquiries: prs, purchaseOrders: pos };
}
