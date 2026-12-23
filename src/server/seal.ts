/**
 * 文件带签名和章导出 (朱总 2026-12-12; design: project doc「文件带签名和章导出-设计稿」).
 *
 * A signature or the company stamp on a paper is not a picture pasted at export — it is the record that a person issued
 * the paper under their own account and that the company stands behind it:
 *  - 制单人: the person who made the paper (Document.createdBy) — their own signature, recorded by themselves;
 *  - 授权签字 + 公司章 (朱总 12-12 "按照毛利率来确定 … approve 的地方加上我的签名（如果毛利没有达标的情况下才需要）"):
 *    stand by themselves when the order's margin clears the floor (marginApproval NOT_NEEDED); below the floor they wait
 *    for the MD's approval of the margin (APPROVED) — the same step the system already had, not a second one.
 *    A purchase order carries them once the MD has approved it (every PO needs that approval since 2026-11-17).
 *  - 除了发票和税务发票，都带: TI and IV are never sealed. Step 1 seals the quotation (30 / 04), the order confirmation
 *    (06 / 31), the delivery note (19) and the purchase order (25); the other papers follow in step 2.
 * A sealed version is rendered once, kept for good with its SHA-256 fingerprint, and handed out again as long as the
 * paper's content is the same; changed content makes the next version and marks the old one superseded. Every version
 * carries a verification code (QR + address) that anyone can check on /verify/<code> — "跟一个数字签名一样".
 *
 * The images are private: they live outside the uploads directory, are served only to their owner (the stamp: only to
 * the MD) and otherwise leave the server only as part of a sealed PDF.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import QRCode from "qrcode";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { hasRole } from "@/lib/caps";
import { localIso } from "@/lib/dates";
import { UPLOADS_DIR } from "@/lib/uploads";
import { pngSize, type SealArt, type SealImage } from "@/lib/docx/seal";
import { audit } from "@/server/audit";
import { buildFields, renderDocument } from "@/server/reports";

export const SEAL_DIR = process.env.SEAL_DIR ?? path.join(path.dirname(UPLOADS_DIR), "seal");
const MAX_IMAGE = 1500 * 1024;
/** Step 1: which template of which kind of paper may be sealed. TI / IV never. */
/** 2026-12-22 (朱总: the chain's PDF of QTTH / PRTH / POTH "默认应该是签字盖章版本"): the inquiry (24) joins — it asks for a price and
 *  commits the company to nothing, so it waits for no approval: the maker's signature, the authorised signature and the stamp. */
export const SEALABLE: Record<string, string[]> = { QT: ["30", "04", "06", "31"], DN: ["19"], PO: ["25"], PR: ["24"] };
const KIND_NAME: Record<string, string> = { "30": "Quotation", "04": "Repair service proposal", "06": "Order confirmation", "31": "Order confirmation", "19": "Delivery note", "25": "Purchase order", "24": "Request for quotation" };
const base = () => (process.env.PUBLIC_BASE_URL ?? "https://opth.ducheng-industrial.com").replace(/\/+$/, "");
export const verifyUrl = (code: string) => `${base()}/verify/${code}`;

async function saveImage(prefix: string, png: Buffer): Promise<string> {
  const size = pngSize(png);
  if (!size) throw new Error("SEAL_IMAGE_NOT_PNG");
  if (png.length > MAX_IMAGE) throw new Error("SEAL_IMAGE_TOO_BIG");
  if (size.width < 120 || size.height < 40 || size.width > 4000 || size.height > 4000) throw new Error("SEAL_IMAGE_SIZE");
  await mkdir(SEAL_DIR, { recursive: true });
  const name = `${prefix}-${Date.now().toString(36)}${randomBytes(4).toString("hex")}.png`;
  await writeFile(path.join(SEAL_DIR, name), png, { mode: 0o600 });
  return name;
}
async function loadImage(name: string | null | undefined): Promise<SealImage | null> {
  if (!name || !/^[A-Za-z0-9._-]+$/.test(name)) return null;
  try { const png = await readFile(path.join(SEAL_DIR, name)); const s = pngSize(png); return s ? { png, ...s } : null; } catch { return null; }
}

/** 我的签名: only the person themselves records or replaces it. The earlier file stays on disk — papers already sealed with it are their own PDFs, and nothing is deleted. */
export async function setOwnSignature(actorCode: string, png: Buffer) {
  const me = await prisma.employee.findUniqueOrThrow({ where: { code: actorCode } });
  const file = await saveImage(`sig-${me.code}`, png);
  await prisma.employee.update({ where: { id: me.id }, data: { signatureFile: file, signatureAt: new Date() } });
  await audit(me.id, "SIGNATURE_RECORDED", me.code, { replaced: !!me.signatureFile });
}
export async function clearOwnSignature(actorCode: string) {
  const me = await prisma.employee.findUniqueOrThrow({ where: { code: actorCode } });
  await prisma.employee.update({ where: { id: me.id }, data: { signatureFile: null, signatureAt: null } });
  await audit(me.id, "SIGNATURE_REMOVED", me.code);
}
export async function ownSignature(actorCode: string): Promise<Buffer | null> {
  const me = await prisma.employee.findUnique({ where: { code: actorCode }, select: { signatureFile: true } });
  return (await loadImage(me?.signatureFile))?.png ?? null;
}
/** 公司章: the MD alone uploads, replaces or looks at it. */
export async function setCompanyStamp(actorCode: string, png: Buffer) {
  const me = await prisma.employee.findUniqueOrThrow({ where: { code: actorCode } });
  if (!hasRole(me, "MD")) throw new Error("NO_PERMISSION");
  const e = await prisma.legalEntity.findUniqueOrThrow({ where: { id: me.entityId } });
  const file = await saveImage(`stamp-${e.countryCode}`, png);
  await prisma.legalEntity.update({ where: { id: e.id }, data: { stampFile: file, stampAt: new Date(), stampBy: me.code } });
  await audit(me.id, "COMPANY_STAMP_SET", e.countryCode, { replaced: !!e.stampFile });
}
export async function companyStamp(actorCode: string): Promise<Buffer | null> {
  const me = await prisma.employee.findUniqueOrThrow({ where: { code: actorCode } });
  if (!hasRole(me, "MD")) throw new Error("NO_PERMISSION");
  const e = await prisma.legalEntity.findUniqueOrThrow({ where: { id: me.entityId }, select: { stampFile: true } });
  return (await loadImage(e.stampFile))?.png ?? null;
}

export type SealState =
  | { ok: true; basis: "MARGIN_OK" | "MARGIN_APPROVED" | "PO_APPROVED" | "RFQ"; template: string; preparer: { code: string; name: string; file: string }; authoriser: { code: string; name: string; file: string } | null; stampFile: string; entityId: string; entityName: string }
  | { ok: false; reason: string; who?: string };

/**
 * May this paper be exported with signatures and the stamp, and with whose? The answer is the same whoever asks — a
 * sealed version depends on the paper, not on the person pressing the button. `reason` (the page shows it in words):
 *  SEAL_NOT_THIS_PAPER (invoices, and the papers of step 2) · SEAL_VOID · SEAL_NO_LINES · SEAL_WAITS_TERMS (who = the guard codes) · SEAL_WAITS_MARGIN (below the
 *  floor, the MD has not approved) · SEAL_MARGIN_REJECTED · SEAL_NO_COST · SEAL_WAITS_PO_APPROVAL · SEAL_NO_STAMP ·
 *  SEAL_NO_SIGNATURE (who = the person who made the paper) · SEAL_NO_MD_SIGNATURE.
 */
export async function sealState(no: string, template?: string): Promise<SealState> {
  const doc = await prisma.document.findUnique({ where: { no }, include: { entity: true, createdBy: { select: { code: true, name: true, signatureFile: true } }, serviceOrder: { select: { id: true, termsReleasedAt: true, marginApproval: true, sales: { select: { code: true, name: true, signatureFile: true } }, _count: { select: { lines: true } } } } } });
  if (!doc) return { ok: false, reason: "SEAL_NOT_THIS_PAPER" };
  // a purchasing paper is registered without a template of its own (it has exactly one): the inquiry is 24, the order 25
  const code = template ?? doc.templateCode ?? ({ PR: "24", PO: "25" } as Record<string, string>)[doc.type] ?? "";
  if (!SEALABLE[doc.type]?.includes(code)) return { ok: false, reason: "SEAL_NOT_THIS_PAPER" };
  if (doc.voidedAt) return { ok: false, reason: "SEAL_VOID" };
  let basis: "MARGIN_OK" | "MARGIN_APPROVED" | "PO_APPROVED" | "RFQ";
  if (doc.type === "PR") {
    // an inquiry that was cancelled is not handed out as the company's paper any more
    const inq = await prisma.purchaseInquiry.findUnique({ where: { no }, select: { status: true } });
    if (!inq || inq.status === "CANCELLED") return { ok: false, reason: "SEAL_VOID" };
    basis = "RFQ";
  } else if (doc.type === "PO") {
    const po = await prisma.purchaseOrder.findUnique({ where: { no }, select: { approvedAt: true } });
    if (!po?.approvedAt) return { ok: false, reason: "SEAL_WAITS_PO_APPROVAL" };
    basis = "PO_APPROVED";
  } else {
    const o = doc.serviceOrder;
    if (!o || !o._count.lines) return { ok: false, reason: "SEAL_NO_LINES" };
    if (o.marginApproval === "PENDING") return { ok: false, reason: "SEAL_WAITS_MARGIN" };
    if (o.marginApproval === "REJECTED") return { ok: false, reason: "SEAL_MARGIN_REJECTED" };
    if (o.marginApproval === "NO_COST") return { ok: false, reason: "SEAL_NO_COST" };
    basis = o.marginApproval === "APPROVED" ? "MARGIN_APPROVED" : "MARGIN_OK";
    // 付款方式 (朱总 2026-12-12 "符合毛利、符合付款方式的…系统直接带出来"): terms longer than the customer's, or a customer more
    // than 30 days late, wait for the MD to let them go (`releaseTerms`) — the margin alone is not enough then
    if (!o.termsReleasedAt) {
      const { termsGuardFor } = await import("@/server/guardrails");
      const off = await termsGuardFor(o.id);
      if (off.length) return { ok: false, reason: "SEAL_WAITS_TERMS", who: off.join(" ") };
    }
  }
  if (!doc.entity.stampFile) return { ok: false, reason: "SEAL_NO_STAMP" };
  // 四眼 (朱总 2026-12-23): the offer to the customer is prepared by the order's 销售负责人, not by whoever exported it — so
  // Prepared by and Authorised by are two people whenever the order has a Sales of its own. Same rule as reports.ts.
  const maker = doc.type === "QT" && doc.serviceOrder?.sales ? doc.serviceOrder.sales : doc.createdBy;
  if (!maker.signatureFile) return { ok: false, reason: "SEAL_NO_SIGNATURE", who: maker.name };
  // the authorised slot is the MD's: papers without that slot (the delivery note) carry the maker's signature and the stamp
  let authoriser: { code: string; name: string; file: string } | null = null;
  if (code !== "19") {
    const md = await prisma.employee.findFirst({ where: { entityId: doc.entityId, active: true, OR: [{ role: "MD" }, { extraRoles: { has: "MD" } }] }, orderBy: { code: "asc" }, select: { code: true, name: true, signatureFile: true } });
    if (!md?.signatureFile) return { ok: false, reason: "SEAL_NO_MD_SIGNATURE", who: md?.name };
    authoriser = { code: md.code, name: md.name, file: md.signatureFile };
  }
  return { ok: true, basis, template: code, preparer: { code: maker.code, name: maker.name, file: maker.signatureFile }, authoriser, stampFile: doc.entity.stampFile, entityId: doc.entityId, entityName: doc.entity.nameEn };
}

const newCode = () => { const abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; return [...randomBytes(12)].map((b) => abc[b % abc.length]).join(""); };
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const live = (documentNo: string, template: string) => prisma.docSeal.findFirst({ where: { documentNo, template, supersededAt: null, revokedAt: null }, orderBy: { rev: "desc" } });

/**
 * The sealed PDF of a paper. The same content with the same signatures is the same version: it is read from the store,
 * not rendered again, so every download of a sealed paper is byte for byte the one that was sealed. Changed content
 * (the quote was revised, a signature replaced) makes the next version; the earlier one is marked superseded and its
 * verification page says so.
 */
export async function sealedPdf(no: string, actorCode: string, template?: string): Promise<{ pdf: Buffer; code: string; rev: number; made: boolean; template: string }> {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: actorCode } });
  const st = await sealState(no, template);
  if (!st.ok) throw new Error(st.who ? `${st.reason}:${st.who}` : st.reason);
  const { values } = await buildFields(no, st.template);
  const contentHash = sha(JSON.stringify([st.template, values, st.preparer.file, st.authoriser?.file ?? null, st.stampFile]));
  const now = await live(no, st.template);
  if (now && now.contentHash === contentHash) {
    try { return { pdf: await readFile(path.join(SEAL_DIR, now.file)), code: now.code, rev: now.rev, made: false, template: st.template }; } catch { /* the file is gone: seal again below, as the next version */ }
  }
  const [preparer, authoriser, stamp] = await Promise.all([loadImage(st.preparer.file), loadImage(st.authoriser?.file), loadImage(st.stampFile)]);
  if (!preparer) throw new Error(`SEAL_NO_SIGNATURE:${st.preparer.name}`);
  if (st.authoriser && !authoriser) throw new Error("SEAL_NO_MD_SIGNATURE");
  if (!stamp) throw new Error("SEAL_NO_STAMP");
  const code = newCode(), at = new Date();
  const qr = await QRCode.toBuffer(verifyUrl(code), { type: "png", margin: 0, scale: 6, errorCorrectionLevel: "M" });
  const art: SealArt = { preparer, authoriser, stamp, verify: { qr: { png: qr, ...pngSize(qr)! }, lines: [`Signed electronically ${localIso(at)!.slice(0, 16).replace("T", " ")} · Verify ตรวจสอบเอกสาร: ${verifyUrl(code)}`] } };
  const r = await renderDocument(no, st.template, { art });
  try {
    if (!r.pdfPath) throw new Error("SEAL_NEEDS_PDF"); // no LibreOffice on this host: a sealed paper is a PDF or nothing
    const pdf = await readFile(r.pdfPath);
    await mkdir(SEAL_DIR, { recursive: true });
    const file = `pdf-${code}.pdf`;
    await writeFile(path.join(SEAL_DIR, file), pdf, { mode: 0o600 });
    const v = values as Record<string, unknown>;
    const pick = (...keys: string[]) => { for (const k of keys) { const x = v[k]; if (typeof x === "string" && x.trim()) return x; } return null; };
    const summary = { no, kind: KIND_NAME[st.template] ?? st.template, issued: pick("ISSUE_DATE", "CONFIRMED_ON", "DELIVER_ON"), total: pick("TOTAL", "INVOICE_TOTAL"), currency: pick("CURRENCY"), company: st.entityName, preparedBy: st.preparer.name, authorisedBy: st.authoriser?.name ?? null, stamped: true };
    const seal = await prisma.$transaction(async (tx) => {
      const rev = ((await tx.docSeal.aggregate({ where: { documentNo: no, template: st.template }, _max: { rev: true } }))._max.rev ?? 0) + 1;
      await tx.docSeal.updateMany({ where: { documentNo: no, template: st.template, supersededAt: null, revokedAt: null }, data: { supersededAt: at } });
      const made = await tx.docSeal.create({ data: { code, documentNo: no, template: st.template, rev, basis: st.basis, preparedBy: st.preparer.code, authorisedBy: st.authoriser?.code ?? null, summary: summary as Prisma.InputJsonValue, contentHash, file, sha256: sha(pdf), madeBy: actor.code, createdAt: at } });
      await audit(actor.id, "DOC_SEALED", no, { code, rev, template: st.template, basis: st.basis, preparedBy: st.preparer.code, authorisedBy: st.authoriser?.code ?? null }, tx);
      return made;
    }).catch(async (e) => { await rm(path.join(SEAL_DIR, file), { force: true }).catch(() => {}); throw e; });
    return { pdf, code, rev: seal.rev, made: true, template: st.template };
  } finally { await r.cleanup(); }
}

/** One kept version, exactly as it was sealed — for the MD's record of sealed papers (a superseded or withdrawn version is no longer handed out anywhere else). */
export async function sealedVersion(code: string, actorCode: string): Promise<{ pdf: Buffer; documentNo: string; rev: number }> {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: actorCode } });
  if (!hasRole(actor, "MD")) throw new Error("NO_PERMISSION");
  const s = await prisma.docSeal.findUniqueOrThrow({ where: { code } });
  return { pdf: await readFile(path.join(SEAL_DIR, s.file)), documentNo: s.documentNo, rev: s.rev };
}

/** 撤销: the MD withdraws a sealed version — the PDF stays (nothing is deleted), its verification page says it no longer stands. */
export async function revokeSeal(input: { code: string; actorCode: string; reason: string }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD")) throw new Error("NO_PERMISSION");
  const reason = input.reason.trim();
  if (reason.length < 2) throw new Error("SEAL_REVOKE_REASON");
  const s = await prisma.docSeal.findUniqueOrThrow({ where: { code: input.code } });
  if (s.revokedAt) return s;
  const out = await prisma.docSeal.update({ where: { id: s.id }, data: { revokedAt: new Date(), revokedBy: actor.code, revokeReason: reason } });
  await audit(actor.id, "DOC_SEAL_REVOKED", s.documentNo, { code: s.code, rev: s.rev, reason });
  return out;
}

export type Verified = { state: "VALID" | "SUPERSEDED" | "REVOKED"; no: string; rev: number; kind: string; issued: string | null; total: string | null; currency: string | null; company: string; preparedBy: string | null; authorisedBy: string | null; sealedAt: Date; sha256: string; revokedAt: Date | null; newer: boolean };
/** What anyone holding the paper may learn from its code: that this company sealed this number, for this total, on this day — and whether that still stands. Never the content. */
export async function verifySeal(code: string): Promise<Verified | null> {
  if (!/^[A-Z2-9]{12}$/.test(code)) return null;
  const s = await prisma.docSeal.findUnique({ where: { code } });
  if (!s) return null;
  const m = s.summary as { kind?: string; issued?: string | null; total?: string | null; currency?: string | null; company?: string; preparedBy?: string | null; authorisedBy?: string | null };
  return { state: s.revokedAt ? "REVOKED" : s.supersededAt ? "SUPERSEDED" : "VALID", no: s.documentNo, rev: s.rev, kind: m.kind ?? "", issued: m.issued ?? null, total: m.total ?? null, currency: m.currency ?? null, company: m.company ?? "", preparedBy: m.preparedBy ?? null, authorisedBy: m.authorisedBy ?? null, sealedAt: s.createdAt, sha256: s.sha256, revokedAt: s.revokedAt, newer: !!s.supersededAt };
}
