/**
 * 草稿箱 (朱总 2026-12-03): "填了一半的单子保存之后，在哪里找？" — one place, top right, with everything a person has
 * started and not finished:
 *   · documents that already hold a number and are not issued: an INTH / RPTH / PMTH saved as draft (the engineer's),
 *     a draft DNTH (the order's Sales person or creator), a draft POTH (who wrote it);
 *   · forms that were being typed and never saved (FormDraft): kept by the browser every few seconds, and here, so they
 *     are found again from any device.
 * Everyone sees their own only.
 */
import { prisma } from "@/lib/db";
import type { Prisma } from "@prisma/client";

const PREFIX = "dcit-draft:";
export const DRAFT_DAYS = 7; // as long as the browser keeps its copy
const since = () => new Date(Date.now() - DRAFT_DAYS * 86_400_000);
const OPEN_WORK = ["ASSIGNED", "DIAGNOSING", "IN_PROGRESS"] as const;

export async function saveFormDraft(employeeId: string, d: { key: string; path: string; title?: string; values: unknown }) {
  if (!d.key?.startsWith(PREFIX) || d.key.length > 500 || !d.path?.startsWith("/") || d.path.length > 600) throw new Error("DRAFT_BAD");
  if (!d.values || typeof d.values !== "object" || Array.isArray(d.values)) throw new Error("DRAFT_BAD");
  const values: Record<string, string | boolean | string[]> = {};
  for (const [k, v] of Object.entries(d.values as Record<string, unknown>).slice(0, 400)) {
    if (/pass(word)?|secret|token/i.test(k)) continue;
    if (typeof v === "string" || typeof v === "boolean") values[k.slice(0, 120)] = typeof v === "string" ? v.slice(0, 20_000) : v;
    // a group of boxes sharing one name: which of them are ticked (2026-12-14)
    else if (Array.isArray(v) && v.every((x) => typeof x === "string")) values[k.slice(0, 120)] = (v as string[]).slice(0, 200).map((x) => x.slice(0, 200));
  }
  if (JSON.stringify(values).length > 300_000) throw new Error("DRAFT_TOO_LARGE");
  const title = (d.title ?? "").replace(/\s+/g, " ").trim().slice(0, 120) || d.path;
  await prisma.formDraft.upsert({ where: { employeeId_key: { employeeId, key: d.key } }, create: { employeeId, key: d.key, path: d.path, title, values }, update: { path: d.path, title, values } });
  // a person's box holds the latest sixty; older ones go, as do those past their days
  const keep = await prisma.formDraft.findMany({ where: { employeeId }, orderBy: { updatedAt: "desc" }, skip: 60, select: { id: true } });
  await prisma.formDraft.deleteMany({ where: { employeeId, OR: [{ id: { in: keep.map((x) => x.id) } }, { updatedAt: { lt: since() } }] } });
}
export async function dropFormDraft(employeeId: string, key: string) { await prisma.formDraft.deleteMany({ where: { employeeId, key } }); }
/** The person's unsaved forms of one page — handed to the browser when the page opens on a device that does not hold them. */
export async function formDraftsOn(employeeId: string, pathname: string) {
  const rows = await prisma.formDraft.findMany({ where: { employeeId, key: { startsWith: `${PREFIX}${pathname}:` }, updatedAt: { gte: since() } }, select: { key: true, values: true, updatedAt: true } });
  return rows.map((r) => ({ key: r.key, at: r.updatedAt.getTime(), values: r.values as Prisma.JsonObject }));
}

export type DraftRow = { kind: "IN" | "RP" | "PM" | "DN" | "PO" | "FORM"; no?: string; title: string; about?: string; at: Date; href: string; key?: string };
export async function draftBox(me: { id: string }): Promise<{ docs: DraftRow[]; forms: DraftRow[] }> {
  const [insp, jobs, dns, pos, forms] = await Promise.all([
    prisma.inspection.findMany({ where: { draft: true, engineerId: me.id }, orderBy: { inspectedAt: "desc" }, take: 40, select: { no: true, inspectedAt: true, asset: { select: { code: true } }, serviceOrder: { select: { no: true } } } }),
    prisma.repairJob.findMany({ where: { finishedAt: null, engineerId: me.id, serviceOrder: { status: { in: [...OPEN_WORK] }, lockedAt: null } }, orderBy: { startedAt: "desc" }, take: 40, select: { no: true, kind: true, startedAt: true, asset: { select: { code: true } }, serviceOrder: { select: { no: true } } } }),
    prisma.deliveryNote.findMany({ where: { status: "DRAFT", serviceOrder: { OR: [{ salesId: me.id }, { createdById: me.id }], lockedAt: null } }, orderBy: { createdAt: "desc" }, take: 40, select: { no: true, createdAt: true, serviceOrder: { select: { no: true } } } }),
    prisma.purchaseOrder.findMany({ where: { status: "DRAFT", createdById: me.id }, orderBy: { createdAt: "desc" }, take: 40, select: { no: true, createdAt: true, supplier: { select: { name: true } } } }),
    prisma.formDraft.findMany({ where: { employeeId: me.id, updatedAt: { gte: since() } }, orderBy: { updatedAt: "desc" }, take: 60 }),
  ]);
  const docs: DraftRow[] = [
    ...insp.map((x): DraftRow => ({ kind: "IN", no: x.no, title: x.no, about: [x.asset.code, x.serviceOrder?.no].filter(Boolean).join(" · "), at: x.inspectedAt, href: x.serviceOrder ? `/service-orders/${x.serviceOrder.no}/inspect` : `/inspections/new?asset=${x.asset.code}` })),
    ...jobs.map((x): DraftRow => ({ kind: x.kind === "MAINTENANCE" ? "PM" : "RP", no: x.no, title: x.no, about: `${x.asset.code} · ${x.serviceOrder.no}`, at: x.startedAt ?? new Date(0), href: `/service-orders/${x.serviceOrder.no}/${x.kind === "MAINTENANCE" ? "maintain" : "repair"}` })),
    ...dns.map((x): DraftRow => ({ kind: "DN", no: x.no, title: x.no, about: x.serviceOrder.no, at: x.createdAt, href: `/service-orders/${x.serviceOrder.no}/deliver` })),
    ...pos.map((x): DraftRow => ({ kind: "PO", no: x.no, title: x.no, about: x.supplier.name, at: x.createdAt, href: `/purchasing/orders/${x.no}` })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());
  return { docs, forms: forms.map((f): DraftRow => ({ kind: "FORM", title: f.title, about: f.path.split("?")[0], at: f.updatedAt, href: f.path, key: f.key })) };
}
export async function draftCount(me: { id: string }): Promise<number> {
  const [a, b, c, d, e] = await Promise.all([
    prisma.inspection.count({ where: { draft: true, engineerId: me.id } }),
    prisma.repairJob.count({ where: { finishedAt: null, engineerId: me.id, serviceOrder: { status: { in: [...OPEN_WORK] }, lockedAt: null } } }),
    prisma.deliveryNote.count({ where: { status: "DRAFT", serviceOrder: { OR: [{ salesId: me.id }, { createdById: me.id }], lockedAt: null } } }),
    prisma.purchaseOrder.count({ where: { status: "DRAFT", createdById: me.id } }),
    prisma.formDraft.count({ where: { employeeId: me.id, updatedAt: { gte: since() } } }),
  ]);
  return a + b + c + d + e;
}
