/**
 * 设备进门 (朱总 2026-11-30 20:21–20:33). Nameplates handed to the assistant are not a question about the machine — the
 * first thing is the file: which of them we already know, whose they are, and then, one step leading to the next,
 * the ERTH when they are at the workshop and where they go (a motor to the partner, anything else to our own bench
 * with an engineer named). The person is asked only what the system cannot know — whose the machines are, who brought
 * them, what the customer says is wrong — and each card asks with its answer ("交给 X 修，现在开单吗？").
 *
 *   一批铭牌 → EQUIPMENT_BATCH (建档; asks the customer) → EQUIPMENT_RECEIVE (ERTH: one per customer, many machines)
 *            → EQUIPMENT_ROUTE (QTTH in the right mode; 合作维修 for motors, 维修 + engineer otherwise)
 *
 * Rules kept: one ATH per serial number; one ERTH belongs to one customer; a machine filed under another customer is
 * not moved — 设备归属只能朱总批准之后改 — it is named on the card and left out. Nothing is written until the person
 * presses; every write goes through the same server function as its page.
 */
import type { Employee } from "@prisma/client";
import { prisma } from "@/lib/db";
import { hasRole } from "@/lib/caps";
import { averageScore } from "@/lib/srm";
import { nameKey } from "@/lib/intake";
import { assetBySerial, normSerial, openOrderFor } from "@/server/asset-first";
import { assetScope, customerScope } from "@/server/scope";
import { ensureModel, findModelByCode, onboardAsset } from "@/server/alm";
import { receiveEquipment } from "@/server/slm-docs";
import { advanceServiceOrder, createServiceOrder } from "@/server/slm";
import type { ActionResult } from "@/server/ai-actions";
import type { Ask, Machine, Proposal } from "@/server/intake";
import type { Check } from "@/lib/intake";

export interface Plate { type?: string; brand?: string; series?: string; model?: string; serial?: string; powerKw?: number; voltageV?: number; currentA?: number; photo?: { name: string; url: string }; doubt?: boolean }
type In = Record<string, unknown>;
type Ctx = { employeeCode: string };
const TYPES = ["VFD", "MOTOR", "PLC", "PANEL", "DRIVE_TRAIN", "SENSOR", "OTHER"] as const;
type AssetType = (typeof TYPES)[number];
const typeOf = (t?: string): AssetType => (TYPES.includes(t as AssetType) ? (t as AssetType) : "OTHER");
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const may = (me: { role: string; extraRoles?: string[] | null }) => hasRole(me, "MD", "SALES", "ENGINEER");
const rated = (p: Plate) => [p.powerKw != null ? `${p.powerKw} kW` : "", p.voltageV != null ? `${p.voltageV} V` : "", p.currentA != null ? `${p.currentA} A` : ""].filter(Boolean).join(" · ");
const park = async (name: string, input: In, code: string, summary: string) => (await import("@/server/ai-actions")).parkAction(name, input, { employeeCode: code }, summary);

async function knownAssets(codes: string[], me: Employee) {
  if (!codes.length) return [];
  const rows = await prisma.asset.findMany({ where: { code: { in: codes } }, select: { id: true, code: true, type: true, serialNumber: true, customerId: true, configuration: true, customer: { select: { name: true } }, model: { select: { code: true, series: { select: { name: true, brand: { select: { name: true } } } } } } } });
  const mine = new Set((await prisma.asset.findMany({ where: { AND: [await assetScope(me)], id: { in: rows.map((a) => a.id) } }, select: { id: true } })).map((a) => a.id));
  return rows.map((a) => ({ ...a, shown: mine.has(a.id) }));
}
// a machine filed from its plate without a model in the library still says what the plate said
const plateOf = (a: { configuration: unknown }) => ((a.configuration as { nameplate?: { brand?: string; model?: string } } | null)?.nameplate ?? {});
const rowOfAsset = (a: Awaited<ReturnType<typeof knownAssets>>[number], state: Machine["state"] = "known"): Machine => ({ type: a.type, brand: a.model?.series.brand.name ?? plateOf(a).brand, model: a.model?.code ?? plateOf(a).model, serial: a.serialNumber ?? undefined, state, code: a.code, owner: a.shown ? a.customer?.name : undefined });

/** The customer the person named in what they wrote ("这几台是 XX 的"), when exactly one of theirs fits. */
function namedCustomer(text: string, all: { id: string; code: string; name: string; nameLocal: string | null }[]): string | undefined {
  const t = nameKey(text), raw = text.toUpperCase();
  if (t.length < 2) return undefined;
  const hit = all.filter((c) => raw.includes(c.code.toUpperCase()) || [nameKey(c.name), nameKey(c.nameLocal ?? "")].some((k) => k.length >= 2 && t.includes(k)));
  return hit.length === 1 ? hit[0].id : undefined;
}

/** 一批铭牌: which machines are new, which we know — and whose are they? */
export async function batchProposal(plates: Plate[], me: Employee, text = ""): Promise<Proposal> {
  const seen = new Set<string>(), fresh: Plate[] = [], knownCodes: string[] = [], machines: Machine[] = [];
  let blind = 0, twice = 0;
  for (const p of plates) {
    const serial = p.serial ? normSerial(p.serial) : "";
    if (!serial) { blind++; machines.push({ type: typeOf(p.type), brand: p.brand, model: p.model, rated: rated(p), state: "noSerial" }); continue; }
    if (seen.has(serial)) { twice++; continue; }
    seen.add(serial);
    const twin = await assetBySerial(prisma, serial);
    if (twin) knownCodes.push(twin.code);
    else { fresh.push({ ...p, serial: p.serial!.trim(), type: typeOf(p.type) }); machines.push({ type: typeOf(p.type), brand: p.brand, model: p.model, serial: p.serial!.trim(), rated: rated(p), state: "new", doubt: p.doubt }); }
  }
  const known = await knownAssets(knownCodes, me);
  machines.push(...known.map((a) => rowOfAsset(a)));
  const checks: Check[] = [{ level: "ok", code: "BATCH_COUNT", p: { n: fresh.length + known.length, fresh: fresh.length, known: known.length } }];
  if (twice) checks.push({ level: "ok", code: "BATCH_TWICE", p: { n: twice } });
  if (blind) checks.push({ level: "warn", code: "BATCH_NO_SERIAL", p: { n: blind } });
  if (fresh.some((p) => p.doubt)) checks.push({ level: "warn", code: "BATCH_SERIAL_DOUBT" });
  const base = { files: [], summary: "", facts: [], machines };
  if (!may(me)) return { ...base, kind: "EQUIPMENT_BATCH", checks: [...checks, { level: "warn", code: "BATCH_NOT_YOURS" }], buttons: [] };
  // nothing new: the files exist — the next thing is whether the machines are here
  if (!fresh.length) {
    if (!known.length) return { ...base, kind: "EQUIPMENT_BATCH", checks, buttons: [{ label: "NEW_ASSET", href: "/assets/new" }] };
    const next = await receiveProposals(known.map((a) => a.code), me);
    return next[0] ? { ...next[0], checks: [...checks, ...next[0].checks], machines } : { ...base, kind: "EQUIPMENT_BATCH", checks, buttons: [] };
  }
  const options = await prisma.customer.findMany({ where: await customerScope(me), orderBy: { name: "asc" }, select: { id: true, code: true, name: true, nameLocal: true }, take: 1000 });
  const owners = [...new Set(known.map((a) => a.customerId).filter(Boolean))] as string[];
  const value = namedCustomer(text, options) ?? (owners.length === 1 && options.some((c) => c.id === owners[0]) ? owners[0] : undefined);
  const asks: Ask[] = [{ key: "customerId", kind: "customer", options, value, required: true }];
  const id = await park("onboard_batch", { plates: fresh, known: known.map((a) => a.code), customerId: value }, me.code, `File ${fresh.length} machine(s): ${fresh.map((p) => p.serial).join(", ")}`.slice(0, 380));
  return { ...base, kind: "EQUIPMENT_BATCH", checks, asks, buttons: [{ label: `ONBOARD_BATCH:${fresh.length}`, id, primary: true }, ...(blind ? [{ label: "NEW_ASSET", href: "/assets/new" }] : [])] };
}

/** 建档: one ATH per new serial number, all for the customer the person named. Leads on to the ERTH. */
/**
 * One machine file per nameplate with a serial number nobody has filed yet — for the batch card and for a repair asked
 * through the customer portal alike. A serial already on file is returned, not filed again and never moved.
 */
export async function filePlates(plates: Plate[], customerId: string, me: { id: string; code: string }, filedFrom: string): Promise<{ made: string[]; already: string[] }> {
  const made: string[] = [], already: string[] = [];
  for (const p of plates) {
    const serial = str(p.serial);
    if (!serial) continue;
    const twin = await assetBySerial(prisma, serial); // filed by someone else since the card was shown
    if (twin) { already.push(twin.code); continue; }
    const type = typeOf(p.type);
    let modelId: string | undefined;
    if (str(p.model)) {
      const have = await findModelByCode(p.model!);
      modelId = have?.id ?? (str(p.brand) && str(p.series) ? (await ensureModel({ brand: p.brand!, series: p.series!, modelCode: p.model!, assetType: type, ratedPowerKw: p.powerKw, ratedVoltageV: p.voltageV, ratedCurrentA: p.currentA, actorId: me.id }).catch(() => null))?.model.id : undefined);
    }
    const a = await onboardAsset({ createdByEmployeeCode: me.code, type, serialNumber: serial, modelId, customerId, origin: "TAKEOVER", nameplatePhoto: p.photo?.url,
      configuration: { nameplate: { brand: p.brand, series: p.series, model: p.model, ratedPowerKw: p.powerKw, ratedVoltageV: p.voltageV, ratedCurrentA: p.currentA }, filedFrom } });
    made.push(a.code);
  }
  return { made, already };
}

export async function onboardBatch(i: In, ctx: Ctx): Promise<ActionResult> {
  const me = await prisma.employee.findUniqueOrThrow({ where: { code: ctx.employeeCode } });
  if (!may(me)) throw new Error("NO_PERMISSION");
  const customerId = str((i.answers as In | undefined)?.customerId) ?? str(i.customerId);
  if (!customerId) throw new Error("BATCH_CUSTOMER_REQUIRED");
  const customer = await prisma.customer.findFirst({ where: { AND: [{ id: customerId }, await customerScope(me)] }, select: { id: true, name: true } });
  if (!customer) throw new Error("NO_PERMISSION");
  const plates = (Array.isArray(i.plates) ? i.plates : []) as Plate[];
  const already: string[] = Array.isArray(i.known) ? (i.known as string[]) : [];
  const filed = await filePlates(plates, customer.id, me, "NAMEPLATE_BATCH");
  const made = filed.made; already.push(...filed.already);
  // machines we knew already come along only when they are this customer's: ownership is the MD's to change
  const known = await prisma.asset.findMany({ where: { code: { in: [...new Set(already)] } }, select: { code: true, customerId: true } });
  const ours = known.filter((a) => a.customerId === customer.id).map((a) => a.code), elsewhere = known.filter((a) => a.customerId !== customer.id).map((a) => a.code);
  const next = await receiveProposals([...made, ...ours], me, elsewhere);
  return { ok: true, summary: `${made.join(" ")} · ${customer.name}`, href: made.length === 1 ? `/assets/${made[0]}` : `/assets?q=${encodeURIComponent(customer.name)}`, next };
}

/** 设备到厂了吗？ One ERTH per customer; asks who brought the machines and what the customer says is wrong. */
export async function receiveProposals(codes: string[], me: Employee, elsewhere: string[] = []): Promise<Proposal[]> {
  const assets = await knownAssets([...new Set(codes)], me);
  const out: Proposal[] = [];
  const byCustomer = new Map<string, typeof assets>();
  for (const a of assets) byCustomer.set(a.customerId ?? "", [...(byCustomer.get(a.customerId ?? "") ?? []), a]);
  const strangers = elsewhere.length ? await knownAssets(elsewhere, me) : [];
  for (const [, list] of byCustomer) {
    const checks: Check[] = [{ level: "ok", code: "RECEIVE_ONE_ERTH", p: { n: list.length, who: list[0].shown ? list[0].customer?.name ?? "" : "" } }];
    if (byCustomer.size > 1) checks.push({ level: "ok", code: "RECEIVE_SPLIT", p: { n: byCustomer.size } });
    if (strangers.length && out.length === 0) checks.push({ level: "warn", code: "OWNER_ELSEWHERE", p: { code: strangers.map((a) => a.code).join("、") } });
    const asks: Ask[] = [{ key: "sender", kind: "text" }, { key: "fault", kind: "text" }, { key: "accessories", kind: "text" }];
    const id = may(me) ? await park("receive_batch", { assetCodes: list.map((a) => a.code) }, me.code, `ERTH for ${list.map((a) => a.code).join(", ")}`.slice(0, 380)) : undefined;
    out.push({ kind: "EQUIPMENT_RECEIVE", files: [], summary: "", facts: [], checks, asks, machines: [...list.map((a) => rowOfAsset(a)), ...(out.length === 0 ? strangers.map((a) => rowOfAsset(a, "elsewhere")) : [])], buttons: id ? [{ label: `RECEIVE_BATCH:${list.length}`, id, primary: true }] : [] });
  }
  return out;
}

/** ERTH: the machines are at the workshop. Leads on to where they go. */
export async function receiveBatch(i: In, ctx: Ctx): Promise<ActionResult> {
  const me = await prisma.employee.findUniqueOrThrow({ where: { code: ctx.employeeCode } });
  if (!may(me)) throw new Error("NO_PERMISSION");
  const codes = (Array.isArray(i.assetCodes) ? i.assetCodes : []) as string[];
  const a = (i.answers ?? {}) as In;
  const ev = await receiveEquipment({ actorCode: me.code, sender: str(a.sender), items: codes.map((c) => ({ assetCode: c, fault: str(a.fault), accessories: str(a.accessories) })) });
  const erNo = ev.sourceDocNo!;
  return { ok: true, summary: `${erNo} · ${codes.length}`, href: `/doc/${erNo}`, next: await routeProposals(codes, erNo, me, str(a.fault)) };
}

const OPEN = ["RECEIVED", "ASSIGNED", "DIAGNOSING", "QUOTE_PENDING", "IN_PROGRESS", "ACCEPTANCE_PENDING"] as const;

/** The partner that repairs motors for us: able to (capabilities), best rated, most jobs — as recommendPartners ranks them. */
async function motorPartner() {
  const ps = await prisma.supplier.findMany({ where: { isPartner: true, active: true, capabilities: { has: "MOTOR" } }, include: { ratings: true, orders: { where: { kind: "SUBCONTRACT", status: { not: "CANCELLED" } }, select: { id: true } } } });
  const best = ps.map((p) => ({ id: p.id, name: p.name, score: averageScore(p.ratings), jobs: p.orders.length })).sort((x, y) => (y.score ?? 0) - (x.score ?? 0) || y.jobs - x.jobs || x.name.localeCompare(y.name))[0];
  return best ?? null;
}

/** The engineer to name: who finished the most jobs on these makes in the last year; between equals, who has the fewest orders open. */
async function nominate(assetIds: string[]) {
  const engineers = await prisma.employee.findMany({ where: { active: true, OR: [{ role: "ENGINEER" }, { extraRoles: { has: "ENGINEER" } }] }, select: { id: true, code: true, name: true, nameLocal: true } });
  if (!engineers.length) return null;
  const brands = [...new Set((await prisma.asset.findMany({ where: { id: { in: assetIds } }, select: { model: { select: { series: { select: { brandId: true } } } } } })).map((a) => a.model?.series.brandId).filter(Boolean))] as string[];
  const ids = engineers.map((e) => e.id);
  const [jobs, open] = await Promise.all([
    brands.length ? prisma.repairJob.groupBy({ by: ["engineerId"], where: { engineerId: { in: ids }, finishedAt: { gte: new Date(Date.now() - 365 * 86_400_000) }, asset: { model: { series: { brandId: { in: brands } } } } }, _count: true }) : [],
    prisma.serviceOrder.groupBy({ by: ["assigneeId"], where: { assigneeId: { in: ids }, status: { in: [...OPEN] } }, _count: true }),
  ]);
  const j = (id: string) => jobs.find((x) => x.engineerId === id)?._count ?? 0, o = (id: string) => open.find((x) => x.assigneeId === id)?._count ?? 0;
  const e = [...engineers].sort((x, y) => j(y.id) - j(x.id) || o(x.id) - o(y.id) || x.code.localeCompare(y.code))[0];
  return { code: e.code, name: e.nameLocal || e.name, jobs: j(e.id), open: o(e.id) };
}

/** 去向: a motor goes to the partner, anything else to our own bench — one card per way, asked with its answer. */
export async function routeProposals(codes: string[], erNo: string, me: Employee, fault?: string): Promise<Proposal[]> {
  const assets = await knownAssets(codes, me);
  const out: Proposal[] = [];
  const free: typeof assets = [];
  for (const a of assets) {
    const o = await openOrderFor(prisma, a.id);
    if (o) out.push({ kind: "EQUIPMENT_ROUTE", files: [], summary: "", facts: [{ k: "order", v: o.no, href: `/service-orders/${o.no}` }], checks: [{ level: "ok", code: "ROUTE_HAS_ORDER", p: { code: a.code, no: o.no } }], machines: [rowOfAsset(a)], buttons: [{ label: `OPEN_ORDER:${o.no}`, href: `/service-orders/${o.no}`, primary: true }] });
    else free.push(a);
  }
  const motors = free.filter((a) => a.type === "MOTOR"), rest = free.filter((a) => a.type !== "MOTOR");
  if (motors.length) {
    const partner = await motorPartner();
    const checks: Check[] = [partner ? { level: "ok", code: "ROUTE_PARTNER", p: { partner: partner.name, jobs: partner.jobs } } : { level: "warn", code: "ROUTE_PARTNER_NONE" }];
    const canOpen = hasRole(me, "MD", "SALES"); // 合作维修单由销售或 MD 开
    if (!canOpen) checks.push({ level: "warn", code: "ROUTE_NEEDS_SALES" });
    const id = canOpen ? await park("route_batch", { assetCodes: motors.map((a) => a.code), route: "PARTNER", erNo, fault, partner: partner?.name }, me.code, `Partner repair order for ${motors.map((a) => a.code).join(", ")}`.slice(0, 380)) : undefined;
    out.push({ kind: "EQUIPMENT_ROUTE", files: [], summary: "", facts: [{ k: "erth", v: erNo, href: `/doc/${erNo}` }], checks, machines: motors.map((a) => rowOfAsset(a)), buttons: id ? [{ label: "ROUTE_PARTNER", id, primary: true }] : [] });
  }
  if (rest.length) {
    const eng = await nominate(rest.map((a) => a.id));
    const checks: Check[] = [eng ? { level: "ok", code: eng.jobs ? "ROUTE_REPAIR" : "ROUTE_REPAIR_LOAD", p: { engineer: eng.name, jobs: eng.jobs, open: eng.open } } : { level: "warn", code: "ROUTE_REPAIR_NOBODY" }];
    const id = await park("route_batch", { assetCodes: rest.map((a) => a.code), route: "REPAIR", erNo, fault, engineerCode: eng?.code }, me.code, `Repair order for ${rest.map((a) => a.code).join(", ")}`.slice(0, 380));
    out.push({ kind: "EQUIPMENT_ROUTE", files: [], summary: "", facts: [{ k: "erth", v: erNo, href: `/doc/${erNo}` }], checks, machines: rest.map((a) => rowOfAsset(a)), buttons: [{ label: "ROUTE_REPAIR", id, primary: true }] });
  }
  return out;
}

/** 开单: the QTTH in the mode the way calls for; our own repair is assigned to the engineer named. */
export async function routeBatch(i: In, ctx: Ctx): Promise<ActionResult> {
  const me = await prisma.employee.findUniqueOrThrow({ where: { code: ctx.employeeCode } });
  const codes = (Array.isArray(i.assetCodes) ? i.assetCodes : []) as string[];
  const assets = await prisma.asset.findMany({ where: { code: { in: codes } }, select: { customerId: true } });
  const customers = [...new Set(assets.map((a) => a.customerId))];
  if (customers.length !== 1 || !customers[0]) throw new Error("RECEIVE_ONE_CUSTOMER");
  const partner = i.route === "PARTNER";
  const order = await createServiceOrder({ createdByEmployeeCode: me.code, customerId: customers[0], mode: partner ? "PARTNER_REPAIR" : "REPAIR", assetCodes: codes, reportedSymptom: str(i.fault), partnerReason: partner ? "MOTOR" : undefined });
  if (partner) return { ok: true, summary: `${order.no}${str(i.partner) ? ` · ${str(i.partner)}` : ""}`, href: `/service-orders/${order.no}/partner` };
  if (str(i.engineerCode)) try { await advanceServiceOrder(order.no, "ASSIGNED", me.code, undefined, str(i.engineerCode)); } catch { /* the order stands; assigning is done on its page */ }
  return { ok: true, summary: order.no, href: `/service-orders/${order.no}` };
}
