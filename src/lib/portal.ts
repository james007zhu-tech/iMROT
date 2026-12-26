/**
 * 长期客户门户 (朱总 2026-12-02) — the rules that need no database: the address and the sign-in names of a customer's
 * door, whose order a number is, and what a password a person sets for themselves must look like.
 */
export const slugOk = (v: string) => /^[a-z][a-z0-9-]{1,39}$/.test(v);
export const prefixOk = (v: string) => /^[A-Z]{2,4}$/.test(v);
/** Words that are pages of the system: no customer's door may be called so. */
export const RESERVED = new Set(["portal", "login", "home", "api", "admin", "faults", "uploads", "brand", "forgot", "reset", "suppliers", "customers", "people", "flow", "finance", "assets"]);

/** The next sign-in name of a customer: prefix + country + two digits, after the highest one given (DHTH01, DHTH02 …). */
export function nextPortalLogin(prefix: string, country: string, taken: string[]): string {
  const head = `${prefix}${country}`.toUpperCase();
  const used = taken.map((t) => new RegExp(`^${head}(\\d{2,})$`, "i").exec(t)?.[1]).filter((n): n is string => !!n).map(Number);
  return `${head}${String((used.length ? Math.max(...used) : 0) + 1).padStart(2, "0")}`;
}

/** Whose order a number is, by what it begins with (213… = 鼎亨, 212… = 泰鼎立). The longest prefix wins; none = nobody said. */
export function companyOfOrderNo<T extends { poPrefixes: string[] }>(orderNo: string | undefined | null, companies: T[]): T | null {
  const no = (orderNo ?? "").replace(/[\s-]/g, "");
  let best: T | null = null, len = 0;
  for (const c of companies) for (const p of c.poPrefixes) { const q = p.trim(); if (q && no.startsWith(q) && q.length > len) { best = c; len = q.length; } }
  return best;
}

/** What a customer hands in besides a repair: the three things 鼎亨's purchasers send (朱总 2026-12-02) and "something else". */
export const TOPICS = ["RFQ", "REPAIR_LIST", "PO", "OTHER"] as const;
export type Topic = (typeof TOPICS)[number];
export const topicOf = (v: string | null | undefined): Topic => (TOPICS as readonly string[]).includes(String(v ?? "").toUpperCase()) ? (String(v).toUpperCase() as Topic) : "OTHER";
/** The customer's own number as they wrote it, without the spaces around it; an order must have one. */
export function refNoOf(topic: Topic, v: string | null | undefined): string | null {
  const no = (v ?? "").trim().replace(/\s+/g, " ").slice(0, 60) || null;
  if (topic === "PO" && !no) throw new Error("PO_NO_REQUIRED");
  return no;
}

/** A code when the password a person chose will not do; null when it will. */
export function passwordProblem(pw: string, login?: string): string | null {
  if (pw.length < 8) return "PW_SHORT";
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return "PW_SIMPLE";
  if (login && pw.toLowerCase().includes(login.toLowerCase())) return "PW_HAS_LOGIN";
  return null;
}
export const INVITE_DAYS = 7;

/** 管理员进门 (朱总 2026-12-22): what stands on anything the MD wrote for a customer or a supplier from inside their door. */
export const ADMIN_MARK = "由 DCiT 管理员代办";
/** KAM 代办 (朱总 2026-12-26): a request the customer's own KAM (a 硅基员工, code ESTH…) wrote for them with its key. */
export const KAM_MARK = "由 DCiT 客户经理代办";
/** 采购代办 (朱总 2026-12-26): what stands on anything our purchasing 硅基员工 did in a supplier's portal with its key. */
export const BUYER_MARK = "由 DCiT 采购代办";
/** Who a portal request is from, as shown to anyone: the customer's own person, or the colleague who acted for them (byStaff = "code name") — the MD, or the customer's KAM. */
export const requestFrom = (r: { byStaff?: string | null; contact?: { portalLogin?: string | null; name: string } | null }) => (r.contact ? r.contact.portalLogin ?? r.contact.name : `${/^ESTH/.test(r.byStaff ?? "") ? KAM_MARK : ADMIN_MARK} · ${(r.byStaff ?? "").split(" ").slice(1).join(" ") || r.byStaff || "DCiT"}`);

/**
 * 一个域名、一家一个入口 (朱总 2026-12-22): portal.ducheng-industrial.com/<code> — dhth, thth, zcth … Customers and
 * suppliers share the domain and the namespace of codes. PORTAL_DOMAIN is what pages print; a host counts as the
 * portal's when it is PORTAL_HOST or begins with "portal." (the old "customer." host counts until PORTAL_ONLY=on).
 */
export const PORTAL_DOMAIN = "portal.ducheng-industrial.com";
const bareHost = (host: string | null | undefined) => (host ?? "").split(":")[0].toLowerCase();
export const portalOnly = () => process.env.PORTAL_ONLY === "on";
export function onPortalHost(host: string | null | undefined): boolean {
  const h = bareHost(host);
  return !!h && (h === (process.env.PORTAL_HOST ?? "").toLowerCase() || h.startsWith("portal.") || (!portalOnly() && h.startsWith("customer.")));
}
/** 旧地址全废掉: once PORTAL_ONLY=on, the portal's pages answer on the portal's host only (and on a developer's own machine). */
export function doorShutHere(host: string | null | undefined): boolean {
  const h = bareHost(host);
  return portalOnly() && !onPortalHost(h) && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(h);
}
/** A code that would collide with a page of the system on the portal's host (these paths never reach a door). */
export const doorCodeFree = (v: string) => slugOk(v) && !RESERVED.has(v) && !/^(portal|partner|api|login|faults|forgot|reset|verify|brand|uploads|favicon|door)/.test(v);
