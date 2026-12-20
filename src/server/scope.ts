/**
 * 数据范围 (需求清单 v3 第 1 节): the engineer sees the orders assigned to them, the supervisor those of their team,
 * and through them only the customers' own data and the documents those orders involve. MD, finance, sales and 内勤 see
 * all; HR none. (A customer's public details — name, tax number, address — are for everyone: customerScope, 2026-12-02.)
 */
import { FIN_DOC_TYPES } from "@/lib/caps";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { can, hasRole, noOrders, isApprover, rolesOf, type Who, menuAllows } from "@/lib/caps";
import { DOC_PLACES } from "@/lib/doc-center";

type Me = { id: string; role: string; extraRoles?: string[] | null; approver?: boolean | null; kind?: string | null };
const NONE = "__none__";

/** The people whose work this person sees: themselves, and for a supervisor everyone who reports to them. */
export async function teamIds(me: Me): Promise<string[]> {
  if (!isApprover(me) || hasRole(me, "MD")) return [me.id];
  const team = await prisma.employee.findMany({ where: { managerId: me.id }, select: { id: true } });
  return [me.id, ...team.map((t) => t.id)];
}

/**
 * Prisma filter for the service orders this person may see. `{}` = all (MD, FIN, PUR, Sales — 2026-12-15).
 * ENG: assigned to them or their team. 硅基 Sales (KAM bots): the customers they are responsible for, and their own orders.
 * Several roles: either. HR: none. (需求清单 v4 V4-P0-02)
 */
export async function orderScope(me: Me): Promise<Prisma.ServiceOrderWhereInput> {
  if (await isSiliconKam(me)) return { customer: { siliconId: me.id } };
  if (can.allOrders(me) || (await allOrdersAsSales(me))) return {};
  return ownOrders(me);
}
/**
 * Sales own L2C (朱总 2026-12-15 13:22: "销售负责 L2C … 所有 L2C 的权限"; there is no split of customers between sales
 * people): a person in Sales sees every order. A 硅基 KAM — a bot with its own customers — keeps to the orders of the
 * customers it is given and the ones it opened.
 */
/**
 * 硅基 KAM (朱总 2026-12-20: "归属都搞清楚 … 每个客户有一个碳基员工和一个硅基员工的归属"): a 硅基员工 whose own role is Sales is
 * bound to the customers given to it (Customer.siliconId) — their orders, machines, papers and old records, and no
 * other customer's. The business roles the open period adds let it DO more on those customers; they never widen
 * WHOSE data it reaches. (Before: its range followed the orders it had opened, so one KAM saw another's customer.)
 */
export async function isSiliconKam(me: Me): Promise<boolean> {
  if (me.role !== "SALES") return false;
  const kind = me.kind ?? (await prisma.employee.findUnique({ where: { id: me.id }, select: { kind: true } }))?.kind;
  return kind === "SILICON";
}
async function allOrdersAsSales(me: Me): Promise<boolean> {
  if (!hasRole(me, "SALES")) return false;
  const kind = me.kind ?? (await prisma.employee.findUnique({ where: { id: me.id }, select: { kind: true } }))?.kind;
  return kind === "CARBON";
}
/** The orders that are this person's own as Sales or engineer — whose reminders (开票、催款) are theirs. */
export const ownOrderScope = (me: Me) => ownOrders(me);
/** Sees every order: MD, finance, purchasing, and Sales (碳基). */
export const seesAllOrders = async (me: Me) => !(await isSiliconKam(me)) && (can.allOrders(me) || (await allOrdersAsSales(me)));
/** The orders that are this person's as Sales or as engineer — whatever else they may see through another role. */
async function ownOrders(me: Me): Promise<Prisma.ServiceOrderWhereInput> {
  if (await isSiliconKam(me)) return { customer: { siliconId: me.id } };
  const or: Prisma.ServiceOrderWhereInput[] = [];
  if (hasRole(me, "SALES")) or.push({ salesId: me.id }, { createdById: me.id }, { customer: { salesId: me.id } });
  if (hasRole(me, "ENGINEER")) { const ids = await teamIds(me); or.push({ assigneeId: { in: ids } }, { createdById: { in: ids } }, { repairJobs: { some: { engineerId: { in: ids } } } }, { inspections: { some: { engineerId: { in: ids } } } }); }
  return or.length ? { OR: or } : { id: NONE };
}

/**
 * 客户基本信息 (朱总 2026-12-02): "名称、税号、地址等公开信息，在所有 CTH 相关的字段中对公司内部所有人可见" — whoever fills
 * a field that names a customer (a new machine, an order, an invoice) finds every customer there, with its name, tax
 * number and address. What is the customer's own business with us — its people, terms, receivables, papers, machines
 * and orders — stays with `ownCustomers`.
 */
export async function customerScope(_me?: Me): Promise<Prisma.CustomerWhereInput> { return {}; }

/**
 * The customers whose own data (people, terms, papers, machines) this person works with.
 * 朱总 2026-12-02 09:02: "所有可以操作 ERTH 和 INTH 的人，都可以看到所有的客户信息，工程师不分客户的" — whoever the menu table
 * lets work with receiving notes and inspections (MD, Sales, engineers) works with every customer; so do MD and
 * finance as before. HR and PUR: none. Which ORDERS a person sees is another matter (orderScope).
 */
export async function ownCustomers(me: Me): Promise<Prisma.CustomerWhereInput> {
  if (await isSiliconKam(me)) return { siliconId: me.id };
  if (can.customersAll(me) || (menuAllows(me, "receiving") && menuAllows(me, "inspectionReports"))) return {};
  return { id: NONE };
}

/** Assets (machines) this person may see: those of the customers they may see. */
export async function assetScope(me: Me): Promise<Prisma.AssetWhereInput> {
  if (await isSiliconKam(me)) return { customer: { siliconId: me.id } };
  if (can.customersAll(me)) return {};
  const c = await ownCustomers(me);
  if (!Object.keys(c).length) return {}; // works with every customer: every machine, also the ones no customer is named on
  return "id" in c && c.id === NONE ? { id: NONE } : { OR: [{ customer: c }, { orderLinks: { some: { serviceOrder: await ownOrders(me) } } }] };
}

export async function mayOpenOrder(me: Me, orderId: string): Promise<boolean> {
  if (!(await isSiliconKam(me)) && (can.allOrders(me) || (await allOrdersAsSales(me)))) return true;
  return (await prisma.serviceOrder.count({ where: { id: orderId, ...(await orderScope(me)) } })) > 0;
}

/**
 * 验收签字 (需求清单 v4 V4-P0-03): the order's engineer, their approver, the Sales person of the order, or the MD.
 * FIN, PUR and HR read the acceptance; they never sign it.
 */
export async function mayAccept(me: Me, orderId: string): Promise<boolean> {
  if (hasRole(me, "MD")) return true;
  if (!hasRole(me, "SALES", "ENGINEER")) return false;
  return (await prisma.serviceOrder.count({ where: { AND: [{ id: orderId }, await ownOrders(me)] } })) > 0;
}

/** For server actions on an order's pages: the person must be allowed to open that order. */
export async function assertOrderAccess(me: Me, orderNo: string) {
  const o = await prisma.serviceOrder.findUnique({ where: { no: orderNo }, select: { id: true } });
  if (o && !(await mayOpenOrder(me, o.id))) throw new Error("NO_PERMISSION");
}

/**
 * Numbered documents a person may list, open and print: the same table as the menu (需求清单 v4 V4-P0-04) — a kind is
 * theirs when its menu entry is. PUR: PR, PO, IB, OB, DN. FIN: all. ENG: their reports and their own OB. Sales: theirs
 * except payment vouchers. HR: none.
 */
export function docTypeAllowed(who: Who, type: string): boolean {
  if (hasRole(who, "MD")) return true;
  if (type === "QT" && !can.price(who)) return false; // the quote paper carries the customer's price
  if ((type === "PO" || type === "PR") && !can.cost(who) && !can.purchasing(who)) return false; // the PO paper carries what we pay: the engineers receive on the PO page (no prices), they do not print it
  if (FIN_DOC_TYPES.includes(type) && !can.invoiceStatus(who)) return false; // N-32: 税票、请款、收据、贷项 — finance, the MD, the customer's sales
  const place = DOC_PLACES[type];
  return !!place && menuAllows(who, place.nav);
}
