"use server";
/** Supplier page actions — bound to the supplier code only. */
import { currentEmployee } from "@/server/auth";
import { guarded } from "@/lib/action-result";
import { savePartnerProfile } from "@/server/srm";
import { saveSupplierNote } from "@/server/purchasing";

export async function savePartnerAction(code: string, f: FormData) {
  await guarded(async () => {
    const me = await currentEmployee();
    const extra = String(f.get("extraCapabilities") ?? "").split(/[,，;\s]+/).filter(Boolean);
    const days = String(f.get("paymentDays") ?? "").trim();
    await savePartnerProfile({ code, actorCode: me.code, isPartner: f.get("isPartner") === "on", capabilities: [...f.getAll("cap").map(String), ...extra], countryCode: String(f.get("countryCode") || "TH"), paymentMode: (String(f.get("paymentMode") || "") || undefined) as "MONTHLY" | undefined, paymentDays: days ? Number(days) : undefined });
  }, `/suppliers/${code}`);
}

/** The note, written on the page it is read on. */
export async function saveNoteAction(code: string, f: FormData) {
  await guarded(async () => {
    const me = await currentEmployee();
    await saveSupplierNote({ code, actorCode: me.code, note: String(f.get("note") ?? "") });
  }, `/suppliers/${code}`);
}

/** 价目表 (开发说明 §12): a CSV becomes the supplier's new price-list version; the one before is kept. */
export async function importPriceListAction(code: string, f: FormData) {
  await guarded(async () => {
    const me = await currentEmployee();
    const file = f.get("csv");
    if (!(file instanceof File) || !file.size) throw new Error("PRICE_CSV_EMPTY");
    if (file.size > 2_000_000) throw new Error("PRICE_CSV_EMPTY");
    const { prisma } = await import("@/lib/db");
    const s = await prisma.supplier.findUniqueOrThrow({ where: { code }, select: { id: true } });
    const { importPriceList } = await import("@/server/price-list");
    const r = await importPriceList({ actorCode: me.code, supplierId: s.id, csv: await file.text(), note: String(f.get("note") ?? "") });
    return { ok: `PL:${r.version}:${r.rows}`, to: `/suppliers/${code}#pricelist` };
  }, `/suppliers/${code}`);
}

/** 客户地图 §13.2: where the partner is (the partner layer). */
export async function setPartnerLocationAction(code: string, f: FormData) {
  await guarded(async () => {
    const me = await currentEmployee();
    const { prisma } = await import("@/lib/db");
    const s = await prisma.supplier.findUniqueOrThrow({ where: { code }, select: { id: true } });
    await (await import("@/server/customer-map")).setLocation({ actorCode: me.code, kind: "SUPPLIER", id: s.id, link: String(f.get("link") ?? "") });
  }, `/suppliers/${code}`);
}

/** 供货品类 and 主力 (朱总 2026-12-20), saved on the page they are read on. */
export async function saveCategoriesAction(code: string, f: FormData) {
  await guarded(async () => {
    const me = await currentEmployee();
    await (await import("@/server/supplier-tags")).setSupplierCategories({ actorCode: me.code, code, categories: f.getAll("cat").map(String), main: f.getAll("mainCat").map(String), relations: f.get("hasRel") ? f.getAll("rel").map(String) : undefined });
    const to = String(f.get("to") ?? "");
    return to.startsWith("/suppliers") ? { ok: code, to } : "saved";
  }, `/suppliers/${code}`);
}
