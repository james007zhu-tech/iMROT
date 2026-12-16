/**
 * 六角色权限表 (需求清单 v3 第 1 节, 朱总 2026-11-16 16:31 定稿 — 取代旧的七角色表). One table for what each role may see
 * and do; every page, server action, PDF, export and the assistant ask here. Enforced on the server: a number a role may
 * not see is never sent.
 *
 *   MD          everything; releases payments above THB 50,000; approves the payroll. Does not make payments.
 *   HR          组织发展: staff files, hiring, attendance, overtime, computes the payroll, training. No customer price,
 *               cost, margin, company bank; no invoices, no payments, no payroll approval.
 *   FINANCE     (FIN) everything about money: invoices, receipts, receivables, payables, payments, cash plan, reports,
 *               rates, legal entities and bank, payroll review. Does not compute or approve payroll, does not change quotes.
 *   PURCHASING  (PUR) 采购和供应链: requisitions, POTH, suppliers, inquiries, stock in and out, parts. Sees purchase
 *               cost; never the customer's price or the margin; no invoices, payments, pay.
 *   SALES       L2C 线索到回款, the whole of it (朱总 2026-12-15 13:22: "销售负责 L2C，这就意味着我们要让其有所有 L2C 的权限"):
 *               customers, portal requests, every order, quotes, customer PO, receiving, delivery, acceptance, ASKING
 *               for the PFTH / IVTH / TITH (finance or the MD issues it with one click, never the one who asked —
 *               朱总 2026-12-16), monthly statements, receipts (ask and confirm), closing the order. The checks of a second
 *               person stay checks, not permissions: a margin or terms below the floor → the MD; every receipt → the MD;
 *               the order's real cost is recognised by finance (or the MD) before its tax invoice. Never sees what we
 *               paid nor the margin (MD 2026-11-17); credit notes and 50 ทวิ are finance's (tax, not a step of the order).
 *   ENGINEER    (ENG) inspection, repair, maintenance, site hours, parts issue and return, asset files, knowledge
 *               drafts. No price, cost, margin, supplier price, bank.
 *
 * A person may hold several roles (Employee.role + extraRoles): what they may do is the union.
 * 主管 is not a role: it is an ENGINEER with `approver` — they approve their team's overtime, leave, expenses, reports
 * and knowledge entries, and see money exactly as any engineer.
 * The old roles 内勤 ADMIN, 仓库 WAREHOUSE, 经理 MANAGER are gone (ADMIN → SALES, WAREHOUSE → PURCHASING,
 * MANAGER → ENGINEER + approver; scripts/dev/backfill.ts). They stay in the database enum only so old audit rows read.
 */
export type Role = "MD" | "HR" | "FINANCE" | "PURCHASING" | "SALES" | "ENGINEER";
export const ROLES6: Role[] = ["MD", "HR", "FINANCE", "PURCHASING", "SALES", "ENGINEER"];
/** How the six are written on screen, in every language (朱总's own names). */
export const ROLE_SHORT: Record<Role, string> = { MD: "MD", HR: "HR", FINANCE: "FIN", PURCHASING: "PUR", SALES: "SALES", ENGINEER: "ENG" };
const OLD: Record<string, Role> = { ADMIN: "SALES", WAREHOUSE: "PURCHASING", MANAGER: "ENGINEER" };

/** Who is asking: a role, a list of roles, or a person (their role, extra roles and whether they approve for a team). */
export type Who = string | readonly string[] | { role: string; extraRoles?: readonly string[] | null; approver?: boolean | null };
export function rolesOf(who: Who): Role[] {
  const raw = typeof who === "string" ? [who] : Array.isArray(who) ? who : [(who as { role: string }).role, ...((who as { extraRoles?: readonly string[] | null }).extraRoles ?? [])];
  return [...new Set((raw as string[]).map((r) => OLD[r] ?? (r as Role)))];
}
export const hasRole = (who: Who, ...roles: string[]) => rolesOf(who).some((r) => roles.includes(r));
/** 本组审批人: the MD, or a person marked as approver for the people who report to them. */
export const isApprover = (who: Who) => hasRole(who, "MD") || (typeof who === "object" && !Array.isArray(who) && !!(who as { approver?: boolean | null }).approver);

const is = (...roles: Role[]) => (who: Who) => hasRole(who, ...roles);

/**
 * 一个角色 = 一条流程 (朱总 2026-12-15): what a role may do is what its process needs, all of it. Shown on 权限管理 in this
 * order; the words are messages "ops" proc_<ROLE> / procHas_<ROLE> / procAsk_<ROLE>.
 */
export const ROLE_PROCESS: Role[] = ["SALES", "ENGINEER", "PURCHASING", "FINANCE", "HR", "MD"];

export const can = {
  /** see what the customer is charged */
  price: is("MD", "FINANCE", "SALES"),
  /** set or change what the customer is charged; send a quote to the customer */
  editPrice: is("MD", "SALES"),
  /** confirm or refuse the customer's PO, deliver, accept */
  confirmPo: is("MD", "SALES"),
  /** purchase price, unit cost, last cost, supplier prices */
  cost: is("MD", "FINANCE", "PURCHASING"), // Sales never sees what we paid (MD 2026-11-17 18:29): they estimate the cost of their own quote
  /** margin, margin thresholds, and cost where it stands next to the customer's price (quotes, orders, plans) */
  margin: is("MD", "FINANCE"), // Sales sees neither cost nor margin (派修单 v4 第 2 条: 看不到任何进价数字 — a margin beside a price is a cost); the quote page gives Sales 建议售价 and 最低价
  /** the company's bank accounts, /admin legal entities; maintain exchange rates */
  bank: is("MD", "FINANCE"),
  /**
   * L2C 开票收款 (朱总 2026-12-15 / 12-16): ASK for an invoice (发起开票), monthly statements, ask for and confirm a
   * receipt, ask to void, mark an order 不开票, close it. Sales owns L2C; finance keeps it as well.
   */
  bill: is("MD", "FINANCE", "SALES"),
  /**
   * 开出发票 and finance's part around it (朱总 2026-12-16: "销售同事不能开票，但是他可以发起开票 … 批复的人或者是财务，或者是我"):
   * issue PFTH / IVTH / TITH (on Sales' request, never by the one who asked), recognise an order's cost, credit notes
   */
  invoice: is("MD", "FINANCE"),
  /** see that an order has been invoiced and paid (status and numbers, no issuing) */
  invoiceStatus: is("MD", "FINANCE", "SALES"),
  /** every order of the company; engineers see the ones assigned to them (approvers: to their team); HR none */
  allOrders: is("MD", "FINANCE", "PURCHASING"), // Sales: the customers they are responsible for (需求清单 v4 V4-P0-02)
  /** create customers and edit their master data */
  customers: is("MD", "SALES"),
  /** every customer with tax id, terms, receivables */
  customersAll: is("MD", "FINANCE"),
  /**
   * who the customer of an order is (the name on lists and pages). 朱总 2026-11-30 10:10: "客户的名称字段的可见权限：所有人" —
   * all six roles (before: not PUR and HR). Only the name: tax id, terms and receivables stay with customerMoney, and
   * the papers that go to a supplier (PRTH, POTH) still carry nothing of the customer.
   */
  customerNames: is("MD", "HR", "FINANCE", "PURCHASING", "SALES", "ENGINEER"),
  /** the customer's people on an order — contacts, who handed the machine in: not for PUR and HR (派修单 v2 第 4 条). The public details (name, tax number, address) are for everyone since 2026-12-02. */
  customerDetails: is("MD", "FINANCE", "SALES", "ENGINEER"),
  /** terms, receivables and papers of the customers one works with (the tax number is a public detail since 2026-12-02) */
  customerMoney: is("MD", "FINANCE", "SALES"),
  /** see suppliers and purchase orders (Sales: arrival status) */
  purchasing: is("MD", "FINANCE", "PURCHASING", "SALES"),
  /** suppliers, inquiries, purchase orders, parts master: create and change */
  purchase: is("MD", "PURCHASING"),
  /** 出入库: stock in (also goods arriving on a purchase order) and stock out — 朱总 2026-11-27: the engineers too
   *  (Fluke, Art and 方工 run the store). Cost stays with those who see it: an engineer's receipt keeps the PO price, a
   *  unit cost they would type is not taken. */
  stock: is("MD", "PURCHASING", "ENGINEER"),
  /** everyone's staff file and pay */
  staff: is("MD", "HR"),
  /** 门户申请 (2026-12-02): what customers ask through the portal — sales answer, engineers collect the machines */
  portalDesk: (me: Who) => hasRole(me, "MD", "SALES", "ENGINEER"),
  /** staff pay figures (finance reviews the payroll) */
  pay: is("MD", "HR", "FINANCE"),
  /** money cards on the dashboard, the finance pages */
  finance: is("MD", "FINANCE"),
  /** a team to approve for */
  team: isApprover,
  /** inspection / repair / maintenance reports */
  reports: is("MD", "SALES", "ENGINEER"),
  /** the knowledge base and fault codes */
  knowledge: is("MD", "PURCHASING", "SALES", "ENGINEER"),
};

/** People who work on the shop floor and see their own (or their team's) orders only. */
export const scoped = (who: Who) => !can.allOrders(who) && hasRole(who, "ENGINEER");
/** People who see no order at all (HR alone). */
export const noOrders = (who: Who) => !can.allOrders(who) && !hasRole(who, "ENGINEER", "SALES");

/**
 * The menu each role gets, by nav key (src/lib/nav.ts). Not in the list = not in the menu and the page behind it is
 * refused. Several roles: the union. The MD may hide more for a role on 权限管理, never show more.
 */
const HOME = ["dash", "shortcuts", "flow"], DOCS = ["documents", "legacyDocs"], SELF = ["talent", "overtime", "leave", "payroll", "training", "expenses"];
const ALM = ["series", "assets", "knowledge"], REPORTS = ["inspectionReports", "repairReports", "maintenanceReports"];
// 六角色的默认权限写在这里 (需求清单 v4 V4-P0-04): a new employee has them the moment a role is chosen — nobody ticks boxes.
export const ROLE_MENU: Record<Exclude<Role, "MD">, string[]> = {
  HR: [...HOME, ...SELF, "candidates", "customers"], // 人才池 (2026-12-01): HR and the MD
  FINANCE: [...HOME, ...DOCS, ...SELF, "customers", "portalDesk", "opportunities", "deliveryNotes", "acceptance", "suppliers", "inquiries", "purchaseOrders", "atPartners", "stock", "stockIn", "stockOut",
    "ledger", "paymentVouchers", "statements", "cashPlan", "finReports", "fxRates", "proforma", "billing", "taxInvoices", "receipts", "wht", "entities"],
  PURCHASING: [...HOME, ...DOCS, ...SELF, "knowledge", "opportunities", "deliveryNotes", "suppliers", "inquiries", "purchaseOrders", "atPartners", "stock", "stockIn", "stockOut", "dictionary", "customers"],
  SALES: [...HOME, ...DOCS, ...SELF, ...ALM, ...REPORTS, "receiving", "deliveryNotes", "acceptance", "projects", "customers", "portalDesk", "opportunities", "inquiries", "purchaseOrders", "atPartners", "stock",
    "statements", "proforma", "billing", "taxInvoices", "receipts"],
  ENGINEER: [...HOME, ...DOCS, ...SELF, ...ALM, ...REPORTS, "receiving", "acceptance", "projects", "customers", "portalDesk", "opportunities", "inquiries", "purchaseOrders", "atPartners", "stock", "stockIn", "stockOut"], // 出入库 since 2026-11-27
};
export const menuAllows = (who: Who, key: string) => rolesOf(who).some((r) => r === "MD" || (ROLE_MENU[r as Exclude<Role, "MD">] ?? HOME).includes(key));
/** The roles a menu entry belongs to — for 「无权限，此功能属于 XX 角色」. */
export const menuOwners = (key: string): Role[] => ROLES6.filter((r) => r !== "MD" && menuAllows(r, key));

/** Pages that are not menu entries of their own but belong to a capability. First match decides. */
const PATH_RULES: [RegExp, (who: Who) => boolean][] = [
  [/^\/agent(\/|$)/, (w) => hasRole(w, "MD")], // 芒果工作台 (2026-12-12): the MD checks what 芒果 did
  [/^\/fault-codes\/import/, (w) => hasRole(w, "MD")], // 导入只开放给 MD (N-18)
  [/^\/customers\/new/, can.customers],
  [/^\/suppliers\/(new|import)/, can.purchase],
  [/^\/purchasing\/orders\/new/, can.purchase],
  [/^\/purchasing\/inquiries\/new/, is("MD", "PURCHASING", "SALES", "ENGINEER")],
  [/^\/parts\/new/, can.purchase],
  [/^\/parts\/movement\/[A-Z-]+\d/, is("MD", "PURCHASING", "ENGINEER", "FINANCE")], // one IBTH / OBTH, to read (N-28)
  [/^\/parts\/movement/, can.stock],
  [/^\/service-orders\/new/, is("MD", "SALES", "ENGINEER")],
  [/^\/service-orders\/[^/]+\/(invoice|payment)/, can.invoiceStatus],
  [/^\/service-reports/, can.reports],
  [/^\/finance\/expenses/, () => true],
  [/^\/finance/, can.finance],
  [/^\/tax\/wht/, can.finance], // 50 ทวิ: finance and the MD
  [/^\/tax/, can.invoiceStatus],
  [/^\/admin\/permissions/, is("MD")],
  [/^\/admin\/dictionary/, can.purchase],
  [/^\/admin/, can.bank],
  [/^\/people\/new/, can.staff],
  [/^\/people\/talent/, can.staff],
  [/^\/customer-requests/, can.portalDesk],
  [/^\/statements\/new/, can.bill], // 新建 BLTH: L2C (朱总 2026-12-15; before: finance and the MD)
  [/^\/statements\/?$/, can.bill],
  [/^\/statements/, can.invoiceStatus],
];
/**
 * The stock form opened for a receipt belongs to those who run the store: the MD, purchasing and — since 2026-11-27
 * (朱总) — the engineers (until then 入库归 PUR, 派修单 v5 P1-12). The query decides, so the rule reads the whole address.
 */
function ruleFor(pathWithQuery: string): ((who: Who) => boolean) | null {
  const [path, q = ""] = pathWithQuery.split("?");
  if (/^\/parts\/movement\/?$/.test(path)) { const sp = new URLSearchParams(q); if (sp.get("direction") !== "OUT" && !sp.get("order")) return can.stock; }
  for (const [re, ok] of PATH_RULES) if (re.test(path)) return ok;
  return null;
}
export function pathAllows(who: Who, pathWithQuery: string): boolean {
  if (hasRole(who, "MD")) return true;
  const ok = ruleFor(pathWithQuery);
  return ok ? ok(who) : true;
}
/** The roles a path belongs to when a rule decides it — [] when it is the MD's alone, null when no rule speaks. */
export function pathOwners(pathWithQuery: string): Role[] | null {
  const ok = ruleFor(pathWithQuery);
  return ok ? ROLES6.filter((r) => r !== "MD" && ok(r)) : null;
}

// ── What leaves the server (API answers, the assistant's look-ups) ──────────────────────────────────────────────

const PRICE_KEYS = new Set(["unitPrice", "amount", "subtotal", "vatAmount", "total", "totalCny", "fxRateToCny", "amountDue", "paidAmount", "whtAmount", "cashAmount", "settledAmount", "payable", "creditLimit", "price", "fee", "fees", "payPct"]);
const COST_KEYS = new Set(["costRef", "lastCost", "lastCostCurrency", "costPerHour", "travelCost"]); // what we paid: MD, FIN, PUR
const QUOTE_COST_KEYS = new Set(["unitCost", "costTotal", "costActual", "costDetail", "costEst", "costConfirmedAt", "costConfirmedBy"]); // the cost written on a quote: those who see its margin (MD, FIN, Sales)
const MARGIN_KEYS = new Set(["marginPct", "marginApproval", "marginNote", "marginApprovedAt", "marginApprovedById"]);
const BANK_KEYS = new Set(["bankAccount", "bankAccounts", "bankName", "bankBranch", "swift", "accountNo", "accountName"]);
/** Asset events whose summary and payload speak of money. */
export const MONEY_EVENTS = ["QUOTED", "INVOICED", "PAID", "ORDER_CONFIRMED", "QUOTE_DECLINED"];

/**
 * A copy of `value` without the figures this role may not see — by field name, at any depth, so a look-up written
 * tomorrow is covered too. Dates and Decimals pass through untouched.
 */
/**
 * N-32 / H-R80 (2026-11-18): tax invoices, payment requests, receipts and credit notes belong to finance, the MD and the
 * sales person of the customer. For everyone else (PUR, ENG, HR) the order only says 财务已处理 — no number, no link, no
 * amount — in the document chain, the list of documents, the timeline, the search and the API alike.
 */
export const FIN_DOC_TYPES = ["TI", "IV", "RC", "CN"];
export const isFinDocNo = (no?: string | null) => !!no && /^(TEST-)?(TI|IV|RC|CN)[A-Z]{2}\d/.test(no);
const FIN_DOC_KEYS = new Set(["taxInvoices", "invoices", "receipts", "creditNotes", "taxInvoiceNo", "receiptRequests"]);
export function stripMoney<T>(value: T, who: Who): T {
  const price = can.price(who), cost = can.cost(who), margin = can.margin(who), bank = can.bank(who);
  const details = can.customerDetails(who);
  const finDocs = can.invoiceStatus(who);
  if (price && cost && margin && bank && details && finDocs) return value;
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return (finDocs ? v : v.filter((x) => !(x && typeof x === "object" && typeof (x as { type?: unknown }).type === "string" && FIN_DOC_TYPES.includes((x as { type: string }).type) && isFinDocNo((x as { no?: string }).no)))).map(walk);
    if (!v || typeof v !== "object" || v instanceof Date || typeof (v as { toFixed?: unknown }).toFixed === "function") return v;
    const o = v as Record<string, unknown>;
    const moneyEvent = !price && typeof o.type === "string" && MONEY_EVENTS.includes(o.type) && ("summary" in o || "payload" in o);
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(o)) {
      if ((!price && PRICE_KEYS.has(k)) || (!cost && COST_KEYS.has(k)) || (!margin && (MARGIN_KEYS.has(k) || QUOTE_COST_KEYS.has(k))) || (!bank && BANK_KEYS.has(k))) continue;
      if (moneyEvent && (k === "summary" || k === "payload")) continue;
      if (!finDocs && (FIN_DOC_KEYS.has(k) || (typeof x === "string" && isFinDocNo(x)))) continue;
      // PUR and HR work by order number (派修单 v2 第 4 条): of the customer the code and — since 2026-11-30 — the name travel, nothing else
      if (!details && k === "customer" && x && typeof x === "object") { const c = x as Record<string, unknown>; out[k] = Object.fromEntries(["code", "name", "nameLocal", "shortName", "taxId", "branchCode", "addressEn", "addressLocal", "billingAddress"].filter((f) => c[f] != null).map((f) => [f, c[f]])); continue; }
      if (!details && k === "customerId") continue;
      out[k] = walk(x);
    }
    return out;
  };
  return walk(value) as T;
}
