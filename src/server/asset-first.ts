/**
 * 设备优先 (朱总 2026-11-11): the machine is the starting point. Its serial number is its identity and one ATH stands
 * for exactly one serial number. QTTH, ERTH and INTH are all opened from the ATH — a machine may arrive and be
 * inspected before anyone has quoted — and the system works out which QTTH an ERTH or INTH belongs to:
 *
 *   · opened while the machine has an open QTTH  → it belongs to that QTTH (the latest, if there are several);
 *   · opened with none                           → it stays with the machine, and the next QTTH opened for the
 *                                                   machine adopts it;
 *   · a person may move it afterwards (relinkDoc) when the system guessed wrong.
 *
 * Everything after that (RPTH, PMTH, DNTH, acceptance, TITH, IVTH, RCTH) hangs on the QTTH as before.
 */
import type { Prisma, ServiceOrderStatus } from "@prisma/client";
import { prisma } from "@/lib/db";
import { audit } from "@/server/audit";
import { hasRole, isApprover } from "@/lib/caps";

type Db = Prisma.TransactionClient | typeof prisma;
const DONE: ServiceOrderStatus[] = ["CLOSED", "CANCELLED"];
/** A loose ERTH or INTH older than this is history, not the start of the next job. */
const ADOPT_DAYS = 120;

/** One spelling per serial number: upper case, no spaces — "sn 12-ab" and "SN12-AB " are the same machine. */
export const normSerial = (s: string) => s.normalize("NFKC").toUpperCase().replace(/\s+/g, "");

/** The ATH that already carries this serial number, if any (whatever model it was filed under). */
export async function assetBySerial(db: Db, serial: string, exceptId?: string) {
  const n = normSerial(serial);
  if (!n) return null;
  const rows = await db.$queryRaw<{ id: string; code: string }[]>`SELECT id, code FROM "Asset" WHERE upper(regexp_replace("serialNumber", '\\s+', '', 'g')) = ${n} LIMIT 2`;
  return rows.find((r) => r.id !== exceptId) ?? null;
}

/** The QTTH a new ERTH or INTH of this machine belongs to: its latest order that is still open. */
export async function openOrderFor(db: Db, assetId: string) {
  return db.serviceOrder.findFirst({ where: { assets: { some: { assetId } }, status: { notIn: DONE } }, orderBy: { createdAt: "desc" } });
}

/**
 * A QTTH was just opened for these machines: the ERTH and INTH they collected while no QTTH existed now belong to it.
 * Returns the adopted numbers; `inspected` says an INTH came with them (the order can start at "diagnosed").
 */
export async function adoptLooseDocs(tx: Prisma.TransactionClient, order: { id: string }, assetIds: string[]) {
  const since = new Date(Date.now() - ADOPT_DAYS * 86_400_000);
  const events = await tx.assetEvent.findMany({ where: { assetId: { in: assetIds }, serviceOrderId: null, type: { in: ["RECEIVED_WORKSHOP", "INSPECTED"] }, sourceDocNo: { not: null }, occurredAt: { gte: since } }, select: { id: true, sourceDocNo: true, type: true } });
  const insps = await tx.inspection.findMany({ where: { assetId: { in: assetIds }, serviceOrderId: null, inspectedAt: { gte: since } }, select: { id: true, no: true, draft: true, engineerId: true } });
  const nos = [...new Set([...events.map((e) => e.sourceDocNo!), ...insps.map((i) => i.no)])];
  if (!nos.length) return { nos, inspected: null as null | { engineerId: string } };
  await tx.assetEvent.updateMany({ where: { id: { in: events.map((e) => e.id) } }, data: { serviceOrderId: order.id } });
  await tx.inspection.updateMany({ where: { id: { in: insps.map((i) => i.id) } }, data: { serviceOrderId: order.id } });
  // an ERTH that took in several machines follows the order only when every machine on it now belongs to that order
  for (const no of nos) {
    const others = await tx.assetEvent.count({ where: { sourceDocNo: no, OR: [{ serviceOrderId: null }, { serviceOrderId: { not: order.id } }] } });
    if (!others) await tx.document.updateMany({ where: { no, serviceOrderId: null }, data: { serviceOrderId: order.id } });
  }
  const done = insps.find((i) => !i.draft);
  return { nos, inspected: done ? { engineerId: done.engineerId } : null };
}

/** A person corrects the system's guess: this ERTH or INTH belongs to that QTTH (or to none). The machine must be on the order. */
export async function relinkDoc(input: { docNo: string; orderNo: string | null; actorCode: string }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  const doc = await prisma.document.findUniqueOrThrow({ where: { no: input.docNo } });
  if (doc.type !== "ER" && doc.type !== "IN") throw new Error(`RELINK_ONLY_ER_IN:${doc.no}`);
  const events = await prisma.assetEvent.findMany({ where: { sourceDocNo: doc.no }, select: { id: true, assetId: true } });
  const order = input.orderNo ? await prisma.serviceOrder.findUniqueOrThrow({ where: { no: input.orderNo }, include: { assets: { select: { assetId: true } } } }) : null;
  if (order && !events.some((e) => order.assets.some((a) => a.assetId === e.assetId))) throw new Error(`RELINK_ASSET_NOT_ON_ORDER:${order.no}`);
  const mine = order ? events.filter((e) => order.assets.some((a) => a.assetId === e.assetId)) : events;
  await prisma.$transaction([
    prisma.assetEvent.updateMany({ where: { id: { in: mine.map((e) => e.id) } }, data: { serviceOrderId: order?.id ?? null } }),
    prisma.inspection.updateMany({ where: { no: doc.no }, data: { serviceOrderId: order?.id ?? null } }),
    prisma.document.update({ where: { id: doc.id }, data: { serviceOrderId: order && mine.length === events.length ? order.id : order ? doc.serviceOrderId : null } }),
  ]);
  await audit(actor.id, "DOC_RELINK", doc.no, { to: order?.no ?? null });
}

/** 序列号核对: someone held the machine and confirmed the ATH's serial number against it. Internal numbers need a manager or the MD. */
export async function verifySerial(db: Db, assetId: string, actor: { id: string; role: string }) {
  const a = await db.asset.findUniqueOrThrow({ where: { id: assetId }, select: { serialSource: true, serialVerifiedAt: true } });
  if (a.serialSource === "INTERNAL" && !isApprover(actor)) return false; // stays waiting for a manager
  if (!a.serialVerifiedAt) await db.asset.update({ where: { id: assetId }, data: { serialVerifiedAt: new Date(), serialVerifiedById: actor.id } });
  return true;
}
export async function confirmSerial(input: { assetCode: string; actorCode: string }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  const a = await prisma.asset.findUniqueOrThrow({ where: { code: input.assetCode } });
  if (a.serialSource === "INTERNAL" && !isApprover(actor)) throw new Error("SERIAL_CONFIRM_NEEDS_MANAGER");
  await prisma.asset.update({ where: { id: a.id }, data: { serialVerifiedAt: new Date(), serialVerifiedById: actor.id } });
  await audit(actor.id, "SERIAL_VERIFIED", a.code, { serial: a.serialNumber, source: a.serialSource });
}

/**
 * 序列号可以手动改正 (朱总 2026-12-02 16:06: a plate the reading missed got an internal number "之后就改不了了，这样不对的。
 * 序列号是应该可以手动确认和输入的"): the number on file is replaced by the one a person reads off the nameplate.
 * A stand-in (DCiT internal) number, or a number nobody has confirmed yet, may be put right by whoever files machines
 * (MD, Sales, engineers); a number that was already confirmed against the machine only by a manager or the MD, with the
 * reason. The new number must be free (`ASSET_SERIAL_EXISTS`) and is not a DCiT internal one. The machine keeps its ATH; the
 * change stands on its timeline with both numbers; an open partner inquiry that names the old number is brought along.
 */
export async function correctSerial(input: { assetCode: string; actorCode: string; serialNumber: string; reason?: string }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  const a = await prisma.asset.findUniqueOrThrow({ where: { code: input.assetCode } });
  const next = input.serialNumber.trim().replace(/\s+/g, " ");
  if (!next) throw new Error("SERIAL_REQUIRED");
  if (/^DCiT-/i.test(next)) throw new Error("SERIAL_NOT_INTERNAL");
  if (normSerial(next) === normSerial(a.serialNumber ?? "")) throw new Error("SERIAL_SAME");
  const settled = a.serialSource !== "INTERNAL" && !!a.serialVerifiedAt;
  if (settled ? !isApprover(actor) : !hasRole(actor, "MD", "SALES", "ENGINEER")) throw new Error(settled ? "SERIAL_CONFIRM_NEEDS_MANAGER" : "NO_PERMISSION");
  const reason = input.reason?.trim();
  if (settled && !reason) throw new Error("SERIAL_REASON_REQUIRED");
  const twin = await assetBySerial(prisma, next, a.id);
  if (twin) throw new Error(`ASSET_SERIAL_EXISTS:${twin.code}`);
  const was = a.serialNumber, wasSource = a.serialSource;
  await prisma.$transaction(async (tx) => {
    // the person read it off the plate: that is the check — a real number needs no manager
    await tx.asset.update({ where: { id: a.id }, data: { serialNumber: next, serialSource: "NAMEPLATE", serialVerifiedAt: new Date(), serialVerifiedById: actor.id } });
    await tx.assetEvent.create({ data: { assetId: a.id, type: "SERIAL_CORRECTED", actorId: actor.id, summary: `S/N ${was ?? "—"} → ${next}${reason ? ` · ${reason}` : ""}`, payload: { from: was, to: next, fromSource: wasSource, reason: reason ?? null } } });
    if (was) for (const q of await tx.purchaseInquiry.findMany({ where: { kind: "SUBCONTRACT", status: { in: ["OPEN", "COMPARED"] }, serviceOrder: { assets: { some: { assetId: a.id } } } }, select: { id: true, lines: true, handover: true } })) {
      // only this machine's own line and hand-over row: the number is replaced where the paper names the machine
      const lines = (Array.isArray(q.lines) ? q.lines : []).map((l) => { const r = l as { assetCode?: string; description?: string }; return r?.assetCode === a.code && typeof r.description === "string" ? { ...r, description: r.description.split(`S/N ${was}`).join(`S/N ${next}`) } : l; });
      const h = q.handover as { items?: { assetCode?: string; serial?: string }[] } | null;
      const handover = h && Array.isArray(h.items) ? { ...h, items: h.items.map((it) => (it?.assetCode === a.code ? { ...it, serial: next } : it)) } : null;
      await tx.purchaseInquiry.update({ where: { id: q.id }, data: { lines: lines as Prisma.InputJsonValue, ...(handover ? { handover: handover as Prisma.InputJsonValue } : {}) } });
    }
    await audit(actor.id, "SERIAL_CORRECTED", a.code, { from: was, to: next, fromSource: wasSource, reason: reason ?? null }, tx);
  });
  return { code: a.code, serialNumber: next };
}

/** 自动化项目 (朱总 2026-11-11 "项目交付时建 ATH"): a machine we deliver is filed as an ATH and put on the project's QTTH. */
export async function attachProjectAsset(input: { orderNo: string; assetCode: string; actorCode: string }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  const order = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: input.orderNo }, include: { assets: true } });
  if (order.mode !== "AUTOMATION_PROJECT") throw new Error("ATTACH_ONLY_PROJECT");
  const asset = await prisma.asset.findUniqueOrThrow({ where: { code: input.assetCode } });
  if (asset.customerId !== order.customerId) throw new Error(`ASSET_OTHER_CUSTOMER:${asset.code}`);
  if (order.assets.some((a) => a.assetId === asset.id)) return;
  await prisma.$transaction([
    prisma.serviceOrderAsset.create({ data: { serviceOrderId: order.id, assetId: asset.id, isPrimary: order.assets.length === 0 } }),
    prisma.assetEvent.create({ data: { assetId: asset.id, type: "STATUS_CHANGED", actorId: actor.id, serviceOrderId: order.id, sourceDocNo: order.no, summary: `Delivered under project ${order.no}` } }),
  ]);
}

/** What a machine holds that no QTTH has claimed yet. */
export async function looseDocsOf(assetId: string) {
  const ev = await prisma.assetEvent.findMany({ where: { assetId, serviceOrderId: null, type: { in: ["RECEIVED_WORKSHOP", "INSPECTED"] }, sourceDocNo: { not: null } }, orderBy: { occurredAt: "desc" }, select: { sourceDocNo: true, type: true, occurredAt: true, summary: true } });
  const drafts = await prisma.inspection.findMany({ where: { assetId, serviceOrderId: null, draft: true }, select: { no: true, inspectedAt: true } });
  return [...ev.map((e) => ({ no: e.sourceDocNo!, type: e.type === "INSPECTED" ? "IN" : "ER", at: e.occurredAt, summary: e.summary, draft: false })), ...drafts.map((d) => ({ no: d.no, type: "IN", at: d.inspectedAt, summary: "", draft: true }))];
}

/**
 * 设备的三类照片 (朱总 2026-12-03 "设备档案这一个页面里边也应该有图片，而且必须包括三个主题"): the nameplate (ratings and
 * serial number), the machine as a whole, and where it stands — in its cabinet, on its line, in the plant. Each has its
 * place on the machine's page; photos are added by who files machines (MD, Sales, engineers) and moved when they stand
 * in the wrong place; never removed. Kept in Asset.photos [{url, kind, name}]; the first nameplate photo also becomes
 * the machine's nameplate photo when it has none.
 */
export const ASSET_PHOTOS = ["NAMEPLATE", "OVERVIEW", "LOCATION"] as const; // OVERVIEW: the kind the 20,000 whole-machine photos taken over from the old system already carry
const PHOTO_KINDS = [...ASSET_PHOTOS, "OTHER"];
type Shot = { url: string; kind?: string; name?: string };
/** Every photo the machine's file holds, each once: the photo column, what the new-machine form stored, and the nameplate photo itself. */
export function assetShots(a: { photos: Prisma.JsonValue | null; configuration: Prisma.JsonValue | null; nameplatePhoto: string | null }): Shot[] {
  const own = (Array.isArray(a.photos) ? a.photos : []) as Shot[];
  const filed = ((a.configuration as { photos?: Shot[] } | null)?.photos ?? []) as Shot[];
  const all = [...own, ...(Array.isArray(filed) ? filed : []), ...(a.nameplatePhoto ? [{ url: a.nameplatePhoto, kind: "NAMEPLATE", name: "nameplate" }] : [])].filter((x) => x && typeof x.url === "string");
  return all.filter((x, i) => all.findIndex((y) => y.url === x.url) === i);
}
export async function addAssetPhotos(input: { assetCode: string; actorCode: string; kind: string; files: { name: string; url: string }[] }) {
  if (!PHOTO_KINDS.includes(input.kind)) throw new Error("PHOTO_KIND");
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD", "SALES", "ENGINEER")) throw new Error("NO_PERMISSION");
  const a = await prisma.asset.findUniqueOrThrow({ where: { code: input.assetCode } });
  const have = assetShots(a);
  const fresh = input.files.filter((f) => /^\/api\/uploads\/[A-Za-z0-9._-]+$/.test(f.url) && !have.some((x) => x.url === f.url)).map((f) => ({ url: f.url, kind: input.kind, name: f.name }));
  if (!fresh.length) throw new Error("PHOTO_NEEDS_FILE");
  const plate = input.kind === "NAMEPLATE" && !a.nameplatePhoto ? fresh.find((f) => /\.(jpe?g|png|webp)$/i.test(f.url))?.url : undefined;
  await prisma.$transaction(async (tx) => {
    await tx.asset.update({ where: { id: a.id }, data: { photos: [...((Array.isArray(a.photos) ? a.photos : []) as Shot[]), ...fresh] as Prisma.InputJsonValue, ...(plate ? { nameplatePhoto: plate } : {}) } });
    await audit(actor.id, "ASSET_PHOTO_ADD", a.code, { kind: input.kind, n: fresh.length }, tx);
  });
  return fresh.length;
}
export async function moveAssetPhoto(input: { assetCode: string; actorCode: string; url: string; kind: string }) {
  if (!PHOTO_KINDS.includes(input.kind)) throw new Error("PHOTO_KIND");
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD", "SALES", "ENGINEER")) throw new Error("NO_PERMISSION");
  const a = await prisma.asset.findUniqueOrThrow({ where: { code: input.assetCode } });
  const own = (Array.isArray(a.photos) ? a.photos : []) as Shot[], cfg = (a.configuration ?? {}) as { photos?: Shot[] } & Record<string, unknown>;
  const was = assetShots(a).find((x) => x.url === input.url);
  if (!was) throw new Error("PHOTO_NOT_FOUND");
  if (was.kind === input.kind) return;
  const set = (list: Shot[]) => list.map((x) => (x.url === input.url ? { ...x, kind: input.kind } : x));
  // a photo that so far stood only as "the nameplate photo" gets its own entry, so the new place is remembered
  const inList = own.some((x) => x.url === input.url) || (cfg.photos ?? []).some((x) => x.url === input.url);
  await prisma.$transaction(async (tx) => {
    await tx.asset.update({ where: { id: a.id }, data: { photos: (inList ? set(own) : [...own, { url: input.url, kind: input.kind, name: was.name }]) as Prisma.InputJsonValue, ...(Array.isArray(cfg.photos) ? { configuration: { ...cfg, photos: set(cfg.photos) } as Prisma.InputJsonValue } : {}), ...(a.nameplatePhoto === input.url && input.kind !== "NAMEPLATE" ? { nameplatePhoto: null } : {}) } });
    await audit(actor.id, "ASSET_PHOTO_MOVE", a.code, { from: was.kind ?? null, to: input.kind }, tx);
  });
}
