/**
 * 一个入口 + 自己核对 (朱总 2026-11-29: "这个 AI 的系统还是不够 AI"; 方案第 1、2 项, 2026-11-30).
 *
 * Files dropped into the home box are read as what they are (src/lib/intake.ts), checked — the paper's own arithmetic,
 * tax IDs, two readings of a scan against each other, codes against the PDF's text — matched to what the system holds
 * (supplier and customer by tax ID then name, our document numbers, part numbers, amounts), and turned into ONE
 * proposal per paper: what it is, what it matches, what was verified, and a button. Nothing is written here: the
 * button's action is parked (AiAction PENDING) and runs through the same server function as its page when the person
 * confirms. A check that fails takes the one-click button away and leaves the link to the page; a doubtful value is
 * shown marked, never silently filed.
 */
import { prisma } from "@/lib/db";
import { can } from "@/lib/caps";
import { callClaude } from "@/server/ai";
import { parkAction } from "@/server/ai-actions";
import { pdfText } from "@/server/recognize";
import { customerScope, orderScope } from "@/server/scope";
import { findModelByCode } from "@/server/alm";
import { findPart } from "@/server/scm";
import { localIso } from "@/lib/dates";
import { arithmetic, disagreements, money, nameKey, notInText, ourNumbers, parseReading, partMatch, readingRequest, taxIdCheck, toolInput, type Check, type IntakeKind, type InFile, type Party, type Reading, type ReadResult, type Us } from "@/lib/intake";
import type { InquiryLine } from "@/server/purchasing";
import type { Employee } from "@prisma/client";
import { zoomSerial } from "@/server/serial-zoom";
import { batchProposal, type Plate } from "@/server/equipment-intake";

export interface IntakeFile { name: string; url: string; mediaType: string; bytes: Buffer }
export interface Fact { k: string; v: string; doubt?: boolean; href?: string }
export interface LineView { no: number; part?: string; desc?: string; qty?: number; price?: number; to?: string; state: "ok" | "near" | "none"; doubt?: boolean }
export interface Button { label: string; id?: string; href?: string; primary?: boolean }
/** 设备进门 (src/server/equipment-intake.ts): the machines a card is about, and what only the person can say */
export interface Machine { type: string; brand?: string; model?: string; serial?: string; rated?: string; state: "new" | "known" | "elsewhere" | "noSerial"; code?: string; owner?: string; doubt?: boolean }
export interface Ask { key: string; kind: "customer" | "text" | "choice"; /** choice: what can be picked ("" = nobody / none); `why` is said under the box */ choices?: { v: string; l: string }[]; why?: string; /** which machine a per-machine question is about (serial_<n>) */ label?: string; options?: { id: string; code: string; name: string; nameLocal: string | null }[]; value?: string; required?: boolean }
export type EquipmentKind = "EQUIPMENT_BATCH" | "EQUIPMENT_RECEIVE" | "EQUIPMENT_ROUTE";
export interface Proposal { kind: IntakeKind | EquipmentKind; files: string[]; summary: string; facts: Fact[]; checks: Check[]; lines?: LineView[]; machines?: Machine[]; asks?: Ask[]; buttons: Button[] }
export interface IntakeResult { proposals: Proposal[]; /** nothing to propose: the conversation takes the files as before */ fallback: boolean; unknown: string[]; usedModel: boolean }

type Me = Employee;
interface Ctx { me: Me; files: IntakeFile[]; said: { type: string; no: string }[]; us: Us }

/** One reading of the files by the model. */
async function readOnce(files: InFile[], text: string | undefined, us: Us): Promise<ReadResult> {
  const res = await callClaude(readingRequest(files, text, us));
  if (!res.ok) throw new Error(`LLM call failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
  return parseReading(toolInput(await res.json()), files.length);
}

/**
 * A phone photo is often larger than the model takes (5 MB an image): it is turned upright and scaled to 2400 px on the
 * long side — still far more than a printed line needs. Left as it is when small, or when the image library is missing.
 */
async function fitImage(f: IntakeFile): Promise<{ mediaType: string; bytes: Buffer }> {
  if (!/^image\/(jpeg|png|webp)$/.test(f.mediaType) || f.bytes.length < 3_500_000) return f;
  try {
    const sharp = (await import("sharp")).default;
    const bytes = await sharp(f.bytes).rotate().resize({ width: 2400, height: 2400, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 86 }).toBuffer();
    return { mediaType: "image/jpeg", bytes };
  } catch (e) { console.warn(`[intake] image not scaled: ${(e as Error).message.slice(0, 120)}`); return f; }
}

/**
 * The papers read, and read again when they carry no text of their own (a scan, a photo): what `intake` builds its
 * cards from, and what the customer portal reads a registration's papers and a repair's nameplates with.
 */
export async function readPapers(files: IntakeFile[], text: string | undefined, us: Us) {
  const inFiles: InFile[] = await Promise.all(files.map(async (f) => { const img = await fitImage(f); return { name: f.name, mediaType: img.mediaType, base64: img.bytes.toString("base64") }; }));
  const texts = await Promise.all(files.map((f) => (f.mediaType === "application/pdf" ? pdfText(f.bytes) : f.mediaType.startsWith("text/") ? Promise.resolve(f.bytes.toString("utf8")) : Promise.resolve(""))));
  // a scan or a photo carries no text to check the reading against: it is read twice and the two must agree
  const twice = texts.some((t) => t.replace(/\s/g, "").length < 40) && process.env.INTAKE_READS !== "1";
  const [first, second] = await Promise.all([readOnce(inFiles, text, us), twice ? readOnce(inFiles, text, us).catch(() => null) : Promise.resolve(null)]);
  // 朱总 2026-12-03 "序列号识别要更加积极准确": a nameplate that came back without a serial number is looked at again,
  // enlarged, for the number alone. What the second look finds is filled in; unless it is certain (and the other
  // reading does not say otherwise) it is marked in doubt, so the card asks the person to compare it with the plate.
  await Promise.all(first.documents.map(async (d) => {
    if (d.kind !== "NAMEPLATE" || d.nameplate?.serialNumber?.trim()) return;
    const other = second?.documents.find((x) => x.kind === d.kind && x.files.join() === d.files.join())?.nameplate?.serialNumber?.trim();
    for (const i of d.files) {
      const f = files[i]; if (!f || !f.mediaType.startsWith("image/")) continue;
      const z = await zoomSerial(f); if (!z) continue;
      d.nameplate = { ...(d.nameplate ?? {}), serialNumber: z.serial };
      if (!z.certain || (other && other.toUpperCase() !== z.serial.toUpperCase())) { if (!d.lowConfidence.includes("nameplate.serialNumber")) d.lowConfidence.push("nameplate.serialNumber"); }
      const twin = second?.documents.find((x) => x.kind === d.kind && x.files.join() === d.files.join());
      if (twin && !other) twin.nameplate = { ...(twin.nameplate ?? {}), serialNumber: z.serial }; // both first readings missed it: the second look is what there is, not a disagreement
      break;
    }
  }));
  return { first, second, twice, texts };
}
/** The nameplates among the papers read, each with whether its serial number is in doubt (the model says so, or two readings differ). */
export function platesOf(r: Awaited<ReturnType<typeof readPapers>>, files: IntakeFile[]): Plate[] {
  const out: Plate[] = [];
  for (const d of r.first.documents) {
    if (d.kind !== "NAMEPLATE" || d.confidence < 0.6) continue;
    const other = r.second?.documents.find((x) => x.kind === d.kind && x.files.join() === d.files.join());
    const unsure = d.lowConfidence.includes("nameplate.serialNumber") || (r.twice && !!r.second && (!other || disagreements(d, other).includes("nameplate.serialNumber")));
    const np = d.nameplate ?? {}, f = files[d.files[0]];
    out.push({ type: np.equipmentType, brand: np.brand, series: np.series, model: np.model, serial: np.serialNumber, powerKw: np.ratedPowerKw, voltageV: np.ratedVoltageV, currentA: np.ratedCurrentA, photo: f ? { name: f.name, url: f.url } : undefined, doubt: unsure });
  }
  return out;
}

export async function intake(files: IntakeFile[], text: string | undefined, actorCode: string, locale = "zh"): Promise<IntakeResult> {
  const none: IntakeResult = { proposals: [], fallback: true, unknown: [], usedModel: false };
  if (!process.env.ANTHROPIC_API_KEY || !files.length) return none;
  const me = await prisma.employee.findUniqueOrThrow({ where: { code: actorCode }, include: { entity: true } });
  const us: Us = { name: me.entity.nameEn, nameLocal: me.entity.nameLocal ?? undefined, taxId: me.entity.taxId ?? undefined, locale };
  const { first, second, twice, texts } = await readPapers(files, text, us);
  if (first.otherRequest) return { ...none, usedModel: true };
  const ctx: Ctx = { me, files, said: ourNumbers(text ?? ""), us };
  const proposals: Proposal[] = [], unknown: string[] = [];
  // 设备进门 (2026-11-30): nameplates are one batch — the first thing is the file and whose the machines are, not one card a plate
  const plates: Plate[] = [], plateFiles: string[] = [];
  for (const d of first.documents) {
    const names = d.files.map((i) => files[i]?.name).filter(Boolean);
    if (d.kind === "OTHER" || d.kind === "ITEM_LIST" || d.kind === "REPAIR_LIST" || d.confidence < 0.6) { unknown.push(...names); continue; } // the two lists are handled where a customer hands them in (the portal), not as a card here yet
    if (d.kind === "NAMEPLATE") {
      const other = second?.documents.find((x) => x.kind === d.kind && x.files.join() === d.files.join());
      const unsure = d.lowConfidence.includes("nameplate.serialNumber") || (twice && !!second && (!other || disagreements(d, other).includes("nameplate.serialNumber")));
      const np = d.nameplate ?? {}, f = files[d.files[0]];
      plates.push({ type: np.equipmentType, brand: np.brand, series: np.series, model: np.model, serial: np.serialNumber, powerKw: np.ratedPowerKw, voltageV: np.ratedVoltageV, currentA: np.ratedCurrentA, photo: f ? { name: f.name, url: f.url } : undefined, doubt: unsure });
      plateFiles.push(...names);
      continue;
    }
    const docText = d.files.map((i) => texts[i] ?? "").join("\n");
    const hasText = docText.replace(/\s/g, "").length >= 40;
    const other = second?.documents.find((x) => x.kind === d.kind && x.files.join() === d.files.join()) ?? second?.documents[first.documents.indexOf(d)];
    const diff = hasText ? notInText(d, docText) : twice ? (second ? disagreements(d, other) : []) : [];
    const doubt = new Set([...d.lowConfidence, ...diff]);
    const reading: Check[] = [];
    if (hasText) reading.push(diff.length ? { level: "warn", code: "TEXT_DIFF", p: { n: diff.length } } : { level: "ok", code: "TEXT_OK" });
    else if (twice && second) reading.push(diff.length ? { level: "warn", code: "READ_TWICE_DIFF", p: { n: diff.length } } : { level: "ok", code: "READ_TWICE_OK" });
    if (diff.includes("kind")) { unknown.push(...names); continue; } // two readings do not even agree on what it is
    const p = await PROPOSE[d.kind](d, doubt, ctx);
    p.checks = [...reading, ...p.checks];
    if (d.notes) p.facts.push({ k: "notes", v: d.notes.slice(0, 300) });
    // a failed check takes the one-click away: the person does it on the page, with the paper beside them
    if (p.checks.some((c) => c.level === "fail")) p.buttons = p.buttons.filter((b) => !b.id);
    proposals.push({ ...p, files: names });
  }
  if (plates.length) proposals.unshift({ ...(await batchProposal(plates, me, text ?? "")), files: plateFiles });
  // a file no document of the reading speaks of is said, never dropped in silence (2026-12-02: two photos sent, one answered)
  const spoken = new Set(first.documents.flatMap((d) => d.files));
  files.forEach((f, n) => { if (!spoken.has(n) && !unknown.includes(f.name)) unknown.push(f.name); });
  return { proposals, fallback: proposals.length === 0, unknown, usedModel: true };
}

// ───────────────────────── matching ─────────────────────────

const fileRefs = (d: Reading, ctx: Ctx) => d.files.map((i) => ctx.files[i]).filter(Boolean).map((f) => ({ name: f.name, url: f.url }));
const partyName = (p?: Party) => [p?.name, p?.nameLocal].filter(Boolean).join(" / ");
const day = (d: Date | null | undefined) => (d ? localIso(d)!.slice(0, 10) : "");
const isUs = (p: Party | undefined, us: Us) => !!p && ((!!p.taxId && p.taxId === us.taxId) || [nameKey(p.name), nameKey(p.nameLocal)].some((k) => k.length >= 4 && [nameKey(us.name), nameKey(us.nameLocal)].some((u) => u.length >= 4 && (k.includes(u) || u.includes(k)))));

type Found<T> = { hit: T; how: "TAX_ID" | "NAME" | "NAME_PART" } | { several: T[] } | null;
function byName<T extends { name: string; nameLocal: string | null }>(all: T[], p: Party): Found<T> {
  const keys = [nameKey(p.name), nameKey(p.nameLocal)].filter((k) => k.length >= 3);
  if (!keys.length) return null;
  const keysOf = (s: T) => [nameKey(s.name), nameKey(s.nameLocal)].filter((k) => k.length >= 3);
  const exact = all.filter((s) => keysOf(s).some((k) => keys.includes(k)));
  if (exact.length === 1) return { hit: exact[0], how: "NAME" };
  if (exact.length > 1) return { several: exact.slice(0, 5) };
  const part = all.filter((s) => keysOf(s).some((k) => k.length >= 5 && keys.some((q) => q.length >= 5 && (k.includes(q) || q.includes(k)))));
  if (part.length === 1) return { hit: part[0], how: "NAME_PART" };
  return part.length ? { several: part.slice(0, 5) } : null;
}
async function findSupplier(p: Party | undefined) {
  if (!p) return null;
  if (p.taxId) { const s = await prisma.supplier.findUnique({ where: { taxId: p.taxId } }); if (s) return { hit: s, how: "TAX_ID" as const }; }
  return byName(await prisma.supplier.findMany({ where: { active: true } }), p);
}
async function findCustomer(p: Party | undefined, me: Me) {
  if (!p) return null;
  const scope = await customerScope(me);
  if (p.taxId) { const c = await prisma.customer.findFirst({ where: { AND: [scope], taxId: p.taxId }, orderBy: { branchCode: "asc" } }); if (c) return { hit: c, how: "TAX_ID" as const }; }
  return byName(await prisma.customer.findMany({ where: scope }), p);
}
/** A match by name whose tax ID differs from the paper's is another company, or a misreading: say so, loudly. */
function partyChecks(kind: "SUPPLIER" | "CUSTOMER", f: Found<{ code: string | null; name: string; taxId: string | null }>, p: Party | undefined): Check[] {
  if (!f) return [{ level: "warn", code: `${kind}_NEW`, p: { name: partyName(p) || "?" } }];
  if ("several" in f) return [{ level: "fail", code: `${kind}_SEVERAL`, p: { list: f.several.map((s) => `${s.code ?? ""} ${s.name}`).join("; ") } }];
  const out: Check[] = [{ level: f.how === "NAME_PART" ? "warn" : "ok", code: `${kind}_FOUND_${f.how}`, p: { code: f.hit.code ?? "", name: f.hit.name } }];
  if (f.how !== "TAX_ID" && p?.taxId && f.hit.taxId && p.taxId !== f.hit.taxId) out.push({ level: "fail", code: "TAX_ID_DIFFERS", p: { paper: p.taxId, file: f.hit.taxId } });
  return out;
}
const hitOf = <T,>(f: Found<T>): T | null => (f && "hit" in f ? f.hit : null);

const noPermission = (d: Reading, who: string): Proposal => ({ kind: d.kind, files: [], summary: d.summary, facts: headFacts(d, new Set()), checks: [{ level: "warn", code: "ROLE", p: { who } }], buttons: [] });
function headFacts(d: Reading, doubt: Set<string>): Fact[] {
  const f: Fact[] = [];
  if (d.docNo) f.push({ k: "docNo", v: d.docNo, doubt: doubt.has("docNo") });
  if (d.docDate) f.push({ k: "docDate", v: d.docDate });
  return f;
}
function moneyFacts(d: Reading, doubt: Set<string>): Fact[] {
  const f: Fact[] = [];
  const c = d.currency ?? "";
  if (d.subtotal != null) f.push({ k: "subtotal", v: `${c} ${money(d.subtotal)}`.trim(), doubt: doubt.has("subtotal") });
  if (d.total != null) f.push({ k: "total", v: `${c} ${money(d.total)}`.trim(), doubt: doubt.has("total") });
  return f;
}
const thaiPaper = (d: Reading) => (d.currency ?? "THB") === "THB" || /[฀-๿]/.test(`${d.issuer?.nameLocal ?? ""}${d.issuer?.address ?? ""}`) || /thailand/i.test(d.issuer?.address ?? "");

// ───────────────────────── one proposer per kind ─────────────────────────

type Proposer = (d: Reading, doubt: Set<string>, ctx: Ctx) => Promise<Proposal>;

/** 公司资料 (DBD, ภ.พ.20, 名片): an existing supplier or customer is completed; a new company is opened as either. */
const companyPaper: Proposer = async (d, doubt, ctx) => {
  const p = d.issuer ?? {};
  const facts: Fact[] = [{ k: "company", v: partyName(p) || "?" }];
  if (p.taxId) facts.push({ k: "taxId", v: `${p.taxId}${p.branchCode ? ` · ${p.branchCode}` : ""}`, doubt: doubt.has("issuer.taxId") });
  for (const k of ["address", "contactName", "phone", "email"] as const) if (p[k]) facts.push({ k, v: p[k]! });
  const checks: Check[] = [];
  const tax = taxIdCheck(p, thaiPaper(d)); if (tax) checks.push(tax);
  const buttons: Button[] = [];
  if (!p.name && !p.nameLocal) return { kind: d.kind, files: [], summary: d.summary, facts, checks: [{ level: "fail", code: "NO_NAME" }], buttons };
  const files = fileRefs(d, ctx);
  const sup = await findSupplier(p), cus = await findCustomer(p, ctx.me);
  const s = hitOf(sup), c = hitOf(cus);
  if (s) {
    checks.push(...partyChecks("SUPPLIER", sup, p));
    // only what the file does not hold yet is added; what it holds is never overwritten from a paper
    const add: Record<string, string> = {};
    const have = s as unknown as Record<string, string | null>;
    for (const [k, v] of Object.entries({ nameLocal: p.nameLocal, taxId: p.taxId, branchCode: p.taxId && !s.taxId ? p.branchCode : undefined, address: p.address, contactName: p.contactName, phone: p.phone, email: p.email })) if (v && !have[k]) add[k] = v;
    const keptUrls = new Set(((s.files as { url: string }[] | null) ?? []).map((f) => f.url));
    const newFiles = files.filter((f) => !keptUrls.has(f.url));
    if (Object.keys(add).length) facts.push({ k: "adds", v: Object.keys(add).join("、") });
    if (can.purchase(ctx.me) && (Object.keys(add).length || newFiles.length)) buttons.push({ label: "UPDATE_SUPPLIER", id: await parkAction("update_supplier", { supplier: s.code, ...add, files: newFiles }, { employeeCode: ctx.me.code }, `${s.code} ${s.name}: + ${[...Object.keys(add), `${newFiles.length} file(s)`].join(", ")}`), primary: true });
    buttons.push({ label: "OPEN_SUPPLIER", href: `/suppliers/${s.code}` });
  }
  if (c) { checks.push(...partyChecks("CUSTOMER", cus, p)); buttons.push({ label: "OPEN_CUSTOMER", href: `/customers/${c.code}` }); }
  // 朱总 2026-12-02: 允许一家公司既是客户也是供应商 — being on file on one side never hides the offer to file the other
  {
    if (!s && sup && "several" in sup) checks.push(...partyChecks("SUPPLIER", sup, p));
    if (!c && cus && "several" in cus) checks.push(...partyChecks("CUSTOMER", cus, p));
    if (!sup && !cus) checks.push({ level: "ok", code: "COMPANY_NEW" });
    if (!sup && can.purchase(ctx.me)) buttons.push({ label: "CREATE_SUPPLIER", primary: !c, id: await parkAction("create_supplier", { name: p.name ?? p.nameLocal, nameLocal: p.nameLocal, taxId: p.taxId, branchCode: p.branchCode, address: p.address, contactName: p.contactName, phone: p.phone, email: p.email, files }, { employeeCode: ctx.me.code }, `New supplier: ${partyName(p)}${p.taxId ? ` · ${p.taxId}` : ""}`) });
    if (!cus && can.customers(ctx.me)) {
      // a Thai customer file needs the Thai name and a 13-digit tax ID; without them the form is the place
      if (p.taxId && /^\d{13}$/.test(p.taxId) && p.nameLocal && p.name) buttons.push({ label: "CREATE_CUSTOMER", id: await parkAction("create_customer", { name: p.name, nameLocal: p.nameLocal, taxId: p.taxId, branchCode: p.branchCode ?? "00000", addressEn: /[฀-๿]/.test(p.address ?? "") ? undefined : p.address, addressLocal: /[฀-๿]/.test(p.address ?? "") ? p.address : undefined, phone: p.phone, contacts: p.contactName ? [{ name: p.contactName, phone: p.phone, email: p.email }] : [] }, { employeeCode: ctx.me.code }, `New customer: ${partyName(p)} · ${p.taxId}`) });
      else buttons.push({ label: "NEW_CUSTOMER_FORM", href: `/customers/new?name=${encodeURIComponent(p.name ?? p.nameLocal ?? "")}` });
    }
    if (!buttons.length) checks.push({ level: "warn", code: "ROLE", p: { who: "PUR / SALES" } });
  }
  return { kind: d.kind, files: [], summary: d.summary, facts, checks, buttons };
};

/** The lines of a paper against the lines of one of our documents, by part number. */
function mapLines(d: Reading, doubt: Set<string>, ours: { lineNo: number; keys: (string | null | undefined)[]; qty: number; label: string }[]): { views: LineView[]; map: Map<number, number> } {
  const used = new Set<number>(), map = new Map<number, number>();
  const views: LineView[] = d.lines.map((l, i) => {
    let state: LineView["state"] = "none", hit: (typeof ours)[number] | undefined;
    for (const want of ["exact", "near"] as const) {
      hit = ours.find((o) => !used.has(o.lineNo) && o.keys.some((k) => partMatch(l.partNo, k) === want));
      if (hit) { state = want === "exact" ? "ok" : "near"; break; }
    }
    if (hit) { used.add(hit.lineNo); map.set(i, hit.lineNo); }
    return { no: i + 1, part: l.partNo, desc: l.description?.slice(0, 80), qty: l.qty, price: l.unitPrice, to: hit ? `${hit.lineNo}` : undefined, state, doubt: doubt.has(`lines.${i}.partNo`) || doubt.has(`lines.${i}.unitPrice`) || doubt.has(`lines.${i}.qty`) };
  });
  // papers without part numbers (a partner's repair quote: one line per machine): the same count is taken in order — marked
  if (!map.size && d.lines.length && d.lines.length === ours.length && d.lines.every((l) => !l.partNo)) views.forEach((v, i) => { v.to = `${ours[i].lineNo}`; v.state = "near"; map.set(i, ours[i].lineNo); });
  return { views, map };
}
function lineChecks(d: Reading, views: LineView[], map: Map<number, number>, ours: { lineNo: number; qty: number }[]): Check[] {
  const out: Check[] = [];
  const none = views.filter((v) => v.state === "none").map((v) => v.no), nearby = views.filter((v) => v.state === "near").map((v) => v.no);
  if (views.length && !none.length && !nearby.length) out.push({ level: "ok", code: "LINES_MATCHED", p: { n: views.length } });
  if (nearby.length) out.push({ level: "warn", code: "LINES_NEAR", p: { lines: nearby.join("、") } });
  if (none.length) out.push({ level: map.size ? "warn" : "fail", code: "LINES_UNMATCHED", p: { lines: none.join("、") } });
  const qtyOff = [...map.entries()].filter(([i, no]) => d.lines[i].qty != null && Math.abs(d.lines[i].qty! - (ours.find((o) => o.lineNo === no)?.qty ?? NaN)) > 1e-9).map(([i]) => i + 1);
  if (qtyOff.length) out.push({ level: "warn", code: "QTY_DIFF", p: { lines: qtyOff.join("、") } });
  return out;
}
async function vendorNos(skus: (string | undefined)[]): Promise<Map<string, string>> {
  const parts = await prisma.part.findMany({ where: { sku: { in: skus.filter((s): s is string => !!s) } }, select: { sku: true, vendorPartNo: true } });
  return new Map(parts.map((p) => [p.sku, p.vendorPartNo]));
}

/** 供应商报价: into the comparison table of the PRTH it answers. */
const supplierQuote: Proposer = async (d, doubt, ctx) => {
  if (!can.purchase(ctx.me)) return noPermission(d, "PUR");
  const facts: Fact[] = [{ k: "supplier", v: partyName(d.issuer) || "?" }, ...headFacts(d, doubt), ...moneyFacts(d, doubt)];
  if (d.leadTimeDays != null) facts.push({ k: "leadTime", v: `${d.leadTimeDays}` });
  if (d.paymentTerms) facts.push({ k: "paymentTerms", v: d.paymentTerms });
  if (d.validUntil) facts.push({ k: "validUntil", v: d.validUntil });
  const checks: Check[] = [...arithmetic(d)];
  const tax = taxIdCheck(d.issuer, thaiPaper(d)); if (tax) checks.push(tax);
  if (d.recipient && !isUs(d.recipient, ctx.us)) checks.push({ level: "warn", code: "NOT_TO_US", p: { name: partyName(d.recipient) } });
  if (d.validUntil && d.validUntil < day(new Date())) checks.push({ level: "warn", code: "QUOTE_EXPIRED", p: { date: d.validUntil } });
  const sup = await findSupplier(d.issuer); const s = hitOf(sup);
  checks.push(...partyChecks("SUPPLIER", sup, d.issuer));
  // which inquiry: a PRTH number on the paper or in what the person wrote; else the open inquiry whose lines these are
  const nos = [...ctx.said, ...ourNumbers([d.docNo ?? "", ...d.refs].join(" "))].filter((x) => x.type === "PR").map((x) => x.no);
  let inq = nos.length ? await prisma.purchaseInquiry.findFirst({ where: { no: { in: nos } } }) : null;
  let how = inq ? "INQUIRY_BY_NO" : "";
  const open = inq ? [] : await prisma.purchaseInquiry.findMany({ where: { status: { in: ["OPEN", "COMPARED"] }, ...(s ? { OR: [{ supplierId: null }, { supplierId: s.id }] } : {}) }, orderBy: { createdAt: "desc" }, take: 60 });
  if (!inq && open.length) {
    const vn = await vendorNos(open.flatMap((q) => (q.lines as InquiryLine[]).map((l) => l.partSku)));
    const scored = open.map((q) => { const ls = q.lines as InquiryLine[]; return { q, n: d.lines.filter((l) => ls.some((x) => partMatch(l.partNo, x.vendorPartNo) || partMatch(l.partNo, x.partSku) || partMatch(l.partNo, vn.get(x.partSku ?? "")))).length }; }).filter((x) => x.n > 0).sort((a, b) => b.n - a.n);
    if (scored.length && scored[0].n * 2 >= d.lines.length && (scored.length === 1 || scored[0].n > scored[1].n)) { inq = scored[0].q; how = "INQUIRY_BY_LINES"; }
    else if (scored.length > 1) checks.push({ level: "fail", code: "INQUIRY_SEVERAL", p: { list: scored.slice(0, 4).map((x) => x.q.no).join("、") } });
  }
  if (!inq) {
    if (!checks.some((c) => c.code === "INQUIRY_SEVERAL")) checks.push({ level: "fail", code: "INQUIRY_NOT_FOUND" });
    return { kind: d.kind, files: [], summary: d.summary, facts, checks, buttons: [{ label: "OPEN_INQUIRIES", href: "/purchasing/inquiries" }] };
  }
  facts.push({ k: "inquiry", v: inq.no, href: `/purchasing/inquiries/${inq.no}` });
  checks.push({ level: "ok", code: how, p: { no: inq.no } });
  if (inq.status === "CANCELLED" || inq.status === "ORDERED") checks.push({ level: "fail", code: "INQUIRY_CLOSED", p: { no: inq.no } });
  if (inq.supplierId && s && inq.supplierId !== s.id) checks.push({ level: "fail", code: "INQUIRY_OTHER_PARTNER", p: { no: inq.no } });
  if (s && d.docNo && (await prisma.supplierQuote.count({ where: { inquiryId: inq.id, supplierId: s.id, quoteNo: d.docNo } }))) checks.push({ level: "fail", code: "QUOTE_DUP", p: { no: d.docNo } });
  const il = inq.lines as InquiryLine[];
  const vn = await vendorNos(il.map((l) => l.partSku));
  const ours = il.map((l) => ({ lineNo: l.lineNo, keys: [l.vendorPartNo, l.partSku, vn.get(l.partSku ?? "")], qty: l.qty, label: l.description }));
  const { views, map } = mapLines(d, doubt, ours);
  checks.push(...lineChecks(d, views, map, ours));
  const priced = [...map.entries()].filter(([i]) => d.lines[i].unitPrice != null && d.lines[i].qty != null);
  if (map.size && priced.length < map.size) checks.push({ level: "fail", code: "LINE_NO_PRICE" });
  const buttons: Button[] = [];
  if (priced.length && (s || d.issuer?.name || d.issuer?.nameLocal)) {
    const vatRate = d.subtotal && d.vatAmount != null ? Math.round((d.vatAmount / d.subtotal) * 10000) / 10000 : undefined;
    buttons.push({ label: "ENTER_QUOTE", primary: true, id: await parkAction("enter_supplier_quote", {
      inquiryNo: inq.no, supplier: s?.code ?? undefined, newSupplier: s ? undefined : { name: d.issuer!.name ?? d.issuer!.nameLocal, nameLocal: d.issuer!.nameLocal, taxId: d.issuer!.taxId, branchCode: d.issuer!.branchCode, address: d.issuer!.address, contactName: d.issuer!.contactName, phone: d.issuer!.phone, email: d.issuer!.email },
      quoteNo: d.docNo, quoteDate: d.docDate, validUntil: d.validUntil, currency: d.currency ?? "THB", vatRate, leadTimeDays: d.leadTimeDays, paymentTerms: d.paymentTerms,
      lines: priced.map(([i, lineNo]) => ({ lineNo, vendorPartNo: d.lines[i].partNo, description: d.lines[i].description, qty: d.lines[i].qty, unit: d.lines[i].unit, unitPrice: d.lines[i].unitPrice })), files: fileRefs(d, ctx),
    }, { employeeCode: ctx.me.code }, `${inq.no} ← ${s ? `${s.code} ${s.name}` : `${partyName(d.issuer)} (new supplier)`}: ${d.docNo ?? "quote"}, ${priced.length} line(s)`) });
  }
  buttons.push({ label: "OPEN_INQUIRY", href: `/purchasing/inquiries/${inq.no}` });
  return { kind: d.kind, files: [], summary: d.summary, facts, checks, lines: views, buttons };
};

/** 客户 PO: against the quote it accepts. */
const customerPo: Proposer = async (d, doubt, ctx) => {
  if (!can.confirmPo(ctx.me)) return noPermission(d, "SALES");
  const facts: Fact[] = [{ k: "customer", v: partyName(d.issuer) || "?" }, ...headFacts(d, doubt), ...moneyFacts(d, doubt)];
  const checks: Check[] = [...arithmetic(d)];
  if (d.recipient && !isUs(d.recipient, ctx.us)) checks.push({ level: "warn", code: "NOT_TO_US", p: { name: partyName(d.recipient) } });
  if (!d.docNo) checks.push({ level: "fail", code: "NO_PO_NUMBER" });
  const scope = await orderScope(ctx.me);
  const inc = { customer: { select: { code: true, name: true } } } as const;
  const nos = [...ctx.said, ...ourNumbers(d.refs.join(" "))];
  const qt = nos.filter((x) => x.type === "QT").map((x) => x.no), pf = nos.filter((x) => x.type === "PF").map((x) => x.no);
  let order = qt.length ? await prisma.serviceOrder.findFirst({ where: { AND: [scope], no: { in: qt } }, include: inc }) : null;
  if (!order && pf.length) { const doc = await prisma.document.findFirst({ where: { no: { in: pf }, serviceOrderId: { not: null } }, select: { serviceOrderId: true } }); if (doc?.serviceOrderId) order = await prisma.serviceOrder.findFirst({ where: { AND: [scope], id: doc.serviceOrderId }, include: inc }); }
  let how = order ? "ORDER_BY_NO" : "";
  const cus = await findCustomer(d.issuer, ctx.me); const c = hitOf(cus);
  if (!order) {
    checks.push(...partyChecks("CUSTOMER", cus, d.issuer));
    if (c) {
      const waiting = await prisma.serviceOrder.findMany({ where: { AND: [scope], customerId: c.id, OR: [{ status: "QUOTE_PENDING" }, { poStaleAt: { not: null } }] }, include: inc, orderBy: { reportedAt: "desc" }, take: 20 });
      const same = waiting.filter((o) => (d.total != null && o.total != null && Math.abs(Number(o.total) - d.total) < 0.05) || (d.subtotal != null && o.subtotal != null && Math.abs(Number(o.subtotal) - d.subtotal) < 0.05));
      if (same.length === 1) { order = same[0]; how = "ORDER_BY_AMOUNT"; }
      else if (waiting.length === 1) { order = waiting[0]; how = "ORDER_ONLY_ONE"; }
      else if (waiting.length > 1) checks.push({ level: "fail", code: "ORDER_SEVERAL", p: { list: waiting.slice(0, 5).map((o) => o.no).join("、") } });
    }
  } else if (c && order.customerId !== c.id) checks.push({ level: "fail", code: "ORDER_OTHER_CUSTOMER", p: { no: order.no, name: order.customer.name } });
  if (!order) {
    // the same PO a second time: it is already on an order of this customer
    const had = c && d.docNo ? await prisma.serviceOrder.findFirst({ where: { AND: [scope], customerId: c.id, customerRef: d.docNo }, select: { no: true } }) : null;
    if (had) { facts.push({ k: "order", v: had.no, href: `/service-orders/${had.no}` }); checks.push({ level: "fail", code: "PO_ALREADY_ON", p: { no: had.no } }); return { kind: d.kind, files: [], summary: d.summary, facts, checks, buttons: [{ label: "OPEN_ORDER", href: `/service-orders/${had.no}` }] }; }
    if (!checks.some((x) => x.code === "ORDER_SEVERAL")) checks.push({ level: "fail", code: "ORDER_NOT_FOUND" });
    return { kind: d.kind, files: [], summary: d.summary, facts, checks, buttons: c ? [{ label: "OPEN_CUSTOMER", href: `/customers/${c.code}` }] : [] };
  }
  facts.push({ k: "order", v: `${order.no} · ${order.customer.name}`, href: `/service-orders/${order.no}` });
  checks.push({ level: "ok", code: how, p: { no: order.no } });
  if (order.status !== "QUOTE_PENDING" && !order.poStaleAt) checks.push({ level: "fail", code: "ORDER_NOT_WAITING", p: { no: order.no, ref: order.customerRef ?? "" } });
  // 金额对已有的报价: the PO must say what the quote says, to the satang
  if (d.currency && d.currency !== order.currency) checks.push({ level: "fail", code: "CURRENCY_DIFF", p: { paper: d.currency, ours: order.currency } });
  else if (d.total != null && order.total != null) {
    const diff = Math.round((d.total - Number(order.total)) * 100) / 100;
    const subSame = d.subtotal != null && order.subtotal != null && Math.abs(d.subtotal - Number(order.subtotal)) < 0.05;
    checks.push(Math.abs(diff) < 0.05 ? { level: "ok", code: "AMOUNT_SAME", p: { amount: `${order.currency} ${money(Number(order.total))}` } } : subSame ? { level: "warn", code: "AMOUNT_SAME_BEFORE_VAT", p: { amount: `${order.currency} ${money(Number(order.subtotal))}` } } : { level: "fail", code: "AMOUNT_DIFF", p: { paper: money(d.total), ours: money(Number(order.total)), diff: money(diff) } });
  } else if (d.subtotal != null && order.subtotal != null) {
    const diff = Math.round((d.subtotal - Number(order.subtotal)) * 100) / 100;
    checks.push(Math.abs(diff) < 0.05 ? { level: "ok", code: "AMOUNT_SAME_BEFORE_VAT", p: { amount: `${order.currency} ${money(Number(order.subtotal))}` } } : { level: "fail", code: "AMOUNT_DIFF", p: { paper: money(d.subtotal), ours: money(Number(order.subtotal)), diff: money(diff) } });
  } else checks.push({ level: "warn", code: "AMOUNT_UNCHECKED" });
  const ql = await prisma.quoteLine.findMany({ where: { serviceOrderId: order.id }, orderBy: { lineNo: "asc" }, include: { part: { select: { sku: true, vendorPartNo: true } } } });
  const ours = ql.filter((l) => !l.charge).map((l) => ({ lineNo: l.lineNo, keys: [l.part?.vendorPartNo, l.part?.sku], qty: Number(l.qty), label: l.description }));
  let views: LineView[] | undefined;
  if (d.lines.some((l) => l.partNo) && ours.some((o) => o.keys.some(Boolean))) { const m = mapLines(d, doubt, ours); views = m.views; checks.push(...lineChecks(d, m.views, m.map, ours).map((x) => (x.level === "fail" ? { ...x, level: "warn" as const } : x))); }
  if (d.lines.length && d.lines.length !== ours.length) checks.push({ level: "warn", code: "LINE_COUNT_DIFF", p: { paper: d.lines.length, ours: ours.length } });
  const buttons: Button[] = [];
  if (d.docNo) buttons.push({ label: "CONFIRM_PO", primary: true, id: await parkAction("confirm_customer_po", { no: order.no, customerRef: d.docNo, files: fileRefs(d, ctx) }, { employeeCode: ctx.me.code }, `${order.no}: customer PO ${d.docNo} confirmed, work starts`) });
  buttons.push({ label: "OPEN_CONFIRM", href: `/service-orders/${order.no}/confirm` });
  return { kind: d.kind, files: [], summary: d.summary, facts, checks, lines: views, buttons };
};

/** 银行水单: which invoice the money is for. Money in is registered on the order's payment page (three steps, 2026-11-18). */
const bankSlip: Proposer = async (d, doubt, ctx) => {
  if (!can.price(ctx.me)) return noPermission(d, "FIN / SALES");
  const pay = d.payment ?? {};
  const amount = pay.amount ?? d.total;
  const facts: Fact[] = [];
  if (amount != null) facts.push({ k: "amount", v: `${d.currency ?? ""} ${money(amount)}`.trim(), doubt: doubt.has("payment.amount") || doubt.has("total") });
  if (pay.paidAt ?? d.docDate) facts.push({ k: "paidAt", v: (pay.paidAt ?? d.docDate)! });
  if (pay.payerName) facts.push({ k: "payer", v: pay.payerName });
  if (pay.payeeName) facts.push({ k: "payee", v: pay.payeeName });
  if (pay.bankRef) facts.push({ k: "bankRef", v: pay.bankRef, doubt: doubt.has("payment.bankRef") });
  const checks: Check[] = [];
  if (amount == null) return { kind: d.kind, files: [], summary: d.summary, facts, checks: [{ level: "fail", code: "NO_AMOUNT" }], buttons: [] };
  const outgoing = isUs({ name: pay.payerName }, ctx.us) && !isUs({ name: pay.payeeName }, ctx.us);
  if (outgoing) return { kind: d.kind, files: [], summary: d.summary, facts, checks: [{ level: "warn", code: "SLIP_OUTGOING" }], buttons: can.cost(ctx.me) ? [{ label: "OPEN_PAYABLES", href: "/finance/payables" }] : [] };
  const scope = await orderScope(ctx.me);
  const nos = [...ctx.said, ...ourNumbers(d.refs.join(" "))].filter((x) => x.type === "IV" || x.type === "PF").map((x) => x.no);
  const open = await prisma.invoice.findMany({ where: { cancelledAt: null, serviceOrder: scope, ...(nos.length ? { no: { in: nos } } : {}) }, include: { serviceOrder: { select: { no: true, subtotal: true, customer: { select: { name: true, nameLocal: true } } } } }, orderBy: { issuedAt: "desc" }, take: 300 });
  const due = (iv: (typeof open)[number]) => Math.round((Number(iv.amountDue) - Number(iv.paidAmount ?? 0) - Number(iv.whtAmount ?? 0)) * 100) / 100;
  const owing = open.filter((iv) => due(iv) > 0.004);
  // the customer may have withheld tax: 3 % (service) or 1 % of the amount before VAT
  const fits = (iv: (typeof open)[number]) => { const o = due(iv), sub = Number(iv.serviceOrder.subtotal ?? 0); if (Math.abs(o - amount) < 0.05) return "INVOICE_AMOUNT_SAME"; for (const r of [0.03, 0.01, 0.05]) if (sub && Math.abs(o - Math.round(sub * r * 100) / 100 - amount) < 0.05) return `INVOICE_AMOUNT_WHT`; return null; };
  let hits = owing.map((iv) => ({ iv, fit: fits(iv) })).filter((x) => x.fit);
  const payer = nameKey(pay.payerName);
  if (hits.length > 1 && payer.length >= 4) { const named = hits.filter((x) => [nameKey(x.iv.serviceOrder.customer.name), nameKey(x.iv.serviceOrder.customer.nameLocal)].some((k) => k.length >= 4 && (k.includes(payer) || payer.includes(k)))); if (named.length) hits = named; }
  if (nos.length && !hits.length && owing.length === 1) { const iv = owing[0]; facts.push({ k: "invoice", v: `${iv.no} · ${iv.serviceOrder.customer.name}`, href: `/service-orders/${iv.serviceOrder.no}/payment` }); return { kind: d.kind, files: [], summary: d.summary, facts, checks: [{ level: "warn", code: "INVOICE_AMOUNT_DIFF", p: { no: iv.no, due: money(due(iv)), paid: money(amount) } }], buttons: [{ label: "OPEN_PAYMENT", href: `/service-orders/${iv.serviceOrder.no}/payment`, primary: true }] }; }
  if (hits.length === 1) {
    const { iv, fit } = hits[0];
    facts.push({ k: "invoice", v: `${iv.no} · ${iv.serviceOrder.customer.name}`, href: `/service-orders/${iv.serviceOrder.no}/payment` });
    checks.push({ level: fit === "INVOICE_AMOUNT_SAME" ? "ok" : "warn", code: fit!, p: { no: iv.no, due: money(due(iv)) } });
    return { kind: d.kind, files: [], summary: d.summary, facts, checks, buttons: [{ label: "OPEN_PAYMENT", href: `/service-orders/${iv.serviceOrder.no}/payment`, primary: true }] };
  }
  checks.push(hits.length ? { level: "warn", code: "INVOICE_SEVERAL", p: { list: hits.slice(0, 5).map((x) => x.iv.no).join("、") } } : { level: "warn", code: "INVOICE_NOT_FOUND" });
  return { kind: d.kind, files: [], summary: d.summary, facts, checks, buttons: hits.slice(0, 4).map((x) => ({ label: `OPEN_PAYMENT:${x.iv.no}`, href: `/service-orders/${x.iv.serviceOrder.no}/payment` })) };
};

/** 客户签回的送货单: the DNTH it is, who signed, when. */
const signedDelivery: Proposer = async (d, doubt, ctx) => {
  if (!can.confirmPo(ctx.me) && !can.stock(ctx.me)) return noPermission(d, "SALES / ENG");
  const facts: Fact[] = [];
  const checks: Check[] = [];
  const nos = [...ourNumbers([d.docNo ?? "", ...d.refs].join(" ")), ...ctx.said].filter((x) => x.type === "DN").map((x) => x.no);
  const scope = await orderScope(ctx.me);
  const dn = nos.length ? await prisma.deliveryNote.findFirst({ where: { no: { in: nos }, serviceOrder: scope }, include: { serviceOrder: { select: { no: true, customer: { select: { name: true } } } } } }) : null;
  if (!dn) return { kind: d.kind, files: [], summary: d.summary, facts: headFacts(d, doubt), checks: [{ level: "fail", code: "DN_NOT_FOUND", p: { no: nos[0] ?? d.docNo ?? "?" } }], buttons: [] };
  const href = `/service-orders/${dn.serviceOrder.no}/deliver/${dn.no}`;
  facts.push({ k: "delivery", v: `${dn.no} · ${dn.serviceOrder.customer.name}`, href, doubt: doubt.has("docNo") });
  facts.push({ k: "order", v: dn.serviceOrder.no, href: `/service-orders/${dn.serviceOrder.no}` });
  if (d.signed?.signedBy) facts.push({ k: "signedBy", v: d.signed.signedBy, doubt: true }); // handwriting: always for the person to check
  if (d.signed?.signedAt) facts.push({ k: "signedAt", v: d.signed.signedAt });
  checks.push({ level: "ok", code: "DN_FOUND", p: { no: dn.no } });
  if (dn.status === "SIGNED") checks.push({ level: "fail", code: "DN_ALREADY_SIGNED", p: { no: dn.no, by: dn.signedBy ?? "", at: day(dn.signedAt) } });
  if (dn.status === "DRAFT") checks.push({ level: "fail", code: "DN_NOT_ISSUED", p: { no: dn.no } });
  if (!d.signed?.hasSignature) checks.push({ level: "fail", code: "NO_SIGNATURE" });
  if (!d.signed?.signedBy) checks.push({ level: "fail", code: "SIGNER_UNREADABLE" });
  // quantities on the paper against the delivery note's own
  const ours = (dn.lines as { description: string; delivered: number }[]).filter((l) => l.delivered > 0);
  if (d.lines.length && d.lines.length !== ours.length) checks.push({ level: "warn", code: "LINE_COUNT_DIFF", p: { paper: d.lines.length, ours: ours.length } });
  const buttons: Button[] = [];
  if (d.signed?.signedBy) buttons.push({ label: "SIGN_DN", primary: true, id: await parkAction("sign_delivery", { dn: dn.no, signedBy: d.signed.signedBy, signedAt: d.signed.signedAt, files: fileRefs(d, ctx) }, { employeeCode: ctx.me.code }, `${dn.no}: signed by ${d.signed.signedBy}${d.signed.signedAt ? ` on ${d.signed.signedAt}` : ""}`) });
  buttons.push({ label: "OPEN_DN", href });
  return { kind: d.kind, files: [], summary: d.summary, facts, checks, buttons };
};

/** 签字的验收单 / 服务报告: the order it belongs to; acceptance is recorded on the order's acceptance page. */
const signedAcceptance: Proposer = async (d, doubt, ctx) => {
  const scope = await orderScope(ctx.me);
  const nos = [...ourNumbers([d.docNo ?? "", ...d.refs].join(" ")), ...ctx.said];
  const qt = nos.filter((x) => x.type === "QT").map((x) => x.no);
  let order = qt.length ? await prisma.serviceOrder.findFirst({ where: { AND: [scope], no: { in: qt } }, include: { customer: { select: { name: true } }, acceptance: true } }) : null;
  if (!order) { const other = nos.filter((x) => x.type !== "QT").map((x) => x.no); const doc = other.length ? await prisma.document.findFirst({ where: { no: { in: other }, serviceOrderId: { not: null } }, select: { serviceOrderId: true } }) : null; if (doc?.serviceOrderId) order = await prisma.serviceOrder.findFirst({ where: { AND: [scope], id: doc.serviceOrderId }, include: { customer: { select: { name: true } }, acceptance: true } }); }
  const facts: Fact[] = headFacts(d, doubt);
  if (d.signed?.signedBy) facts.push({ k: "signedBy", v: d.signed.signedBy, doubt: true });
  if (d.signed?.signedAt) facts.push({ k: "signedAt", v: d.signed.signedAt });
  if (!order) return { kind: d.kind, files: [], summary: d.summary, facts, checks: [{ level: "fail", code: "ORDER_NOT_FOUND" }], buttons: [] };
  facts.unshift({ k: "order", v: `${order.no} · ${order.customer.name}`, href: `/service-orders/${order.no}` });
  const checks: Check[] = [{ level: "ok", code: "ORDER_BY_NO", p: { no: order.no } }];
  if (!d.signed?.hasSignature) checks.push({ level: "warn", code: "NO_SIGNATURE" });
  if (order.acceptance?.acceptedAt) checks.push({ level: "warn", code: "ALREADY_ACCEPTED", p: { no: order.no, at: day(order.acceptance.acceptedAt) } });
  return { kind: d.kind, files: [], summary: d.summary, facts, checks, buttons: [{ label: "OPEN_ACCEPT", href: `/service-orders/${order.no}/accept`, primary: true }] };
};

/** 铭牌: the machine we already know by this serial number, or a new file with what the plate says. */
const nameplate: Proposer = async (d, doubt, ctx) => {
  const np = d.nameplate ?? {};
  const facts: Fact[] = [];
  if (np.brand || np.series) facts.push({ k: "brand", v: [np.brand, np.series].filter(Boolean).join(" ") });
  if (np.model) facts.push({ k: "model", v: np.model, doubt: doubt.has("nameplate.model") });
  if (np.serialNumber) facts.push({ k: "serial", v: np.serialNumber, doubt: doubt.has("nameplate.serialNumber") });
  const rated = [np.ratedPowerKw != null ? `${np.ratedPowerKw} kW` : "", np.ratedVoltageV != null ? `${np.ratedVoltageV} V` : "", np.ratedCurrentA != null ? `${np.ratedCurrentA} A` : ""].filter(Boolean).join(" · ");
  if (rated) facts.push({ k: "rated", v: rated });
  if (!np.serialNumber) return { kind: d.kind, files: [], summary: d.summary, facts, checks: [{ level: "fail", code: "NO_SERIAL" }], buttons: [{ label: "NEW_ASSET", href: "/assets/new" }] };
  const checks: Check[] = [];
  const all = await prisma.asset.findMany({ where: { serialNumber: { equals: np.serialNumber, mode: "insensitive" } }, select: { id: true, code: true, customer: { select: { name: true } }, model: { select: { code: true } } }, take: 5 });
  const model = np.model ? await findModelByCode(np.model) : null;
  if (np.model) checks.push(model ? { level: "ok", code: "MODEL_KNOWN", p: { code: model.code } } : { level: "warn", code: "MODEL_NEW", p: { code: np.model } });
  if (all.length) {
    // a machine outside the person's customers is named by its code only
    const { assetScope } = await import("@/server/scope");
    const mine = new Set((await prisma.asset.findMany({ where: { AND: [await assetScope(ctx.me)], id: { in: all.map((a) => a.id) } }, select: { id: true } })).map((a) => a.id));
    for (const a of all) facts.push({ k: "asset", v: mine.has(a.id) ? `${a.code} · ${a.customer?.name ?? ""}${a.model ? ` · ${a.model.code}` : ""}` : a.code, href: mine.has(a.id) ? `/assets/${a.code}` : undefined });
    checks.push({ level: "ok", code: "ASSET_KNOWN", p: { code: all.map((a) => a.code).join("、") } });
    return { kind: d.kind, files: [], summary: d.summary, facts, checks, buttons: all.filter((a) => mine.has(a.id)).slice(0, 2).map((a, i) => ({ label: `OPEN_ASSET:${a.code}`, href: `/assets/${a.code}`, primary: i === 0 })) };
  }
  checks.push({ level: "ok", code: "ASSET_NEW" });
  return { kind: d.kind, files: [], summary: d.summary, facts, checks, buttons: [{ label: "NEW_ASSET", primary: true, href: `/assets/new?serial=${encodeURIComponent(np.serialNumber)}` }] };
};

/** 供应商送货单: the POTH it delivers on; into stock when every line is a part of the library. */
const supplierDelivery: Proposer = async (d, doubt, ctx) => {
  if (!can.stock(ctx.me)) return noPermission(d, "PUR / ENG");
  const showMoney = can.cost(ctx.me);
  const facts: Fact[] = [{ k: "supplier", v: partyName(d.issuer) || "?" }, ...headFacts(d, doubt), ...(showMoney ? moneyFacts(d, doubt) : [])];
  const checks: Check[] = showMoney ? [...arithmetic(d)] : [];
  if (d.recipient && !isUs(d.recipient, ctx.us)) checks.push({ level: "warn", code: "NOT_TO_US", p: { name: partyName(d.recipient) } });
  const sup = await findSupplier(d.issuer); const s = hitOf(sup);
  checks.push(...partyChecks("SUPPLIER", sup, d.issuer));
  const nos = [...ctx.said, ...ourNumbers(d.refs.join(" "))].filter((x) => x.type === "PO").map((x) => x.no);
  type PoLine = { lineNo: number; partSku?: string; vendorPartNo?: string; description: string; qty: number; unit: string; receivedQty: number };
  let po = nos.length ? await prisma.purchaseOrder.findFirst({ where: { no: { in: nos } } }) : null;
  let how = po ? "PO_BY_NO" : "";
  if (!po && s) {
    const open = await prisma.purchaseOrder.findMany({ where: { supplierId: s.id, status: { in: ["SENT", "PARTIAL"] }, kind: "PARTS" }, orderBy: { orderedAt: "desc" }, take: 30 });
    const scored = open.map((q) => ({ q, n: d.lines.filter((l) => (q.lines as PoLine[]).some((x) => partMatch(l.partNo, x.vendorPartNo) || partMatch(l.partNo, x.partSku))).length })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n);
    if (scored.length && (scored.length === 1 || scored[0].n > scored[1].n)) { po = scored[0].q; how = "PO_BY_LINES"; }
    else if (scored.length > 1) checks.push({ level: "fail", code: "PO_SEVERAL", p: { list: scored.slice(0, 4).map((x) => x.q.no).join("、") } });
    else if (open.length === 1) { po = open[0]; how = "PO_ONLY_ONE"; }
  }
  if (!po) {
    if (!checks.some((c) => c.code === "PO_SEVERAL")) checks.push({ level: "fail", code: "PO_NOT_FOUND" });
    return { kind: d.kind, files: [], summary: d.summary, facts, checks, buttons: [{ label: "OPEN_POS", href: "/purchasing/orders" }] };
  }
  const href = `/purchasing/orders/${po.no}`;
  facts.push({ k: "po", v: po.no, href });
  checks.push({ level: how === "PO_ONLY_ONE" ? "warn" : "ok", code: how, p: { no: po.no } });
  if (s && po.supplierId !== s.id) checks.push({ level: "fail", code: "PO_OTHER_SUPPLIER", p: { no: po.no } });
  if (po.status === "CANCELLED" || po.status === "RECEIVED") checks.push({ level: "fail", code: "PO_CLOSED", p: { no: po.no } });
  if (!po.approvedAt) checks.push({ level: "fail", code: "PO_NOT_APPROVED", p: { no: po.no } });
  if (po.kind === "SUBCONTRACT") checks.push({ level: "fail", code: "PO_IS_SUBCONTRACT", p: { no: po.no } });
  const pl = po.lines as PoLine[];
  const vn = await vendorNos(pl.map((l) => l.partSku));
  const ours = pl.map((l) => ({ lineNo: l.lineNo, keys: [l.vendorPartNo, l.partSku, vn.get(l.partSku ?? "")], qty: Math.round((l.qty - (l.receivedQty ?? 0)) * 1000) / 1000, label: l.description }));
  const { views, map } = mapLines(d, doubt, ours);
  for (const v of views) v.price = showMoney ? v.price : undefined;
  checks.push(...lineChecks(d, views, map, ours).filter((x) => x.code !== "QTY_DIFF"));
  const over = [...map.entries()].filter(([i, no]) => (d.lines[i].qty ?? 0) > (ours.find((o) => o.lineNo === no)?.qty ?? 0) + 1e-9).map(([i]) => i + 1);
  if (over.length) checks.push({ level: "fail", code: "RECEIPT_OVER", p: { lines: over.join("、") } });
  const noQty = [...map.keys()].filter((i) => !d.lines[i].qty).map((i) => i + 1);
  if (noQty.length) checks.push({ level: "fail", code: "LINE_NO_QTY", p: { lines: noQty.join("、") } });
  // 入库必须有料号: a line whose part is not in the library is received on the page, where the part is made
  const noSku: number[] = [];
  for (const [, no] of map) { const l = pl.find((x) => x.lineNo === no)!; if (!(await findPart(l.partSku).catch(() => null))) noSku.push(no); }
  if (noSku.length) checks.push({ level: "fail", code: "PO_LINE_NO_SKU", p: { lines: noSku.join("、") } });
  const buttons: Button[] = [];
  if (map.size) buttons.push({ label: "RECEIVE_PO", primary: true, id: await parkAction("receive_purchase_order", { poNo: po.no, supplierRef: d.docNo, received: [...map.entries()].map(([i, lineNo]) => ({ lineNo, qty: d.lines[i].qty })), files: fileRefs(d, ctx) }, { employeeCode: ctx.me.code }, `${po.no}: receive ${map.size} line(s) into stock${d.docNo ? ` (${d.docNo})` : ""}`) });
  buttons.push({ label: "OPEN_PO", href });
  return { kind: d.kind, files: [], summary: d.summary, facts, checks, lines: views, buttons };
};

const NONE: Proposer = async (d) => ({ kind: d.kind, files: [], summary: d.summary, facts: [], checks: [], buttons: [] });
const PROPOSE: Record<IntakeKind, Proposer> = {
  ITEM_LIST: NONE, REPAIR_LIST: NONE,
  COMPANY_PAPER: companyPaper, SUPPLIER_QUOTE: supplierQuote, CUSTOMER_PO: customerPo, BANK_SLIP: bankSlip, SIGNED_DELIVERY: signedDelivery, SIGNED_ACCEPTANCE: signedAcceptance, NAMEPLATE: nameplate, SUPPLIER_DELIVERY: supplierDelivery,
  OTHER: NONE,
};

/** For the test set: the proposal a recorded reading leads to, without calling the model (scripts/dev/probe-intake.ts). */
export async function proposeFor(d: Reading, files: IntakeFile[], actorCode: string, text = "", doubt: string[] = []): Promise<Proposal> {
  const me = await prisma.employee.findUniqueOrThrow({ where: { code: actorCode }, include: { entity: true } });
  const p = await PROPOSE[d.kind](d, new Set([...d.lowConfidence, ...doubt]), { me, files, said: ourNumbers(text), us: { name: me.entity.nameEn, nameLocal: me.entity.nameLocal ?? undefined, taxId: me.entity.taxId ?? undefined } });
  if (p.checks.some((c) => c.level === "fail")) p.buttons = p.buttons.filter((b) => !b.id);
  return { ...p, files: d.files.map((i) => files[i]?.name).filter(Boolean) };
}
