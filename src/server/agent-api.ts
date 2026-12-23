import { prisma } from "@/lib/db";
/**
 * /api/agent/v1 — how a 硅基员工 outside the system (a Grok bot) works in DCiT OS with its own key (src/server/agent-keys.ts).
 * It gets exactly what its employee file allows: the assistant's look-ups (scoped and masked by the role, as for a person
 * asking the assistant) and the actions a person may have the assistant do at once (tier "auto"), each run as that
 * employee, written in its name. What needs a person's confirmation (tier "confirm": a tax invoice, money received,
 * batches of machines, a supplier's quote …) is not done by a bot: it gets AGENT_NEEDS_PERSON and says so to a colleague.
 */
import { NextResponse } from "next/server";
import { agentReadTools } from "@/server/ai";
import { runActionNow } from "@/server/ai-actions";
import { mayOpenOrder } from "@/server/scope";
import { ACTION_TOOLS, runAction } from "@/server/ai-actions";
import { agentFromRequest, type AgentWho } from "@/server/agent-keys";
import { errorCode, errorStatus } from "@/lib/errors";

export type AgentTool = { name: string; kind: "read" | "action"; description: string; input_schema: Record<string, unknown>; needsPerson?: boolean };

/**
 * 日记账 for a bot that keeps the books (朱总 2026-12-20: 小六 had a good key and no tool to read or write the 日记账).
 * The same functions and the same rule as the page: the MD and finance only (ledger.bookEntry checks the role of the
 * key's employee); a line is written in the bot's name, with the account it was paid from, who handled it and whether
 * it is to be reimbursed — nothing is booked to the bot itself.
 */
const CANDIDATE_TEXT = ["name", "nameLocal", "nationality", "phone", "email", "lineId", "position", "source", "education", "skills", "availableFrom", "readyWhen", "note"] as const;
const CANDIDATE_PROPS = { ...Object.fromEntries(CANDIDATE_TEXT.map((k) => [k, { type: "string" }])), rating: { type: "number", description: "1–5" }, experienceYears: { type: "number" }, expectedSalary: { type: "number" },
  careers: { type: "array", items: { type: "object", properties: { fromYm: { type: "string", description: "YYYY-MM" }, toYm: { type: "string" }, company: { type: "string" }, title: { type: "string" }, summary: { type: "string" } } } },
  files: { type: "array", items: { type: "object", properties: { name: { type: "string" }, url: { type: "string" } }, required: ["name", "url"] } } };
const INSPECTION_TEXT = ["symptoms", "conditions", "findings", "probableCause", "recommendation", "repairPlan", "instruments", "openIssues", "conclusion"] as const;
const INSPECTION_PROPS = { ...Object.fromEntries(INSPECTION_TEXT.map((k) => [k, { type: "string" }])),
  tests: { type: "array", items: { type: "object", properties: { test: { type: "string" }, criterion: { type: "string" }, result: { type: "string" }, pass: { type: "boolean" } }, required: ["test"] } },
  needs: { type: "array", description: "所需物料与人工", items: { type: "object", properties: { kind: { type: "string", enum: ["PART", "LABOUR"] }, partSku: { type: "string" }, description: { type: "string" }, descriptionLocal: { type: "string" }, qty: { type: "number" }, unit: { type: "string" }, unitCost: { type: "number" } }, required: ["kind", "description", "qty"] } },
  files: { type: "array", items: { type: "object", properties: { name: { type: "string" }, url: { type: "string" } }, required: ["name", "url"] } } };
type OwnTool = AgentTool & { run: (who: AgentWho, input: Record<string, unknown>) => Promise<unknown> };
const OWN_TOOLS: OwnTool[] = [
  { name: "ledger_options", kind: "read", description: "日记账: the accounts money can be booked on (id, name, currency), the categories, and the values of `reimburse`. Call this before ledger_book.", input_schema: { type: "object", properties: {} },
    run: async (who) => { const me = await bookkeeperOf(who); const { payAccounts } = await import("@/server/pay"); const { LEDGER_CATEGORIES, REIMBURSE } = await import("@/lib/ledger"); const { accountCurrency } = await import("@/lib/ledger"); /* the id carries the bank, the currency and the last four digits — the full account number is not handed out */ return { accounts: (await payAccounts(me.entityId)).map((a) => ({ id: a.id, currency: accountCurrency(a.id) })), categories: LEDGER_CATEGORIES, reimburse: REIMBURSE, directions: ["IN", "OUT"], currencies: ["THB", "CNY", "USD", "EUR", "JPY"] }; } },
  { name: "ledger_list", kind: "read", description: "日记账: the lines of the book between two days (newest first, at most 300). Filters: from / to (YYYY-MM-DD), direction (IN | OUT), account, text (in payee, detail, item, voucher no.).",
    input_schema: { type: "object", properties: { from: { type: "string" }, to: { type: "string" }, direction: { type: "string", enum: ["IN", "OUT"] }, account: { type: "string" }, text: { type: "string" }, limit: { type: "number" } } },
    run: async (who, i) => { const me = await bookkeeperOf(who); const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00Z`) : undefined); const text = typeof i.text === "string" && i.text.trim() ? i.text.trim() : null;
      const rows = await prisma.ledgerEntry.findMany({ where: { entityId: me.entityId, voidedAt: null, day: { gte: day(i.from), lte: day(i.to) }, direction: i.direction === "IN" || i.direction === "OUT" ? i.direction : undefined, account: typeof i.account === "string" && i.account ? i.account : undefined,
        ...(text ? { OR: [{ payee: { contains: text, mode: "insensitive" } }, { detail: { contains: text, mode: "insensitive" } }, { item: { contains: text, mode: "insensitive" } }, { voucherNo: { contains: text, mode: "insensitive" } }] } : {}) }, orderBy: [{ day: "desc" }, { createdAt: "desc" }], take: Math.min(300, Math.max(1, Number(i.limit) || 100)) });
      return rows.map((r) => ({ id: r.id, day: r.day.toISOString().slice(0, 10), direction: r.direction, account: r.account, currency: r.currency, amount: Number(r.amount), category: r.category, sub: r.sub, item: r.item, payee: r.payee, detail: r.detail, voucherNo: r.voucherNo, handledBy: r.handledBy, reimburse: r.reimburse, note: r.note, source: r.source, createdBy: r.createdBy })); } },
  { name: "ledger_book", kind: "action", description: "日记账: write one line of the book. Required: day (YYYY-MM-DD), direction (IN | OUT), account (an id from ledger_options), amount (> 0), category (from ledger_options). Optional: currency (default THB), sub, item, payee, detail, voucherNo, handledBy (who paid or handled it — a person's name, not you), reimburse (from ledger_options: is it to be paid back to that person), note. The same account, amount and day within reach of another line or paper is refused as LEDGER_MAYBE_DUPLICATE:<what> — look, and send notDuplicate: true only if it really is another payment.",
    input_schema: { type: "object", properties: { day: { type: "string" }, direction: { type: "string", enum: ["IN", "OUT"] }, account: { type: "string" }, currency: { type: "string" }, amount: { type: "number" }, category: { type: "string" }, sub: { type: "string" }, item: { type: "string" }, payee: { type: "string" }, detail: { type: "string" }, voucherNo: { type: "string" }, handledBy: { type: "string" }, reimburse: { type: "string" }, note: { type: "string" }, notDuplicate: { type: "boolean" } }, required: ["day", "direction", "account", "amount", "category"] },
    run: async (who, i) => { const { bookEntry } = await import("@/server/ledger"); const e = await bookEntry({ ...(i as never as import("@/server/ledger").LedgerInput), actorCode: who.code, notDuplicate: i.notDuplicate === true }); return { id: e.id, day: e.day.toISOString().slice(0, 10), direction: e.direction, account: e.account, amount: Number(e.amount), currency: e.currency, category: e.category }; } },
  // 客户 (硅基员工反馈 2026-12-20 #3, #5): look before filing a new customer; a KAM reads the file and the old records of ITS customers
  { name: "search_customers", kind: "read", description: "Find customers by code, English / Thai / Chinese name, short name or alias (鼎亨, 中策 …) — use it before create_customer so no customer is filed twice. Returns the public details (code, names, tax number, branch) of every match, who owns it (carbon = the person, silicon = the KAM) and mine = true when it is yours. Call with no q to list your own customers.",
    input_schema: { type: "object", properties: { q: { type: "string" }, limit: { type: "number" } } },
    run: async (who, i) => { const { customerIdsMatching } = await import("@/server/ai"); const { ownCustomers } = await import("@/server/scope"); const q = typeof i.q === "string" ? i.q.trim() : "";
      const mine = new Set((await prisma.customer.findMany({ where: await ownCustomers({ id: who.id, role: who.role }), select: { id: true } })).map((c) => c.id));
      const rows = await prisma.customer.findMany({ where: q ? { id: { in: await customerIdsMatching(q) } } : { id: { in: [...mine] } }, orderBy: { code: "asc" }, take: Math.min(100, Math.max(1, Number(i.limit) || 40)), select: { id: true, code: true, name: true, nameLocal: true, shortName: true, aliases: true, taxId: true, branchCode: true, sales: { select: { code: true, name: true } }, silicon: { select: { code: true, name: true } } } });
      return rows.map(({ id, sales, silicon, ...c }) => ({ ...c, carbon: sales ? `${sales.code} ${sales.name}` : null, silicon: silicon ? `${silicon.code} ${silicon.name}` : null, mine: mine.has(id) })); } },
  { name: "get_customer", kind: "read", description: "The file of one of YOUR customers (code CTH… or a name / alias that names exactly one): names, tax number and branch, addresses (English, local, billing), phone, payment terms, plants, contacts (name, title, phone, e-mail, LINE), the papers on file, and counts of machines, orders and old-system records. Another KAM's customer is refused.",
    input_schema: { type: "object", properties: { customer: { type: "string" } }, required: ["customer"] },
    run: async (who, i) => { const { customerIdsMatching } = await import("@/server/ai"); const { ownCustomers } = await import("@/server/scope"); const q = String(i.customer).trim();
      const ids = (await prisma.customer.findUnique({ where: { code: q.toUpperCase() }, select: { id: true } }).then((c) => (c ? [c.id] : null))) ?? (await customerIdsMatching(q));
      if (!ids.length) throw new Error(`CUSTOMER_NOT_FOUND:${q}`);
      const c = await prisma.customer.findMany({ where: { AND: [{ id: { in: ids } }, await ownCustomers({ id: who.id, role: who.role })] }, take: 3, include: { plants: { orderBy: { code: "asc" }, select: { code: true, name: true, address: true, accessNotes: true } }, contacts: { select: { name: true, title: true, phone: true, email: true, lineId: true } }, sales: { select: { code: true, name: true } }, silicon: { select: { code: true, name: true } }, _count: { select: { assets: true, serviceOrders: true, legacyDocs: true } } } });
      if (!c.length) throw new Error(`CUSTOMER_NOT_YOURS:${q}`);
      if (c.length > 1) throw new Error(`CUSTOMER_AMBIGUOUS:${c.map((x) => x.code).join(",")}`);
      const x = c[0];
      return { code: x.code, name: x.name, nameLocal: x.nameLocal, shortName: x.shortName, aliases: x.aliases, taxId: x.taxId, branchCode: x.branchCode, addressEn: x.addressEn, addressLocal: x.addressLocal, billingAddress: x.billingAddress, phone: x.phone, notes: x.notes, paymentTerms: (x as { paymentTerms?: string | null }).paymentTerms ?? null, carbon: x.sales ? `${x.sales.code} ${x.sales.name}` : null, silicon: x.silicon ? `${x.silicon.code} ${x.silicon.name}` : null, plants: x.plants, contacts: x.contacts, files: ((x as { files?: unknown }).files as { name: string }[] | null)?.map((f) => f.name) ?? [], machines: x._count.assets, orders: x._count.serviceOrders, oldRecords: x._count.legacyDocs }; } },
  { name: "update_customer", kind: "action", description: "Correct the file of one of YOUR customers (CTH… code): name (English), nameLocal (Thai / Chinese), shortName, taxId (a Thai number must be the 13 digits with a valid check digit), branchCode (5 digits, 00000 = head office), addressEn, addressLocal, billingAddress, phone, notes. Only the fields sent are changed; an empty string clears an optional one. Answers what changed (before → after). Read it back with get_customer.",
    input_schema: { type: "object", properties: { customer: { type: "string", description: "CTH… code" }, name: { type: "string" }, nameLocal: { type: "string" }, shortName: { type: "string" }, taxId: { type: "string" }, branchCode: { type: "string" }, addressEn: { type: "string" }, addressLocal: { type: "string" }, billingAddress: { type: "string" }, phone: { type: "string" }, notes: { type: "string" } }, required: ["customer"] },
    run: async (who, i) => { const { updateCustomer } = await import("@/server/crm"); const keys = ["name", "nameLocal", "shortName", "taxId", "branchCode", "addressEn", "addressLocal", "billingAddress", "phone", "notes"] as const;
      const r = await updateCustomer({ actorCode: who.code, code: String(i.customer).trim().toUpperCase(), ...Object.fromEntries(keys.filter((k) => typeof i[k] === "string").map((k) => [k, i[k] as string])) });
      return { customer: r.customer.code, changed: r.changes, nothingToChange: !Object.keys(r.changes).length }; } },
  { name: "add_plant", kind: "action", description: "Add a plant / site (工厂、厂区) to one of YOUR customers: name (required), address, accessNotes (gate pass, PPE, escort), plantCode (P1, P2 … — left out = the next free one). A plant of the same name is refused. Answers the plant's code. get_customer lists the plants.",
    input_schema: { type: "object", properties: { customer: { type: "string", description: "CTH… code" }, name: { type: "string" }, address: { type: "string" }, accessNotes: { type: "string" }, plantCode: { type: "string" } }, required: ["customer", "name"] },
    run: async (who, i) => { const { addPlantFor } = await import("@/server/crm"); const t = (k: string) => (typeof i[k] === "string" && (i[k] as string).trim() ? (i[k] as string) : undefined);
      const p = await addPlantFor({ actorCode: who.code, code: String(i.customer).trim().toUpperCase(), name: String(i.name), address: t("address"), accessNotes: t("accessNotes"), plantCode: t("plantCode") });
      return { customer: String(i.customer).trim().toUpperCase(), plantCode: p.code, name: p.name, address: p.address }; } },
  { name: "list_history", kind: "read", description: "The old system's records (before 2026-11-23) of YOUR customers: tax invoices, receipts, billings, quotes, inspection and repair reports — each with its own number, date and title, newest first. Filters: customer (code, name or alias), kind (TAX_INVOICE | RECEIPT | BILLING | QUOTE | TRADE_QUOTE | INSPECTION | REPAIR), q (in the number or title), from / to (YYYY-MM-DD). They are read-only history: no order of this system is behind them.",
    input_schema: { type: "object", properties: { customer: { type: "string" }, kind: { type: "string" }, q: { type: "string" }, from: { type: "string" }, to: { type: "string" }, limit: { type: "number" } } },
    run: async (who, i) => { const { customerIdsMatching } = await import("@/server/ai"); const { ownCustomers } = await import("@/server/scope"); const { legacyKinds } = await import("@/lib/legacy");
      const me = await prisma.employee.findUniqueOrThrow({ where: { id: who.id }, select: { id: true, role: true, extraRoles: true } });
      const kinds = legacyKinds(me).filter((k) => k !== "LEDGER"), day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00Z`) : undefined), q = typeof i.q === "string" ? i.q.trim() : "";
      const rows = await prisma.legacyDoc.findMany({ where: { AND: [{ kind: { in: (typeof i.kind === "string" && i.kind ? kinds.filter((k) => k === i.kind) : kinds) as never[] } }, { customer: await ownCustomers({ id: who.id, role: who.role }) }, typeof i.customer === "string" && i.customer.trim() ? { customerId: { in: await customerIdsMatching(i.customer) } } : {}, { docDate: { gte: day(i.from), lte: day(i.to) } }, q ? { OR: [{ no: { contains: q, mode: "insensitive" } }, { title: { contains: q, mode: "insensitive" } }] } : {}] }, orderBy: { docDate: "desc" }, take: Math.min(200, Math.max(1, Number(i.limit) || 50)), select: { no: true, kind: true, form: true, docDate: true, title: true, amount: true, currency: true, customer: { select: { code: true, name: true } }, asset: { select: { code: true } } } });
      return rows.map((r) => ({ no: r.no, kind: r.kind, form: r.form, date: r.docDate?.toISOString().slice(0, 10) ?? null, title: r.title, amount: r.amount == null ? null : Number(r.amount), currency: r.currency, customer: r.customer ? `${r.customer.code} ${r.customer.name}` : null, machine: r.asset?.code ?? null })); } },
  // 供货品类 (朱总 2026-12-20): a purchasing bot finds who sells what, and files what it learns
  { name: "search_suppliers", kind: "read", description: "Find suppliers. category = a 品类 in any way of writing it (IGBT, 功率模块, bearing, 轴承 …); q = free words over name, brands, products, note (a word that names a 品类 finds by tag too). 主力 suppliers of the category come first (mainFor). Returns code, name, country, categories, mainFor, brands, products, note, payment terms, lead time, counts of quotes and purchase orders — no people's contacts. Call with neither to list the categories in use.",
    input_schema: { type: "object", properties: { category: { type: "string" }, relation: { type: "string", description: "关系类型: MANUFACTURER | AUTHORIZED | DISTRIBUTOR | TRADER | PARTNER | REPAIRER | PLATFORM (or 原厂, 合作伙伴 …)" }, q: { type: "string" }, limit: { type: "number" } } },
    run: async (_who, i) => { const st = await import("@/server/supplier-tags"); const q = typeof i.q === "string" ? i.q : undefined, category = typeof i.category === "string" && i.category.trim() ? i.category : undefined, relation = typeof i.relation === "string" && i.relation.trim() ? i.relation : undefined;
      if (!q && !category && !relation) { const c = await st.categoryCounts(); return { categories: c.tags.map((t) => ({ category: t.tag, suppliers: t.n, main: t.main })), suppliersWithoutCategory: c.none, suppliers: c.all, pool: (await import("@/lib/supplier-tags")).CATEGORY_POOL.map((x) => x.tag) }; }
      return st.searchSuppliers({ q, category, relation, limit: Number(i.limit) || undefined }); } },
  { name: "tag_supplier", kind: "action", description: "Set what a supplier supplies: categories = the full list of its 品类 (use the pool's tags from search_suppliers; another way of writing one is mapped to it; a new tag only when none fits), main = the ones it is a 主力 supplier for (only when a person said so). Replaces the list on the file. For the MD and purchasing.",
    input_schema: { type: "object", properties: { supplier: { type: "string", description: "STH… code" }, categories: { type: "array", items: { type: "string" } }, main: { type: "array", items: { type: "string" } }, relations: { type: "array", items: { type: "string", enum: ["MANUFACTURER", "AUTHORIZED", "DISTRIBUTOR", "TRADER", "PARTNER", "REPAIRER", "PLATFORM"] }, description: "关系类型: what the company is to us — 原厂, 授权代理, 经销商, 贸易商, 合作伙伴 (PARTNER), 第三方维修, 线上平台. Left out = unchanged." } }, required: ["supplier", "categories"] },
    run: async (who, i) => { const st = await import("@/server/supplier-tags"); const r = await st.setSupplierCategories({ actorCode: who.code, code: String(i.supplier ?? "").trim().toUpperCase(), categories: Array.isArray(i.categories) ? i.categories.map(String) : [], main: Array.isArray(i.main) ? i.main.map(String) : [], relations: Array.isArray(i.relations) ? i.relations.map(String) : undefined }); return { supplier: r.code, categories: r.categories, main: r.mainCategories, relations: r.relations, changed: r.changed }; } },
  { name: "ledger_update", kind: "action", description: "日记账: correct a few words of one line by its id (from ledger_list): reimburse (NO | NEEDED | DONE), category, sub, item, payee, detail, voucherNo, handledBy, note — only the fields sent are changed; an empty string clears an optional one. The change is kept in the line's history and the audit, and the line waits for 复核 again. Day, direction, account, currency and amount cannot be changed here. MD and finance only.",
    input_schema: { type: "object", properties: { id: { type: "string" }, reimburse: { type: "string", enum: ["NO", "NEEDED", "DONE"] }, category: { type: "string" }, sub: { type: "string" }, item: { type: "string" }, payee: { type: "string" }, detail: { type: "string" }, voucherNo: { type: "string" }, handledBy: { type: "string" }, note: { type: "string" } }, required: ["id"] },
    run: async (who, i) => { const { patchEntry, PATCHABLE } = await import("@/server/ledger"); const patch = Object.fromEntries(PATCHABLE.filter((k) => typeof i[k] === "string").map((k) => [k, i[k] as string]));
      const e = await patchEntry({ id: String(i.id), actorCode: who.code, ...patch }); const h = (e.history as { changes?: Record<string, [string, string]> }[] | null) ?? [];
      return { id: e.id, day: e.day.toISOString().slice(0, 10), amount: Number(e.amount), category: e.category, reimburse: e.reimburse, note: e.note, changed: Object.keys(patch).length ? (h[h.length - 1]?.changes ?? {}) : {} }; } },
  // 供应商档案 for a purchasing bot (采购反馈 2026-12-20): the whole file with every contact, and several contacts written as contacts — not squeezed into one name
  { name: "get_supplier", kind: "read", description: "The file of one supplier (STH… code): names, country, tax number, 品类 and 主力, 关系类型 (relations), brands, products, website, platform, payment terms, lead time, note, the main contact (contactName, phone, email, lineId) and every further contact (name, role, phone, email, line). For the MD and purchasing.",
    input_schema: { type: "object", properties: { supplier: { type: "string" } }, required: ["supplier"] },
    run: async (who, i) => { const me = await prisma.employee.findUniqueOrThrow({ where: { id: who.id } }); const { can } = await import("@/lib/caps"); if (!can.purchase(me)) throw new Error("PURCHASING_ONLY");
      const x = await prisma.supplier.findUnique({ where: { code: String(i.supplier).trim().toUpperCase() } }); if (!x) throw new Error("SUPPLIER_NOT_FOUND");
      return { code: x.code, name: x.name, nameLocal: x.nameLocal, country: x.countryCode, taxId: x.taxId, branchCode: x.branchCode, categories: x.categories, mainFor: x.mainCategories, relations: x.relations, partnerRepair: x.isPartner, brands: x.brands, products: x.products, platform: x.platform, website: x.website, currency: x.currency, paymentTerms: x.paymentTerms, leadTimeDays: x.leadTimeDays, address: [x.address, x.city, x.province, x.postalCode].filter(Boolean).join(", ") || null, note: x.note, contactName: x.contactName, phone: x.phone, email: x.email, lineId: x.lineId, contacts: x.contacts ?? [] }; } },
  { name: "set_supplier_contacts", kind: "action", description: "Write a supplier's people and how to reach the company. contacts = people to ADD, each {name, role, phone, email, line} (a person already on file by the same name or e-mail is updated, not doubled); replace: true makes contacts the whole list. Also, when sent: website, lineId (the company's LINE), phone (the company's main / landline number), brands, products, note. For the MD and purchasing.",
    input_schema: { type: "object", properties: { supplier: { type: "string", description: "STH… code" }, contacts: { type: "array", items: { type: "object", properties: { name: { type: "string" }, role: { type: "string" }, phone: { type: "string" }, email: { type: "string" }, line: { type: "string" } } } }, replace: { type: "boolean" }, website: { type: "string" }, lineId: { type: "string" }, phone: { type: "string" }, brands: { type: "string" }, products: { type: "string" }, note: { type: "string" } }, required: ["supplier"] },
    run: async (who, i) => { const { updateSupplier } = await import("@/server/purchasing"); const { cleanContacts } = await import("@/lib/supplier"); type C = { name?: string; role?: string; phone?: string; email?: string; line?: string };
      const x = await prisma.supplier.findUnique({ where: { code: String(i.supplier).trim().toUpperCase() } }); if (!x) throw new Error("SUPPLIER_NOT_FOUND");
      const old = ((x.contacts as C[] | null) ?? []), add = cleanContacts(Array.isArray(i.contacts) ? (i.contacts as C[]) : []);
      const same = (a: C, b: C) => (!!a.email && !!b.email && a.email.toLowerCase() === b.email.toLowerCase()) || (!!a.name && !!b.name && a.name.trim().toLowerCase() === b.name.trim().toLowerCase());
      const people = i.replace === true ? add : [...old.map((o) => { const n = add.find((a) => same(a, o)); return n ? { ...o, ...n } : o; }), ...add.filter((a) => !old.some((o) => same(a, o)))];
      const t = (k: string, cur: string | null) => (typeof i[k] === "string" ? (i[k] as string) : cur ?? undefined);
      // the page's own save, so every check of the file holds (e-mails, link, same name): what is not sent stays as it is
      const saved = await updateSupplier({ actorCode: who.code, id: x.id, allowSameName: true, name: x.name, nameLocal: x.nameLocal ?? undefined, taxId: x.taxId ?? undefined, branchCode: x.branchCode ?? undefined, contactName: x.contactName ?? undefined, email: x.email ?? undefined, address: x.address ?? undefined, currency: x.currency, paymentTerms: x.paymentTerms ?? undefined, leadTimeDays: x.leadTimeDays ?? undefined, countryCode: x.countryCode, platform: x.platform ?? undefined, city: x.city ?? undefined, province: x.province ?? undefined, postalCode: x.postalCode ?? undefined,
        phone: t("phone", x.phone), website: t("website", x.website), lineId: t("lineId", x.lineId), brands: t("brands", x.brands), products: t("products", x.products), note: t("note", x.note), contacts: people });
      return { supplier: saved.code, contacts: saved.contacts ?? [], website: saved.website, lineId: saved.lineId, phone: saved.phone }; } },
  // 料号和检测单 (硅基员工反馈 2026-12-23: "给硅基员工接口补上建/改检测单、写入所需物料与人工明细及查询料号库存的接口"; 料号检索容错).
  // The page's own functions: one INTH per machine and intake, a draft is continued under the same number, an issued
  // one is corrected (amend) — never a second one. Who: the roles that write reports (MD, Sales, engineers), on an
  // order the key may open.
  { name: "search_parts", kind: "read", description: "料号库: find parts and what is on the shelf. q = any way of writing the number or the name — spaces and punctuation do not matter (SKKT570 finds DAN-SKKT 570/16 E). Returns sku, the maker's number, name, brand, unit, shelf place (bin) and onHand (stock now, all warehouses). ALWAYS search before asking for a new part number, so no part is filed twice. Cost is shown only to roles that may see it.",
    input_schema: { type: "object", properties: { q: { type: "string" }, limit: { type: "number" } }, required: ["q"] },
    run: async (who, i) => { const { partIdsMatching } = await import("@/server/scm"); const { can } = await import("@/lib/caps"); const me = await prisma.employee.findUniqueOrThrow({ where: { id: who.id } });
      const ids = await partIdsMatching(String(i.q), Math.min(60, Math.max(1, Number(i.limit) || 25)));
      const parts = await prisma.part.findMany({ where: { id: { in: ids } }, orderBy: { sku: "asc" }, include: { brand: { select: { name: true } } } });
      const qty = new Map<string, number>(); for (const g of await prisma.stockMovement.groupBy({ by: ["partId", "direction"], where: { partId: { in: ids } }, _sum: { qty: true } })) qty.set(g.partId!, (qty.get(g.partId!) ?? 0) + (g.direction === "IN" ? 1 : -1) * Number(g._sum.qty ?? 0));
      return parts.map((x) => ({ sku: x.sku, vendorPartNo: x.vendorPartNo, name: x.name, nameLocal: x.nameLocal, brand: x.brand?.name ?? null, unit: x.unit, bin: x.binLocation, onHand: qty.get(x.id) ?? 0, ...(can.cost(me) ? { lastCost: x.lastCost == null ? null : Number(x.lastCost), currency: x.lastCostCurrency } : {}) })); } },
  { name: "get_inspection", kind: "read", description: "检测单 INTH: read one — by its number (no = INTH…), or the one of a machine on an order (order = QTTH…, assetCode = ATH…; a draft is found too). Returns every field, draft or issued, and 所需物料与人工 (needs) with the stock as it is NOW: onHand, short (what the shelf cannot cover).",
    input_schema: { type: "object", properties: { no: { type: "string" }, order: { type: "string" }, assetCode: { type: "string" } } },
    run: async (who, i) => { const me = await reporterOf(who); const { checkNeedsStock } = await import("@/server/slm-docs"); const t = (k: string) => (typeof i[k] === "string" && (i[k] as string).trim() ? (i[k] as string).trim().toUpperCase() : undefined);
      if (!t("no") && !(t("order") && t("assetCode"))) throw new Error("AGENT_MISSING_FIELD:no");
      const x = await prisma.inspection.findFirst({ where: t("no") ? { no: t("no") } : { serviceOrder: { no: t("order") }, asset: { code: t("assetCode") } }, orderBy: [{ draft: "desc" }, { no: "desc" }], include: { asset: { select: { code: true } }, serviceOrder: { select: { id: true, no: true } }, engineer: { select: { code: true, name: true } } } });
      if (!x) throw new Error("INTH_NOT_FOUND");
      if (x.serviceOrder && !(await mayOpenOrder(me, x.serviceOrder.id))) throw new Error(`AGENT_NOT_YOUR_ORDER:${x.serviceOrder.no}`);
      const needs = await checkNeedsStock(((x.needs as unknown[] | null) ?? []) as never);
      return { no: x.no, draft: x.draft, order: x.serviceOrder?.no ?? null, assetCode: x.asset.code, engineer: `${x.engineer.code} ${x.engineer.name}`, inspectedAt: x.inspectedAt?.toISOString() ?? null, location: x.location, symptoms: x.symptoms, conditions: x.conditions, findings: x.findings, probableCause: x.probableCause, recommendation: x.recommendation, repairPlan: x.repairPlan, tests: x.tests, instruments: x.instruments, openIssues: x.openIssues, conclusion: x.conclusion, files: x.attachments, estimatedCost: x.estimatedCost == null ? null : Number(x.estimatedCost), needs }; } },
  { name: "save_inspection", kind: "action", description: "检测单 INTH: write the inspection of ONE machine (assetCode = ATH…) on an order (order = QTTH…; left out = the machine's open order). draft: true (default) saves a draft — call again to continue it under the same number; draft: false ISSUES the report. An issued report on one of OUR repair orders must carry repairPlan and a cost on every needs row (unitCost; a catalogue part left empty takes the system's cost) — the order's quote is then drafted from it. needs = 所需物料与人工: [{kind: PART | LABOUR, partSku (from search_parts; left out = free text), description, qty, unit, unitCost}]. Fields sent replace what the draft held. files = [{name, url}] from POST /api/agent/v1/files. A machine whose report is already issued is refused as INTH_EXISTS:<no> — correct that one with amend_inspection. Answers the number, whether it is a draft, and the needs with onHand and short. engineer = the employee code of who inspected (default: you).",
    input_schema: { type: "object", properties: { order: { type: "string" }, assetCode: { type: "string" }, draft: { type: "boolean" }, engineer: { type: "string" }, inspectedAt: { type: "string", description: "ISO date-time" }, location: { type: "string", enum: ["SITE", "WORKSHOP"] }, ...INSPECTION_PROPS }, required: ["assetCode"] },
    run: async (who, i) => { const me = await reporterOf(who); const d = await import("@/server/slm-docs"); const t = (k: string) => (typeof i[k] === "string" && (i[k] as string).trim() ? (i[k] as string).trim() : undefined);
      const orderNo = t("order")?.toUpperCase(); if (orderNo) { const o = await prisma.serviceOrder.findUnique({ where: { no: orderNo }, select: { id: true } }); if (!o) throw new Error(`ORDER_NOT_FOUND:${orderNo}`); if (!(await mayOpenOrder(me, o.id))) throw new Error(`AGENT_NOT_YOUR_ORDER:${orderNo}`); }
      const eng = t("engineer")?.toUpperCase() ?? who.code;
      const made = await d.createInspection({ serviceOrderNo: orderNo, assetCode: t("assetCode")!.toUpperCase(), engineerCode: eng, draft: i.draft !== false, inspectedAt: t("inspectedAt"), location: t("location") as never, ...inspectionInput(i) } as never);
      if (made.serviceOrderId && !orderNo && !(await mayOpenOrder(me, made.serviceOrderId))) throw new Error("AGENT_NOT_YOUR_ORDER");
      await prisma.auditLog.create({ data: { actorId: who.id, action: "AGENT_INSPECTION", target: made.no, detail: { draft: made.draft, engineer: eng } } }).catch(() => {});
      return { no: made.no, draft: made.draft, needs: await d.checkNeedsStock(((made.needs as unknown[] | null) ?? []) as never), estimatedCost: made.estimatedCost == null ? null : Number(made.estimatedCost), quoteDrafted: !!(made as { drafted?: unknown }).drafted }; } },
  { name: "set_my_signature", kind: "action", description: "我的签名: record or replace YOUR OWN signature — the one printed in the Prepared-by slot of the signed PDFs of papers you made. Nobody can set another person's. pngBase64 = a PNG, base64 (a data: URL is taken too): the ink on a CLEAR (transparent) background, trimmed to the ink, at least 120 x 40 px, at most 1.5 MB — a white background would print as a white box over the paper. An SVG is not taken here (make it a PNG first; the page /me takes SVG, photos and handwriting). Answers {recorded, width, height}.",
    input_schema: { type: "object", properties: { pngBase64: { type: "string" } }, required: ["pngBase64"] },
    run: async (who, i) => { const raw = String(i.pngBase64 ?? "").replace(/^data:image\/png;base64,/, "").replace(/\s+/g, ""); if (!raw || !/^[A-Za-z0-9+/=_-]+$/.test(raw)) throw new Error("SEAL_IMAGE_NOT_PNG");
      const png = Buffer.from(raw, "base64"); const { setOwnSignature } = await import("@/server/seal"); const { pngSize } = await import("@/lib/docx/seal");
      await setOwnSignature(who.code, png); return { recorded: true, ...pngSize(png) }; } },
  { name: "amend_inspection", kind: "action", description: "检测单 INTH: correct a report that is ISSUED (no = INTH…): what is sent is written, findings must stand. needs replaces 所需物料与人工 (what is found later is added here — never a second report); repairPlan left out = as it was. A draft is refused (REPORT_IS_DRAFT) — continue it with save_inspection. Not after the order is locked by its invoice. For the MD and engineers (a key without the engineer role is refused: REPORT_AMEND_ROLE).",
    input_schema: { type: "object", properties: { no: { type: "string" }, ...INSPECTION_PROPS }, required: ["no", "findings"] },
    run: async (who, i) => { const me = await reporterOf(who); const no = String(i.no).trim().toUpperCase(); const x = await prisma.inspection.findUnique({ where: { no }, select: { serviceOrderId: true, symptoms: true, conditions: true, probableCause: true, recommendation: true, instruments: true, openIssues: true, conclusion: true, attachmentRefs: true, tests: true, needs: true } });
      if (!x) throw new Error("INTH_NOT_FOUND"); if (x.serviceOrderId && !(await mayOpenOrder(me, x.serviceOrderId))) throw new Error("AGENT_NOT_YOUR_ORDER");
      const sent = inspectionInput(i); const { amendInspection } = await import("@/server/amend"); const { checkNeedsStock } = await import("@/server/slm-docs");
      // the page's save writes every field: what the call does not send goes back as it stands
      const keep = (k: "symptoms" | "conditions" | "probableCause" | "recommendation" | "instruments" | "openIssues" | "conclusion") => (k in sent ? (sent as Record<string, string>)[k] : x[k] ?? undefined);
      await amendInspection({ no, actorCode: who.code, findings: String(i.findings), symptoms: keep("symptoms"), conditions: keep("conditions"), probableCause: keep("probableCause"), recommendation: keep("recommendation"), instruments: keep("instruments"), openIssues: keep("openIssues"), conclusion: keep("conclusion"), attachmentRefs: x.attachmentRefs ?? undefined,
        tests: (sent.tests ?? x.tests ?? []) as never, attachments: sent.attachments as never, needs: (sent.needs ?? (x.needs as unknown[] | null) ?? []) as never, ...(typeof i.repairPlan === "string" ? { repairPlan: i.repairPlan } : {}) });
      const now = await prisma.inspection.findUniqueOrThrow({ where: { no }, select: { needs: true, estimatedCost: true } });
      return { no, amended: true, needs: await checkNeedsStock(((now.needs as unknown[] | null) ?? []) as never), estimatedCost: now.estimatedCost == null ? null : Number(now.estimatedCost) }; } },
  // 人才池 (硅基员工反馈 2026-12-22: "接口里没有任何人才池的查询或新建工具，网页端 /people/talent 跳登录页"). A 硅基员工 does not sign in
  // to the pages (rule 70e), so the pool is worked through the key: the same functions and the same rule as the page —
  // HR and the MD only (`can.staff`), HR within its own company. Nothing is deleted; a candidate is found by name.
  { name: "search_candidates", kind: "read", description: "人才池: find candidate files. q = words in the name, position, skills, source, phone or e-mail; stage = NEW | SCREENED | INTERVIEW | OFFER | HIRED | POOL | REJECTED | WITHDREW. Call with neither to list all (newest change first, at most 200). Returns id, name, position, stage, source, rating, phone, e-mail, who follows the file, the next contact date and whether it is due. Use it before create_candidate so nobody is filed twice. For HR and the MD.",
    input_schema: { type: "object", properties: { q: { type: "string" }, stage: { type: "string", enum: ["NEW", "SCREENED", "INTERVIEW", "OFFER", "HIRED", "POOL", "REJECTED", "WITHDREW"] }, limit: { type: "number" } } },
    run: async (who, i) => { const me = await hrOf(who); const { listCandidates } = await import("@/server/talent");
      const q = typeof i.q === "string" ? i.q.trim().toLowerCase() : "", stage = typeof i.stage === "string" ? i.stage.trim().toUpperCase() : "";
      const rows = (await listCandidates(me)).filter((r) => (!stage || r.stage === stage) && (!q || [r.name, r.nameLocal, r.position, r.skills, r.source, r.phone, r.email, r.lineId].some((v) => (v ?? "").toLowerCase().includes(q))));
      return rows.slice(0, Math.min(200, Math.max(1, Number(i.limit) || 50))).map((r) => ({ id: r.id, name: r.name, nameLocal: r.nameLocal, position: r.position, stage: r.stage, source: r.source, rating: r.rating, phone: r.phone, email: r.email, owner: r.owner, nextContactAt: r.nextContactAt?.toISOString().slice(0, 10) ?? null, contactDueInDays: r.due, lastInterview: r.interview ? { at: r.interview.at.toISOString(), result: r.interview.result } : null, updatedAt: r.updatedAt.toISOString() })); } },
  { name: "get_candidate", kind: "read", description: "人才池: one candidate's whole file (id from search_candidates): every field, the career rows, the attached files (the CV) and the timeline — stages, interviews (each with its eventId and result), contacts and notes. For HR and the MD.",
    input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    run: async (who, i) => { const me = await hrOf(who); const { candidateFile } = await import("@/server/talent"); const c = await candidateFile(me, String(i.id).trim()); if (!c) throw new Error("TALENT_NOT_FOUND");
      const by = (id: string) => { const e = c.people.get(id); return e ? `${e.code} ${e.nameLocal || e.name}` : null; };
      return { id: c.id, name: c.name, nameLocal: c.nameLocal, nationality: c.nationality, phone: c.phone, email: c.email, lineId: c.lineId, position: c.position, source: c.source, stage: c.stage, rating: c.rating, education: c.education, experienceYears: c.experienceYears, skills: c.skills, expectedSalary: c.expectedSalary == null ? null : Number(c.expectedSalary), availableFrom: c.availableFrom, readyWhen: c.readyWhen, note: c.note, closedReason: c.closedReason,
        nextContactAt: c.nextContactAt?.toISOString().slice(0, 10) ?? null, contactDueInDays: c.due, owner: by(c.ownerId), createdBy: by(c.createdById), hiredAs: c.employee ? `${c.employee.code} ${c.employee.name}` : null, careers: c.careers, files: c.attachments,
        timeline: c.events.map((e) => ({ eventId: e.id, at: e.at.toISOString(), kind: e.kind, result: e.result, who: e.who, note: e.note, by: by(e.byId) })) }; } },
  { name: "create_candidate", kind: "action", description: "人才池: open a candidate's file (stage NEW; you follow it). Required: name, position (the job they are a candidate for). Optional: nameLocal, nationality, phone, email, lineId, source (JobThai, referral …), rating (1–5), education, experienceYears, skills, expectedSalary (a number, THB a month), availableFrom, readyWhen (at which stage of the company to bring the person in), note, careers = [{fromYm, toYm, company, title, summary}], files = [{name, url}] as answered by POST /api/agent/v1/files (the CV). The same phone or e-mail already on file is refused as TALENT_EXISTS:<id> — read that file and update it instead. For HR and the MD.",
    input_schema: { type: "object", properties: { ...CANDIDATE_PROPS }, required: ["name", "position"] },
    run: async (who, i) => { await hrOf(who); const { createCandidate } = await import("@/server/talent"); const c = await createCandidate(who.code, candidateInput(i) as never); return { id: c.id, name: c.name, position: c.position, stage: c.stage }; } },
  { name: "update_candidate", kind: "action", description: "人才池: correct or complete a candidate's file (id). Only the fields sent are changed; an empty string clears an optional one. Same fields as create_candidate; files are ADDED to the file (none is removed), careers replaces the career rows. owner = the employee code of who follows the file from now on (HR or the MD). The stage is changed with move_candidate. For HR and the MD.",
    input_schema: { type: "object", properties: { id: { type: "string" }, ...CANDIDATE_PROPS, owner: { type: "string", description: "employee code" } }, required: ["id"] },
    run: async (who, i) => { const me = await hrOf(who); const t = await import("@/server/talent"); const id = String(i.id).trim(); const c = await t.candidateFile(me, id); if (!c) throw new Error("TALENT_NOT_FOUND");
      // the page's own save writes every field: what the call does not send is sent as it stands on the file
      const now = { name: c.name, nameLocal: c.nameLocal, nationality: c.nationality, phone: c.phone, email: c.email, lineId: c.lineId, position: c.position, source: c.source, rating: c.rating, education: c.education, experienceYears: c.experienceYears, skills: c.skills, expectedSalary: c.expectedSalary == null ? null : Number(c.expectedSalary), availableFrom: c.availableFrom, readyWhen: c.readyWhen, note: c.note };
      const sent = candidateInput(i), merged = { ...Object.fromEntries(Object.entries(now).map(([k, v]) => [k, v ?? undefined])), ...sent };
      await t.updateCandidate(who.code, id, { ...(merged as never as import("@/server/talent").CandidateInput), ownerCode: typeof i.owner === "string" && i.owner.trim() ? i.owner.trim().toUpperCase() : undefined });
      return { id, changed: Object.keys(sent).filter((k) => k !== "attachments" && k !== "careers" && String((sent as Record<string, unknown>)[k] ?? "") !== String((now as Record<string, unknown>)[k] ?? "")), filesAdded: (sent.attachments as unknown[] | undefined)?.length ?? 0 }; } },
  { name: "move_candidate", kind: "action", description: "人才池: move a candidate's file (id) to another stage: NEW → SCREENED → INTERVIEW → OFFER → HIRED; from any open stage POOL (needs nextContactAt YYYY-MM-DD; readyWhen says when to bring the person in) or REJECTED / WITHDREW (need reason). HIRED may carry employeeCode (the person's ETH file). A closed file can be opened again; a hired one moves no more. For HR and the MD.",
    input_schema: { type: "object", properties: { id: { type: "string" }, to: { type: "string", enum: ["NEW", "SCREENED", "INTERVIEW", "OFFER", "HIRED", "POOL", "REJECTED", "WITHDREW"] }, reason: { type: "string" }, nextContactAt: { type: "string", description: "YYYY-MM-DD" }, readyWhen: { type: "string" }, employeeCode: { type: "string" } }, required: ["id", "to"] },
    run: async (who, i) => { await hrOf(who); const { moveCandidate } = await import("@/server/talent"); const s = (k: string) => (typeof i[k] === "string" && (i[k] as string).trim() ? (i[k] as string).trim() : undefined); const to = String(i.to).trim().toUpperCase();
      await moveCandidate(who.code, String(i.id).trim(), to as never, { reason: s("reason"), nextContactAt: s("nextContactAt"), readyWhen: s("readyWhen"), employeeCode: s("employeeCode")?.toUpperCase() }); return { id: String(i.id).trim(), stage: to }; } },
  { name: "log_candidate_event", kind: "action", description: "人才池: write on a candidate's timeline (id). kind = CONTACT (we were in touch — for a person in the POOL nextContactAt YYYY-MM-DD is required), NOTE (a remark for the file), INTERVIEW (plan one: at = date and time, ISO; who = the interviewers), or RESULT (what an interview came to: eventId from get_candidate, result PASS | HOLD | FAIL). note = the words. An interview's result does not move the stage — use move_candidate. For HR and the MD.",
    input_schema: { type: "object", properties: { id: { type: "string" }, kind: { type: "string", enum: ["CONTACT", "NOTE", "INTERVIEW", "RESULT"] }, note: { type: "string" }, who: { type: "string" }, nextContactAt: { type: "string", description: "YYYY-MM-DD" }, at: { type: "string", description: "ISO date and time of the interview" }, eventId: { type: "string" }, result: { type: "string", enum: ["PASS", "HOLD", "FAIL"] } }, required: ["id", "kind"] },
    run: async (who, i) => { await hrOf(who); const t = await import("@/server/talent"); const s = (k: string) => (typeof i[k] === "string" && (i[k] as string).trim() ? (i[k] as string).trim() : undefined); const id = String(i.id).trim(), kind = String(i.kind).trim().toUpperCase();
      if (kind === "INTERVIEW") await t.planInterview(who.code, id, { at: s("at") ?? "", who: s("who"), note: s("note") });
      else if (kind === "RESULT") { if (!s("eventId")) throw new Error("AGENT_MISSING_FIELD:eventId"); const e = await prisma.candidateEvent.findUnique({ where: { id: s("eventId")! }, select: { candidateId: true } }); if (!e || e.candidateId !== id) throw new Error("TALENT_NOT_FOUND"); await t.interviewResult(who.code, s("eventId")!, { result: (s("result") ?? "").toUpperCase(), note: s("note") }); }
      else if (kind === "CONTACT" || kind === "NOTE") await t.logContact(who.code, id, { kind, note: s("note") ?? "", who: s("who"), nextContactAt: s("nextContactAt") });
      else throw new Error("TALENT_KIND_UNKNOWN");
      return { id, logged: kind }; } },
];
/** Reports (INTH …) are written by the MD, Sales and the engineers (`can.reports`). */
async function reporterOf(who: AgentWho) {
  const me = await prisma.employee.findUniqueOrThrow({ where: { id: who.id } });
  const { can } = await import("@/lib/caps");
  if (!can.reports(me)) throw new Error("REPORTS_NOT_YOUR_ROLE");
  return me;
}
/** What a call sent of an inspection's fields — only those. Files must be of this system's own store. */
function inspectionInput(i: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const k of INSPECTION_TEXT) if (typeof i[k] === "string") out[k] = i[k];
  if (Array.isArray(i.tests)) out.tests = (i.tests as Record<string, unknown>[]).filter((x) => x && typeof x.test === "string").map((x) => ({ test: String(x.test), criterion: typeof x.criterion === "string" ? x.criterion : undefined, result: typeof x.result === "string" ? x.result : undefined, pass: typeof x.pass === "boolean" ? x.pass : undefined }));
  if (Array.isArray(i.needs)) out.needs = (i.needs as Record<string, unknown>[]).filter((x) => x && typeof x === "object").map((x) => ({ kind: x.kind === "LABOUR" ? "LABOUR" : "PART", partSku: typeof x.partSku === "string" && x.partSku.trim() ? x.partSku.trim() : undefined, description: String(x.description ?? "").trim(), descriptionLocal: typeof x.descriptionLocal === "string" ? x.descriptionLocal : undefined, qty: Number(x.qty), unit: typeof x.unit === "string" && x.unit.trim() ? x.unit.trim() : x.kind === "LABOUR" ? "h" : "pcs", unitCost: typeof x.unitCost === "number" ? x.unitCost : undefined }));
  if (Array.isArray(i.files)) {
    const files = (i.files as { name?: unknown; url?: unknown }[]).filter((f) => f && typeof f.name === "string" && typeof f.url === "string").map((f) => ({ name: String(f.name).slice(0, 200), url: String(f.url) }));
    for (const f of files) if (!/^\/api\/uploads\/[A-Za-z0-9._\-\/%]+$/.test(f.url) || f.url.includes("..")) throw new Error(`FILE_NOT_OURS:${f.name}`);
    out.attachments = files;
  }
  return out as { tests?: unknown[]; needs?: unknown[]; attachments?: { name: string; url: string }[] } & Record<string, unknown>;
}
/** 人才池 is HR's and the MD's (rule 39): a key of another role is told so by name, not with an empty list. */
async function hrOf(who: AgentWho) {
  const me = await prisma.employee.findUniqueOrThrow({ where: { id: who.id } });
  const { can } = await import("@/lib/caps");
  if (!can.staff(me)) throw new Error("TALENT_HR_ONLY");
  return me;
}
/** What a call sent of a candidate's fields — only those. A file must be one of this system's own store. */
function candidateInput(i: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const k of CANDIDATE_TEXT) if (typeof i[k] === "string") out[k] = i[k];
  for (const k of ["rating", "experienceYears", "expectedSalary"]) if (typeof i[k] === "number" && Number.isFinite(i[k])) out[k] = i[k];
  if (Array.isArray(i.careers)) out.careers = (i.careers as Record<string, unknown>[]).filter((c) => c && typeof c === "object").map((c) => Object.fromEntries(["fromYm", "toYm", "company", "title", "summary"].filter((k) => typeof c[k] === "string").map((k) => [k, String(c[k]).slice(0, 600)])));
  if (Array.isArray(i.files)) {
    const files = (i.files as { name?: unknown; url?: unknown }[]).filter((f) => f && typeof f.name === "string" && typeof f.url === "string").map((f) => ({ name: String(f.name).slice(0, 200), url: String(f.url), kind: "CV" }));
    for (const f of files) if (!/^\/api\/uploads\/[A-Za-z0-9._\-\/%]+$/.test(f.url) || f.url.includes("..")) throw new Error(`TALENT_FILE_NOT_OURS:${f.name}`);
    out.attachments = files;
  }
  return out as { attachments?: { name: string; url: string; kind: string }[] } & Record<string, unknown>;
}
async function bookkeeperOf(who: AgentWho) {
  const me = await prisma.employee.findUniqueOrThrow({ where: { id: who.id }, select: { entityId: true, role: true, extraRoles: true } });
  if (me.role !== "MD" && me.role !== "FINANCE" && !me.extraRoles.includes("FINANCE")) throw new Error("LEDGER_FINANCE_ONLY");
  return me;
}

/** The steps that stay a person's click even for a bot with a key: a tax invoice (朱总 2026-12-20). */
const PERSON_ONLY = new Set(["issue_tax_invoice"]);

export function toolList(): AgentTool[] {
  return [
    ...OWN_TOOLS.map(({ run: _run, ...t }) => t),
    ...agentReadTools().map((t) => ({ name: t.name, kind: "read" as const, description: t.description, input_schema: t.input_schema })),
    ...ACTION_TOOLS.map((t) => ({ name: t.name, kind: "action" as const, description: t.description, input_schema: t.input_schema, ...(PERSON_ONLY.has(t.name) ? { needsPerson: true } : {}) })),
  ];
}

export async function withAgent(req: Request, run: (who: AgentWho) => Promise<unknown>) {
  const a = await agentFromRequest(req);
  if ("error" in a) return NextResponse.json({ error: a.error }, { status: a.status });
  try { return NextResponse.json(await run(a.who)); }
  catch (e) {
    const c = errorCode(e);
    const status = /^AGENT_(MISSING_FIELD|BAD_JSON|UNKNOWN_TOOL)/.test(c) ? 400 : c.startsWith("CUSTOMER_NOT_FOUND") ? 404 : /^(TAX_ID_BAD|BRANCH_CODE_BAD|CUSTOMER_NAME_REQUIRED|PLANT_NAME_REQUIRED)/.test(c) ? 400 : /^(PLANT_EXISTS|CUSTOMER_EXISTS)/.test(c) ? 409 : c.startsWith("CUSTOMER_AMBIGUOUS") ? 409 : c.startsWith("CUSTOMER_NOT_YOURS") || c.startsWith("AGENT_") || c === "TALENT_HR_ONLY" ? 403 : c === "TALENT_NOT_FOUND" || c === "INTH_NOT_FOUND" ? 404 : c === "REPORTS_NOT_YOUR_ROLE" || c.startsWith("REPORT_AMEND_ROLE") ? 403 : c.startsWith("INTH_EXISTS") ? 409 : /^(INTH_|REPORT_|FILE_NOT_OURS)/.test(c) ? 400 : c.startsWith("TALENT_EXISTS") ? 409 : /^TALENT_/.test(c) ? 400 : errorStatus(e);
    return NextResponse.json({ error: c, ...(c.startsWith("AGENT_MISSING_FIELD") ? { missing: c.split(":")[1].split(","), hint: "send these fields in the JSON body" } : {}) }, { status });
  }
}

/** One call: a look-up, or an action run now. The input is the tool's own JSON. */
export async function callTool(who: AgentWho, name: string, input: Record<string, unknown>) {
  // 硅基员工反馈 #14: a field left out is said by name (400), not answered as "not in your scope"
  const def = toolList().find((t) => t.name === name);
  const need = ((def?.input_schema as { required?: string[] } | undefined)?.required ?? []).filter((k) => input[k] == null || input[k] === "");
  if (def && need.length) throw new Error(`AGENT_MISSING_FIELD:${need.join(",")}`);
  const read = agentReadTools().find((t) => t.name === name);
  if (read) return { tool: name, result: await read.run(input, { employeeCode: who.code, me: { id: who.id, role: who.role }, locale: "en" }) };
  const own = OWN_TOOLS.find((t) => t.name === name);
  if (own) return { tool: name, result: await own.run(who, input) };
  const act = ACTION_TOOLS.find((t) => t.name === name);
  if (!act) throw new Error(`AGENT_UNKNOWN_TOOL:${name}`);
  // 朱总 2026-12-20 21:40: "除了开税票，其他的都开放给他们" — a tax invoice stays a person's click; every other step a bot does itself
  if (PERSON_ONLY.has(name)) { await prisma.auditLog.create({ data: { actorId: who.id, action: "AGENT_NEEDS_PERSON", target: name } }).catch(() => {}); throw new Error(`AGENT_NEEDS_PERSON:${name}`); } // counted on the bot's file (2026-12-19)
  // an order named in the call must be one the bot may open — a KAM acts on its own customers' orders only (rule 93)
  for (const k of ["no", "order", "orderNo"]) { const v = input[k]; if (typeof v !== "string" || !/^(TEST-)?QT[A-Z]{2}\d{8,9}$/.test(v.trim())) continue;
    const o = await prisma.serviceOrder.findUnique({ where: { no: v.trim() }, select: { id: true } });
    if (o && !(await mayOpenOrder({ id: who.id, role: who.role, extraRoles: (await prisma.employee.findUnique({ where: { id: who.id }, select: { extraRoles: true } }))?.extraRoles }, o.id))) throw new Error(`AGENT_NOT_YOUR_ORDER:${v.trim()}`); }
  const r = act.tier === "confirm" ? await runActionNow(name, input, { employeeCode: who.code }) : await runAction(name, input, { employeeCode: who.code });
  return { tool: name, result: r };
}
