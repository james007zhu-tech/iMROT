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
import { randomUUID } from "node:crypto";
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

export interface Plate { type?: string; brand?: string; series?: string; model?: string; serial?: string; powerKw?: number; voltageV?: number; currentA?: number; photo?: { name: string; url: string }; doubt?: boolean; /** nothing readable on the plate: filed with a DCiT internal serial number, a label goes on the machine */ noSerial?: boolean }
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

/**
 * The customer the person meant when the words are not the name on file — "长安汽车" for CHANGAN AUTO SOUTHEAST ASIA
 * (朱总 2026-12-02). The model picks one code from our own list or says none; the card shows the pick as a guess the
 * person can change, and nothing is written before they press.
 */
async function customerSaid(text: string, all: { id: string; code: string; name: string; nameLocal: string | null }[]): Promise<string | undefined> {
  if (!process.env.ANTHROPIC_API_KEY || nameKey(text).length < 2 || !all.length) return undefined;
  try {
    const { complete } = await import("@/server/ai");
    const out = await complete(
      "You match the customer named in a colleague's short message to a customer list. The message may name the company in Chinese, Thai or English, by a short, spoken or translated name (for example 长安汽车 for a company registered as CHANGAN AUTO …). Answer with exactly one customer code from the list when the message clearly names that company; answer NONE when it names no customer, or when more than one company on the list could be meant. Answer with the code or NONE only.",
      [{ role: "user", content: `Message:\n${text.slice(0, 400)}\n\nCustomers (code, name, local name):\n${all.map((c) => [c.code, c.name, c.nameLocal ?? ""].join("\t")).join("\n")}` }], 600); // room for the model to think before the one word
    const code = out.trim().split(/\s/).pop()?.replace(/[^A-Za-z0-9-]/g, "").toUpperCase();
    return all.find((c) => c.code.toUpperCase() === code)?.id;
  } catch (e) { console.warn(`[intake] customer not matched by the model: ${(e as Error).message.slice(0, 120)}`); return undefined; }
}

/** 一批铭牌: which machines are new, which we know — and whose are they? */
export async function batchProposal(plates: Plate[], me: Employee, text = ""): Promise<Proposal> {
  const seen = new Set<string>(), fresh: Plate[] = [], knownCodes: string[] = [], machines: Machine[] = [];
  let blind = 0, twice = 0;
  for (const p of plates) {
    const serial = p.serial ? normSerial(p.serial) : "";
    // 朱总 2026-12-02 ("长安汽车的一台电机。推进维修。" stopped here): a plate without a serial number is still a machine —
    // it is filed with a DCiT internal serial number (the rule of the 新建设备 page) and goes on with the others
    if (!serial) { blind++; fresh.push({ ...p, serial: undefined, type: typeOf(p.type), noSerial: true }); machines.push({ type: typeOf(p.type), brand: p.brand, model: p.model, rated: rated(p), state: "noSerial" }); continue; }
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
  if (blind) checks.push({ level: "warn", code: "BATCH_INTERNAL_SERIAL", p: { n: blind } });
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
  const exact = namedCustomer(text, options) ?? (owners.length === 1 && options.some((c) => c.id === owners[0]) ? owners[0] : undefined);
  const guessed = exact ? undefined : await customerSaid(text, options);
  const value = exact ?? guessed;
  if (guessed) checks.push({ level: "warn", code: "CUSTOMER_GUESSED", p: { who: options.find((c) => c.id === guessed)?.name ?? "" } });
  const asks: Ask[] = [{ key: "customerId", kind: "customer", options, value, required: true }];
  // 朱总 2026-12-02 16:06 "序列号是应该可以手动确认和输入的": a plate the reading got no number from is asked for, machine
  // by machine — typed here it is the machine's serial number; left empty the machine gets a DCiT internal one
  fresh.forEach((p, n) => { if (p.noSerial) asks.push({ key: `serial_${n}`, kind: "text", label: [p.brand, p.model, rated(p)].filter(Boolean).join(" ") || typeOf(p.type) }); });
  const input = { plates: fresh, known: known.map((a) => a.code), customerId: value, batchKey: randomUUID() }, what = `${fresh.length} machine(s): ${fresh.map((p) => p.serial ?? "internal S/N").join(", ")}`;
  const id = await park("onboard_batch", input, me.code, `File ${what}`.slice(0, 380));
  // the person said what they want ("推进维修"): one press carries the machines from the file to the order
  if (wantsRepair(text)) {
    const motors = fresh.filter((p) => p.type === "MOTOR").length + known.filter((a) => a.type === "MOTOR").length, others = fresh.length + known.length - motors;
    const partner = motors ? await motorPartner() : null, canPartner = hasRole(me, "MD", "SALES");
    checks.push({ level: "ok", code: "PLAN_ADVANCE", p: { n: fresh.length + known.length } });
    if (motors) checks.push(!canPartner ? { level: "warn", code: "ROUTE_NEEDS_SALES" } : partner ? { level: "ok", code: "PLAN_PARTNER", p: { n: motors, partner: partner.name } } : { level: "warn", code: "ROUTE_PARTNER_NONE" });
    if (others) checks.push({ level: "ok", code: "PLAN_REPAIR", p: { n: others } });
    const all = await park("advance_batch", { ...input, said: text.slice(0, 300) }, me.code, `File, take in (ERTH) and open the order for ${what}`.slice(0, 380));
    return { ...base, kind: "EQUIPMENT_BATCH", checks, asks: [...asks, { key: "fault", kind: "text" }, { key: "sender", kind: "text" }], buttons: [{ label: `ADVANCE_BATCH:${fresh.length + known.length}`, id: all, primary: true }, { label: `ONBOARD_BATCH:${fresh.length}`, id }] };
  }
  return { ...base, kind: "EQUIPMENT_BATCH", checks, asks, buttons: [{ label: `ONBOARD_BATCH:${fresh.length}`, id, primary: true }] };
}

/** The person asked for the repair to go ahead, not only for a file. */
export const wantsRepair = (text: string) => /推进|维修|修理|送修|报修|要修|来修|repair|ซ่อม/i.test(text);

/** 建档: one ATH per new serial number, all for the customer the person named. Leads on to the ERTH. */
/**
 * One machine file per nameplate with a serial number nobody has filed yet — for the batch card and for a repair asked
 * through the customer portal alike. A serial already on file is returned, not filed again and never moved.
 */
export async function filePlates(plates: Plate[], customerId: string, me: { id: string; code: string }, filedFrom: string): Promise<{ made: string[]; already: string[]; internal: string[] }> {
  const made: string[] = [], already: string[] = [], internal: string[] = [];
  for (const p of plates) {
    const serial = str(p.serial);
    if (!serial && !p.noSerial) continue;
    const twin = serial ? await assetBySerial(prisma, serial) : null; // filed by someone else since the card was shown
    if (twin) { already.push(twin.code); continue; }
    const type = typeOf(p.type);
    let modelId: string | undefined;
    if (str(p.model)) {
      const have = await findModelByCode(p.model!);
      modelId = have?.id ?? (str(p.brand) && str(p.series) ? (await ensureModel({ brand: p.brand!, series: p.series!, modelCode: p.model!, assetType: type, ratedPowerKw: p.powerKw, ratedVoltageV: p.voltageV, ratedCurrentA: p.currentA, actorId: me.id }).catch(() => null))?.model.id : undefined);
    }
    const a = await onboardAsset({ createdByEmployeeCode: me.code, type, serialNumber: serial, noSerial: !serial || undefined, modelId, customerId, origin: "TAKEOVER", nameplatePhoto: p.photo?.url,
      configuration: { nameplate: { brand: p.brand, series: p.series, model: p.model, ratedPowerKw: p.powerKw, ratedVoltageV: p.voltageV, ratedCurrentA: p.currentA }, filedFrom } });
    made.push(a.code);
    if (!serial) internal.push(a.code);
  }
  return { made, already, internal };
}

/** The filing itself, for the one-step card and for the card that goes all the way. */
async function fileBatch(i: In, me: Employee) {
  if (!may(me)) throw new Error("NO_PERMISSION");
  // one card, two buttons (办到底 / 只建档): the batch is filed once — the other button's action is withdrawn
  if (str(i.batchKey)) await prisma.aiAction.updateMany({ where: { status: "PENDING", input: { path: ["batchKey"], equals: str(i.batchKey) } }, data: { status: "CANCELLED", decidedAt: new Date() } });
  const customerId = str((i.answers as In | undefined)?.customerId) ?? str(i.customerId);
  if (!customerId) throw new Error("BATCH_CUSTOMER_REQUIRED");
  const customer = await prisma.customer.findFirst({ where: { AND: [{ id: customerId }, await customerScope(me)] }, select: { id: true, name: true } });
  if (!customer) throw new Error("NO_PERMISSION");
  // the serial numbers the person typed on the card for the plates the reading got none from
  const typed = (i.answers ?? {}) as In, seen = new Set<string>();
  const plates = ((Array.isArray(i.plates) ? i.plates : []) as Plate[]).map((p, n) => {
    const sn = p.noSerial ? str(typed[`serial_${n}`])?.replace(/\s+/g, " ") : undefined;
    if (!sn) return p;
    if (/^DCiT-/i.test(sn)) throw new Error("SERIAL_NOT_INTERNAL");
    if (seen.has(normSerial(sn))) throw new Error(`BATCH_SERIAL_TWICE:${sn}`);
    seen.add(normSerial(sn));
    return { ...p, serial: sn, noSerial: false };
  });
  const already: string[] = Array.isArray(i.known) ? (i.known as string[]) : [];
  const filed = await filePlates(plates, customer.id, me, "NAMEPLATE_BATCH");
  const made = filed.made; already.push(...filed.already);
  // machines we knew already come along only when they are this customer's: ownership is the MD's to change
  const known = await prisma.asset.findMany({ where: { code: { in: [...new Set(already)] } }, select: { code: true, customerId: true } });
  const ours = known.filter((a) => a.customerId === customer.id).map((a) => a.code), elsewhere = known.filter((a) => a.customerId !== customer.id).map((a) => a.code);
  return { made, ours, elsewhere, internal: filed.internal, customer };
}
/** A machine filed with an internal serial number needs its label on it: the card that says so, with the label one press away. */
async function labelProposals(internal: string[], me: Employee): Promise<Proposal[]> {
  if (!internal.length) return [];
  const rows = await knownAssets(internal, me);
  return [{ kind: "EQUIPMENT_BATCH", files: [], summary: "", facts: [], checks: [{ level: "warn", code: "LABEL_INTERNAL", p: { n: internal.length } }], machines: rows.map((a) => rowOfAsset(a)), buttons: internal.slice(0, 6).map((c, n) => ({ label: `PRINT_LABEL:${c}`, href: `/assets/${c}/label`, primary: n === 0 })) }];
}

export async function onboardBatch(i: In, ctx: Ctx): Promise<ActionResult> {
  const me = await prisma.employee.findUniqueOrThrow({ where: { code: ctx.employeeCode } });
  const { made, ours, elsewhere, internal, customer } = await fileBatch(i, me);
  const next = [...(await labelProposals(internal, me)), ...(await receiveProposals([...made, ...ours], me, elsewhere))];
  return { ok: true, summary: `${made.join(" ")} · ${customer.name}`, href: made.length === 1 ? `/assets/${made[0]}` : `/assets?q=${encodeURIComponent(customer.name)}`, next };
}

/**
 * 一一对应 (朱总 2026-12-03): the nameplate photo a machine was read from is that machine's own intake photo — it stands
 * on its ERTH and goes out with it to a repair partner. The photo of this batch's plate (matched by serial number),
 * else the photo the machine was filed with when that was today's filing; an old file's old photo is not an intake photo.
 */
async function plateShots(codes: string[], plates: Plate[]): Promise<Map<string, { name: string; url: string; kind: string }[]>> {
  const out = new Map<string, { name: string; url: string; kind: string }[]>();
  const rows = await prisma.asset.findMany({ where: { code: { in: codes } }, select: { code: true, serialNumber: true, nameplatePhoto: true, createdAt: true } });
  for (const r of rows) {
    const plate = plates.find((p) => p.photo?.url && p.serial && normSerial(p.serial) === normSerial(r.serialNumber ?? ""));
    const url = plate?.photo?.url ?? (Date.now() - r.createdAt.getTime() < 86_400_000 ? r.nameplatePhoto : null);
    if (url) out.set(r.code, [{ name: plate?.photo?.name ?? "nameplate", url, kind: "NAMEPLATE" }]);
  }
  return out;
}

/**
 * 推进维修 (朱总 2026-12-02): the person said what they want and pressed once — the machines are filed, taken in on one
 * ERTH and put on their orders (a motor to the partner, anything else to our own bench with the engineer named), each
 * step through the same function as its own card. It stops where a person is needed: a machine already on an open
 * order stays there, an order the person may not open comes back as its card, the partner's hand-over is filled on its page.
 */
export async function advanceBatch(i: In, ctx: Ctx): Promise<ActionResult> {
  const me = await prisma.employee.findUniqueOrThrow({ where: { code: ctx.employeeCode } });
  const { made, ours, elsewhere, internal, customer } = await fileBatch(i, me);
  const a = (i.answers ?? {}) as In, fault = str(a.fault), codes = [...made, ...ours];
  const rows = await prisma.asset.findMany({ where: { code: { in: codes } }, select: { id: true, code: true, type: true } });
  const free: typeof rows = [], busy: string[] = [];
  for (const r of rows) { const o = await openOrderFor(prisma, r.id); if (o) busy.push(`${r.code} → ${o.no}`); else free.push(r); }
  const next: Proposal[] = await labelProposals(internal, me);
  const orders: string[] = [];
  let erNo = "", href = made.length === 1 ? `/assets/${made[0]}` : `/assets?q=${encodeURIComponent(customer.name)}`;
  if (free.length) {
    const shots = await plateShots(free.map((r) => r.code), (Array.isArray(i.plates) ? i.plates : []) as Plate[]);
    const ev = await receiveEquipment({ actorCode: me.code, sender: str(a.sender), items: free.map((r) => ({ assetCode: r.code, fault, accessories: str(a.accessories), attachments: shots.get(r.code) })) });
    erNo = ev.sourceDocNo!; href = `/doc/${erNo}`;
    const motors = free.filter((r) => r.type === "MOTOR").map((r) => r.code), rest = free.filter((r) => r.type !== "MOTOR").map((r) => r.code), later: string[] = [];
    if (motors.length) {
      if (hasRole(me, "MD", "SALES")) { const partner = await motorPartner(); const r = await routeBatch({ assetCodes: motors, route: "PARTNER", erNo, fault, partner: partner?.name, partnerId: partner?.id }, ctx); orders.push(r.summary); href = r.href ?? href; }
      else later.push(...motors); // 合作维修单由销售或 MD 开
    }
    if (rest.length) {
      later.push(...rest); // 派给谁由人定 (朱总 2026-12-19): the repair order is opened from the card that follows, with the engineer chosen there
    }
    if (later.length) next.push(...(await routeProposals(later, erNo, me, fault)));
  }
  if (busy.length || elsewhere.length) next.push(...(await routeProposals([...rows.filter((r) => !free.includes(r)).map((r) => r.code)], erNo, me, fault)));
  return { ok: true, summary: [made.join(" "), customer.name, erNo, orders.join(" ")].filter(Boolean).join(" · "), href, next };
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
  const shots = await plateShots(codes, []);
  const ev = await receiveEquipment({ actorCode: me.code, sender: str(a.sender), items: codes.map((c) => ({ assetCode: c, fault: str(a.fault), accessories: str(a.accessories), attachments: shots.get(c) })) });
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

/**
 * Whom to suggest for our own repair — a suggestion, never an assignment (朱总 2026-12-19: "不能是直接帮我指派，你要询问我的 … 应该是
 * 一个建议可选项"): the people whose own role is engineer (not the business roles everyone carries while everything is open,
 * not the bots), ranked by jobs finished on these makes in the last year, then by the fewest orders open.
 */
async function candidates(assetIds: string[]) {
  const now = new Date();
  const people = await prisma.employee.findMany({ where: { active: true, kind: "CARBON" }, select: { id: true, code: true, name: true, nameLocal: true, role: true, extraRoles: true, openUntil: true, openBefore: true } });
  const engineers = people.filter((e) => e.role === "ENGINEER" || (e.openUntil && e.openUntil > now ? e.openBefore : e.extraRoles).includes("ENGINEER"));
  if (!engineers.length) return [];
  const brands = [...new Set((await prisma.asset.findMany({ where: { id: { in: assetIds } }, select: { model: { select: { series: { select: { brandId: true } } } } } })).map((a) => a.model?.series.brandId).filter(Boolean))] as string[];
  const ids = engineers.map((e) => e.id);
  const [jobs, open] = await Promise.all([
    brands.length ? prisma.repairJob.groupBy({ by: ["engineerId"], where: { engineerId: { in: ids }, finishedAt: { gte: new Date(Date.now() - 365 * 86_400_000) }, asset: { model: { series: { brandId: { in: brands } } } } }, _count: true }) : [],
    prisma.serviceOrder.groupBy({ by: ["assigneeId"], where: { assigneeId: { in: ids }, status: { in: [...OPEN] } }, _count: true }),
  ]);
  const j = (id: string) => jobs.find((x) => x.engineerId === id)?._count ?? 0, o = (id: string) => open.find((x) => x.assigneeId === id)?._count ?? 0;
  return [...engineers].sort((x, y) => j(y.id) - j(x.id) || o(x.id) - o(y.id) || x.code.localeCompare(y.code)).map((e) => ({ code: e.code, name: e.nameLocal || e.name, jobs: j(e.id), open: o(e.id) }));
}

/** Everyone else an order can be given to today (as on the order's own page) — offered below the engineers, never suggested. */
async function others(not: string[]) {
  const people = await prisma.employee.findMany({ where: { active: true, kind: "CARBON", code: { notIn: not }, OR: [{ role: { in: ["ENGINEER", "MD"] } }, { extraRoles: { has: "ENGINEER" } }] }, orderBy: { name: "asc" }, select: { id: true, code: true, name: true, nameLocal: true } });
  const open = await prisma.serviceOrder.groupBy({ by: ["assigneeId"], where: { assigneeId: { in: people.map((p) => p.id) }, status: { in: [...OPEN] } }, _count: true });
  return people.map((p) => ({ code: p.code, name: p.nameLocal || p.name, open: open.find((x) => x.assigneeId === p.id)?._count ?? 0 }));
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
    const id = canOpen ? await park("route_batch", { assetCodes: motors.map((a) => a.code), route: "PARTNER", erNo, fault, partner: partner?.name, partnerId: partner?.id }, me.code, `Partner repair order for ${motors.map((a) => a.code).join(", ")}`.slice(0, 380)) : undefined;
    out.push({ kind: "EQUIPMENT_ROUTE", files: [], summary: "", facts: [{ k: "erth", v: erNo, href: `/doc/${erNo}` }], checks, machines: motors.map((a) => rowOfAsset(a)), buttons: id ? [{ label: "ROUTE_PARTNER", id, primary: true }] : [] });
  }
  if (rest.length) {
    const list = await candidates(rest.map((a) => a.id)), eng = list[0];
    const checks: Check[] = [eng ? { level: "ok", code: eng.jobs ? "ROUTE_REPAIR" : "ROUTE_REPAIR_LOAD", p: { engineer: eng.name, jobs: eng.jobs, open: eng.open } } : { level: "warn", code: "ROUTE_REPAIR_NOBODY" }];
    // the engineer is the person's to choose on the card: the suggestion first, everyone else, or nobody for now
    const asks: Ask[] = [{ key: "engineer", kind: "choice", value: eng?.code ?? "", choices: [...list, ...(await others(list.map((e) => e.code)))].map((e) => ({ v: e.code, l: `${e.name} · ${e.open}` })).concat({ v: "", l: "" }) }];
    const id = await park("route_batch", { assetCodes: rest.map((a) => a.code), route: "REPAIR", erNo, fault }, me.code, `Repair order for ${rest.map((a) => a.code).join(", ")}`.slice(0, 380));
    out.push({ kind: "EQUIPMENT_ROUTE", files: [], summary: "", facts: [{ k: "erth", v: erNo, href: `/doc/${erNo}` }], checks, machines: rest.map((a) => rowOfAsset(a)), asks, buttons: [{ label: "ROUTE_REPAIR", id, primary: true }] });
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
  if (partner) {
    // 朱总 2026-12-02: the partner's inquiry is written with the order — one line a machine, nothing of the customer on it;
    // the hand-over is entered on this same PRTH when the machines go
    let prNo = "";
    if (str(i.partnerId)) try { prNo = (await (await import("@/server/srm")).createSubcontractInquiry({ no: order.no, actorCode: me.code, supplierId: str(i.partnerId) })).no; } catch (e) { console.warn(`[intake] partner inquiry not written for ${order.no}: ${(e as Error).message.slice(0, 160)}`); }
    return { ok: true, summary: [order.no, prNo, str(i.partner)].filter(Boolean).join(" · "), href: prNo ? `/purchasing/inquiries/${prNo}` : `/service-orders/${order.no}/partner` };
  }
  // the engineer the person chose on the card ("" = nobody for now); an order opened without a card is not assigned by the system
  // (the card's own answer; `engineerCode` only when the person named the engineer in words to the assistant)
  const named = str((i.answers as In | undefined)?.engineer) ?? str(i.engineerCode);
  const chosen = named && (await prisma.employee.count({ where: { code: named, active: true, kind: "CARBON" } })) ? named : undefined;
  let to = "";
  if (chosen) try { await advanceServiceOrder(order.no, "ASSIGNED", me.code, undefined, chosen); const e = await prisma.employee.findUnique({ where: { code: chosen }, select: { name: true, nameLocal: true } }); to = e?.nameLocal || e?.name || chosen; } catch { /* the order stands; assigning is done on its page */ }
  return { ok: true, summary: to ? `${order.no} → ${to}` : order.no, href: `/service-orders/${order.no}` };
}
