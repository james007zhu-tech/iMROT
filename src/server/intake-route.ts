/**
 * 收货之后自动往下走 (流程简化 第 2 步, 开发说明 §2.1 / §2.3, 朱总 2026-12-19).
 * When a receiving note is saved for machines that no order has taken, the system decides — from the MD's table, machine
 * type → 自修 / 合作维修 → default partner — what happens to each machine, the receiver may change it (with a reason),
 * and the next papers are written at once:
 *   自修      → one REPAIR order for those machines, an INTH (draft, its number allocated) per machine for the 维修主管
 *   合作维修  → one PARTNER_REPAIR order per partner with its PRTH for that partner (it shows in the partner's portal);
 *               no partner known yet → the PRTH is written without one and waits for purchasing to choose (待选合作伙伴)
 * 完成标志: every machine of the ERTH has an INTH or a PRTH. The order is the one number the work keeps to the end
 * (一单到底); its quote is filled in later — from the INTH (自修) or from the partner's quote (合作维修) — 第 3 步.
 * This is the one place that routes an intake: 芒果's cards and the ERTH form both come here.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { hasRole } from "@/lib/caps";
import { DEFAULT_ROUTE, ROUTE_REASONS, isOverride, routeOf, type Route } from "@/lib/routing";
import { audit } from "@/server/audit";

export type RouteRule = { mode: Route; partnerId: string | null; partnerName: string | null; own: boolean };

/** The table as it stands: every machine type with its way and partner (the built-in default where the MD set nothing). */
export async function routingTable(): Promise<Record<string, RouteRule>> {
  const rows = await prisma.repairRoutingRule.findMany({ include: { supplier: { select: { id: true, name: true, active: true, isPartner: true } } } });
  const out: Record<string, RouteRule> = {};
  for (const t of Object.keys(DEFAULT_ROUTE)) {
    const r = rows.find((x) => x.assetType === t);
    const p = r?.supplier?.active && r.supplier.isPartner ? r.supplier : null;
    out[t] = { mode: (r?.mode as Route | undefined) ?? DEFAULT_ROUTE[t], partnerId: p?.id ?? null, partnerName: p?.name ?? null, own: !!r };
  }
  return out;
}

export async function setRoutingRule(input: { actorCode: string; assetType: string; mode: Route; supplierId?: string | null }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD")) throw new Error("NO_PERMISSION");
  if (!(input.assetType in DEFAULT_ROUTE) || !["SELF", "PARTNER"].includes(input.mode)) throw new Error("INVALID_INPUT:routing");
  const supplierId = input.mode === "PARTNER" ? input.supplierId || null : null;
  if (supplierId && !(await prisma.supplier.count({ where: { id: supplierId, isPartner: true, active: true } }))) throw new Error("NOT_A_PARTNER");
  const before = await prisma.repairRoutingRule.findUnique({ where: { assetType: input.assetType as never } });
  await prisma.repairRoutingRule.upsert({ where: { assetType: input.assetType as never }, create: { assetType: input.assetType as never, mode: input.mode, supplierId, updatedBy: actor.code }, update: { mode: input.mode, supplierId, updatedBy: actor.code } });
  await audit(actor.id, "ROUTING_RULE", input.assetType, { changed: { mode: [before?.mode ?? DEFAULT_ROUTE[input.assetType], input.mode], supplierId: [before?.supplierId ?? null, supplierId] } });
}

/** 维修主管: who the system's INTH goes to. Set by the MD on the same page. */
export async function repairLeads() {
  return prisma.employee.findMany({ where: { repairLead: true, active: true, kind: "CARBON" }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true, nameLocal: true } });
}
export async function setRepairLead(input: { actorCode: string; employeeCode: string; on: boolean }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD")) throw new Error("NO_PERMISSION");
  const e = await prisma.employee.findUniqueOrThrow({ where: { code: input.employeeCode } });
  if (e.kind !== "CARBON" || !e.active) throw new Error("INVALID_INPUT:repairLead");
  await prisma.employee.update({ where: { id: e.id }, data: { repairLead: input.on } });
  await audit(actor.id, "REPAIR_LEAD", e.code, { on: input.on });
}

export type Choice = { mode: Route; partnerId?: string | null; reason?: string | null; note?: string | null; /** 计划送货 (朱总 2026-12-29): asked on the ERTH form when the machine goes to a partner */ delivery?: { at?: string | null; by?: string | null; carrier?: string | null } };
export type Proposed = { code: string; type: string; mode: Route; partnerId: string | null; partnerName: string | null };

/** What the table says for these machines — shown on the ERTH form before saving. */
export async function proposeRoutes(assets: { code: string; type: string }[]): Promise<Proposed[]> {
  const table = await routingTable();
  return assets.map((a) => { const r = table[a.type] ?? { mode: routeOf(a.type, {}), partnerId: null, partnerName: null }; return { code: a.code, type: a.type, mode: r.mode, partnerId: r.mode === "PARTNER" ? r.partnerId : null, partnerName: r.mode === "PARTNER" ? r.partnerName : null }; });
}

export type Routed = { orderNo: string; mode: "REPAIR" | "PARTNER_REPAIR"; assets: string[]; inth: string[]; prth: string | null; partner: string | null; waitingPartner: boolean; lead: string | null };

/**
 * Route the machines of this ERTH that no order has taken. `choices` is what the receiver left on the form (missing =
 * what the table says). Going against the table needs a reason; a machine for a partner needs its photos on the ERTH.
 * Safe to call again: machines already on an order are skipped.
 */
export type RouteResult = { routed: Routed[]; /** machines left where they are, and why (a machine for a partner without photos on the ERTH) — the rest went on */ held: { code: string; why: string }[] };
export async function routeIntake(input: { erNo: string; actorCode: string; choices?: Record<string, Choice> }): Promise<RouteResult> {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  const evs = await prisma.assetEvent.findMany({ where: { sourceDocNo: input.erNo, type: "RECEIVED_WORKSHOP", serviceOrderId: null }, orderBy: { id: "asc" }, include: { asset: { select: { id: true, code: true, type: true, customerId: true } } } });
  // a machine may have got an order since (opened by hand): it is left alone
  const { openOrderFor } = await import("@/server/asset-first");
  const free = [] as typeof evs;
  for (const e of evs) if (!(await openOrderFor(prisma, e.asset.id))) free.push(e);
  if (!free.length) return { routed: [], held: [] };
  const customers = new Set(free.map((e) => e.asset.customerId));
  if (customers.size !== 1 || !free[0].asset.customerId) throw new Error("RECEIVE_ONE_CUSTOMER");
  const customerId = free[0].asset.customerId;
  const table = await routingTable();
  const held: { code: string; why: string }[] = [];
  const all = free.map((e) => {
    const def = table[e.asset.type] ?? { mode: "SELF" as Route, partnerId: null, partnerName: null, own: false };
    const c = input.choices?.[e.asset.code];
    const mode: Route = c?.mode ?? def.mode;
    const partnerId = mode === "PARTNER" ? (c ? c.partnerId || null : def.partnerId) : null;
    const over = !!c && isOverride({ mode: def.mode, partnerId: def.partnerId }, { mode, partnerId });
    const reason = over ? (c?.reason && (ROUTE_REASONS as readonly string[]).includes(c.reason) ? c.reason : null) : null;
    if (over && !reason) throw new Error(`ROUTE_NEEDS_REASON:${e.asset.code}`);
    if (over && reason === "OTHER" && !c?.note?.trim()) throw new Error(`ROUTE_NEEDS_NOTE:${e.asset.code}`);
    // 合作维修的设备，ERTH 上照片为必填: the partner's hand-over is made from them
    const own = ((e.attachments as { own?: boolean }[] | null) ?? []).filter((a) => a.own).length;
    if (mode === "PARTNER" && !own) held.push({ code: e.asset.code, why: "ROUTE_PARTNER_NEEDS_PHOTO" }); // this one waits for its photos; the others go on
    return { e, mode, partnerId, over, reason, note: over ? c?.note?.trim() || null : null, def };
  });
  const plan = all.filter((p) => !held.some((h) => h.code === p.e.asset.code));
  if (!plan.length) return { routed: [], held };
  if (plan.some((p) => p.partnerId)) { const ok = await prisma.supplier.findMany({ where: { id: { in: plan.map((p) => p.partnerId).filter((x): x is string => !!x) }, isPartner: true, active: true }, select: { id: true } }); for (const p of plan) if (p.partnerId && !ok.some((s) => s.id === p.partnerId)) throw new Error("NOT_A_PARTNER"); }

  // the decision is written on each machine's intake record first: what the system said, what the person chose, and why
  for (const p of plan) await prisma.assetEvent.update({ where: { id: p.e.id }, data: { payload: { ...((p.e.payload ?? {}) as object), routing: p.mode, routingPartnerId: p.partnerId, routingDefault: p.def.mode, routingOverrideReason: p.reason, routingOverrideNote: p.note, routingBy: actor.code } as Prisma.InputJsonValue } });

  const { createServiceOrder, advanceServiceOrder } = await import("@/server/slm");
  const { createInspection } = await import("@/server/slm-docs");
  const { createSubcontractInquiry } = await import("@/server/srm");
  const fault = (ps: typeof plan) => [...new Set(ps.map((p) => ((p.e.payload ?? {}) as { fault?: string }).fault?.trim()).filter(Boolean))].join("；") || undefined;
  const out: Routed[] = [];

  const self = plan.filter((p) => p.mode === "SELF");
  if (self.length) {
    const codes = self.map((p) => p.e.asset.code);
    const order = await createServiceOrder({ createdByEmployeeCode: actor.code, customerId, mode: "REPAIR", assetCodes: codes, reportedSymptom: fault(self) }, { routed: true });
    const lead = (await repairLeads())[0] ?? null;
    const inth: string[] = [];
    if (lead) {
      await advanceServiceOrder(order.no, "ASSIGNED", actor.code, undefined, lead.code).catch((e) => console.warn(`[route] ${order.no} not assigned to ${lead.code}: ${(e as Error).message.slice(0, 120)}`));
      for (const p of self) inth.push((await createInspection({ serviceOrderNo: order.no, assetCode: p.e.asset.code, engineerCode: lead.code, draft: true, location: "WORKSHOP", symptoms: ((p.e.payload ?? {}) as { fault?: string }).fault || undefined })).no);
    }
    out.push({ orderNo: order.no, mode: "REPAIR", assets: codes, inth, prth: null, partner: null, waitingPartner: false, lead: lead ? lead.nameLocal || lead.name : null });
  }
  const byPartner = new Map<string, typeof plan>();
  for (const p of plan.filter((x) => x.mode === "PARTNER")) byPartner.set(p.partnerId ?? "", [...(byPartner.get(p.partnerId ?? "") ?? []), p]);
  for (const [partnerId, ps] of byPartner) {
    const codes = ps.map((p) => p.e.asset.code);
    const order = await createServiceOrder({ createdByEmployeeCode: actor.code, customerId, mode: "PARTNER_REPAIR", assetCodes: codes, reportedSymptom: fault(ps), partnerReason: ps.some((p) => p.e.asset.type === "MOTOR") ? "MOTOR" : undefined }, { routed: true });
    const pr = await createSubcontractInquiry({ no: order.no, actorCode: actor.code, supplierId: partnerId || undefined });
    // 计划送货: what the receiver said on the ERTH goes on the PRTH (the earliest of the machines' plans); a card or a key that routes without one leaves it open
    const plans = ps.map((p) => input.choices?.[p.e.asset.code]?.delivery).filter((d) => d?.at && d.by && d.carrier);
    if (plans.length) { const srm = await import("@/server/srm"); const ok = (await Promise.all(plans.map((d) => srm.checkDeliveryPlan(d).catch(() => null)))).filter((x): x is NonNullable<typeof x> => !!x).sort((a, b) => a.at.getTime() - b.at.getTime())[0]; if (ok) await srm.planDelivery({ orderNo: order.no, actorCode: actor.code, plan: ok, prNo: pr.no }); }
    const partner = partnerId ? (await prisma.supplier.findUnique({ where: { id: partnerId }, select: { name: true } }))?.name ?? null : null;
    out.push({ orderNo: order.no, mode: "PARTNER_REPAIR", assets: codes, inth: [], prth: pr.no, partner, waitingPartner: !partnerId, lead: null });
  }
  await audit(actor.id, "INTAKE_ROUTED", input.erNo, { held, routed: out.map((r) => ({ order: r.orderNo, mode: r.mode, assets: r.assets, inth: r.inth, prth: r.prth, partner: r.partner })), overrides: plan.filter((p) => p.over).map((p) => ({ asset: p.e.asset.code, from: p.def.mode, to: p.mode, reason: p.reason, note: p.note })) } as Record<string, unknown>);
  return { routed: out, held };
}

/** 待选合作伙伴: purchasing (or the MD) names the partner of a PRTH that was written without one; it then shows in that partner's portal. */
export async function choosePartner(input: { prNo: string; actorCode: string; supplierId: string }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD", "PURCHASING", "SALES")) throw new Error("NO_PERMISSION");
  const pr = await prisma.purchaseInquiry.findUniqueOrThrow({ where: { no: input.prNo } });
  if (pr.kind !== "SUBCONTRACT" || !["OPEN", "COMPARED"].includes(pr.status)) throw new Error(`PARTNER_PICK_CLOSED:${pr.no}`);
  if (pr.supplierId) throw new Error(`PARTNER_ALREADY_SET:${pr.no}`);
  const s = await prisma.supplier.findUniqueOrThrow({ where: { id: input.supplierId } });
  if (!s.isPartner || !s.active) throw new Error(`NOT_A_PARTNER:${s.code ?? s.name}`);
  await prisma.purchaseInquiry.update({ where: { id: pr.id }, data: { supplierId: s.id } });
  await audit(actor.id, "PARTNER_CHOSEN", pr.no, { supplier: s.code ?? s.name });
  return pr.no;
}

/** What the receiver chose on the ERTH form, read from the posted fields (`key` = the form's per-machine field name). */
export function choicesFrom(f: FormData, codes: string[], key: (k: string, i: number) => string): Record<string, Choice> {
  const out: Record<string, Choice> = {};
  codes.forEach((code, i) => { const m = String(f.get(key("route", i)) ?? ""); if (m === "SELF" || m === "PARTNER") out[code] = { mode: m, partnerId: String(f.get(key("routePartner", i)) ?? "") || null, reason: String(f.get(key("routeReason", i)) ?? "") || null, note: String(f.get(key("routeNote", i)) ?? "") || null, delivery: m === "PARTNER" ? { at: String(f.get(key("delivAt", i)) ?? "") || null, by: String(f.get(key("delivBy", i)) ?? "") || null, carrier: String(f.get(key("delivCarrier", i)) ?? "") || null } : undefined }; });
  return out;
}

/** Before the ERTH is written: a choice against the table has its reason, and a machine for a partner has photos — so a note is never saved half-routed. */
export async function checkChoices(machines: { code: string; type: string; photos: number }[], choices: Record<string, Choice>) {
  const table = await routingTable();
  for (const m of machines) {
    const def = table[m.type] ?? { mode: "SELF" as Route, partnerId: null };
    const c = choices[m.code]; const mode = c?.mode ?? def.mode; const partnerId = mode === "PARTNER" ? (c ? c.partnerId || null : def.partnerId) : null;
    if (c && isOverride({ mode: def.mode, partnerId: def.partnerId }, { mode, partnerId })) {
      if (!c.reason || !(ROUTE_REASONS as readonly string[]).includes(c.reason)) throw new Error(`ROUTE_NEEDS_REASON:${m.code}`);
      if (c.reason === "OTHER" && !c.note?.trim()) throw new Error(`ROUTE_NEEDS_NOTE:${m.code}`);
    }
    if (mode === "PARTNER" && !m.photos) throw new Error(`ROUTE_PARTNER_NEEDS_PHOTO:${m.code}`);
    // 朱总 2026-12-29: a machine for a partner — the receiver plans its delivery now (when, who, which vehicle)
    if (mode === "PARTNER") await (await import("@/server/srm")).checkDeliveryPlan(c?.delivery, m.code);
  }
}
