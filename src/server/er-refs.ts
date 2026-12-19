/**
 * 客户的单号和料号 on a receiving note (流程简化 第 1 步, 朱总 2026-12-19): 客户申请单号 and 客户询价单号 on the ERTH itself,
 * 客户料号 per machine — kept as fields of their own (to link with the customer's systems later), searchable, shown on
 * the papers the customer gets, never on anything a supplier sees. The part number is written back to the machine's
 * file, so the next intake arrives with it. Whether a value was typed or read from an uploaded paper is recorded.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { audit } from "@/server/audit";
import { hasRole } from "@/lib/caps";

const clean = (v: string | null | undefined) => (v ?? "").trim().slice(0, 80) || null;
export type RefSource = "typed" | "read";

export async function saveErRefs(input: { docNo: string; actorId: string; actorName: string; customerRequestNo?: string | null; customerInquiryNo?: string | null; partNos: Record<string, string | null | undefined>; /** names of the fields the reading filled and nobody retyped */ read?: string[] }) {
  const doc = await prisma.document.findUniqueOrThrow({ where: { no: input.docNo } });
  if (doc.type !== "ER") throw new Error(`ER_REFS_ONLY_ER:${doc.no}`);
  const read = new Set(input.read ?? []);
  const src = (k: string): RefSource => (read.has(k) ? "read" : "typed");
  const req = clean(input.customerRequestNo), inq = clean(input.customerInquiryNo);
  const meta = { ...((doc.refMeta as Record<string, unknown> | null) ?? {}) } as Record<string, unknown>;
  const diff: Record<string, [unknown, unknown]> = {};
  const stamp = { by: input.actorName, at: new Date().toISOString() };
  if (req !== doc.customerRequestNo) { diff.customerRequestNo = [doc.customerRequestNo, req]; meta.customerRequestNo = req ? { how: src("customerRequestNo"), ...stamp } : undefined; }
  if (inq !== doc.customerInquiryNo) { diff.customerInquiryNo = [doc.customerInquiryNo, inq]; meta.customerInquiryNo = inq ? { how: src("customerInquiryNo"), ...stamp } : undefined; }
  const evs = await prisma.assetEvent.findMany({ where: { sourceDocNo: doc.no, type: "RECEIVED_WORKSHOP" }, select: { id: true, payload: true, asset: { select: { id: true, code: true, customerPartNo: true } } } });
  const ops: Prisma.PrismaPromise<unknown>[] = [];
  for (const ev of evs) {
    if (!(ev.asset.code in input.partNos)) continue;
    const now = clean(input.partNos[ev.asset.code]);
    const old = ((ev.payload ?? {}) as { customerPartNo?: string | null }).customerPartNo ?? null;
    if (now !== old) {
      diff[`${ev.asset.code}.customerPartNo`] = [old, now];
      ops.push(prisma.assetEvent.update({ where: { id: ev.id }, data: { payload: { ...((ev.payload ?? {}) as object), customerPartNo: now, customerPartNoHow: now ? { how: src(`customerPartNo:${ev.asset.code}`), ...stamp } : null } as Prisma.InputJsonValue } }));
    }
    // the machine's file carries the latest one: the next intake starts from it (an emptied field does not wipe the file)
    if (now && now !== ev.asset.customerPartNo) ops.push(prisma.asset.update({ where: { id: ev.asset.id }, data: { customerPartNo: now } }));
  }
  if (!Object.keys(diff).length && !ops.length) return doc;
  await prisma.$transaction([
    prisma.document.update({ where: { id: doc.id }, data: { customerRequestNo: req, customerInquiryNo: inq, refMeta: meta as Prisma.InputJsonValue } }),
    ...ops,
  ]);
  if (Object.keys(diff).length) await audit(input.actorId, "ER_REFS", doc.no, { changed: diff } as Record<string, unknown>);
  return doc;
}

/** The customer's numbers that belong to an order: from every ERTH one of its machines came in on. For the order page and the customer's papers. */
export async function orderCustomerRefs(orderId: string): Promise<{ requestNos: string[]; inquiryNos: string[]; partNo: Record<string, string> }> {
  const evs = await prisma.assetEvent.findMany({ where: { serviceOrderId: orderId, type: "RECEIVED_WORKSHOP", sourceDocNo: { not: null } }, orderBy: { occurredAt: "asc" }, select: { sourceDocNo: true, payload: true, asset: { select: { code: true, customerPartNo: true } } } });
  const docs = evs.length ? await prisma.document.findMany({ where: { no: { in: [...new Set(evs.map((e) => e.sourceDocNo!))] }, voidedAt: null }, select: { customerRequestNo: true, customerInquiryNo: true } }) : [];
  const partNo: Record<string, string> = {};
  for (const e of evs) { const v = ((e.payload ?? {}) as { customerPartNo?: string | null }).customerPartNo; if (v) partNo[e.asset.code] = v; }
  const uniq = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => !!x))];
  return { requestNos: uniq(docs.map((d) => d.customerRequestNo)), inquiryNos: uniq(docs.map((d) => d.customerInquiryNo)), partNo };
}

/** Customer inquiry papers filed with receiving notes (kind INQUIRY / PO / MESSAGE), each once, with who put it there and when. */
export const INQUIRY_KINDS = ["INQUIRY", "PO", "MESSAGE"];
export type FiledPaper = { name: string; url: string; kind: string; by?: string; at?: string; erNo: string };
export function inquiryPapers(events: { sourceDocNo: string | null; attachments: unknown }[]): FiledPaper[] {
  const seen = new Map<string, FiledPaper>();
  for (const e of events) for (const a of ((e.attachments as { name: string; url: string; kind?: string; own?: boolean; by?: string; at?: string }[] | null) ?? []))
    if (!a.own && a.kind && INQUIRY_KINDS.includes(a.kind) && !seen.has(a.url)) seen.set(a.url, { name: a.name, url: a.url, kind: a.kind, by: a.by, at: a.at, erNo: e.sourceDocNo ?? "" });
  return [...seen.values()];
}

/** 客户料号 corrected on the machine's own file (MD, sales, engineer). Receiving notes already written keep what they say. */
export async function setCustomerPartNo(input: { assetCode: string; actorCode: string; customerPartNo?: string | null }) {
  const [asset, actor] = await Promise.all([prisma.asset.findUniqueOrThrow({ where: { code: input.assetCode }, select: { id: true, code: true, customerPartNo: true } }), prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } })]);
  if (!hasRole(actor, "MD", "SALES", "ENGINEER")) throw new Error("NO_PERMISSION");
  const now = clean(input.customerPartNo);
  if (now === asset.customerPartNo) return asset;
  await prisma.asset.update({ where: { id: asset.id }, data: { customerPartNo: now } });
  await audit(actor.id, "ASSET_PART_NO", asset.code, { changed: { customerPartNo: [asset.customerPartNo, now] } });
  return asset;
}
