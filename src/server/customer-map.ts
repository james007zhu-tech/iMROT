/**
 * 客户地图 (开发说明 §13, 朱总 2026-12-19: "以地图为核心，把我们的客户标记在地图上，它有多少台变频器，有多少待维修的设备，
 * 已经入库了多少设备，已经维修完成多少设备，有多少设备在我们的供应商那里。点进去之后可以下钻出对应的表单来").
 *
 * Five numbers per site (a plant, or the customer when the machine names no plant). A machine under repair is in exactly
 * one of three places at any moment — 在供应商处 › 已入库 › 待维修 — worked out from what the documents say:
 *   已入库     an ERTH took it in and no DNTH issued since carries it out, and it is not with a partner
 *   在供应商处  handed to a partner (PRTH hand-over, or the POTH's SENT) and not collected back
 *   待维修     on an open repair order (or a portal repair request) and not taken in yet
 *   维修完成   machines on a DNTH issued in the period, of a repair order that was not declined (counted per time)
 *   在用变频器  ATH of the drive type, in service (a replaced or retired machine is not)
 * No money anywhere on the map or its lists.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { hasRole } from "@/lib/caps";
import { orderScope, ownCustomers } from "@/server/scope";
import { audit } from "@/server/audit";
import { isHollow, isShortMapLink, parseCoordsCsv, parseMapLink, type LatLng } from "@/lib/geo";

export const MAP_STATES = ["drives", "waiting", "inhouse", "partner", "done"] as const;
export type MapState = (typeof MAP_STATES)[number];
export const LATE = { partner: 30, inhouseNoQuote: 14, waiting: 3 } as const;
type Me = { id: string; code: string; role: string; extraRoles?: string[] | null };
export type MapFilters = { salesId?: string; type?: string; from?: Date; to?: Date; customerCode?: string; site?: string };
type Doc = { no: string; href: string };
export type Device = {
  state: Exclude<MapState, "drives">; assetCode: string; serial: string; type: string; model: string | null; location: string | null;
  customerId: string; customerCode: string; customerName: string; site: string; siteName: string;
  holder: string; since: Date; days: number; late: boolean; unrepaired?: boolean; orderNo: string | null; step: string | null;
  docs: { er?: Doc; inth?: Doc; prth?: Doc; qt?: Doc; rpth?: Doc; poth?: Doc; dn?: Doc; iv?: Doc };
};
const DAY = 86_400_000, REPAIR_MODES = ["REPAIR", "PARTNER_REPAIR"] as const;
const days = (from: Date, now: Date) => Math.max(0, Math.floor((now.getTime() - from.getTime()) / DAY));

/** HR does not see the board; everyone else sees the customers they work with. */
export const mayMap = (me: Me) => !(hasRole(me, "HR") && !hasRole(me, "MD", "SALES", "ENGINEER", "PURCHASING", "FINANCE"));
export const mayPartnerLayer = (me: Me) => hasRole(me, "MD", "PURCHASING");
export const maySetLocation = (me: Me) => hasRole(me, "MD", "SALES");
/** 维修完成 looks at this year unless a period is chosen. */
export function periodOf(key: string | undefined, from?: string, to?: string, now = new Date()): { key: string; from: Date; to: Date } {
  const y = now.getFullYear(), m = now.getMonth();
  if (key === "month") return { key, from: new Date(y, m, 1), to: new Date(y, m + 1, 1) };
  if (key === "quarter") return { key, from: new Date(y, m - (m % 3), 1), to: new Date(y, m - (m % 3) + 3, 1) };
  if (key === "custom" && from && to && !Number.isNaN(Date.parse(from)) && !Number.isNaN(Date.parse(to))) return { key, from: new Date(from), to: new Date(new Date(to).getTime() + DAY) };
  return { key: "year", from: new Date(y, 0, 1), to: new Date(y + 1, 0, 1) };
}

export async function customersOf(me: Me, f: MapFilters): Promise<Prisma.CustomerWhereInput> {
  const scope = await ownCustomers(me as never);
  // 销售 / KAM 只看自己负责的客户 (§13.8, 沿用现有规则): people in Sales share every customer (12-15); a 硅基 KAM keeps to the
  // customers it is given and the ones whose orders it runs — the same line its orders follow
  const orders = hasRole(me, "SALES") && !hasRole(me, "MD") ? await orderScope(me as never) : {};
  const kam: Prisma.CustomerWhereInput = Object.keys(orders).length ? { OR: [{ salesId: me.id }, { serviceOrders: { some: orders } }] } : {};
  return { AND: [scope, kam, f.salesId ? { salesId: f.salesId } : {}, f.customerCode ? { code: f.customerCode } : {}] };
}

/** Every machine that is somewhere in a repair right now, and those sent back in the period. */
export async function devices(me: Me, f: MapFilters = {}, now = new Date()): Promise<Device[]> {
  if (!mayMap(me)) return [];
  const customer = await customersOf(me, f);
  const period = { from: f.from ?? new Date(now.getFullYear(), 0, 1), to: f.to ?? new Date(now.getFullYear() + 1, 0, 1) };
  const orders = await prisma.serviceOrder.findMany({
    where: { mode: { in: [...REPAIR_MODES] }, customer, OR: [{ status: { notIn: ["CLOSED", "CANCELLED"] } }, { deliveries: { some: { status: { not: "DRAFT" }, deliverOn: { gte: period.from, lt: period.to } } } }] },
    select: { id: true, no: true, mode: true, status: true, reportedAt: true, createdAt: true, quoteSentAt: true, customerId: true, plantId: true, decline: { select: { id: true } },
      customer: { select: { code: true, name: true } }, plant: { select: { id: true, name: true } },
      assets: { select: { asset: { select: { id: true, code: true, serialNumber: true, type: true, location: true, plantId: true, plant: { select: { name: true } }, model: { select: { code: true } } } } } },
      deliveries: { where: { status: { not: "DRAFT" } }, select: { no: true, deliverOn: true, createdAt: true, lines: true } },
      inquiries: { where: { kind: "SUBCONTRACT" }, select: { no: true, handover: true, status: true } },
      purchaseOrders: { where: { kind: "SUBCONTRACT" }, select: { no: true, status: true, supplier: { select: { name: true } }, milestones: { orderBy: { at: "asc" }, select: { assetId: true, stage: true, at: true } } } },
      documents: { where: { type: { in: ["IN", "RP", "IV"] } }, select: { no: true, type: true } } },
  });
  const assetIds = [...new Set(orders.flatMap((o) => o.assets.map((a) => a.asset.id)))];
  const ins = assetIds.length ? await prisma.assetEvent.findMany({ where: { assetId: { in: assetIds }, type: "RECEIVED_WORKSHOP" }, orderBy: { createdAt: "asc" }, select: { assetId: true, occurredAt: true, createdAt: true, sourceDocNo: true } }) : [];
  const lastIn = new Map<string, { at: Date; no: string | null }>();
  // an intake is an ERTH; a machine coming back from a partner (IBTH) is the same stay in our hands, not a new one
  for (const e of ins) if (!e.sourceDocNo || /^ER/.test(e.sourceDocNo)) lastIn.set(e.assetId, { at: e.occurredAt ?? e.createdAt, no: e.sourceDocNo });
  // the last DNTH that carried each machine out, over all its orders
  const outs = new Map<string, { at: Date; no: string }>();
  const carried = (lines: unknown) => [...new Set(((lines as { assetCode?: string; delivered?: number; kind?: string }[] | null) ?? []).filter((l) => l.assetCode && Number(l.delivered) > 0 && l.kind !== "RETURN").map((l) => l.assetCode!))];
  for (const o of orders) for (const d of o.deliveries) for (const code of carried(d.lines)) { const at = d.deliverOn > d.createdAt ? d.deliverOn : d.createdAt /* the delivery date is a day; the note itself was written at a moment */, was = outs.get(code); if (!was || was.at < at) outs.set(code, { at, no: d.no }); }
  const out: Device[] = [];
  const doc = (no: string | undefined | null, href: string): Doc | undefined => (no ? { no, href } : undefined);
  for (const o of orders) {
    const open = !["CLOSED", "CANCELLED"].includes(o.status);
    const docs = (a: { id: string; code: string }) => {
      const po = o.purchaseOrders[0], inq = o.inquiries.find((q) => ((q.handover as { items?: { assetId: string }[] } | null)?.items ?? []).some((i) => i.assetId === a.id)) ?? o.inquiries[0];
      const dn = o.deliveries.filter((d) => carried(d.lines).includes(a.code)).sort((x, y) => y.deliverOn.getTime() - x.deliverOn.getTime())[0];
      const rcv = lastIn.get(a.id);
      return { er: doc(rcv?.no, `/doc/${rcv?.no}`), inth: doc(o.documents.find((d) => d.type === "IN")?.no, `/doc/${o.documents.find((d) => d.type === "IN")?.no}`), prth: doc(inq?.no, `/purchasing/inquiries/${inq?.no}`), qt: doc(o.no, `/service-orders/${o.no}`),
        rpth: doc(o.documents.find((d) => d.type === "RP")?.no, `/doc/${o.documents.find((d) => d.type === "RP")?.no}`), poth: doc(po?.no, `/purchasing/orders/${po?.no}`), dn: doc(dn?.no, `/service-orders/${o.no}/deliver/${dn?.no}`), iv: doc(o.documents.find((d) => d.type === "IV")?.no, `/service-orders/${o.no}/invoice`) };
    };
    for (const { asset: a } of o.assets) {
      const base = { assetCode: a.code, serial: a.serialNumber, type: a.type, model: a.model?.code ?? null, location: a.location, customerId: o.customerId, customerCode: o.customer.code, customerName: o.customer.name,
        site: a.plantId ?? o.plantId ?? `c:${o.customerId}`, siteName: a.plant?.name ?? o.plant?.name ?? "", orderNo: o.no, step: o.status };
      const rcv = lastIn.get(a.id), gone = outs.get(a.code);
      const inHands = !!rcv && (!gone || gone.at < rcv.at);
      // with a partner: the POTH's stay (SENT … no RETURNED), or handed over on the PRTH and not taken back. It stays there
      // until it is collected — also when its DNTH is already written (流程简化 §5.2: the DNTH goes out with the collection).
      const po = o.purchaseOrders.find((p) => p.milestones.some((m) => m.assetId === a.id));
      const stages = (po?.milestones ?? []).filter((m) => m.assetId === a.id), sent = stages.map((m) => m.stage).lastIndexOf("SENT");
      const stay = sent < 0 ? [] : stages.slice(sent);
      const inq = o.inquiries.find((q) => ((q.handover as { items?: { assetId: string }[] } | null)?.items ?? []).some((i) => i.assetId === a.id));
      const h = inq?.handover as { at: string; supplierName?: string; returned?: { assetCode: string }[] } | null | undefined;
      const viaPo = stay.length > 0 && !stay.some((m) => m.stage === "RETURNED"), viaHandover = !!h && !(h.returned ?? []).some((r) => r.assetCode === a.code) && !stages.some((m) => m.stage === "RETURNED");
      const atPartner = open && (viaPo || viaHandover);
      // 维修完成: every DNTH of the period that carried it out (a declined order sends it back unrepaired — listed, not counted)
      if (!atPartner) for (const d of o.deliveries) if (d.deliverOn >= period.from && d.deliverOn < period.to && carried(d.lines).includes(a.code))
        out.push({ ...base, state: "done", holder: "CUSTOMER", since: d.deliverOn, days: days(d.deliverOn, now), late: false, unrepaired: !!o.decline, docs: docs(a) });
      if (!open) continue;
      if (atPartner) { const since = viaPo ? stay[0].at : new Date(h!.at), n = days(since, now); out.push({ ...base, state: "partner", holder: po?.supplier.name ?? h?.supplierName ?? "", since, days: n, late: n > LATE.partner, docs: docs(a) }); continue; }
      if (inHands) { const n = days(rcv!.at, now); out.push({ ...base, state: "inhouse", holder: "DCIT", since: rcv!.at, days: n, late: n > LATE.inhouseNoQuote && !o.quoteSentAt, docs: docs(a) }); continue; }
      if (["RECEIVED", "ASSIGNED", "DIAGNOSING", "QUOTE_PENDING", "IN_PROGRESS"].includes(o.status) && !(gone && gone.at >= o.createdAt)) { const n = days(o.reportedAt, now); out.push({ ...base, state: "waiting", holder: "CUSTOMER", since: o.reportedAt, days: n, late: n > LATE.waiting, docs: docs(a) }); }
    }
  }
  // 待维修 from the portal: machines a customer reported that are not on an order of ours yet
  const reqs = await prisma.portalRequest.findMany({ where: { kind: "REPAIR", status: { in: ["NEW", "PICKUP_SET"] }, orderNo: null, erNo: null, customer }, select: { id: true, at: true, machines: true, customerId: true, customer: { select: { code: true, name: true } } } });
  const onList = new Set(out.filter((d) => d.state !== "done").map((d) => d.assetCode));
  for (const r of reqs) for (const [i, m] of ((r.machines as { serial?: string; type?: string; model?: string; assetCode?: string }[] | null) ?? []).entries()) {
    if (m.assetCode && onList.has(m.assetCode)) continue;
    const n = days(r.at, now);
    out.push({ state: "waiting", assetCode: m.assetCode ?? `—${i + 1}`, serial: m.serial ?? "", type: m.type ?? "OTHER", model: m.model ?? null, location: null, customerId: r.customerId, customerCode: r.customer.code, customerName: r.customer.name, site: `c:${r.customerId}`, siteName: "", holder: "CUSTOMER", since: r.at, days: n, late: n > LATE.waiting, orderNo: null, step: "PORTAL", docs: {} });
  }
  // one machine, one place: a machine on two open orders is counted where it physically is (partner › in house › waiting)
  const rank = { partner: 0, inhouse: 1, waiting: 2, done: 3 } as const, seen = new Set<string>();
  const now_ = out.filter((d) => d.state !== "done").sort((a, b) => rank[a.state] - rank[b.state]).filter((d) => (seen.has(d.assetCode) ? false : (seen.add(d.assetCode), true)));
  const all = [...now_, ...out.filter((d) => d.state === "done")];
  return all.filter((d) => (!f.type || d.type === f.type) && (!f.site || d.site === f.site || f.site === `cust:${d.customerId}`));
}

export type Site = { key: string; customerId: string; plantCode: string; plantName: string; lat: number | null; lng: number | null; hollow: boolean; confidence: string | null;
  n: Record<MapState, number>; unrepaired: number; late: number };
/** 地图只到客户一层，点进去再下钻到分厂 (朱总 2026-12-20): one point per customer; its plants come with it. */
export type MapCustomer = { key: string; id: string; code: string; name: string; nameLocal: string | null; address: string | null; taxId: string | null; sales: string | null; since: Date | null;
  lat: number | null; lng: number | null; hollow: boolean; /** SITE = its own point · PLANT = the point of its first located plant · NONE = no point (never a centre of a province or an estate) */ located: "SITE" | "PLANT" | "NONE"; confidence: string | null; historical: boolean;
  machines: number; plantCount: number; /** 1–10 for the ten customers with the most machines on file */ rank: number | null;
  n: Record<MapState, number>; unrepaired: number; late: number; color: "grey" | "blue" | "orange"; plants: Site[] };

/** The board: every customer with its five numbers, its plants and where to draw it; the totals; what needs a hand; who is not located. */
export async function mapData(me: Me, f: MapFilters = {}, now = new Date()) {
  if (!mayMap(me)) return null;
  const customer = await customersOf(me, f);
  const type = f.type || "VFD";
  const [list, drives, machines, customers, plants] = await Promise.all([
    devices(me, { ...f, type: undefined, site: undefined }, now),
    prisma.asset.groupBy({ by: ["customerId", "plantId"], where: { type: type as never, status: "IN_SERVICE", customer }, _count: { _all: true } }),
    prisma.asset.groupBy({ by: ["customerId"], where: { status: { not: "RETIRED" }, customer: await customersOf(me, {}) }, _count: { _all: true } }),
    prisma.customer.findMany({ where: customer, select: { id: true, code: true, name: true, nameLocal: true, addressEn: true, addressLocal: true, taxId: true, createdAt: true, lat: true, lng: true, locationConfidence: true, sales: { select: { name: true } } } }),
    prisma.plant.findMany({ where: { customer }, orderBy: { code: "asc" }, select: { id: true, customerId: true, code: true, name: true, lat: true, lng: true, locationConfidence: true } }),
  ]);
  // 前十大客户: the ten with the most machines on file (no money on the map) — ranked over everyone the person may see, whatever the filters
  const ranks = new Map(machines.filter((m) => m.customerId).sort((a, b) => b._count._all - a._count._all).slice(0, 10).map((m, i) => [m.customerId!, i + 1]));
  const count = new Map(machines.map((m) => [m.customerId, m._count._all]));
  const pOf = new Map(plants.map((p) => [p.id, p]));
  const zero = (): Record<MapState, number> => ({ drives: 0, waiting: 0, inhouse: 0, partner: 0, done: 0 });
  const all = new Map<string, MapCustomer>();
  for (const c of customers) {
    const own = c.lat != null && c.lng != null && c.locationConfidence !== "NONE";
    const mine = plants.filter((p) => p.customerId === c.id), firstPlant = own ? undefined : mine.find((p) => p.lat != null && p.lng != null && p.locationConfidence !== "NONE");
    const confidence = own ? c.locationConfidence : firstPlant?.locationConfidence ?? c.locationConfidence ?? null;
    all.set(c.id, { key: `cust:${c.id}`, id: c.id, code: c.code, name: c.name, nameLocal: c.nameLocal, address: c.addressEn || c.addressLocal, taxId: c.taxId, sales: c.sales?.name ?? null, since: c.createdAt,
      lat: own ? c.lat : firstPlant?.lat ?? null, lng: own ? c.lng : firstPlant?.lng ?? null, hollow: isHollow(confidence), located: own ? "SITE" : firstPlant ? "PLANT" : "NONE", confidence, historical: confidence === "HISTORICAL",
      machines: count.get(c.id) ?? 0, plantCount: mine.length, rank: ranks.get(c.id) ?? null, n: zero(), unrepaired: 0, late: 0, color: "grey", plants: [] });
  }
  const site = (customerId: string, plantId: string | null): { c: MapCustomer; s: Site } | null => {
    const c = all.get(customerId); if (!c) return null;
    const p = plantId ? pOf.get(plantId) : undefined, key = p ? p.id : `c:${c.id}`;
    let s = c.plants.find((x) => x.key === key);
    if (!s) { const has = !!p && p.lat != null && p.lng != null && p.locationConfidence !== "NONE";
      s = { key, customerId: c.id, plantCode: p?.code ?? "", plantName: p?.name ?? "", lat: has ? p!.lat : null, lng: has ? p!.lng : null, hollow: isHollow(p?.locationConfidence), confidence: p?.locationConfidence ?? null, n: zero(), unrepaired: 0, late: 0 }; c.plants.push(s); }
    return { c, s };
  };
  for (const g of drives) if (g.customerId) { const x = site(g.customerId, g.plantId); if (x) { x.s.n.drives += g._count._all; x.c.n.drives += g._count._all; } }
  for (const d of list) {
    if (f.type && d.type !== f.type) continue;
    const x = site(d.customerId, d.site.startsWith("c:") ? null : d.site); if (!x) continue;
    for (const t of [x.c, x.s]) { if (d.state === "done") { if (d.unrepaired) t.unrepaired++; else t.n.done++; } else { t.n[d.state]++; if (d.late) t.late++; } }
  }
  for (const c of all.values()) { const busy = c.n.waiting + c.n.inhouse + c.n.partner; c.color = c.late ? "orange" : busy ? "blue" : "grey"; c.plants.sort((a, b) => (a.plantCode || "~").localeCompare(b.plantCode || "~")); }
  const totals = zero();
  for (const c of all.values()) for (const k of MAP_STATES) totals[k] += c.n[k];
  const order = (c: MapCustomer) => c.late * 1e6 + (c.n.waiting + c.n.inhouse + c.n.partner) * 1e4 + (c.rank ? 11 - c.rank : 0) * 100 + Math.min(99, c.machines / 100);
  const rankOf = { partner: 0, inhouse: 1, waiting: 2 } as Record<string, number>;
  const todo = list.filter((d) => d.state !== "done" && d.late && (!f.type || d.type === f.type)).sort((a, b) => (a.state === b.state ? b.days - a.days : rankOf[a.state] - rankOf[b.state]));
  // partners: where they are and how many machines of ours they hold (the MD and purchasing only)
  const partners = mayPartnerLayer(me) ? await (async () => {
    const held = new Map<string, number>(); for (const d of list) if (d.state === "partner") held.set(d.holder, (held.get(d.holder) ?? 0) + 1);
    const sup = await prisma.supplier.findMany({ where: { isPartner: true }, select: { code: true, name: true, lat: true, lng: true } });
    return sup.map((x) => ({ code: x.code ?? "", name: x.name, lat: x.lat, lng: x.lng, held: held.get(x.name) ?? 0 }));
  })() : [];
  // on the board: the customers we have machines of, or work with right now
  const shown = [...all.values()].filter((c) => c.machines + c.n.drives + c.n.waiting + c.n.inhouse + c.n.partner + c.n.done + c.unrepaired > 0).sort((a, b) => order(b) - order(a));
  return { type, totals, customers: shown, todo, partners,
    unlocated: shown.filter((c) => c.located === "NONE"), rough: shown.filter((c) => c.located !== "NONE" && c.hollow && !c.historical), historical: shown.filter((c) => c.historical) };
}

/** A pasted map link → the point. A short link is followed (to the map service only — nothing of ours goes with it). */
export async function pointFromLink(text: string): Promise<LatLng> {
  const direct = parseMapLink(text);
  if (direct) return direct;
  if (!isShortMapLink(text)) throw new Error("MAP_LINK_UNREADABLE");
  let url = text.trim();
  for (let hop = 0; hop < 4; hop++) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 6000);
    const r = await fetch(url, { redirect: "manual", signal: ctl.signal, headers: { "user-agent": "Mozilla/5.0" } }).catch(() => null).finally(() => clearTimeout(timer));
    const next = r?.headers.get("location");
    if (!next) break;
    if (!/^https:\/\/([a-z0-9-]+\.)*(google\.[a-z.]+|goo\.gl|app\.goo\.gl)\//i.test(next)) break;
    const p = parseMapLink(next); if (p) return p;
    url = next;
  }
  throw new Error("MAP_LINK_UNREADABLE");
}

/** The MD or Sales sets where a plant, a customer or a partner is — from a pasted link, typed coordinates or a click on the small map. The point is then 人工确认 and drawn solid. */
export async function setLocation(input: { actorCode: string; kind: "PLANT" | "CUSTOMER" | "SUPPLIER"; id: string; link?: string; lat?: number; lng?: number; clear?: boolean }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!maySetLocation(actor) && !(input.kind === "SUPPLIER" && hasRole(actor, "PURCHASING"))) throw new Error("NO_PERMISSION");
  const p = input.clear ? null : input.link?.trim() ? await pointFromLink(input.link) : parseMapLink(`${input.lat}, ${input.lng}`);
  if (!input.clear && !p) throw new Error("MAP_LINK_UNREADABLE");
  const data = p ? { lat: p.lat, lng: p.lng, locationSource: input.link?.trim() ? "map link" : "set on the map", locationConfidence: "CONFIRMED" } : { lat: null, lng: null, locationSource: null, locationConfidence: null };
  if (input.kind === "PLANT") { const x = await prisma.plant.update({ where: { id: input.id }, data, select: { code: true, customer: { select: { code: true } } } }); await audit(actor.id, "LOCATION_SET", `${x.customer.code}/${x.code}`, { ...p }); }
  else if (input.kind === "CUSTOMER") { const x = await prisma.customer.update({ where: { id: input.id }, data, select: { code: true } }); await audit(actor.id, "LOCATION_SET", x.code, { ...p }); }
  else { const x = await prisma.supplier.update({ where: { id: input.id }, data: { lat: p?.lat ?? null, lng: p?.lng ?? null }, select: { code: true } }); await audit(actor.id, "LOCATION_SET", x.code ?? input.id, { ...p }); }
  return p;
}

/** The coordinates table (cth, lat, lng, source, confidence): written to the customers it names. A point a person confirmed is never overwritten. MD only. */

/**
 * The coordinates table (ours, or the EEC 交接包's 01 file — lib/geo parseCoordsCsv): written to the customers it names,
 * and to a plant where a row is one plant of a customer (matched by the plant's number: P2 ↔ plant code P2 / 二厂).
 * A point a person confirmed is never overwritten. A row without coordinates places nothing. MD only.
 */
export async function importCoords(input: { actorCode: string; csv: string }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD")) throw new Error("MD_ONLY");
  const { rows, bad, skipped } = parseCoordsCsv(input.csv);
  if (bad.length) throw new Error(`COORDS_CSV_ROWS:${bad.slice(0, 20).join("、")}`);
  if (!rows.length) throw new Error("COORDS_CSV_EMPTY");
  const known = new Map((await prisma.customer.findMany({ where: { code: { in: rows.map((r) => r.cth) } }, select: { id: true, code: true, locationConfidence: true, plants: { select: { id: true, code: true, name: true, locationConfidence: true } } } })).map((c) => [c.code, c]));
  const unknown = [...new Set(rows.filter((r) => !known.has(r.cth)).map((r) => r.cth))], kept: string[] = [], noPlant: string[] = [];
  const CN = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
  let written = 0, plantsWritten = 0;
  await prisma.$transaction(async (tx) => {
    for (const r of rows) { const c = known.get(r.cth); if (!c) continue;
      const data = { lat: r.lat, lng: r.lng, locationSource: r.source, locationConfidence: r.confidence };
      if (r.plant) {
        const n = /^\d+$/.test(r.plant) ? Number(r.plant) : NaN;
        const p = c.plants.find((x) => x.code.toUpperCase() === `P${r.plant}`.toUpperCase() || x.code === r.plant) ?? (n >= 1 && n <= 9 ? c.plants.find((x) => x.name.includes(`${CN[n]}厂`) || x.name.includes(`${CN[n]}分厂`) || x.name.includes(`第${n}厂`)) : undefined);
        if (!p) { noPlant.push(`${r.cth}/${r.plant}`); continue; }
        if (p.locationConfidence === "CONFIRMED") { kept.push(`${r.cth}/${p.code}`); continue; }
        await tx.plant.update({ where: { id: p.id }, data }); plantsWritten++; continue;
      }
      if (c.locationConfidence === "CONFIRMED") { kept.push(r.cth); continue; }
      await tx.customer.update({ where: { id: c.id }, data }); written++; }
    await audit(actor.id, "COORDS_IMPORTED", "customer-map", { rows: rows.length, written, plantsWritten, skipped, unknown, kept, noPlant }, tx);
  });
  return { written, plantsWritten, skipped, unknown, kept, noPlant };
}
